import {
  type ColumnConfig,
  createWorkBodySchema,
  createWorksheetBodySchema,
  generateKeyBetween,
  generateNKeysBetween,
  PUBLISH_STATUS_LABELS,
  reorderIdsBodySchema,
  type StageCell,
  type SystemColumnsConfig,
  type TaskDetail,
  type UngroupWorkResponse,
  type UpdateWorkNaStagesResponse,
  ungroupWorkBodySchema,
  updateWorkBodySchema,
  updateWorkNaStagesBodySchema,
  updateWorksheetBodySchema,
  WORKSHEET_TEMPLATES,
  type Work,
  type Worksheet,
  type WorksheetColor,
  type WorksheetFullResponse,
  type WorksheetSummary,
} from '@nw/shared';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { type Db, schema, type Tx } from '../db/index.js';
import { withTx } from '../db/tx.js';
import { AppError, notFound, uniqueViolation } from '../errors.js';
import type { EventBus } from '../realtime/bus.js';
import { buildWorksheetArtifactSummary } from './artifacts.js';
import { toBoardColumnDto } from './board-columns.js';
import { findActiveWorksheet, recordChangeLog } from './change-logs.js';
import { ascC, parseBody, parseUuidParam, readOriginConnId } from './helpers.js';

export function toWorksheetDto(row: typeof schema.worksheets.$inferSelect): Worksheet {
  return {
    id: row.id,
    name: row.name,
    color: row.color as WorksheetColor,
    kind: row.kind,
    placement: row.placement,
    sortOrder: row.sortOrder,
    systemColumns: row.systemColumns ?? {},
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toColumnConfigDto(row: typeof schema.columnConfigs.$inferSelect): ColumnConfig {
  return {
    id: row.id,
    worksheetId: row.worksheetId,
    name: row.name,
    type: row.type,
    sortOrder: row.sortOrder,
    width: row.width,
    hidden: row.hidden,
    boardColumnId: row.boardColumnId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toWorkDto(row: typeof schema.works.$inferSelect): Work {
  return {
    id: row.id,
    worksheetId: row.worksheetId,
    name: row.name,
    publishStatus: row.publishStatus,
    publishedAt: row.publishedAt,
    publishUrl: row.publishUrl,
    naStageColumnIds: row.naStageColumnIds ?? [],
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function isBlankNotStartedCell(cell: typeof schema.stageCells.$inferSelect | undefined): boolean {
  if (!cell) return true;
  return cell.status === 'not_started' && (cell.assignees?.length ?? 0) === 0 && cell.note === '';
}

function isBlankNaCell(cell: typeof schema.stageCells.$inferSelect | undefined): boolean {
  if (!cell) return false;
  return cell.status === 'na' && (cell.assignees?.length ?? 0) === 0 && cell.note === '';
}

/**
 * 将作品级不适用工序列应用到指定任务集合：
 * - 默认跳过已有负责人、备注或进行中/已完成的工序格；
 * - 若 overwriteExisting=true，则将所有非 na 格也置为 na（保留原负责人与备注）。
 */
export async function applyWorkNaStagesToTasks(
  tx: Tx,
  params: {
    projectId: string;
    worksheetId: string;
    taskIds: string[];
    naColumnIds: string[];
    restoreColumnIds?: string[];
    overwriteExisting?: boolean;
  },
): Promise<{
  updatedCells: StageCell[];
  filledCount: number;
  skippedCount: number;
  restoredCount: number;
}> {
  const {
    projectId,
    worksheetId,
    taskIds,
    naColumnIds,
    restoreColumnIds = [],
    overwriteExisting = false,
  } = params;
  const targetColIds = [...new Set([...naColumnIds, ...restoreColumnIds])];
  if (taskIds.length === 0 || targetColIds.length === 0) {
    return { updatedCells: [], filledCount: 0, skippedCount: 0, restoredCount: 0 };
  }

  // 仅操作当前工作表内有效且未删除的工序列
  const activeStageCols = await tx
    .select({ id: schema.columnConfigs.id })
    .from(schema.columnConfigs)
    .where(
      and(
        eq(schema.columnConfigs.projectId, projectId),
        eq(schema.columnConfigs.worksheetId, worksheetId),
        eq(schema.columnConfigs.type, 'stage'),
        isNull(schema.columnConfigs.deletedAt),
        inArray(schema.columnConfigs.id, targetColIds),
      ),
    );
  const activeSet = new Set(activeStageCols.map((c) => c.id));
  const validNaColIds = naColumnIds.filter((id) => activeSet.has(id));
  const validRestoreColIds = restoreColumnIds.filter((id) => activeSet.has(id));
  const validAllColIds = [...new Set([...validNaColIds, ...validRestoreColIds])];
  if (validAllColIds.length === 0) {
    return { updatedCells: [], filledCount: 0, skippedCount: 0, restoredCount: 0 };
  }

  const existingCells = await tx
    .select()
    .from(schema.stageCells)
    .where(
      and(
        eq(schema.stageCells.projectId, projectId),
        eq(schema.stageCells.worksheetId, worksheetId),
        inArray(schema.stageCells.taskId, taskIds),
        inArray(schema.stageCells.columnId, validAllColIds),
      ),
    );
  const existingMap = new Map<string, typeof schema.stageCells.$inferSelect>();
  for (const cell of existingCells) {
    existingMap.set(`${cell.taskId}:${cell.columnId}`, cell);
  }

  const now = new Date();
  const updatedCells: StageCell[] = [];
  let filledCount = 0;
  let skippedCount = 0;
  let restoredCount = 0;

  for (const taskId of taskIds) {
    for (const columnId of validNaColIds) {
      const existing = existingMap.get(`${taskId}:${columnId}`);
      if (existing?.status === 'na') continue;
      if (!overwriteExisting && !isBlankNotStartedCell(existing)) {
        skippedCount += 1;
        continue;
      }

      const nextRevision = (existing?.revision ?? 0) + 1;
      const nextAssignees = existing?.assignees ?? [];
      const nextNote = existing?.note ?? '';
      const [saved] = await tx
        .insert(schema.stageCells)
        .values({
          projectId,
          worksheetId,
          taskId,
          columnId,
          assignees: nextAssignees,
          status: 'na',
          note: nextNote,
          revision: nextRevision,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [schema.stageCells.taskId, schema.stageCells.columnId],
          set: {
            status: 'na',
            revision: nextRevision,
            updatedAt: now,
          },
        })
        .returning();
      if (saved) {
        updatedCells.push(toStageCellDto(saved));
        filledCount += 1;
      }
    }

    for (const columnId of validRestoreColIds) {
      const existing = existingMap.get(`${taskId}:${columnId}`);
      if (!isBlankNaCell(existing) || !existing) continue;
      const nextRevision = existing.revision + 1;
      const [saved] = await tx
        .update(schema.stageCells)
        .set({
          status: 'not_started',
          revision: nextRevision,
          updatedAt: now,
        })
        .where(eq(schema.stageCells.id, existing.id))
        .returning();
      if (saved) {
        updatedCells.push(toStageCellDto(saved));
        restoredCount += 1;
      }
    }
  }

  return { updatedCells, filledCount, skippedCount, restoredCount };
}

export function toStageCellDto(row: typeof schema.stageCells.$inferSelect): StageCell {
  return {
    id: row.id,
    taskId: row.taskId,
    columnId: row.columnId,
    assignees: row.assignees ?? [],
    status: row.status,
    note: row.note,
    revision: row.revision,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toTaskDetailDto(
  row: typeof schema.tasks.$inferSelect,
  stageCellsMap: Record<string, StageCell> = {},
): TaskDetail {
  return {
    id: row.id,
    worksheetId: row.worksheetId,
    workId: row.workId,
    title: row.title,
    divisionNote: row.divisionNote,
    priority: row.priority,
    publishStatus: row.publishStatus,
    publishedAt: row.publishedAt,
    publishUrl: row.publishUrl,
    customValues: row.customValues ?? {},
    sortOrder: row.sortOrder,
    revision: row.revision,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    stageCells: stageCellsMap,
  };
}

function mergeSystemColumns(
  prev: SystemColumnsConfig,
  next: SystemColumnsConfig,
): SystemColumnsConfig {
  const out: SystemColumnsConfig = { ...prev };
  if (next.title) {
    out.title = { ...prev.title, ...next.title };
  }
  const keys = ['work', 'divisionNote', 'priority', 'publish', 'files'] as const;
  for (const k of keys) {
    if (next[k]) {
      out[k] = { ...prev[k], ...next[k] };
    }
  }
  return out;
}

export async function listWorksheetSummaries(
  db: Db | Tx,
  projectId: string,
  opts?: { placement?: 'topbar' | 'docs' | 'all' },
): Promise<WorksheetSummary[]> {
  const conditions = [
    eq(schema.worksheets.projectId, projectId),
    isNull(schema.worksheets.deletedAt),
  ];
  if (opts?.placement && opts.placement !== 'all') {
    conditions.push(eq(schema.worksheets.placement, opts.placement));
  }

  const wsRows = await db
    .select()
    .from(schema.worksheets)
    .where(and(...conditions))
    .orderBy(ascC(schema.worksheets.sortOrder), asc(schema.worksheets.id));

  if (wsRows.length === 0) return [];

  const counts = await db
    .select({
      worksheetId: schema.tasks.worksheetId,
      total: sql<number>`count(*)::int`,
      unpublished: sql<number>`count(*) FILTER (WHERE COALESCE(${schema.works.publishStatus}, ${schema.tasks.publishStatus}) = 'unpublished')::int`,
      shelved: sql<number>`count(*) FILTER (WHERE COALESCE(${schema.works.publishStatus}, ${schema.tasks.publishStatus}) = 'shelved')::int`,
    })
    .from(schema.tasks)
    .leftJoin(schema.works, eq(schema.tasks.workId, schema.works.id))
    .where(and(eq(schema.tasks.projectId, projectId), isNull(schema.tasks.deletedAt)))
    .groupBy(schema.tasks.worksheetId);

  const countMap = new Map(counts.map((c) => [c.worksheetId, c]));
  return wsRows.map((ws) => {
    const c = countMap.get(ws.id);
    return {
      ...toWorksheetDto(ws),
      totalTaskCount: c?.total ?? 0,
      unpublishedTaskCount: c?.unpublished ?? 0,
      shelvedTaskCount: c?.shelved ?? 0,
    };
  });
}

export function registerWorksheetRoutes(
  app: FastifyInstance,
  deps: { db: Db; bus: EventBus },
): void {
  const { db, bus } = deps;

  // GET /api/worksheets
  app.get<{ Querystring: { placement?: string } }>(
    '/api/worksheets',
    { config: { access: 'authenticated' } },
    async (request) => {
      const auth = request.auth!;
      const rawPlacement = request.query?.placement;
      const placement =
        rawPlacement === 'topbar' || rawPlacement === 'docs' || rawPlacement === 'all'
          ? rawPlacement
          : 'all';
      return listWorksheetSummaries(db, auth.projectId, { placement });
    },
  );

  // POST /api/worksheets
  app.post(
    '/api/worksheets',
    { config: { access: { permission: 'worksheets.manage' } } },
    async (request, reply) => {
      const auth = request.auth!;
      const body = parseBody(createWorksheetBodySchema, request.body);
      const originConnId = readOriginConnId(request);

      const placement = body.placement ?? 'topbar';
      const kind =
        placement === 'docs' || body.template === 'free_blank' || body.kind === 'free'
          ? ('free' as const)
          : ('task' as const);

      try {
        const { result } = await withTx(
          db,
          bus,
          { projectId: auth.projectId, userId: auth.userId, originConnId },
          async ({ tx, emit }) => {
            const existing = await tx
              .select({ sortOrder: schema.worksheets.sortOrder })
              .from(schema.worksheets)
              .where(
                and(
                  eq(schema.worksheets.projectId, auth.projectId),
                  isNull(schema.worksheets.deletedAt),
                ),
              )
              .orderBy(ascC(schema.worksheets.sortOrder), asc(schema.worksheets.id));

            const lastKey = existing[existing.length - 1]?.sortOrder ?? null;
            const sortOrder = generateKeyBetween(lastKey, null);

            const [ws] = await tx
              .insert(schema.worksheets)
              .values({
                projectId: auth.projectId,
                name: body.name,
                color: body.color,
                kind,
                placement,
                sortOrder,
              })
              .returning();
            if (!ws) throw new AppError('INTERNAL');

            const tmpl =
              WORKSHEET_TEMPLATES.find((t) => t.id === body.template) ?? WORKSHEET_TEMPLATES[0]!;
            const createdColumns: ColumnConfig[] = [];

            if (kind === 'free') {
              const initCols =
                body.initialColumns && body.initialColumns.length > 0
                  ? body.initialColumns
                  : [
                      { name: '列 1', type: 'text' as const, width: 180 },
                      { name: '列 2', type: 'text' as const, width: 180 },
                      { name: '列 3', type: 'text' as const, width: 180 },
                    ];
              const colKeys = generateNKeysBetween(null, null, initCols.length);
              const colRows = await tx
                .insert(schema.columnConfigs)
                .values(
                  initCols.map((c, i) => ({
                    projectId: auth.projectId,
                    worksheetId: ws.id,
                    name: c.name,
                    type: c.type,
                    sortOrder: colKeys[i] ?? `a${i}`,
                    width: c.width ?? 180,
                    hidden: false,
                    boardColumnId: null,
                  })),
                )
                .returning();
              for (const row of colRows) {
                createdColumns.push(toColumnConfigDto(row));
              }
            } else if (tmpl.stageNames.length > 0) {
              const boardCols = await tx
                .select()
                .from(schema.boardColumns)
                .where(eq(schema.boardColumns.projectId, auth.projectId));
              const boardByName = new Map(boardCols.map((bc) => [bc.name, bc.id]));
              const usedBoardIds = new Set<string>();
              const colKeys = generateNKeysBetween(null, null, tmpl.stageNames.length);

              const colRows = await tx
                .insert(schema.columnConfigs)
                .values(
                  tmpl.stageNames.map((stageName, i) => {
                    const matchedId = boardByName.get(stageName) ?? null;
                    const boardColumnId =
                      matchedId && !usedBoardIds.has(matchedId) ? matchedId : null;
                    if (boardColumnId) usedBoardIds.add(boardColumnId);
                    return {
                      projectId: auth.projectId,
                      worksheetId: ws.id,
                      name: stageName,
                      type: 'stage' as const,
                      sortOrder: colKeys[i] ?? `a${i}`,
                      width: 160,
                      hidden: false,
                      boardColumnId,
                    };
                  }),
                )
                .returning();

              for (const row of colRows) {
                createdColumns.push(toColumnConfigDto(row));
              }
            }

            await recordChangeLog(tx, {
              projectId: auth.projectId,
              worksheetId: ws.id,
              taskId: null,
              actorUserId: auth.userId,
              action: 'worksheet.created',
              summary:
                kind === 'free' ? `新建了自由表格「${ws.name}」` : `新建了工作表「${ws.name}」`,
              changes: { name: ws.name, color: ws.color, kind, placement, template: tmpl.id },
            });

            emit({
              scope: { type: 'project', id: auth.projectId },
              type: 'worksheet.changed',
              payload: { worksheetId: ws.id, action: 'created' },
            });

            return { worksheet: toWorksheetDto(ws), columns: createdColumns };
          },
        );
        return reply.code(201).send(result);
      } catch (err) {
        if (uniqueViolation(err) !== null) {
          throw new AppError('CONFLICT', '工作表名称已存在');
        }
        throw err;
      }
    },
  );

  // PUT /api/worksheets/reorder
  app.put(
    '/api/worksheets/reorder',
    { config: { access: { permission: 'worksheets.manage' } } },
    async (request) => {
      const auth = request.auth!;
      const body = parseBody(reorderIdsBodySchema, request.body);
      const originConnId = readOriginConnId(request);

      const { result } = await withTx(
        db,
        bus,
        { projectId: auth.projectId, userId: auth.userId, originConnId },
        async ({ tx, emit }) => {
          const existing = await tx
            .select({
              id: schema.worksheets.id,
              placement: schema.worksheets.placement,
              sortOrder: schema.worksheets.sortOrder,
            })
            .from(schema.worksheets)
            .where(
              and(
                eq(schema.worksheets.projectId, auth.projectId),
                isNull(schema.worksheets.deletedAt),
              ),
            )
            .orderBy(ascC(schema.worksheets.sortOrder), asc(schema.worksheets.id));

          const uniqueIds = new Set(body.orderedIds);
          if (uniqueIds.size !== body.orderedIds.length) {
            throw new AppError('VALIDATION_FAILED', '排序列表包含重复工作表');
          }
          const existingMap = new Map(existing.map((w) => [w.id, w]));
          for (const id of body.orderedIds) {
            if (!existingMap.has(id)) throw notFound();
          }

          let finalOrderIds: string[];
          if (uniqueIds.size === existing.length) {
            finalOrderIds = body.orderedIds;
          } else {
            // 支持按 placement（topbar / docs）局部重排
            const topbarRows = existing.filter((w) => w.placement === 'topbar');
            const docsRows = existing.filter((w) => w.placement === 'docs');
            const topbarIds = new Set(topbarRows.map((w) => w.id));
            const docsIds = new Set(docsRows.map((w) => w.id));

            if (
              uniqueIds.size === topbarIds.size &&
              body.orderedIds.every((id) => topbarIds.has(id))
            ) {
              finalOrderIds = [...body.orderedIds, ...docsRows.map((w) => w.id)];
            } else if (
              uniqueIds.size === docsIds.size &&
              body.orderedIds.every((id) => docsIds.has(id))
            ) {
              finalOrderIds = [...topbarRows.map((w) => w.id), ...body.orderedIds];
            } else {
              throw new AppError('VALIDATION_FAILED', '排序列表与当前工作表不匹配');
            }
          }

          const keys = generateNKeysBetween(null, null, finalOrderIds.length);
          const now = new Date();
          for (let i = 0; i < finalOrderIds.length; i++) {
            await tx
              .update(schema.worksheets)
              .set({ sortOrder: keys[i]!, updatedAt: now })
              .where(
                and(
                  eq(schema.worksheets.projectId, auth.projectId),
                  eq(schema.worksheets.id, finalOrderIds[i]!),
                  isNull(schema.worksheets.deletedAt),
                ),
              );
          }

          emit({
            scope: { type: 'project', id: auth.projectId },
            type: 'worksheet.changed',
            payload: { action: 'reordered' },
          });

          return listWorksheetSummaries(tx, auth.projectId);
        },
      );

      return result;
    },
  );

  // GET /api/worksheets/:id
  app.get<{ Params: { id: string } }>(
    '/api/worksheets/:id',
    { config: { access: 'authenticated' } },
    async (request) => {
      const auth = request.auth!;
      const worksheetId = parseUuidParam(request.params.id);

      const ws = await findActiveWorksheet(db, auth.projectId, worksheetId);
      if (!ws) throw notFound();

      const [colRows, taskRows, cellRows, workRows, boardColRows] = await Promise.all([
        db
          .select()
          .from(schema.columnConfigs)
          .where(
            and(
              eq(schema.columnConfigs.projectId, auth.projectId),
              eq(schema.columnConfigs.worksheetId, worksheetId),
              isNull(schema.columnConfigs.deletedAt),
            ),
          )
          .orderBy(ascC(schema.columnConfigs.sortOrder), asc(schema.columnConfigs.id)),
        db
          .select()
          .from(schema.tasks)
          .where(
            and(
              eq(schema.tasks.projectId, auth.projectId),
              eq(schema.tasks.worksheetId, worksheetId),
              isNull(schema.tasks.deletedAt),
            ),
          )
          .orderBy(ascC(schema.tasks.sortOrder), asc(schema.tasks.id)),
        db
          .select()
          .from(schema.stageCells)
          .where(
            and(
              eq(schema.stageCells.projectId, auth.projectId),
              eq(schema.stageCells.worksheetId, worksheetId),
            ),
          ),
        db
          .select()
          .from(schema.works)
          .where(
            and(
              eq(schema.works.projectId, auth.projectId),
              eq(schema.works.worksheetId, worksheetId),
            ),
          )
          .orderBy(asc(schema.works.createdAt), asc(schema.works.id)),
        db
          .select()
          .from(schema.boardColumns)
          .where(eq(schema.boardColumns.projectId, auth.projectId))
          .orderBy(ascC(schema.boardColumns.sortOrder), asc(schema.boardColumns.id)),
      ]);

      const activeColIds = new Set(colRows.map((c) => c.id));
      const activeStageColIds = new Set(colRows.filter((c) => c.type === 'stage').map((c) => c.id));
      const activeTaskIds = new Set(taskRows.map((t) => t.id));
      const cellsByTask = new Map<string, Record<string, StageCell>>();
      for (const cell of cellRows) {
        if (!activeColIds.has(cell.columnId)) continue;
        let map = cellsByTask.get(cell.taskId);
        if (!map) {
          map = {};
          cellsByTask.set(cell.taskId, map);
        }
        map[cell.columnId] = toStageCellDto(cell);
      }

      const { summary: artifactSummary, workIdsWithArtifacts } =
        await buildWorksheetArtifactSummary(
          db,
          auth.projectId,
          worksheetId,
          activeTaskIds,
          activeStageColIds,
        );

      // 返回至少有 1 条未删任务，或至少有 1 个未删共用资源的作品
      const activeWorkIds = new Set(
        taskRows.map((t) => t.workId).filter((id): id is string => id !== null),
      );
      const visibleWorks = workRows
        .filter((w) => activeWorkIds.has(w.id) || workIdsWithArtifacts.has(w.id))
        .map(toWorkDto);

      const res: WorksheetFullResponse = {
        worksheet: toWorksheetDto(ws),
        columns: colRows.map(toColumnConfigDto),
        works: visibleWorks,
        tasks: taskRows.map((t) => toTaskDetailDto(t, cellsByTask.get(t.id) ?? {})),
        boardColumns: boardColRows.map(toBoardColumnDto),
        artifactSummary,
      };
      return res;
    },
  );

  // PATCH /api/worksheets/:id
  app.patch<{ Params: { id: string } }>(
    '/api/worksheets/:id',
    { config: { access: { permission: 'worksheets.manage' } } },
    async (request) => {
      const auth = request.auth!;
      const worksheetId = parseUuidParam(request.params.id);
      const body = parseBody(updateWorksheetBodySchema, request.body);
      const originConnId = readOriginConnId(request);

      try {
        const { result } = await withTx(
          db,
          bus,
          { projectId: auth.projectId, userId: auth.userId, originConnId },
          async ({ tx, emit }) => {
            const existing = await findActiveWorksheet(tx, auth.projectId, worksheetId);
            if (!existing) throw notFound();

            const nextName = body.name ?? existing.name;
            const nextColor = body.color ?? existing.color;
            const nextSystemColumns = body.systemColumns
              ? mergeSystemColumns(existing.systemColumns ?? {}, body.systemColumns)
              : (existing.systemColumns ?? {});

            const diffs: Array<{ field: string; label: string; from: unknown; to: unknown }> = [];
            if (nextName !== existing.name) {
              diffs.push({ field: 'name', label: '工作表名称', from: existing.name, to: nextName });
            }
            if (nextColor !== existing.color) {
              diffs.push({
                field: 'color',
                label: '标签颜色',
                from: existing.color,
                to: nextColor,
              });
            }
            if (
              JSON.stringify(nextSystemColumns) !== JSON.stringify(existing.systemColumns ?? {})
            ) {
              diffs.push({
                field: 'systemColumns',
                label: '固定列配置',
                from: existing.systemColumns ?? {},
                to: nextSystemColumns,
              });
            }

            if (diffs.length === 0) {
              return toWorksheetDto(existing);
            }

            const [updated] = await tx
              .update(schema.worksheets)
              .set({
                name: nextName,
                color: nextColor,
                systemColumns: nextSystemColumns,
                updatedAt: new Date(),
              })
              .where(
                and(
                  eq(schema.worksheets.projectId, auth.projectId),
                  eq(schema.worksheets.id, worksheetId),
                  isNull(schema.worksheets.deletedAt),
                ),
              )
              .returning();
            if (!updated) throw notFound();

            const dto = toWorksheetDto(updated);

            await recordChangeLog(tx, {
              projectId: auth.projectId,
              worksheetId: updated.id,
              taskId: null,
              actorUserId: auth.userId,
              action: 'worksheet.updated',
              summary: `修改了工作表「${updated.name}」的${diffs.map((d) => d.label).join('、')}`,
              changes: { name: updated.name, diffs },
            });

            emit({
              scope: { type: 'worksheet', id: updated.id },
              type: 'worksheet.updated',
              payload: { worksheet: dto },
            });
            emit({
              scope: { type: 'project', id: auth.projectId },
              type: 'worksheet.changed',
              payload: { worksheetId: updated.id, action: 'updated' },
            });

            return dto;
          },
        );
        return result;
      } catch (err) {
        if (uniqueViolation(err) !== null) {
          throw new AppError('CONFLICT', '工作表名称已存在');
        }
        throw err;
      }
    },
  );

  // DELETE /api/worksheets/:id
  app.delete<{ Params: { id: string } }>(
    '/api/worksheets/:id',
    { config: { access: { permission: 'worksheets.manage' } } },
    async (request, reply) => {
      const auth = request.auth!;
      const worksheetId = parseUuidParam(request.params.id);
      const originConnId = readOriginConnId(request);

      await withTx(
        db,
        bus,
        { projectId: auth.projectId, userId: auth.userId, originConnId },
        async ({ tx, emit }) => {
          const existing = await findActiveWorksheet(tx, auth.projectId, worksheetId);
          if (!existing) throw notFound();

          const now = new Date();
          await tx
            .update(schema.worksheets)
            .set({ deletedAt: now, updatedAt: now })
            .where(
              and(
                eq(schema.worksheets.projectId, auth.projectId),
                eq(schema.worksheets.id, worksheetId),
              ),
            );

          await recordChangeLog(tx, {
            projectId: auth.projectId,
            worksheetId: existing.id,
            taskId: null,
            actorUserId: auth.userId,
            action: 'worksheet.deleted',
            summary: `删除了工作表「${existing.name}」`,
            changes: { name: existing.name },
          });

          emit({
            scope: { type: 'worksheet', id: existing.id },
            type: 'worksheet.deleted',
            payload: { worksheetId: existing.id },
          });
          emit({
            scope: { type: 'project', id: auth.projectId },
            type: 'worksheet.changed',
            payload: { worksheetId: existing.id, action: 'deleted' },
          });
          emit({
            scope: { type: 'project', id: auth.projectId },
            type: 'board.task_changed',
            payload: { worksheetId: existing.id, action: 'worksheet.deleted' },
          });
        },
      );

      return reply.code(204).send();
    },
  );

  // POST /api/worksheets/:worksheetId/works
  app.post<{ Params: { worksheetId: string } }>(
    '/api/worksheets/:worksheetId/works',
    { config: { access: 'authenticated' } },
    async (request, reply) => {
      const auth = request.auth!;
      const worksheetId = parseUuidParam(request.params.worksheetId);
      const body = parseBody(createWorkBodySchema, request.body);

      const ws = await findActiveWorksheet(db, auth.projectId, worksheetId);
      if (!ws) throw notFound();

      // 幂等查找或创建
      const [existing] = await db
        .select()
        .from(schema.works)
        .where(
          and(
            eq(schema.works.projectId, auth.projectId),
            eq(schema.works.worksheetId, worksheetId),
            eq(schema.works.name, body.name),
          ),
        )
        .limit(1);
      if (existing) {
        return reply.code(201).send(toWorkDto(existing));
      }

      try {
        const [created] = await db
          .insert(schema.works)
          .values({
            projectId: auth.projectId,
            worksheetId,
            name: body.name,
          })
          .returning();
        if (!created) throw new AppError('INTERNAL');
        return reply.code(201).send(toWorkDto(created));
      } catch (err) {
        if (uniqueViolation(err) !== null) {
          const [again] = await db
            .select()
            .from(schema.works)
            .where(
              and(
                eq(schema.works.projectId, auth.projectId),
                eq(schema.works.worksheetId, worksheetId),
                eq(schema.works.name, body.name),
              ),
            )
            .limit(1);
          if (again) return reply.code(201).send(toWorkDto(again));
        }
        throw err;
      }
    },
  );

  // PATCH /api/worksheets/:worksheetId/works/:workId
  app.patch<{ Params: { worksheetId: string; workId: string } }>(
    '/api/worksheets/:worksheetId/works/:workId',
    { config: { access: 'authenticated' } },
    async (request) => {
      const auth = request.auth!;
      const worksheetId = parseUuidParam(request.params.worksheetId);
      const workId = parseUuidParam(request.params.workId);
      const body = parseBody(updateWorkBodySchema, request.body);
      const originConnId = readOriginConnId(request);

      try {
        const { result } = await withTx(
          db,
          bus,
          { projectId: auth.projectId, userId: auth.userId, originConnId },
          async ({ tx, emit }) => {
            const ws = await findActiveWorksheet(tx, auth.projectId, worksheetId);
            if (!ws) throw notFound();

            const [existing] = await tx
              .select()
              .from(schema.works)
              .where(
                and(
                  eq(schema.works.projectId, auth.projectId),
                  eq(schema.works.worksheetId, worksheetId),
                  eq(schema.works.id, workId),
                ),
              )
              .limit(1);
            if (!existing) throw notFound();

            const nextName = body.name ?? existing.name;
            const nextPublishStatus =
              ws.kind === 'free'
                ? existing.publishStatus
                : (body.publishStatus ?? existing.publishStatus);
            const nextPublishedAt =
              ws.kind === 'free'
                ? existing.publishedAt
                : body.publishedAt !== undefined
                  ? body.publishedAt
                  : existing.publishedAt;
            const nextPublishUrl =
              ws.kind === 'free'
                ? existing.publishUrl
                : body.publishUrl !== undefined
                  ? body.publishUrl
                  : existing.publishUrl;

            const changed =
              existing.name !== nextName ||
              existing.publishStatus !== nextPublishStatus ||
              existing.publishedAt !== nextPublishedAt ||
              existing.publishUrl !== nextPublishUrl;

            const [updated] = changed
              ? await tx
                  .update(schema.works)
                  .set({
                    name: nextName,
                    publishStatus: nextPublishStatus,
                    publishedAt: nextPublishedAt,
                    publishUrl: nextPublishUrl,
                    updatedAt: new Date(),
                  })
                  .where(
                    and(
                      eq(schema.works.projectId, auth.projectId),
                      eq(schema.works.worksheetId, worksheetId),
                      eq(schema.works.id, workId),
                    ),
                  )
                  .returning()
              : [existing];
            if (!updated) throw notFound();

            const dto = toWorkDto(updated);

            if (changed) {
              const summaryParts: string[] = [];
              if (existing.name !== updated.name) {
                summaryParts.push(`重命名为「${updated.name}」`);
              }
              if (existing.publishStatus !== updated.publishStatus) {
                summaryParts.push(
                  `发布状态改为「${PUBLISH_STATUS_LABELS[updated.publishStatus]}」`,
                );
              } else if (
                existing.publishedAt !== updated.publishedAt ||
                existing.publishUrl !== updated.publishUrl
              ) {
                summaryParts.push('更新了发布信息');
              }

              await recordChangeLog(tx, {
                projectId: auth.projectId,
                worksheetId,
                taskId: null,
                actorUserId: auth.userId,
                action: 'work.updated',
                summary: `更新了作品「${existing.name}」：${summaryParts.join('，')}`,
                changes: {
                  workId: updated.id,
                  workName: updated.name,
                  fromName: existing.name,
                  publishStatus: updated.publishStatus,
                  publishedAt: updated.publishedAt,
                },
              });

              emit({
                scope: { type: 'worksheet', id: worksheetId },
                type: 'work.updated',
                payload: { work: dto },
              });
              emit({
                scope: { type: 'project', id: auth.projectId },
                type: 'board.task_changed',
                payload: { worksheetId, action: 'work.updated' },
              });
            }

            return dto;
          },
        );
        return result;
      } catch (err) {
        if (uniqueViolation(err) !== null) {
          throw new AppError('CONFLICT', '该作品名已存在');
        }
        throw err;
      }
    },
  );

  // PUT /api/worksheets/:worksheetId/works/:workId/na-stages
  app.put<{ Params: { worksheetId: string; workId: string } }>(
    '/api/worksheets/:worksheetId/works/:workId/na-stages',
    { config: { access: 'authenticated' } },
    async (request): Promise<UpdateWorkNaStagesResponse> => {
      const auth = request.auth!;
      const worksheetId = parseUuidParam(request.params.worksheetId);
      const workId = parseUuidParam(request.params.workId);
      const body = parseBody(updateWorkNaStagesBodySchema, request.body);
      const originConnId = readOriginConnId(request);

      const { result } = await withTx(
        db,
        bus,
        { projectId: auth.projectId, userId: auth.userId, originConnId },
        async ({ tx, emit }): Promise<UpdateWorkNaStagesResponse> => {
          const ws = await findActiveWorksheet(tx, auth.projectId, worksheetId);
          if (!ws) throw notFound();
          if (ws.kind !== 'task') {
            throw new AppError('VALIDATION_FAILED', '自由表格不支持设置作品级不适用工序');
          }

          const [existing] = await tx
            .select()
            .from(schema.works)
            .where(
              and(
                eq(schema.works.projectId, auth.projectId),
                eq(schema.works.worksheetId, worksheetId),
                eq(schema.works.id, workId),
              ),
            )
            .for('update')
            .limit(1);
          if (!existing) throw notFound();

          const activeStageCols = await tx
            .select({ id: schema.columnConfigs.id, name: schema.columnConfigs.name })
            .from(schema.columnConfigs)
            .where(
              and(
                eq(schema.columnConfigs.projectId, auth.projectId),
                eq(schema.columnConfigs.worksheetId, worksheetId),
                eq(schema.columnConfigs.type, 'stage'),
                isNull(schema.columnConfigs.deletedAt),
              ),
            )
            .orderBy(ascC(schema.columnConfigs.sortOrder), asc(schema.columnConfigs.id));

          const activeStageMap = new Map(activeStageCols.map((c) => [c.id, c.name]));
          for (const colId of body.naStageColumnIds) {
            if (!activeStageMap.has(colId)) {
              throw new AppError('VALIDATION_FAILED', '所选工序列不存在或已删除');
            }
          }

          // 按当前列顺序规整存储，避免顺序抖动导致无意义变更
          const nextNaSet = new Set(body.naStageColumnIds);
          const nextNaStageColumnIds = activeStageCols
            .map((c) => c.id)
            .filter((id) => nextNaSet.has(id));

          const prevNaStageColumnIds = (existing.naStageColumnIds ?? []).filter((id) =>
            activeStageMap.has(id),
          );
          const removedIds = prevNaStageColumnIds.filter((id) => !nextNaSet.has(id));
          const configChanged =
            JSON.stringify(prevNaStageColumnIds) !== JSON.stringify(nextNaStageColumnIds);

          // 锁住该作品下所有未删除任务，防止与单格编辑并发冲突
          const workTasks = await tx
            .select({ id: schema.tasks.id })
            .from(schema.tasks)
            .where(
              and(
                eq(schema.tasks.projectId, auth.projectId),
                eq(schema.tasks.worksheetId, worksheetId),
                eq(schema.tasks.workId, workId),
                isNull(schema.tasks.deletedAt),
              ),
            )
            .for('update');
          const taskIds = workTasks.map((t) => t.id);

          const { updatedCells, filledCount, skippedCount, restoredCount } =
            await applyWorkNaStagesToTasks(tx, {
              projectId: auth.projectId,
              worksheetId,
              taskIds,
              naColumnIds: nextNaStageColumnIds,
              restoreColumnIds: body.restoreRemovedToNotStarted ? removedIds : [],
              overwriteExisting: body.overwriteExisting,
            });

          const [updated] = configChanged
            ? await tx
                .update(schema.works)
                .set({
                  naStageColumnIds: nextNaStageColumnIds,
                  updatedAt: new Date(),
                })
                .where(
                  and(
                    eq(schema.works.projectId, auth.projectId),
                    eq(schema.works.worksheetId, worksheetId),
                    eq(schema.works.id, workId),
                  ),
                )
                .returning()
            : [existing];
          if (!updated) throw notFound();

          const dto = toWorkDto(updated);

          if (configChanged || updatedCells.length > 0) {
            const naNames = nextNaStageColumnIds
              .map((id) => activeStageMap.get(id))
              .filter((n): n is string => Boolean(n));
            const detailParts: string[] = [];
            if (filledCount > 0) detailParts.push(`填充 ${filledCount} 格`);
            if (skippedCount > 0) detailParts.push(`跳过 ${skippedCount} 格已有内容`);
            if (restoredCount > 0) detailParts.push(`恢复 ${restoredCount} 格为未开始`);
            const detailSuffix = detailParts.length > 0 ? `（${detailParts.join('，')}）` : '';

            await recordChangeLog(tx, {
              projectId: auth.projectId,
              worksheetId,
              taskId: null,
              actorUserId: auth.userId,
              action: 'work.updated',
              summary:
                naNames.length > 0
                  ? `更新了作品「${updated.name}」的不适用工序：${naNames.join('、')}${detailSuffix}`
                  : `清空了作品「${updated.name}」的不适用工序${detailSuffix}`,
              changes: {
                workId: updated.id,
                workName: updated.name,
                naStageColumnIds: nextNaStageColumnIds,
                naStageNames: naNames,
                overwriteExisting: body.overwriteExisting,
                restoreRemovedToNotStarted: body.restoreRemovedToNotStarted,
                filledCount,
                skippedCount,
                restoredCount,
              },
            });

            emit({
              scope: { type: 'worksheet', id: worksheetId },
              type: 'work.updated',
              payload: { work: dto, updatedCells },
            });
            emit({
              scope: { type: 'project', id: auth.projectId },
              type: 'board.task_changed',
              payload: { worksheetId, action: 'work.na_stages_updated' },
            });
          }

          return {
            work: dto,
            updatedCells,
            filledCount,
            skippedCount,
            restoredCount,
          };
        },
      );

      return result;
    },
  );

  // POST /api/worksheets/:worksheetId/works/:workId/ungroup
  app.post<{ Params: { worksheetId: string; workId: string } }>(
    '/api/worksheets/:worksheetId/works/:workId/ungroup',
    { config: { access: 'authenticated' } },
    async (request) => {
      const auth = request.auth!;
      const worksheetId = parseUuidParam(request.params.worksheetId);
      const workId = parseUuidParam(request.params.workId);
      const body = parseBody(ungroupWorkBodySchema, request.body);
      const originConnId = readOriginConnId(request);

      const { result } = await withTx(
        db,
        bus,
        { projectId: auth.projectId, userId: auth.userId, originConnId },
        async ({ tx, emit }) => {
          const ws = await findActiveWorksheet(tx, auth.projectId, worksheetId);
          if (!ws) throw notFound();

          const [work] = await tx
            .select()
            .from(schema.works)
            .where(
              and(
                eq(schema.works.projectId, auth.projectId),
                eq(schema.works.worksheetId, worksheetId),
                eq(schema.works.id, workId),
              ),
            )
            .limit(1);
          if (!work) throw notFound();

          const now = new Date();
          const ungroupedTasks = await tx
            .update(schema.tasks)
            .set({
              workId: null,
              publishStatus: work.publishStatus,
              publishedAt: sql`coalesce(${schema.tasks.publishedAt}, ${work.publishedAt})`,
              publishUrl: sql`coalesce(${schema.tasks.publishUrl}, ${work.publishUrl})`,
              revision: sql`${schema.tasks.revision} + 1`,
              updatedAt: now,
            })
            .where(
              and(
                eq(schema.tasks.projectId, auth.projectId),
                eq(schema.tasks.worksheetId, worksheetId),
                eq(schema.tasks.workId, work.id),
                isNull(schema.tasks.deletedAt),
              ),
            )
            .returning({ id: schema.tasks.id });

          let deletedArtifactCount = 0;
          if (body.deleteSharedArtifacts) {
            const deletedArtifacts = await tx
              .update(schema.artifacts)
              .set({ deletedAt: now, updatedAt: now })
              .where(
                and(
                  eq(schema.artifacts.projectId, auth.projectId),
                  eq(schema.artifacts.worksheetId, worksheetId),
                  eq(schema.artifacts.workId, work.id),
                  isNull(schema.artifacts.deletedAt),
                ),
              )
              .returning({
                id: schema.artifacts.id,
                name: schema.artifacts.name,
                latestVersionId: schema.artifacts.latestVersionId,
              });
            deletedArtifactCount = deletedArtifacts.length;

            for (const art of deletedArtifacts) {
              let latestVersionNumber: number | null = null;
              if (art.latestVersionId) {
                const [ver] = await tx
                  .select({ versionNumber: schema.artifactVersions.versionNumber })
                  .from(schema.artifactVersions)
                  .where(eq(schema.artifactVersions.id, art.latestVersionId))
                  .limit(1);
                latestVersionNumber = ver?.versionNumber ?? null;
              }
              await recordChangeLog(tx, {
                projectId: auth.projectId,
                worksheetId,
                taskId: null,
                artifactId: art.id,
                actorUserId: auth.userId,
                action: 'artifact.deleted',
                summary: `解散作品「${work.name}」时删除了共用资源「${art.name}」`,
                changes: {
                  artifactId: art.id,
                  name: art.name,
                  scopeKind: 'work',
                  latestVersionNumber,
                },
              });
            }
          }

          await recordChangeLog(tx, {
            projectId: auth.projectId,
            worksheetId,
            taskId: null,
            actorUserId: auth.userId,
            action: 'work.ungrouped',
            summary:
              deletedArtifactCount > 0
                ? `解散了作品分组「${work.name}」（移出 ${ungroupedTasks.length} 条任务，删除 ${deletedArtifactCount} 个共用资源）`
                : `解散了作品分组「${work.name}」（移出 ${ungroupedTasks.length} 条任务）`,
            changes: {
              workId: work.id,
              workName: work.name,
              ungroupedTaskCount: ungroupedTasks.length,
              deletedArtifactCount,
            },
          });

          emit({
            scope: { type: 'worksheet', id: worksheetId },
            type: 'work.ungrouped',
            payload: { workId: work.id, deleteSharedArtifacts: body.deleteSharedArtifacts },
          });
          emit({
            scope: { type: 'project', id: auth.projectId },
            type: 'board.task_changed',
            payload: { worksheetId, action: 'work.ungrouped' },
          });

          const res: UngroupWorkResponse = {
            ungroupedTaskCount: ungroupedTasks.length,
            deletedArtifactCount,
          };
          return res;
        },
      );

      return result;
    },
  );
}
