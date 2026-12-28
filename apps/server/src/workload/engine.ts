import path from 'node:path';
import type {
  PersonWorkloadSummaryDto,
  RecomputeWorkloadResponse,
  TaskWorkloadItemDto,
  UpdateTaskWorkloadBody,
  WorkloadAliasDto,
  WorkloadCategory,
  WorkloadCategoryOverviewDto,
  WorkloadRuleConfig,
  WorkloadRulePreviewItemDto,
  WorkloadRulePreviewResponse,
  WorkloadRuleSetDto,
  WorkloadRuleSetsResponse,
  WorkloadSnapshotStatus,
  WorkloadStageOverrides,
  WorkloadStandardStage,
  WorkloadSummaryResponse,
  WorkloadTextSource,
  WorkloadWorksheetBindingDto,
} from '@nw/shared';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { Config } from '../config.js';
import { type Db, schema } from '../db/index.js';
import { AppError, uniqueViolation } from '../errors.js';
import { ascC } from '../modules/helpers.js';
import type { EventBus, StoredRealtimeEvent } from '../realtime/bus.js';
import type { StorageDriver } from '../storage/driver.js';
import { type AiJudgeAttachmentCandidate, runWorkloadAiJudge } from './ai-judge.js';
import {
  extractBiliDynamicId,
  extractBvid,
  fetchBiliDynamicPicCount,
  fetchBiliVideoDurationSec,
} from './bili.js';
import {
  classifyWorksheet,
  findZipCentralDirectoryInfo,
  isArchiveFreeWorksheet,
  isArchiveLegendRow,
  isImageFilename,
  mapStageColumnToStandard,
  parseAssText,
  parseDocxBuffer,
  parseDurationSec,
  parseLrcText,
  parseMarkdownText,
  parsePlainText,
  parseSrtText,
  parseTitlePageRange,
  parseTitleTimeRangeSec,
  parseZipCentralDirectoryImageCount,
  parseZipImageCountFromBuffer,
  type StandardWorkloadStage,
  splitFreeTextNames,
} from './parsers.js';

const TRACKED_CATEGORIES: Array<Exclude<WorkloadCategory, 'excluded'>> = [
  'av',
  'comic',
  'magazine',
  'song',
  'weekly',
];

const MAX_PARSE_BYTES = 20 * 1024 * 1024;
const MAX_ZIP_RANGE_BYTES = 1024 * 1024 * 1024; // 1GB 内图包均可通过 Range 仅读目录统计张数
const ZIP_EOCD_TAIL_BYTES = 65_557;

export interface BuiltinRuleSetSeed {
  name: string;
  description: string;
  config: WorkloadRuleConfig;
}

export const BUILTIN_RULE_SETS: readonly BuiltinRuleSetSeed[] = [
  {
    name: '音视频标准',
    description: '适用于长视频、中短视频、切片、广播与动画等音视频类工作表（按时长统计）',
    config: {
      category: 'av',
      includeMode: 'published_or_done',
      stageMappings: {},
      durationSources: ['title_range', 'duration_col', 'bili_video', 'subtitle'],
      textSources: [],
      pageSources: [],
      multiAttachmentStrategy: 'latest',
      dedupSameSizeAttachments: true,
      ignoreUnmappedStageNotes: true,
    },
  },
  {
    name: '漫画标准',
    description: '适用于漫画类工作表（按张数与篇数统计）',
    config: {
      category: 'comic',
      includeMode: 'published_or_done',
      stageMappings: {},
      durationSources: [],
      textSources: [],
      pageSources: ['page_col', 'images_zip', 'bili_dynamic'],
      multiAttachmentStrategy: 'latest',
      dedupSameSizeAttachments: true,
      ignoreUnmappedStageNotes: true,
    },
  },
  {
    name: '杂志/访谈标准',
    description: '适用于杂志、访谈、公式书与专栏类工作表（优先校对终稿统计日中字数与嵌字张数）',
    config: {
      category: 'magazine',
      includeMode: 'published_or_done',
      stageMappings: {},
      durationSources: [],
      textSources: ['docx', 'txt', 'md'],
      pageSources: ['page_col', 'images_zip', 'title_page_range'],
      multiAttachmentStrategy: 'prefer_proofread',
      dedupSameSizeAttachments: true,
      ignoreUnmappedStageNotes: true,
    },
  },
  {
    name: '歌曲标准（TXT优先）',
    description: '适用于歌曲翻译与 MV 熟肉（存在 TXT 时优先取 TXT 字数，不与 ASS 混算）',
    config: {
      category: 'song',
      includeMode: 'published_or_done',
      stageMappings: {},
      durationSources: ['title_range', 'duration_col', 'bili_video', 'subtitle'],
      textSources: ['txt', 'subtitle'],
      pageSources: [],
      multiAttachmentStrategy: 'prefer_proofread',
      dedupSameSizeAttachments: true,
      ignoreUnmappedStageNotes: true,
    },
  },
  {
    name: '周报标准',
    description: '适用于周报类工作表（同人多列去重按篇数统计）',
    config: {
      category: 'weekly',
      includeMode: 'published_or_done',
      stageMappings: {},
      durationSources: [],
      textSources: [],
      pageSources: [],
      multiAttachmentStrategy: 'latest',
      dedupSameSizeAttachments: true,
      ignoreUnmappedStageNotes: true,
    },
  },
  {
    name: '不计入统计',
    description: '适用于直播转播及辅助类自由表格，不纳入工作量统计',
    config: {
      category: 'excluded',
      includeMode: 'published_only',
      stageMappings: {},
      durationSources: [],
      textSources: [],
      pageSources: [],
      multiAttachmentStrategy: 'latest',
      dedupSameSizeAttachments: true,
      ignoreUnmappedStageNotes: true,
    },
  },
];

const BUILTIN_NAME_BY_CATEGORY: Record<WorkloadCategory, string> = {
  av: '音视频标准',
  comic: '漫画标准',
  magazine: '杂志/访谈标准',
  song: '歌曲标准（TXT优先）',
  weekly: '周报标准',
  excluded: '不计入统计',
};

function normalizeRuleConfig(raw: WorkloadRuleConfig): WorkloadRuleConfig {
  return {
    category: raw.category,
    includeMode: raw.includeMode ?? 'published_or_done',
    stageMappings: raw.stageMappings ?? {},
    durationSources: Array.isArray(raw.durationSources) ? raw.durationSources : [],
    textSources: Array.isArray(raw.textSources) ? raw.textSources : [],
    pageSources: Array.isArray(raw.pageSources) ? raw.pageSources : [],
    multiAttachmentStrategy: raw.multiAttachmentStrategy ?? 'prefer_proofread',
    dedupSameSizeAttachments: raw.dedupSameSizeAttachments ?? true,
    ignoreUnmappedStageNotes: raw.ignoreUnmappedStageNotes ?? true,
  };
}

export function resolveStageForRule(
  config: WorkloadRuleConfig,
  columnName: string,
): StandardWorkloadStage | null {
  const c = columnName.trim();
  if (!c) return null;
  const mappings = config.stageMappings;
  if (mappings && Object.keys(mappings).length > 0) {
    return (mappings[c] as StandardWorkloadStage | undefined) ?? null;
  }
  return mapStageColumnToStandard(config.category, c);
}

interface ParsedAttachment {
  filename: string;
  ext: string;
  sizeBytes: number | null;
  stageColumnId: string | null;
  stageColumnName: string | null;
  createdAt: Date;
  cnChars: number;
  jpChars: number;
  durationSec: number;
  imageCount: number;
  fromWork: boolean;
}

function getAttachmentTextSource(ext: string): WorkloadTextSource | null {
  if (ext === '.txt' || ext === '.lrc') return 'txt';
  if (ext === '.docx') return 'docx';
  if (ext === '.md') return 'md';
  if (ext === '.ass' || ext === '.srt') return 'subtitle';
  return null;
}

function dedupAttachmentsBySameSize(list: ParsedAttachment[]): ParsedAttachment[] {
  const sorted = [...list].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const seen = new Set<string>();
  const out: ParsedAttachment[] = [];
  for (const item of sorted) {
    if (item.sizeBytes !== null) {
      const key = `${item.filename.toLowerCase()}::${item.sizeBytes}`;
      if (seen.has(key)) continue;
      seen.add(key);
    }
    out.push(item);
  }
  return out;
}

function scoreProofreadCandidate(a: ParsedAttachment, config: WorkloadRuleConfig): number {
  let score = 0;
  if (a.stageColumnName) {
    const mapped = resolveStageForRule(config, a.stageColumnName);
    if (mapped === 'proof' || /校对/.test(a.stageColumnName)) {
      score += 1000;
    }
  }
  if (/校对|终稿|定稿|【校】|\bfinal\b/i.test(a.filename)) {
    score += 100;
  }
  if (/生肉|\braw\b|初版|草稿/i.test(a.filename)) {
    score -= 50;
  }
  return score;
}

function pickPreferredAttachment(
  list: ParsedAttachment[],
  config: WorkloadRuleConfig,
): ParsedAttachment | undefined {
  if (list.length === 0) return undefined;
  const sorted = [...list].sort((a, b) => {
    const diff = scoreProofreadCandidate(b, config) - scoreProofreadCandidate(a, config);
    if (diff !== 0) return diff;
    return b.createdAt.getTime() - a.createdAt.getTime();
  });
  return sorted[0];
}

function pickLatestAttachment(list: ParsedAttachment[]): ParsedAttachment | undefined {
  if (list.length === 0) return undefined;
  return [...list].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
}

export interface AssigneeIdentity {
  personKey: string;
  userId: string | null;
  displayName: string;
}

interface AliasTarget {
  targetUserId: string | null;
  targetDisplayName: string;
}

/**
 * 安全解析 stage_cells.assignees 中的单条负责人记录：
 * - 兼容合法 { type: 'user', userId } 与包含非空字符串 name 的记录（含历史 { kind: 'text', name }）
 * - 对 null、非对象、缺 userId、或非 type==='user' 且缺有效字符串 name 的脏数据（如 { kind: 'user' }）返回 null，绝不抛 500
 */
export function resolveAssigneeIdentity(
  raw: unknown,
  userById: ReadonlyMap<string, string>,
  userIdByName: ReadonlyMap<string, string>,
): AssigneeIdentity | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as { type?: unknown; userId?: unknown; name?: unknown };
  if (rec.type === 'user') {
    if (typeof rec.userId !== 'string') return null;
    const userId = rec.userId.trim();
    if (!userId) return null;
    const displayName = userById.get(userId) ?? userId;
    return { personKey: `u:${userId}`, userId, displayName };
  }
  if (typeof rec.name === 'string') {
    const name = rec.name.trim();
    if (!name) return null;
    const matchedUid = userIdByName.get(name) ?? null;
    return {
      personKey: matchedUid ? `u:${matchedUid}` : `t:${name}`,
      userId: matchedUid,
      displayName: name,
    };
  }
  return null;
}

function applyAliasNormalization(
  identity: AssigneeIdentity,
  aliasByName: ReadonlyMap<string, AliasTarget>,
  userById: ReadonlyMap<string, string>,
  userIdByName: ReadonlyMap<string, string>,
): AssigneeIdentity {
  const alias = aliasByName.get(identity.displayName.trim());
  if (!alias) return identity;
  if (alias.targetUserId) {
    const targetName = userById.get(alias.targetUserId) ?? alias.targetDisplayName;
    return {
      personKey: `u:${alias.targetUserId}`,
      userId: alias.targetUserId,
      displayName: targetName,
    };
  }
  const matchedUid = userIdByName.get(alias.targetDisplayName) ?? null;
  if (matchedUid) {
    return {
      personKey: `u:${matchedUid}`,
      userId: matchedUid,
      displayName: userById.get(matchedUid) ?? alias.targetDisplayName,
    };
  }
  return {
    personKey: `t:${alias.targetDisplayName}`,
    userId: null,
    displayName: alias.targetDisplayName,
  };
}

interface TaskEvaluationResult {
  included: boolean;
  category: WorkloadCategory;
  status: WorkloadSnapshotStatus;
  durationSec: number;
  cnChars: number;
  jpChars: number;
  pageCount: number;
  selectedFiles: string[];
  evidence: string[];
  aiReasons: string[];
  missingReasons: string[];
}

export class WorkloadEngine {
  readonly #db: Db;
  readonly #storage: StorageDriver;
  readonly #config: Config;
  readonly #logger: FastifyBaseLogger;
  readonly #inFlight = new Set<Promise<void>>();
  readonly #pendingByTask = new Map<string, Promise<void>>();
  #unsubscribe: (() => void) | null = null;

  constructor(deps: {
    db: Db;
    storage: StorageDriver;
    config: Config;
    logger: FastifyBaseLogger;
  }) {
    this.#db = deps.db;
    this.#storage = deps.storage;
    this.#config = deps.config;
    this.#logger = deps.logger;
  }

  subscribeToBus(bus: EventBus): void {
    if (this.#unsubscribe) return;
    this.#unsubscribe = bus.subscribe((events) => {
      this.#handleEvents(events);
    });
  }

  close(): void {
    if (this.#unsubscribe) {
      this.#unsubscribe();
      this.#unsubscribe = null;
    }
  }

  /** 供测试或优雅关停等待所有后台统计任务完成 */
  async flush(): Promise<void> {
    while (this.#inFlight.size > 0) {
      await Promise.allSettled([...this.#inFlight]);
    }
  }

  #enqueueTask(projectId: string, taskId: string): void {
    const key = `${projectId}:${taskId}`;
    const prev = this.#pendingByTask.get(key) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(async () => {
        await this.computeTaskSnapshot(projectId, taskId);
      })
      .catch((err) => {
        this.#logger.warn({ err, projectId, taskId }, 'workload auto-compute failed');
      })
      .finally(() => {
        if (this.#pendingByTask.get(key) === next) {
          this.#pendingByTask.delete(key);
        }
        this.#inFlight.delete(next);
      });
    this.#pendingByTask.set(key, next);
    this.#inFlight.add(next);
  }

  #enqueueWork(projectId: string, workId: string): void {
    const p = (async () => {
      const workTasks = await this.#db
        .select({ id: schema.tasks.id })
        .from(schema.tasks)
        .where(
          and(
            eq(schema.tasks.projectId, projectId),
            eq(schema.tasks.workId, workId),
            isNull(schema.tasks.deletedAt),
          ),
        );
      for (const t of workTasks) {
        await this.computeTaskSnapshot(projectId, t.id);
      }
    })()
      .catch((err) => {
        this.#logger.warn({ err, projectId, workId }, 'workload work auto-compute failed');
      })
      .finally(() => {
        this.#inFlight.delete(p);
      });
    this.#inFlight.add(p);
  }

  #handleEvents(events: StoredRealtimeEvent[]): void {
    const taskIds = new Map<string, string>(); // taskId -> projectId
    const workIds = new Map<string, string>(); // workId -> projectId

    for (const ev of events) {
      const payload = (ev.payload ?? {}) as Record<string, unknown>;
      if (
        ev.type === 'task.created' ||
        ev.type === 'task.updated' ||
        ev.type === 'task.restored' ||
        ev.type === 'task.deleted'
      ) {
        const taskObj = payload.task as { id?: string } | undefined;
        const tid = (typeof payload.taskId === 'string' ? payload.taskId : taskObj?.id) ?? null;
        if (tid) taskIds.set(tid, ev.projectId);
      } else if (ev.type === 'stage.updated') {
        const tid = typeof payload.taskId === 'string' ? payload.taskId : null;
        if (tid) taskIds.set(tid, ev.projectId);
      } else if (ev.type === 'work.updated') {
        const workObj = payload.work as { id?: string } | undefined;
        const wid = (typeof payload.workId === 'string' ? payload.workId : workObj?.id) ?? null;
        if (wid) workIds.set(wid, ev.projectId);
      } else if (ev.type === 'artifact.changed') {
        const tid = typeof payload.taskId === 'string' ? payload.taskId : null;
        const wid = typeof payload.workId === 'string' ? payload.workId : null;
        if (tid) taskIds.set(tid, ev.projectId);
        else if (wid) workIds.set(wid, ev.projectId);
      }
    }

    for (const [tid, pid] of taskIds) {
      this.#enqueueTask(pid, tid);
    }
    for (const [wid, pid] of workIds) {
      this.#enqueueWork(pid, wid);
    }
  }

  /**
   * 幂等初始化项目的 6 套内置工作量统计规则集，返回该项目下全部规则集。
   */
  async ensureBuiltinRuleSets(
    projectId: string,
  ): Promise<Array<typeof schema.workloadRuleSets.$inferSelect>> {
    await this.#db
      .insert(schema.workloadRuleSets)
      .values(
        BUILTIN_RULE_SETS.map((b) => ({
          projectId,
          name: b.name,
          description: b.description,
          isBuiltin: true,
          config: b.config,
        })),
      )
      .onConflictDoNothing({
        target: [schema.workloadRuleSets.projectId, schema.workloadRuleSets.name],
      });

    return this.#db
      .select()
      .from(schema.workloadRuleSets)
      .where(eq(schema.workloadRuleSets.projectId, projectId))
      .orderBy(asc(schema.workloadRuleSets.createdAt), asc(schema.workloadRuleSets.id));
  }

  async #loadProjectRuleContext(projectId: string): Promise<{
    ruleSets: Array<typeof schema.workloadRuleSets.$inferSelect>;
    ruleSetById: Map<string, typeof schema.workloadRuleSets.$inferSelect>;
    builtinByCategory: Map<WorkloadCategory, typeof schema.workloadRuleSets.$inferSelect>;
    explicitRuleIdByWsId: Map<string, string>;
  }> {
    const [ruleSets, bindingRows] = await Promise.all([
      this.ensureBuiltinRuleSets(projectId),
      this.#db
        .select()
        .from(schema.worksheetWorkloadRules)
        .where(eq(schema.worksheetWorkloadRules.projectId, projectId)),
    ]);

    const ruleSetById = new Map(ruleSets.map((r) => [r.id, r]));
    const builtinByName = new Map(ruleSets.filter((r) => r.isBuiltin).map((r) => [r.name, r]));
    const builtinByCategory = new Map<
      WorkloadCategory,
      typeof schema.workloadRuleSets.$inferSelect
    >();
    for (const [cat, name] of Object.entries(BUILTIN_NAME_BY_CATEGORY) as Array<
      [WorkloadCategory, string]
    >) {
      const rs = builtinByName.get(name) ?? ruleSets.find((r) => r.config.category === cat);
      if (rs) builtinByCategory.set(cat, rs);
    }

    const explicitRuleIdByWsId = new Map(bindingRows.map((b) => [b.worksheetId, b.ruleSetId]));
    return { ruleSets, ruleSetById, builtinByCategory, explicitRuleIdByWsId };
  }

  #resolveWorksheetRuleFromContext(
    ws: { id: string; name: string; kind: 'task' | 'free' },
    ctx: {
      ruleSetById: Map<string, typeof schema.workloadRuleSets.$inferSelect>;
      builtinByCategory: Map<WorkloadCategory, typeof schema.workloadRuleSets.$inferSelect>;
      explicitRuleIdByWsId: Map<string, string>;
    },
  ): {
    ruleSet: typeof schema.workloadRuleSets.$inferSelect;
    config: WorkloadRuleConfig;
    isExplicit: boolean;
  } {
    const explicitId = ctx.explicitRuleIdByWsId.get(ws.id);
    if (explicitId) {
      const found = ctx.ruleSetById.get(explicitId);
      if (found) {
        return { ruleSet: found, config: normalizeRuleConfig(found.config), isExplicit: true };
      }
    }
    const defaultCat = classifyWorksheet(ws.name, ws.kind);
    const fallback = ctx.builtinByCategory.get(defaultCat);
    if (!fallback) {
      throw new AppError('INTERNAL', '内置工作量规则集缺失');
    }
    return { ruleSet: fallback, config: normalizeRuleConfig(fallback.config), isExplicit: false };
  }

  async #parseZipImageCountFromStorage(r2Key: string, sizeBytes: number): Promise<number> {
    if (sizeBytes <= MAX_PARSE_BYTES) {
      const buf = await this.#storage.getObjectBuffer(r2Key, MAX_PARSE_BYTES);
      if (!buf) return 0;
      return parseZipImageCountFromBuffer(buf);
    }
    if (!this.#storage.getObjectRangeBuffer || sizeBytes > MAX_ZIP_RANGE_BYTES) {
      return 0;
    }
    const tailStart = Math.max(0, sizeBytes - ZIP_EOCD_TAIL_BYTES);
    const tailBuf = await this.#storage.getObjectRangeBuffer(r2Key, tailStart, sizeBytes - 1);
    if (!tailBuf) return 0;
    const cdInfo = findZipCentralDirectoryInfo(tailBuf, sizeBytes);
    if (!cdInfo || cdInfo.size <= 0 || cdInfo.size > MAX_PARSE_BYTES) {
      return 0;
    }
    const cdBuf = await this.#storage.getObjectRangeBuffer(
      r2Key,
      cdInfo.offset,
      cdInfo.offset + cdInfo.size - 1,
    );
    if (!cdBuf) return 0;
    return parseZipCentralDirectoryImageCount(cdBuf);
  }

  async #parseMountedAttachments(
    projectId: string,
    taskId: string,
    workId: string | null,
    colById: ReadonlyMap<string, typeof schema.columnConfigs.$inferSelect>,
  ): Promise<{ attachments: ParsedAttachment[]; mountedStageColIds: Set<string> }> {
    const taskArts = await this.#db
      .select()
      .from(schema.artifacts)
      .where(
        and(
          eq(schema.artifacts.projectId, projectId),
          eq(schema.artifacts.taskId, taskId),
          isNull(schema.artifacts.deletedAt),
        ),
      );

    const mountedStageColIds = new Set<string>();
    for (const a of taskArts) {
      if (a.stageColumnId) {
        mountedStageColIds.add(a.stageColumnId);
      }
    }

    let arts = taskArts;
    let fromWork = false;
    if (arts.length === 0 && workId) {
      arts = await this.#db
        .select()
        .from(schema.artifacts)
        .where(
          and(
            eq(schema.artifacts.projectId, projectId),
            eq(schema.artifacts.workId, workId),
            isNull(schema.artifacts.taskId),
            isNull(schema.artifacts.deletedAt),
          ),
        );
      fromWork = arts.length > 0;
    }

    if (arts.length === 0) return { attachments: [], mountedStageColIds };

    const latestVersionIds = arts
      .map((a) => a.latestVersionId)
      .filter((id): id is string => Boolean(id));

    const versions =
      latestVersionIds.length > 0
        ? await this.#db
            .select()
            .from(schema.artifactVersions)
            .where(
              and(
                inArray(schema.artifactVersions.id, latestVersionIds),
                isNull(schema.artifactVersions.deletedAt),
              ),
            )
        : [];
    const versionById = new Map(versions.map((v) => [v.id, v]));

    const locations =
      latestVersionIds.length > 0
        ? await this.#db
            .select()
            .from(schema.resourceLocations)
            .where(
              and(
                inArray(schema.resourceLocations.versionId, latestVersionIds),
                eq(schema.resourceLocations.type, 'r2'),
                isNull(schema.resourceLocations.deletedAt),
              ),
            )
        : [];
    const locByVersionId = new Map(locations.map((l) => [l.versionId, l]));

    const blobIds = locations.map((l) => l.blobId).filter((id): id is string => Boolean(id));
    const blobRows =
      blobIds.length > 0
        ? await this.#db.select().from(schema.blobs).where(inArray(schema.blobs.id, blobIds))
        : [];
    const blobById = new Map(blobRows.map((b) => [b.id, b]));

    const parsed: ParsedAttachment[] = [];

    for (const art of arts) {
      const ver = art.latestVersionId ? versionById.get(art.latestVersionId) : undefined;
      const filename = ver?.originalFilename?.trim() || art.name.trim();
      const ext = path.extname(filename).toLowerCase();
      const stageCol = art.stageColumnId ? colById.get(art.stageColumnId) : undefined;
      const createdAt = ver?.createdAt ?? art.createdAt;
      const loc = ver ? locByVersionId.get(ver.id) : undefined;
      const blob = loc?.blobId ? blobById.get(loc.blobId) : undefined;
      const sizeBytes = blob?.sizeBytes ?? ver?.sizeBytes ?? null;

      if (isImageFilename(filename)) {
        parsed.push({
          filename,
          ext,
          sizeBytes,
          stageColumnId: art.stageColumnId,
          stageColumnName: stageCol?.name ?? null,
          createdAt,
          cnChars: 0,
          jpChars: 0,
          durationSec: 0,
          imageCount: 1,
          fromWork,
        });
        continue;
      }

      if (!['.ass', '.srt', '.txt', '.md', '.lrc', '.docx', '.zip'].includes(ext)) {
        continue;
      }

      if (!blob) continue;

      try {
        if (ext === '.zip') {
          const count = await this.#parseZipImageCountFromStorage(blob.r2Key, blob.sizeBytes);
          if (count > 0) {
            parsed.push({
              filename,
              ext,
              sizeBytes,
              stageColumnId: art.stageColumnId,
              stageColumnName: stageCol?.name ?? null,
              createdAt,
              cnChars: 0,
              jpChars: 0,
              durationSec: 0,
              imageCount: count,
              fromWork,
            });
          }
          continue;
        }

        if (blob.sizeBytes > MAX_PARSE_BYTES) continue;
        const buf = await this.#storage.getObjectBuffer(blob.r2Key, MAX_PARSE_BYTES);
        if (!buf) continue;

        if (ext === '.ass') {
          const r = parseAssText(buf.toString('utf8'));
          parsed.push({
            filename,
            ext,
            sizeBytes,
            stageColumnId: art.stageColumnId,
            stageColumnName: stageCol?.name ?? null,
            createdAt,
            ...r,
            imageCount: 0,
            fromWork,
          });
        } else if (ext === '.srt') {
          const r = parseSrtText(buf.toString('utf8'));
          parsed.push({
            filename,
            ext,
            sizeBytes,
            stageColumnId: art.stageColumnId,
            stageColumnName: stageCol?.name ?? null,
            createdAt,
            ...r,
            imageCount: 0,
            fromWork,
          });
        } else if (ext === '.txt') {
          const r = parsePlainText(buf.toString('utf8'));
          parsed.push({
            filename,
            ext,
            sizeBytes,
            stageColumnId: art.stageColumnId,
            stageColumnName: stageCol?.name ?? null,
            createdAt,
            ...r,
            durationSec: 0,
            imageCount: 0,
            fromWork,
          });
        } else if (ext === '.md') {
          const r = parseMarkdownText(buf.toString('utf8'));
          parsed.push({
            filename,
            ext,
            sizeBytes,
            stageColumnId: art.stageColumnId,
            stageColumnName: stageCol?.name ?? null,
            createdAt,
            ...r,
            durationSec: 0,
            imageCount: 0,
            fromWork,
          });
        } else if (ext === '.lrc') {
          const r = parseLrcText(buf.toString('utf8'));
          parsed.push({
            filename,
            ext,
            sizeBytes,
            stageColumnId: art.stageColumnId,
            stageColumnName: stageCol?.name ?? null,
            createdAt,
            ...r,
            imageCount: 0,
            fromWork,
          });
        } else if (ext === '.docx') {
          const r = parseDocxBuffer(buf);
          parsed.push({
            filename,
            ext,
            sizeBytes,
            stageColumnId: art.stageColumnId,
            stageColumnName: stageCol?.name ?? null,
            createdAt,
            ...r,
            durationSec: 0,
            imageCount: 0,
            fromWork,
          });
        }
      } catch (err) {
        this.#logger.warn({ err, filename, taskId }, 'failed to parse attachment for workload');
      }
    }

    return { attachments: parsed, mountedStageColIds };
  }

  async #evaluateTask(params: {
    projectId: string;
    ws: typeof schema.worksheets.$inferSelect;
    task: typeof schema.tasks.$inferSelect;
    work: typeof schema.works.$inferSelect | null;
    ruleConfig: WorkloadRuleConfig;
    cols: Array<typeof schema.columnConfigs.$inferSelect>;
    colById: ReadonlyMap<string, typeof schema.columnConfigs.$inferSelect>;
    cells: Array<typeof schema.stageCells.$inferSelect>;
    attachments: ParsedAttachment[];
    mountedStageColIds: ReadonlySet<string>;
    workTaskCount: number;
    wsTasksForBvid?: Array<{ id: string; publishUrl: string | null }>;
    allowAiJudge: boolean;
  }): Promise<TaskEvaluationResult> {
    const {
      projectId,
      ws,
      task,
      work,
      ruleConfig,
      cols,
      colById,
      cells,
      mountedStageColIds,
      workTaskCount,
      allowAiJudge,
    } = params;

    let category: WorkloadCategory = ruleConfig.category;
    if (category === 'excluded') {
      return {
        included: false,
        category,
        status: 'auto_ok',
        durationSec: 0,
        cnChars: 0,
        jpChars: 0,
        pageCount: 0,
        selectedFiles: [],
        evidence: [],
        aiReasons: [],
        missingReasons: [],
      };
    }

    const isArchive = isArchiveFreeWorksheet(ws.name);
    if (isArchive && isArchiveLegendRow(task.title, task.customValues)) {
      return {
        included: false,
        category,
        status: 'auto_ok',
        durationSec: 0,
        cnChars: 0,
        jpChars: 0,
        pageCount: 0,
        selectedFiles: [],
        evidence: [],
        aiReasons: [],
        missingReasons: [],
      };
    }

    const effPublished =
      isArchive || task.publishStatus === 'published' || work?.publishStatus === 'published';

    const rawAttachments = params.attachments;
    const attachments = ruleConfig.dedupSameSizeAttachments
      ? dedupAttachmentsBySameSize(rawAttachments)
      : rawAttachments;

    const hasAnyArtifact = attachments.length > 0;
    const hasDoneOrMountedStage =
      !isArchive &&
      cells.some(
        (c) =>
          Array.isArray(c.assignees) &&
          c.assignees.length > 0 &&
          (c.status === 'done' || mountedStageColIds.has(c.columnId)),
      );

    let included = false;
    if (ruleConfig.includeMode === 'published_only') {
      included = effPublished;
    } else if (ruleConfig.includeMode === 'published_or_artifact') {
      included = effPublished || hasAnyArtifact;
    } else {
      // published_or_done
      included = effPublished || hasDoneOrMountedStage;
    }

    if (!included) {
      return {
        included: false,
        category,
        status: 'auto_ok',
        durationSec: 0,
        cnChars: 0,
        jpChars: 0,
        pageCount: 0,
        selectedFiles: [],
        evidence: [],
        aiReasons: [],
        missingReasons: [],
      };
    }

    const customValues = task.customValues ?? {};
    let effUrl = task.publishUrl?.trim() || work?.publishUrl?.trim() || '';
    if (!effUrl) {
      for (const val of Object.values(customValues)) {
        if (val && (val.includes('bilibili.com') || val.includes('BV1'))) {
          effUrl = val.trim();
          break;
        }
      }
    }

    const evidence: string[] = [];
    const aiReasons: string[] = [];
    const missingReasons: string[] = [];
    const selectedFiles: string[] = [];
    const pushSelectedFile = (name: string) => {
      if (name && !selectedFiles.includes(name)) {
        selectedFiles.push(name);
      }
    };

    const stageNotes: string[] = [];
    for (const sc of cells) {
      const col = colById.get(sc.columnId);
      if (!col || !sc.note.trim()) continue;
      if (ruleConfig.ignoreUnmappedStageNotes && !resolveStageForRule(ruleConfig, col.name)) {
        continue;
      }
      stageNotes.push(`${col.name}: ${sc.note.trim()}`);
    }

    // 按 textSources 优先级筛选当前类型的文稿候选
    let textCandidates: ParsedAttachment[] = [];
    if (ruleConfig.textSources.length > 0) {
      for (const src of ruleConfig.textSources) {
        const matched = attachments.filter((a) => getAttachmentTextSource(a.ext) === src);
        if (matched.length > 0) {
          textCandidates = matched;
          break;
        }
      }
    } else if (category === 'magazine' || category === 'song') {
      textCandidates = attachments.filter((a) => getAttachmentTextSource(a.ext) !== null);
    }

    if (
      textCandidates.length > 1 &&
      ruleConfig.multiAttachmentStrategy === 'ai_needed' &&
      (category === 'magazine' || category === 'song')
    ) {
      aiReasons.push(`多候选附件(${textCandidates.length}个)需确认终稿`);
    }
    if (ws.name === '总集篇') {
      aiReasons.push('总集篇新内容片段需确认新增时长');
    }
    const allNotes = `${task.divisionNote ?? ''} ${stageNotes.join(' ')}`.trim();
    if (
      allNotes &&
      /(前半|后半|一半|各翻|只翻|分四篇|分\d+篇|\d+:\d+\s*[-~]\s*\d+:\d+)/.test(allNotes)
    ) {
      aiReasons.push('备注含非结构化分工说明');
    }
    if (category === 'av' && /(\bmv\b|新曲|歌词|单曲|single)/i.test(task.title)) {
      aiReasons.push('标题疑似 MV 熟肉，需确认是否归歌曲类');
    }

    // Optional AI Judge when ambiguous and API key is configured
    let selectedTextIdx: number | null = null;
    if (allowAiJudge && aiReasons.length > 0 && this.#config.workloadAiApiKey) {
      const candidates: AiJudgeAttachmentCandidate[] = textCandidates.map((a, idx) => ({
        index: idx,
        filename: a.filename,
        ext: a.ext,
        cnChars: a.cnChars,
        jpChars: a.jpChars,
        durationSec: a.durationSec,
      }));
      const verdict = await runWorkloadAiJudge(
        {
          worksheetName: ws.name,
          defaultCategory: category,
          title: task.title,
          divisionNote: task.divisionNote,
          stageNotes,
          aiReasons,
          attachments: candidates,
        },
        {
          apiKey: this.#config.workloadAiApiKey,
          model: this.#config.workloadAiModel,
        },
      );
      if (verdict) {
        if (verdict.category) category = verdict.category;
        if (verdict.selectedAttachmentIndex !== undefined) {
          selectedTextIdx = verdict.selectedAttachmentIndex;
        }
        if (verdict.note) {
          evidence.push(`AI裁判: ${verdict.note}`);
        }
        aiReasons.length = 0;
      }
    }

    // 选择唯一主文稿（绝不跨文件取 max() 混算）
    let chosenTextAttachment: ParsedAttachment | undefined;
    if (selectedTextIdx !== null && textCandidates[selectedTextIdx]) {
      chosenTextAttachment = textCandidates[selectedTextIdx];
    } else if (textCandidates.length === 1) {
      chosenTextAttachment = textCandidates[0];
    } else if (textCandidates.length > 1) {
      if (ruleConfig.multiAttachmentStrategy === 'latest') {
        chosenTextAttachment = pickLatestAttachment(textCandidates);
      } else {
        // prefer_proofread 与 ai_needed 的展示主候选均走单文件优选
        chosenTextAttachment = pickPreferredAttachment(textCandidates, ruleConfig);
      }
    }

    let docCnChars = 0;
    let docJpChars = 0;
    if (chosenTextAttachment && (category === 'magazine' || category === 'song')) {
      docCnChars = chosenTextAttachment.cnChars;
      docJpChars = chosenTextAttachment.jpChars;
      pushSelectedFile(chosenTextAttachment.filename);
      if (chosenTextAttachment.ext === '.ass' || chosenTextAttachment.ext === '.srt') {
        evidence.push(
          `字幕附件[${chosenTextAttachment.filename}]: ${chosenTextAttachment.jpChars}日/${chosenTextAttachment.cnChars}中/${(chosenTextAttachment.durationSec / 60).toFixed(1)}分`,
        );
      } else {
        evidence.push(
          `文稿附件[${chosenTextAttachment.filename}]: ${chosenTextAttachment.jpChars}日/${chosenTextAttachment.cnChars}中`,
        );
      }
    }

    // 字幕时长候选（独立于 textSources，确保歌曲类选 TXT 算字数时仍可从 ASS/LRC 取时长）
    const subtitleWithDur = attachments.filter(
      (a) => (a.ext === '.ass' || a.ext === '.srt' || a.ext === '.lrc') && a.durationSec > 0,
    );
    let chosenSubtitleForDur: ParsedAttachment | undefined;
    if (chosenTextAttachment && chosenTextAttachment.durationSec > 0) {
      chosenSubtitleForDur = chosenTextAttachment;
    } else if (subtitleWithDur.length > 0) {
      chosenSubtitleForDur =
        ruleConfig.multiAttachmentStrategy === 'latest'
          ? pickLatestAttachment(subtitleWithDur)
          : pickPreferredAttachment(subtitleWithDur, ruleConfig);
    }
    const artDurationSec = chosenSubtitleForDur?.durationSec ?? 0;
    const artDurationFromWork = chosenSubtitleForDur?.fromWork ?? false;

    // 图片/图包统计
    let artImageCount = 0;
    const imageAttachments: ParsedAttachment[] = [];
    for (const a of attachments) {
      if (a.imageCount > 0) {
        artImageCount += a.imageCount;
        imageAttachments.push(a);
      }
    }

    // Duration extraction following ruleConfig.durationSources
    const durCol = cols.find((c) => c.name === '时长');
    const rawDurVal = durCol ? customValues[durCol.id] : null;
    const titleRangeSec = parseTitleTimeRangeSec(task.title);

    let durationSec = 0;
    const durationSources = ruleConfig.durationSources;
    const hasSubtitleInSources = durationSources.includes('subtitle');

    for (const src of durationSources) {
      if (durationSec > 0) break;
      if (src === 'title_range') {
        if (titleRangeSec > 0) {
          durationSec = titleRangeSec;
          evidence.push(`标题时间段: ${(durationSec / 60).toFixed(1)}分`);
        }
      } else if (src === 'duration_col') {
        if (rawDurVal && parseDurationSec(rawDurVal) > 0) {
          durationSec = parseDurationSec(rawDurVal);
          evidence.push(`时长列[${rawDurVal}]: ${(durationSec / 60).toFixed(1)}分`);
        }
      } else if (src === 'bili_video') {
        if (!this.#config.workloadFetchExternal) continue;
        const bvid = extractBvid(effUrl);
        if (!bvid) continue;
        const bvSec = await fetchBiliVideoDurationSec(bvid);
        if (!bvSec || bvSec <= 0) continue;

        let sameBvidCount = 1;
        const wsTasks =
          params.wsTasksForBvid ??
          (await this.#db
            .select({ id: schema.tasks.id, publishUrl: schema.tasks.publishUrl })
            .from(schema.tasks)
            .where(
              and(
                eq(schema.tasks.projectId, projectId),
                eq(schema.tasks.worksheetId, task.worksheetId),
                isNull(schema.tasks.deletedAt),
              ),
            ));
        const shared = wsTasks.filter(
          (t) => t.publishUrl && extractBvid(t.publishUrl) === bvid,
        ).length;
        if (shared > sameBvidCount) {
          sameBvidCount = shared;
        }

        const isSharedCollectionBv =
          (work && !task.publishUrl?.trim() && workTaskCount > 1) || sameBvidCount > 1;

        if (!isSharedCollectionBv) {
          durationSec = bvSec;
          evidence.push(`B站视频(${bvid}): ${(durationSec / 60).toFixed(1)}分`);
        } else if (hasSubtitleInSources && artDurationSec > 0 && !artDurationFromWork) {
          durationSec = artDurationSec;
          if (chosenSubtitleForDur) {
            pushSelectedFile(chosenSubtitleForDur.filename);
            evidence.push(
              `字幕附件[${chosenSubtitleForDur.filename}]: ${(durationSec / 60).toFixed(1)}分`,
            );
          }
        } else {
          const divisor = Math.max(sameBvidCount, workTaskCount, 1);
          durationSec = Math.round(bvSec / divisor);
          evidence.push(`合集B站(${bvid})均分/${divisor}段: ${(durationSec / 60).toFixed(1)}分`);
        }
      } else if (src === 'subtitle') {
        if (artDurationSec > 0) {
          if (artDurationFromWork && workTaskCount > 1) {
            durationSec = Math.round(artDurationSec / workTaskCount);
            if (chosenSubtitleForDur) pushSelectedFile(chosenSubtitleForDur.filename);
            evidence.push(
              `作品全场字幕均分/${workTaskCount}段: ${(durationSec / 60).toFixed(1)}分`,
            );
          } else {
            durationSec = artDurationSec;
            if (chosenSubtitleForDur) {
              pushSelectedFile(chosenSubtitleForDur.filename);
              if (category === 'av') {
                evidence.push(
                  `字幕附件[${chosenSubtitleForDur.filename}]: ${(durationSec / 60).toFixed(1)}分`,
                );
              } else {
                evidence.push(`字幕时间戳: ${(durationSec / 60).toFixed(1)}分`);
              }
            }
          }
        }
      }
    }

    // Page count extraction following ruleConfig.pageSources
    const cntCol = cols.find((c) => c.name === '张数' || c.name === '页数');
    const rawCntVal = cntCol ? customValues[cntCol.id] : null;
    let pageCount = 0;

    for (const src of ruleConfig.pageSources) {
      if (pageCount > 0) break;
      if (src === 'page_col') {
        if (rawCntVal && /^\d+$/.test(rawCntVal.trim())) {
          pageCount = Number(rawCntVal.trim());
          evidence.push(`张数列: ${pageCount}张`);
        }
      } else if (src === 'images_zip') {
        if (artImageCount > 0) {
          pageCount = artImageCount;
          for (const img of imageAttachments) {
            pushSelectedFile(img.filename);
          }
          evidence.push(`图片/图包附件: ${artImageCount}张`);
        }
      } else if (src === 'bili_dynamic') {
        if (this.#config.workloadFetchExternal) {
          const dynId = extractBiliDynamicId(effUrl);
          if (dynId) {
            const picCnt = await fetchBiliDynamicPicCount(dynId);
            if (picCnt && picCnt > 0) {
              pageCount = picCnt;
              evidence.push(`B站动态(${dynId}): ${pageCount}张`);
            }
          }
        }
      } else if (src === 'title_page_range') {
        const titlePages = parseTitlePageRange(task.title);
        if (titlePages > 0) {
          pageCount = titlePages;
          evidence.push(`标题页码区间: ${pageCount}张`);
        }
      }
    }

    // Determine active stages for missing-source checks
    const activeStages = new Set<StandardWorkloadStage>();
    if (!isArchive) {
      const restrictToDoneOrMounted =
        !effPublished && ruleConfig.includeMode === 'published_or_done';
      for (const sc of cells) {
        if (
          restrictToDoneOrMounted &&
          sc.status !== 'done' &&
          !mountedStageColIds.has(sc.columnId)
        ) {
          continue;
        }
        const col = colById.get(sc.columnId);
        if (!col || !Array.isArray(sc.assignees) || sc.assignees.length === 0) continue;
        const st = resolveStageForRule(ruleConfig, col.name);
        if (st) activeStages.add(st);
      }
    } else {
      for (const col of cols) {
        const st = resolveStageForRule(ruleConfig, col.name);
        if (!st) continue;
        if (splitFreeTextNames(customValues[col.id]).length > 0) {
          activeStages.add(st);
        }
      }
    }

    const cnChars = category === 'magazine' || category === 'song' ? docCnChars : 0;
    const jpChars = category === 'magazine' || category === 'song' ? docJpChars : 0;

    if (activeStages.size === 0) {
      missingReasons.push('工序格无负责人');
    } else if (category === 'av') {
      if (durationSec <= 0) missingReasons.push('无时长（缺发布链接、时长列或字幕附件）');
    } else if (category === 'comic') {
      if (pageCount <= 0) missingReasons.push('缺动态链接或图片附件算张数');
    } else if (category === 'magazine') {
      const hasDocChars = cnChars > 0 || jpChars > 0;
      if ((activeStages.has('trans') || activeStages.has('proof')) && !hasDocChars) {
        missingReasons.push('缺文稿(.docx/.txt/.md)算日中字数');
      }
      if (activeStages.has('typeset') && pageCount <= 0) {
        if (!hasDocChars) {
          missingReasons.push('缺嵌字图包/页码算张数');
        } else {
          evidence.push('嵌字页数待补（已计文稿字数）');
        }
      }
    } else if (category === 'song') {
      const hasLyrics = cnChars > 0 || jpChars > 0;
      if ((activeStages.has('trans') || activeStages.has('proof')) && !hasLyrics) {
        missingReasons.push('缺歌词附件算日中字数');
      }
      if (!hasLyrics && durationSec <= 0) {
        missingReasons.push('缺歌曲时长（缺发布链接或带时间字幕）');
      }
    } else if (category === 'weekly') {
      evidence.push('已发布周报: 1篇');
    }

    const status: WorkloadSnapshotStatus =
      missingReasons.length > 0 ? 'missing_source' : aiReasons.length > 0 ? 'ai_needed' : 'auto_ok';

    return {
      included: true,
      category,
      status,
      durationSec,
      cnChars,
      jpChars,
      pageCount,
      selectedFiles,
      evidence,
      aiReasons,
      missingReasons,
    };
  }

  /**
   * 单任务统计流水线：
   * 1. 解析工作表绑定的统计规则集
   * 2. 代码确定性解析（附件 + 发布链接 + 标题/原列）
   * 3. 仅在有歧义且配置了 AI Key 时调用 AI 语义裁判
   * 4. 写入 task_workload_snapshots
   */
  async computeTaskSnapshot(
    projectId: string,
    taskId: string,
    opts?: { force?: boolean },
  ): Promise<{
    status: WorkloadSnapshotStatus | 'skipped_manual' | 'removed';
  }> {
    const [existing] = await this.#db
      .select()
      .from(schema.taskWorkloadSnapshots)
      .where(
        and(
          eq(schema.taskWorkloadSnapshots.projectId, projectId),
          eq(schema.taskWorkloadSnapshots.taskId, taskId),
        ),
      );

    if (existing?.manualOverride && !opts?.force) {
      return { status: 'skipped_manual' };
    }

    const [task] = await this.#db
      .select()
      .from(schema.tasks)
      .where(and(eq(schema.tasks.projectId, projectId), eq(schema.tasks.id, taskId)));

    if (!task || task.deletedAt) {
      if (existing) {
        await this.#db
          .delete(schema.taskWorkloadSnapshots)
          .where(eq(schema.taskWorkloadSnapshots.taskId, taskId));
      }
      return { status: 'removed' };
    }

    const [ws] = await this.#db
      .select()
      .from(schema.worksheets)
      .where(and(eq(schema.worksheets.id, task.worksheetId), isNull(schema.worksheets.deletedAt)));

    if (!ws) {
      return { status: 'removed' };
    }

    const ruleCtx = await this.#loadProjectRuleContext(projectId);
    const { config: ruleConfig } = this.#resolveWorksheetRuleFromContext(ws, ruleCtx);

    if (ruleConfig.category === 'excluded') {
      if (existing) {
        await this.#db
          .delete(schema.taskWorkloadSnapshots)
          .where(eq(schema.taskWorkloadSnapshots.taskId, taskId));
      }
      return { status: 'removed' };
    }

    const isArchive = isArchiveFreeWorksheet(ws.name);
    const work = task.workId
      ? ((await this.#db.select().from(schema.works).where(eq(schema.works.id, task.workId)))[0] ??
        null)
      : null;

    let workTaskCount = 1;
    if (work) {
      const siblings = await this.#db
        .select({ id: schema.tasks.id })
        .from(schema.tasks)
        .where(
          and(
            eq(schema.tasks.projectId, projectId),
            eq(schema.tasks.workId, work.id),
            isNull(schema.tasks.deletedAt),
          ),
        );
      workTaskCount = Math.max(1, siblings.length);
    }

    const cols = await this.#db
      .select()
      .from(schema.columnConfigs)
      .where(
        and(eq(schema.columnConfigs.worksheetId, ws.id), isNull(schema.columnConfigs.deletedAt)),
      );
    const colById = new Map(cols.map((c) => [c.id, c]));

    const cells = !isArchive
      ? await this.#db.select().from(schema.stageCells).where(eq(schema.stageCells.taskId, task.id))
      : [];

    const { attachments, mountedStageColIds } = await this.#parseMountedAttachments(
      projectId,
      task.id,
      work?.id ?? null,
      colById,
    );

    const evaluated = await this.#evaluateTask({
      projectId,
      ws,
      task,
      work,
      ruleConfig,
      cols,
      colById,
      cells,
      attachments,
      mountedStageColIds,
      workTaskCount,
      allowAiJudge: true,
    });

    if (!evaluated.included) {
      if (existing) {
        await this.#db
          .delete(schema.taskWorkloadSnapshots)
          .where(eq(schema.taskWorkloadSnapshots.taskId, taskId));
      }
      return { status: 'removed' };
    }

    const now = new Date();
    await this.#db
      .insert(schema.taskWorkloadSnapshots)
      .values({
        taskId: task.id,
        projectId,
        worksheetId: ws.id,
        category: evaluated.category,
        status: evaluated.status,
        durationSec: evaluated.durationSec,
        cnChars: evaluated.cnChars,
        jpChars: evaluated.jpChars,
        pageCount: evaluated.pageCount,
        stageOverrides: {},
        evidence: evaluated.evidence,
        aiReasons: evaluated.aiReasons,
        missingReasons: evaluated.missingReasons,
        manualOverride: false,
        computedAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: schema.taskWorkloadSnapshots.taskId,
        set: {
          worksheetId: ws.id,
          category: evaluated.category,
          status: evaluated.status,
          durationSec: evaluated.durationSec,
          cnChars: evaluated.cnChars,
          jpChars: evaluated.jpChars,
          pageCount: evaluated.pageCount,
          stageOverrides: {},
          evidence: evaluated.evidence,
          aiReasons: evaluated.aiReasons,
          missingReasons: evaluated.missingReasons,
          manualOverride: false,
          computedAt: now,
          updatedAt: now,
        },
      });

    return { status: evaluated.status };
  }

  async recomputeProject(
    projectId: string,
    opts?: { worksheetId?: string; ruleSetId?: string },
  ): Promise<RecomputeWorkloadResponse> {
    const [wsRows, ruleCtx] = await Promise.all([
      this.#db
        .select()
        .from(schema.worksheets)
        .where(
          and(eq(schema.worksheets.projectId, projectId), isNull(schema.worksheets.deletedAt)),
        ),
      this.#loadProjectRuleContext(projectId),
    ]);

    let targetWsRows = wsRows;
    if (opts?.worksheetId) {
      targetWsRows = targetWsRows.filter((w) => w.id === opts.worksheetId);
    }
    if (opts?.ruleSetId) {
      targetWsRows = targetWsRows.filter(
        (w) => this.#resolveWorksheetRuleFromContext(w, ruleCtx).ruleSet.id === opts.ruleSetId,
      );
    }

    if (targetWsRows.length === 0) {
      return { processed: 0, autoOk: 0, aiNeeded: 0, missingSource: 0, skippedManual: 0 };
    }

    const targetWsIds = targetWsRows.map((w) => w.id);
    const taskRows = await this.#db
      .select({ id: schema.tasks.id })
      .from(schema.tasks)
      .where(
        and(
          eq(schema.tasks.projectId, projectId),
          inArray(schema.tasks.worksheetId, targetWsIds),
          isNull(schema.tasks.deletedAt),
        ),
      );

    const result: RecomputeWorkloadResponse = {
      processed: 0,
      autoOk: 0,
      aiNeeded: 0,
      missingSource: 0,
      skippedManual: 0,
    };

    for (const t of taskRows) {
      const r = await this.computeTaskSnapshot(projectId, t.id);
      if (r.status === 'removed') continue;
      result.processed++;
      if (r.status === 'auto_ok') result.autoOk++;
      else if (r.status === 'ai_needed') result.aiNeeded++;
      else if (r.status === 'missing_source') result.missingSource++;
      else if (r.status === 'skipped_manual') result.skippedManual++;
    }

    return result;
  }

  /**
   * 实时试跑预览（Dry-run）：对指定工作表应用规则集（或临时 configOverride）但不写库，
   * 返回每条任务的命中来源、选中文件、计算结果、与现有快照的 diff 及异常警告。
   */
  async previewRuleSet(
    projectId: string,
    opts: {
      ruleSetId: string;
      worksheetId: string;
      configOverride?: WorkloadRuleConfig;
    },
  ): Promise<WorkloadRulePreviewResponse> {
    const ruleCtx = await this.#loadProjectRuleContext(projectId);
    const ruleSet = ruleCtx.ruleSetById.get(opts.ruleSetId);
    if (!ruleSet) {
      throw new AppError('NOT_FOUND', '规则集不存在');
    }

    const [ws] = await this.#db
      .select()
      .from(schema.worksheets)
      .where(
        and(
          eq(schema.worksheets.projectId, projectId),
          eq(schema.worksheets.id, opts.worksheetId),
          isNull(schema.worksheets.deletedAt),
        ),
      );
    if (!ws) {
      throw new AppError('NOT_FOUND', '工作表不存在');
    }

    const effectiveConfig = normalizeRuleConfig(opts.configOverride ?? ruleSet.config);
    const isArchive = isArchiveFreeWorksheet(ws.name);

    const [taskRows, workRows, colRows, cellRows, snapshotRows] = await Promise.all([
      this.#db
        .select()
        .from(schema.tasks)
        .where(
          and(
            eq(schema.tasks.projectId, projectId),
            eq(schema.tasks.worksheetId, ws.id),
            isNull(schema.tasks.deletedAt),
          ),
        )
        .orderBy(ascC(schema.tasks.sortOrder), asc(schema.tasks.id)),
      this.#db
        .select()
        .from(schema.works)
        .where(and(eq(schema.works.projectId, projectId), eq(schema.works.worksheetId, ws.id))),
      this.#db
        .select()
        .from(schema.columnConfigs)
        .where(
          and(eq(schema.columnConfigs.worksheetId, ws.id), isNull(schema.columnConfigs.deletedAt)),
        ),
      !isArchive
        ? this.#db
            .select()
            .from(schema.stageCells)
            .where(
              and(
                eq(schema.stageCells.projectId, projectId),
                eq(schema.stageCells.worksheetId, ws.id),
              ),
            )
        : Promise.resolve([]),
      this.#db
        .select()
        .from(schema.taskWorkloadSnapshots)
        .where(
          and(
            eq(schema.taskWorkloadSnapshots.projectId, projectId),
            eq(schema.taskWorkloadSnapshots.worksheetId, ws.id),
          ),
        ),
    ]);

    const workById = new Map(workRows.map((w) => [w.id, w]));
    const colById = new Map(colRows.map((c) => [c.id, c]));
    const cellsByTask = new Map<string, typeof cellRows>();
    for (const sc of cellRows) {
      const list = cellsByTask.get(sc.taskId) ?? [];
      list.push(sc);
      cellsByTask.set(sc.taskId, list);
    }
    const snapshotByTask = new Map(snapshotRows.map((s) => [s.taskId, s]));
    const workTaskCountByWorkId = new Map<string, number>();
    for (const t of taskRows) {
      if (t.workId) {
        workTaskCountByWorkId.set(t.workId, (workTaskCountByWorkId.get(t.workId) ?? 0) + 1);
      }
    }
    const wsTasksForBvid = taskRows.map((t) => ({ id: t.id, publishUrl: t.publishUrl }));

    const items: WorkloadRulePreviewItemDto[] = [];
    let autoOk = 0;
    let aiNeeded = 0;
    let missingSource = 0;
    let manual = 0;

    for (const task of taskRows) {
      const work = task.workId ? (workById.get(task.workId) ?? null) : null;
      const cells = cellsByTask.get(task.id) ?? [];
      const { attachments, mountedStageColIds } = await this.#parseMountedAttachments(
        projectId,
        task.id,
        work?.id ?? null,
        colById,
      );

      const evaluated = await this.#evaluateTask({
        projectId,
        ws,
        task,
        work,
        ruleConfig: effectiveConfig,
        cols: colRows,
        colById,
        cells,
        attachments,
        mountedStageColIds,
        workTaskCount: work ? (workTaskCountByWorkId.get(work.id) ?? 1) : 1,
        wsTasksForBvid,
        allowAiJudge: false,
      });

      const prev = snapshotByTask.get(task.id) ?? null;
      if (!evaluated.included && !prev) {
        continue;
      }

      const durationMin = Number((evaluated.durationSec / 60).toFixed(2));
      const prevDurationMin = prev ? Number((prev.durationSec / 60).toFixed(2)) : null;
      const prevJpChars = prev ? prev.jpChars : null;
      const prevCnChars = prev ? prev.cnChars : null;
      const prevPageCount = prev ? prev.pageCount : null;
      const prevStatus = prev ? prev.status : null;

      const warnings: string[] = [];
      if (!evaluated.included) {
        warnings.push('新规则下该任务将被排除（不再计入统计）');
      } else {
        if (evaluated.category === 'av' && evaluated.durationSec <= 0) {
          warnings.push('时长为 0');
        }
        if (
          (evaluated.category === 'magazine' || evaluated.category === 'song') &&
          evaluated.jpChars === 0 &&
          evaluated.cnChars === 0
        ) {
          warnings.push('日中字数均为 0');
        }
        if (evaluated.category === 'comic' && evaluated.pageCount <= 0) {
          warnings.push('张数为 0');
        }
      }

      if (prev?.manualOverride) {
        warnings.push('该任务已手动锁定，正式重算时将保留手动值');
      }

      if (prev && evaluated.included) {
        if (
          prevDurationMin !== null &&
          Math.abs(durationMin - prevDurationMin) > 1 &&
          (prevDurationMin === 0 ||
            Math.abs(durationMin - prevDurationMin) / Math.max(prevDurationMin, 1) > 0.2)
        ) {
          warnings.push(`时长较旧值变动较大（${prevDurationMin} -> ${durationMin} 分）`);
        }
        const prevTotalChars = (prevJpChars ?? 0) + (prevCnChars ?? 0);
        const newTotalChars = evaluated.jpChars + evaluated.cnChars;
        if (
          Math.abs(newTotalChars - prevTotalChars) > 50 &&
          (prevTotalChars === 0 ||
            Math.abs(newTotalChars - prevTotalChars) / Math.max(prevTotalChars, 1) > 0.2)
        ) {
          warnings.push(`字数较旧值变动较大（${prevTotalChars} -> ${newTotalChars} 字）`);
        }
        if (prevPageCount !== null && evaluated.pageCount !== prevPageCount) {
          warnings.push(`张数变化（${prevPageCount} -> ${evaluated.pageCount}）`);
        }
        if (prevStatus && prevStatus !== evaluated.status) {
          warnings.push(`状态变化（${prevStatus} -> ${evaluated.status}）`);
        }
      }

      const displayStatus: WorkloadSnapshotStatus = prev?.manualOverride
        ? 'manual'
        : evaluated.status;

      if (evaluated.included) {
        if (displayStatus === 'auto_ok') autoOk++;
        else if (displayStatus === 'ai_needed') aiNeeded++;
        else if (displayStatus === 'missing_source') missingSource++;
        else if (displayStatus === 'manual') manual++;
      }

      items.push({
        taskId: task.id,
        title: task.title,
        workId: work?.id ?? null,
        workTitle: work?.name ?? null,
        publishedAt: task.publishedAt ?? work?.publishedAt ?? null,
        status: displayStatus,
        prevStatus,
        durationMin,
        prevDurationMin,
        jpChars: evaluated.jpChars,
        prevJpChars,
        cnChars: evaluated.cnChars,
        prevCnChars,
        pageCount: evaluated.pageCount,
        prevPageCount,
        selectedFiles: evaluated.selectedFiles,
        evidence: evaluated.evidence,
        aiReasons: evaluated.aiReasons,
        missingReasons: evaluated.missingReasons,
        warnings,
      });
    }

    return {
      worksheetId: ws.id,
      worksheetName: ws.name,
      ruleSetId: ruleSet.id,
      ruleSetName: ruleSet.name,
      totalTasks: items.length,
      autoOk,
      aiNeeded,
      missingSource,
      manual,
      items,
    };
  }

  async updateTaskWorkload(
    projectId: string,
    taskId: string,
    body: UpdateTaskWorkloadBody,
  ): Promise<void> {
    if (body.manualOverride === false) {
      await this.computeTaskSnapshot(projectId, taskId, { force: true });
      return;
    }

    const [task] = await this.#db
      .select()
      .from(schema.tasks)
      .where(
        and(
          eq(schema.tasks.projectId, projectId),
          eq(schema.tasks.id, taskId),
          isNull(schema.tasks.deletedAt),
        ),
      );
    if (!task) return;

    const [ws] = await this.#db
      .select()
      .from(schema.worksheets)
      .where(eq(schema.worksheets.id, task.worksheetId));
    if (!ws) return;

    const [existing] = await this.#db
      .select()
      .from(schema.taskWorkloadSnapshots)
      .where(eq(schema.taskWorkloadSnapshots.taskId, taskId));

    const ruleCtx = await this.#loadProjectRuleContext(projectId);
    const { config: wsConfig } = this.#resolveWorksheetRuleFromContext(ws, ruleCtx);

    const now = new Date();
    const category = body.category ?? existing?.category ?? wsConfig.category;
    const durationSec = body.durationSec ?? existing?.durationSec ?? 0;
    const cnChars = body.cnChars ?? existing?.cnChars ?? 0;
    const jpChars = body.jpChars ?? existing?.jpChars ?? 0;
    const pageCount = body.pageCount ?? existing?.pageCount ?? 0;

    const sanitizeStageOverrides = (
      raw: WorkloadStageOverrides | undefined,
    ): WorkloadStageOverrides => {
      if (!raw) return {};
      const out: WorkloadStageOverrides = {};
      for (const [k, v] of Object.entries(raw)) {
        if (!v || typeof v !== 'object') continue;
        const entry: {
          durationSec?: number;
          cnChars?: number;
          jpChars?: number;
          pageCount?: number;
        } = {};
        if (typeof v.durationSec === 'number') entry.durationSec = v.durationSec;
        if (typeof v.cnChars === 'number') entry.cnChars = v.cnChars;
        if (typeof v.jpChars === 'number') entry.jpChars = v.jpChars;
        if (typeof v.pageCount === 'number') entry.pageCount = v.pageCount;
        if (Object.keys(entry).length > 0) {
          out[k as WorkloadStandardStage] = entry;
        }
      }
      return out;
    };
    const stageOverrides: WorkloadStageOverrides =
      body.stageOverrides !== undefined
        ? sanitizeStageOverrides(body.stageOverrides)
        : (existing?.stageOverrides ?? {});

    const evidence = [
      ...(existing?.evidence ?? []).filter((e) => !e.startsWith('手动修正')),
      Object.keys(stageOverrides).length > 0 ? '手动修正（含按工序单独指定）' : '手动修正',
    ];

    await this.#db
      .insert(schema.taskWorkloadSnapshots)
      .values({
        taskId,
        projectId,
        worksheetId: ws.id,
        category,
        status: 'manual',
        durationSec,
        cnChars,
        jpChars,
        pageCount,
        stageOverrides,
        evidence,
        aiReasons: [],
        missingReasons: [],
        manualOverride: true,
        computedAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: schema.taskWorkloadSnapshots.taskId,
        set: {
          category,
          status: 'manual',
          durationSec,
          cnChars,
          jpChars,
          pageCount,
          stageOverrides,
          evidence,
          aiReasons: [],
          missingReasons: [],
          manualOverride: true,
          updatedAt: now,
        },
      });
  }

  // ---- 规则集与绑定 CRUD ----

  async listRuleSets(projectId: string): Promise<WorkloadRuleSetsResponse> {
    const [ruleCtx, wsRows] = await Promise.all([
      this.#loadProjectRuleContext(projectId),
      this.#db
        .select()
        .from(schema.worksheets)
        .where(and(eq(schema.worksheets.projectId, projectId), isNull(schema.worksheets.deletedAt)))
        .orderBy(asc(schema.worksheets.sortOrder), asc(schema.worksheets.id)),
    ]);

    const boundWsByRuleId = new Map<string, string[]>();
    const bindings: WorkloadWorksheetBindingDto[] = [];

    for (const ws of wsRows) {
      const resolved = this.#resolveWorksheetRuleFromContext(ws, ruleCtx);
      bindings.push({
        worksheetId: ws.id,
        worksheetName: ws.name,
        worksheetKind: ws.kind,
        ruleSetId: resolved.ruleSet.id,
        ruleSetName: resolved.ruleSet.name,
        isExplicit: resolved.isExplicit,
      });
      if (resolved.isExplicit) {
        const list = boundWsByRuleId.get(resolved.ruleSet.id) ?? [];
        list.push(ws.id);
        boundWsByRuleId.set(resolved.ruleSet.id, list);
      }
    }

    const ruleSets: WorkloadRuleSetDto[] = ruleCtx.ruleSets.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      isBuiltin: r.isBuiltin,
      config: normalizeRuleConfig(r.config),
      boundWorksheetIds: boundWsByRuleId.get(r.id) ?? [],
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));

    return { ruleSets, bindings };
  }

  async createRuleSet(
    projectId: string,
    input: { name: string; description?: string; config: WorkloadRuleConfig },
  ): Promise<WorkloadRuleSetDto> {
    await this.ensureBuiltinRuleSets(projectId);
    const name = input.name.trim();
    if (!name) {
      throw new AppError('VALIDATION_FAILED', '规则集名称不能为空');
    }
    const now = new Date();
    try {
      const [created] = await this.#db
        .insert(schema.workloadRuleSets)
        .values({
          projectId,
          name,
          description: input.description?.trim() ?? '',
          isBuiltin: false,
          config: normalizeRuleConfig(input.config),
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      if (!created) throw new AppError('INTERNAL');
      return {
        id: created.id,
        name: created.name,
        description: created.description,
        isBuiltin: created.isBuiltin,
        config: normalizeRuleConfig(created.config),
        boundWorksheetIds: [],
        createdAt: created.createdAt.toISOString(),
        updatedAt: created.updatedAt.toISOString(),
      };
    } catch (err) {
      if (uniqueViolation(err)) {
        throw new AppError('CONFLICT', `规则集名称「${name}」已存在`);
      }
      throw err;
    }
  }

  async updateRuleSet(
    projectId: string,
    ruleSetId: string,
    input: { name?: string; description?: string; config?: WorkloadRuleConfig },
  ): Promise<WorkloadRuleSetDto> {
    await this.ensureBuiltinRuleSets(projectId);
    const [existing] = await this.#db
      .select()
      .from(schema.workloadRuleSets)
      .where(
        and(
          eq(schema.workloadRuleSets.projectId, projectId),
          eq(schema.workloadRuleSets.id, ruleSetId),
        ),
      );
    if (!existing) {
      throw new AppError('NOT_FOUND', '规则集不存在');
    }

    const nextName = input.name !== undefined ? input.name.trim() : existing.name;
    if (!nextName) {
      throw new AppError('VALIDATION_FAILED', '规则集名称不能为空');
    }
    const nextDescription =
      input.description !== undefined ? input.description.trim() : existing.description;
    const nextConfig =
      input.config !== undefined
        ? normalizeRuleConfig(input.config)
        : normalizeRuleConfig(existing.config);

    try {
      const [updated] = await this.#db
        .update(schema.workloadRuleSets)
        .set({
          name: nextName,
          description: nextDescription,
          config: nextConfig,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.workloadRuleSets.projectId, projectId),
            eq(schema.workloadRuleSets.id, ruleSetId),
          ),
        )
        .returning();
      if (!updated) throw new AppError('NOT_FOUND', '规则集不存在');

      const bindings = await this.#db
        .select({ worksheetId: schema.worksheetWorkloadRules.worksheetId })
        .from(schema.worksheetWorkloadRules)
        .where(
          and(
            eq(schema.worksheetWorkloadRules.projectId, projectId),
            eq(schema.worksheetWorkloadRules.ruleSetId, ruleSetId),
          ),
        );

      return {
        id: updated.id,
        name: updated.name,
        description: updated.description,
        isBuiltin: updated.isBuiltin,
        config: normalizeRuleConfig(updated.config),
        boundWorksheetIds: bindings.map((b) => b.worksheetId),
        createdAt: updated.createdAt.toISOString(),
        updatedAt: updated.updatedAt.toISOString(),
      };
    } catch (err) {
      if (uniqueViolation(err)) {
        throw new AppError('CONFLICT', `规则集名称「${nextName}」已存在`);
      }
      throw err;
    }
  }

  async deleteRuleSet(projectId: string, ruleSetId: string): Promise<void> {
    await this.ensureBuiltinRuleSets(projectId);
    const [existing] = await this.#db
      .select()
      .from(schema.workloadRuleSets)
      .where(
        and(
          eq(schema.workloadRuleSets.projectId, projectId),
          eq(schema.workloadRuleSets.id, ruleSetId),
        ),
      );
    if (!existing) {
      throw new AppError('NOT_FOUND', '规则集不存在');
    }
    if (existing.isBuiltin) {
      throw new AppError('CONFLICT', '内置规则集不可删除');
    }

    const bound = await this.#db
      .select({ worksheetId: schema.worksheetWorkloadRules.worksheetId })
      .from(schema.worksheetWorkloadRules)
      .where(
        and(
          eq(schema.worksheetWorkloadRules.projectId, projectId),
          eq(schema.worksheetWorkloadRules.ruleSetId, ruleSetId),
        ),
      )
      .limit(1);
    if (bound.length > 0) {
      throw new AppError('CONFLICT', '该规则集仍被工作表绑定，请先解除绑定后再删除');
    }

    await this.#db
      .delete(schema.workloadRuleSets)
      .where(
        and(
          eq(schema.workloadRuleSets.projectId, projectId),
          eq(schema.workloadRuleSets.id, ruleSetId),
        ),
      );
  }

  async bindWorksheetRule(
    projectId: string,
    worksheetId: string,
    ruleSetId: string | null,
  ): Promise<WorkloadWorksheetBindingDto> {
    const [ws] = await this.#db
      .select()
      .from(schema.worksheets)
      .where(
        and(
          eq(schema.worksheets.projectId, projectId),
          eq(schema.worksheets.id, worksheetId),
          isNull(schema.worksheets.deletedAt),
        ),
      );
    if (!ws) {
      throw new AppError('NOT_FOUND', '工作表不存在');
    }

    await this.ensureBuiltinRuleSets(projectId);

    if (ruleSetId === null) {
      await this.#db
        .delete(schema.worksheetWorkloadRules)
        .where(
          and(
            eq(schema.worksheetWorkloadRules.projectId, projectId),
            eq(schema.worksheetWorkloadRules.worksheetId, worksheetId),
          ),
        );
    } else {
      const [rs] = await this.#db
        .select()
        .from(schema.workloadRuleSets)
        .where(
          and(
            eq(schema.workloadRuleSets.projectId, projectId),
            eq(schema.workloadRuleSets.id, ruleSetId),
          ),
        );
      if (!rs) {
        throw new AppError('NOT_FOUND', '规则集不存在');
      }
      await this.#db
        .insert(schema.worksheetWorkloadRules)
        .values({
          worksheetId,
          projectId,
          ruleSetId,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: schema.worksheetWorkloadRules.worksheetId,
          set: {
            ruleSetId,
            updatedAt: new Date(),
          },
        });
    }

    const ruleCtx = await this.#loadProjectRuleContext(projectId);
    const resolved = this.#resolveWorksheetRuleFromContext(ws, ruleCtx);
    return {
      worksheetId: ws.id,
      worksheetName: ws.name,
      worksheetKind: ws.kind,
      ruleSetId: resolved.ruleSet.id,
      ruleSetName: resolved.ruleSet.name,
      isExplicit: resolved.isExplicit,
    };
  }

  // ---- 别名归一化 CRUD ----

  async listAliases(projectId: string): Promise<WorkloadAliasDto[]> {
    const rows = await this.#db
      .select()
      .from(schema.workloadAliases)
      .where(eq(schema.workloadAliases.projectId, projectId))
      .orderBy(asc(schema.workloadAliases.createdAt), asc(schema.workloadAliases.id));

    return rows.map((r) => ({
      id: r.id,
      aliasName: r.aliasName,
      targetDisplayName: r.targetDisplayName,
      targetUserId: r.targetUserId,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async createAlias(
    projectId: string,
    input: { aliasName: string; targetDisplayName: string; targetUserId?: string | null },
  ): Promise<WorkloadAliasDto> {
    const aliasName = input.aliasName.trim();
    const targetDisplayName = input.targetDisplayName.trim();
    if (!aliasName || !targetDisplayName) {
      throw new AppError('VALIDATION_FAILED', '别名与目标显示名均不能为空');
    }

    let resolvedUserId: string | null = input.targetUserId ?? null;
    if (resolvedUserId) {
      const [member] = await this.#db
        .select({ userId: schema.memberships.userId })
        .from(schema.memberships)
        .where(
          and(
            eq(schema.memberships.projectId, projectId),
            eq(schema.memberships.userId, resolvedUserId),
          ),
        )
        .limit(1);
      if (!member) {
        throw new AppError('NOT_FOUND', '目标用户不存在于当前项目');
      }
    } else {
      // 若目标显示名正好对应项目内已有用户，自动关联 targetUserId
      const [matched] = await this.#db
        .select({ id: schema.users.id })
        .from(schema.users)
        .innerJoin(schema.memberships, eq(schema.memberships.userId, schema.users.id))
        .where(
          and(
            eq(schema.memberships.projectId, projectId),
            eq(schema.users.displayName, targetDisplayName),
          ),
        )
        .limit(1);
      if (matched) {
        resolvedUserId = matched.id;
      }
    }

    const now = new Date();
    const [saved] = await this.#db
      .insert(schema.workloadAliases)
      .values({
        projectId,
        aliasName,
        targetDisplayName,
        targetUserId: resolvedUserId,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [schema.workloadAliases.projectId, schema.workloadAliases.aliasName],
        set: {
          targetDisplayName,
          targetUserId: resolvedUserId,
          updatedAt: now,
        },
      })
      .returning();

    if (!saved) throw new AppError('INTERNAL');
    return {
      id: saved.id,
      aliasName: saved.aliasName,
      targetDisplayName: saved.targetDisplayName,
      targetUserId: saved.targetUserId,
      createdAt: saved.createdAt.toISOString(),
    };
  }

  async deleteAlias(projectId: string, aliasId: string): Promise<void> {
    const deleted = await this.#db
      .delete(schema.workloadAliases)
      .where(
        and(
          eq(schema.workloadAliases.projectId, projectId),
          eq(schema.workloadAliases.id, aliasId),
        ),
      )
      .returning({ id: schema.workloadAliases.id });
    if (deleted.length === 0) {
      throw new AppError('NOT_FOUND', '别名记录不存在');
    }
  }

  // ---- 汇总统计 ----

  async getWorkloadSummary(
    projectId: string,
    filter?: { from?: string; to?: string; category?: WorkloadCategory; worksheetId?: string },
  ): Promise<WorkloadSummaryResponse> {
    const [wsRows, workRows, colRows, userRows, snapshotRows, artifactRows, ruleCtx, aliasRows] =
      await Promise.all([
        this.#db
          .select()
          .from(schema.worksheets)
          .where(
            and(eq(schema.worksheets.projectId, projectId), isNull(schema.worksheets.deletedAt)),
          ),
        this.#db.select().from(schema.works).where(eq(schema.works.projectId, projectId)),
        this.#db
          .select()
          .from(schema.columnConfigs)
          .where(
            and(
              eq(schema.columnConfigs.projectId, projectId),
              isNull(schema.columnConfigs.deletedAt),
            ),
          ),
        this.#db
          .select({ id: schema.users.id, displayName: schema.users.displayName })
          .from(schema.users),
        this.#db
          .select()
          .from(schema.taskWorkloadSnapshots)
          .where(eq(schema.taskWorkloadSnapshots.projectId, projectId)),
        this.#db
          .select({
            taskId: schema.artifacts.taskId,
            workId: schema.artifacts.workId,
            stageColumnId: schema.artifacts.stageColumnId,
          })
          .from(schema.artifacts)
          .where(
            and(eq(schema.artifacts.projectId, projectId), isNull(schema.artifacts.deletedAt)),
          ),
        this.#loadProjectRuleContext(projectId),
        this.#db
          .select()
          .from(schema.workloadAliases)
          .where(eq(schema.workloadAliases.projectId, projectId)),
      ]);

    const aliasByName = new Map<string, AliasTarget>(
      aliasRows.map((a) => [
        a.aliasName.trim(),
        { targetUserId: a.targetUserId, targetDisplayName: a.targetDisplayName },
      ]),
    );

    const tasksWithArtifact = new Set<string>();
    const worksWithArtifact = new Set<string>();
    const stageColsWithArtifactByTask = new Map<string, Set<string>>();
    for (const a of artifactRows) {
      if (a.taskId) {
        tasksWithArtifact.add(a.taskId);
        if (a.stageColumnId) {
          const set = stageColsWithArtifactByTask.get(a.taskId) ?? new Set<string>();
          set.add(a.stageColumnId);
          stageColsWithArtifactByTask.set(a.taskId, set);
        }
      } else if (a.workId) {
        worksWithArtifact.add(a.workId);
      }
    }

    const ruleConfigByWsId = new Map<string, WorkloadRuleConfig>();
    const includedWsIds: string[] = [];
    for (const w of wsRows) {
      const { config } = this.#resolveWorksheetRuleFromContext(w, ruleCtx);
      ruleConfigByWsId.set(w.id, config);
      if (filter?.worksheetId && w.id !== filter.worksheetId) {
        continue;
      }
      if (config.category !== 'excluded') {
        includedWsIds.push(w.id);
      }
    }

    const [taskRows, cellRows] =
      includedWsIds.length > 0
        ? await Promise.all([
            this.#db
              .select()
              .from(schema.tasks)
              .where(
                and(
                  eq(schema.tasks.projectId, projectId),
                  inArray(schema.tasks.worksheetId, includedWsIds),
                  isNull(schema.tasks.deletedAt),
                ),
              )
              .orderBy(ascC(schema.tasks.sortOrder), asc(schema.tasks.id)),
            this.#db
              .select()
              .from(schema.stageCells)
              .where(
                and(
                  eq(schema.stageCells.projectId, projectId),
                  inArray(schema.stageCells.worksheetId, includedWsIds),
                ),
              ),
          ])
        : [[], []];

    const wsById = new Map(wsRows.map((w) => [w.id, w]));
    const workById = new Map(workRows.map((w) => [w.id, w]));
    const colById = new Map(colRows.map((c) => [c.id, c]));
    const colsByWs = new Map<string, typeof colRows>();
    for (const c of colRows) {
      const list = colsByWs.get(c.worksheetId) ?? [];
      list.push(c);
      colsByWs.set(c.worksheetId, list);
    }
    const userById = new Map(userRows.map((u) => [u.id, u.displayName]));
    const userIdByName = new Map(userRows.map((u) => [u.displayName, u.id]));
    const snapshotByTaskId = new Map(snapshotRows.map((s) => [s.taskId, s]));
    const cellsByTask = new Map<string, typeof cellRows>();
    for (const sc of cellRows) {
      const list = cellsByTask.get(sc.taskId) ?? [];
      list.push(sc);
      cellsByTask.set(sc.taskId, list);
    }

    const byCategoryMap = new Map<
      Exclude<WorkloadCategory, 'excluded'>,
      WorkloadCategoryOverviewDto
    >(
      TRACKED_CATEGORIES.map((c) => [
        c,
        { category: c, total: 0, autoOk: 0, aiNeeded: 0, missingSource: 0, manual: 0 },
      ]),
    );

    const peopleMap = new Map<string, PersonWorkloadSummaryDto>();
    const getOrCreatePerson = (id: AssigneeIdentity): PersonWorkloadSummaryDto => {
      let row = peopleMap.get(id.personKey);
      if (!row) {
        row = {
          personKey: id.personKey,
          userId: id.userId,
          displayName: id.displayName,
          avTimingMin: 0,
          avTransMin: 0,
          avProofMin: 0,
          avPostMin: 0,
          comicTransPages: 0,
          comicTransPieces: 0,
          comicProofPages: 0,
          comicProofPieces: 0,
          comicTypesetPages: 0,
          comicTypesetPieces: 0,
          magTransJpChars: 0,
          magTransCnChars: 0,
          magProofJpChars: 0,
          magProofCnChars: 0,
          magTypesetPages: 0,
          songTransCount: 0,
          songTransMin: 0,
          songTransJpChars: 0,
          songTransCnChars: 0,
          songProofCount: 0,
          songProofMin: 0,
          songProofJpChars: 0,
          songProofCnChars: 0,
          weeklyPieces: 0,
        };
        peopleMap.set(id.personKey, row);
      }
      return row;
    };

    const items: TaskWorkloadItemDto[] = [];
    let autoOk = 0;
    let aiNeeded = 0;
    let missingSource = 0;
    let manual = 0;
    let undatedExcludedCount = 0;
    const hasDateFilter = Boolean(filter?.from || filter?.to);

    for (const task of taskRows) {
      const ws = wsById.get(task.worksheetId);
      if (!ws) continue;
      const ruleConfig = ruleConfigByWsId.get(ws.id);
      if (!ruleConfig) continue;

      const isArchive = isArchiveFreeWorksheet(ws.name);
      if (isArchive && isArchiveLegendRow(task.title, task.customValues)) continue;
      const work = task.workId ? workById.get(task.workId) : undefined;
      const effPub =
        isArchive || task.publishStatus === 'published' || work?.publishStatus === 'published';
      const snap = snapshotByTaskId.get(task.id);
      const hasArtifact =
        tasksWithArtifact.has(task.id) ||
        (task.workId ? worksWithArtifact.has(task.workId) : false);
      const taskCells = !isArchive ? (cellsByTask.get(task.id) ?? []) : [];
      const mountedStageCols = stageColsWithArtifactByTask.get(task.id);
      const hasDoneOrMountedStage =
        !isArchive &&
        taskCells.some(
          (c) =>
            Array.isArray(c.assignees) &&
            c.assignees.length > 0 &&
            (c.status === 'done' || mountedStageCols?.has(c.columnId)),
        );

      if (!snap?.manualOverride) {
        if (ruleConfig.includeMode === 'published_only') {
          if (!effPub) continue;
        } else if (ruleConfig.includeMode === 'published_or_artifact') {
          if (!effPub && !hasArtifact) continue;
        } else {
          // published_or_done
          if (!effPub && !hasDoneOrMountedStage) continue;
        }
      }

      const category = snap?.category ?? ruleConfig.category;
      if (category === 'excluded') continue;
      if (filter?.category && filter.category !== category) continue;

      const publishedAt = task.publishedAt ?? work?.publishedAt ?? null;
      if (hasDateFilter) {
        if (!publishedAt) {
          undatedExcludedCount++;
          continue;
        }
        if (filter?.from && publishedAt < filter.from) continue;
        if (filter?.to && publishedAt > filter.to) continue;
      }

      const status: WorkloadSnapshotStatus = snap?.status ?? 'missing_source';
      const durationSec = snap?.durationSec ?? 0;
      const durationMin = Number((durationSec / 60).toFixed(2));
      const cnChars = snap?.cnChars ?? 0;
      const jpChars = snap?.jpChars ?? 0;
      const pageCount = snap?.pageCount ?? 0;

      // Resolve stage assignees with alias normalization & dedup within each standard stage
      const stageAssigneesByStd = new Map<StandardWorkloadStage, AssigneeIdentity[]>();
      const addAssignee = (st: StandardWorkloadStage, id: AssigneeIdentity) => {
        const normalized = applyAliasNormalization(id, aliasByName, userById, userIdByName);
        const list = stageAssigneesByStd.get(st) ?? [];
        if (!list.some((x) => x.personKey === normalized.personKey)) {
          list.push(normalized);
          stageAssigneesByStd.set(st, list);
        }
      };

      const effectiveStageRule: WorkloadRuleConfig =
        category === ruleConfig.category
          ? ruleConfig
          : { ...ruleConfig, category, stageMappings: {} };

      if (!isArchive) {
        const restrictToDoneOrMounted =
          !effPub && !snap?.manualOverride && ruleConfig.includeMode === 'published_or_done';
        for (const sc of taskCells) {
          if (
            restrictToDoneOrMounted &&
            sc.status !== 'done' &&
            !mountedStageCols?.has(sc.columnId)
          ) {
            continue;
          }
          const col = colById.get(sc.columnId);
          if (!col) continue;
          const st = resolveStageForRule(effectiveStageRule, col.name);
          if (!st) continue;
          const assignees = Array.isArray(sc.assignees) ? sc.assignees : [];
          for (const a of assignees) {
            const identity = resolveAssigneeIdentity(a, userById, userIdByName);
            if (identity) {
              addAssignee(st, identity);
            } else {
              this.#logger.warn(
                { taskId: task.id, columnId: sc.columnId },
                'skipping malformed assignee entry in workload summary',
              );
            }
          }
        }
      } else {
        const cv = task.customValues ?? {};
        for (const col of colsByWs.get(ws.id) ?? []) {
          const st = resolveStageForRule(effectiveStageRule, col.name);
          if (!st) continue;
          for (const name of splitFreeTextNames(cv[col.id])) {
            const matchedUid = userIdByName.get(name) ?? null;
            addAssignee(st, {
              personKey: matchedUid ? `u:${matchedUid}` : `t:${name}`,
              userId: matchedUid,
              displayName: name,
            });
          }
        }
      }

      // Overview counters
      const catOverview = byCategoryMap.get(category);
      if (catOverview) {
        catOverview.total++;
        if (status === 'auto_ok') catOverview.autoOk++;
        else if (status === 'ai_needed') catOverview.aiNeeded++;
        else if (status === 'missing_source') catOverview.missingSource++;
        else if (status === 'manual') catOverview.manual++;
      }
      if (status === 'auto_ok') autoOk++;
      else if (status === 'ai_needed') aiNeeded++;
      else if (status === 'missing_source') missingSource++;
      else if (status === 'manual') manual++;

      // Aggregate per person (supporting per-stage metric overrides)
      const stageOverrides = snap?.stageOverrides ?? {};

      for (const [st, people] of stageAssigneesByStd.entries()) {
        const n = people.length;
        if (n === 0) continue;
        const ov = stageOverrides[st];
        const stageDurationSec = ov?.durationSec ?? durationSec;
        const stageExactMin = stageDurationSec / 60;
        const stageJpChars = ov?.jpChars ?? jpChars;
        const stageCnChars = ov?.cnChars ?? cnChars;
        const stagePageCount = ov?.pageCount ?? pageCount;

        for (const p of people) {
          const agg = getOrCreatePerson(p);
          if (category === 'av') {
            if (st === 'timing') agg.avTimingMin += stageExactMin / n;
            else if (st === 'trans') agg.avTransMin += stageExactMin / n;
            else if (st === 'proof') agg.avProofMin += stageExactMin / n;
            else if (st === 'post') agg.avPostMin += stageExactMin / n;
          } else if (category === 'comic') {
            if (st === 'trans') {
              agg.comicTransPages += stagePageCount / n;
              agg.comicTransPieces += 1;
            } else if (st === 'proof') {
              agg.comicProofPages += stagePageCount / n;
              agg.comicProofPieces += 1;
            } else if (st === 'typeset') {
              agg.comicTypesetPages += stagePageCount / n;
              agg.comicTypesetPieces += 1;
            }
          } else if (category === 'magazine') {
            if (st === 'trans') {
              agg.magTransJpChars += stageJpChars / n;
              agg.magTransCnChars += stageCnChars / n;
            } else if (st === 'proof') {
              agg.magProofJpChars += stageJpChars / n;
              agg.magProofCnChars += stageCnChars / n;
            } else if (st === 'typeset') {
              agg.magTypesetPages += stagePageCount / n;
            }
          } else if (category === 'song') {
            if (st === 'trans') {
              agg.songTransCount += 1;
              agg.songTransMin += stageExactMin / n;
              agg.songTransJpChars += stageJpChars / n;
              agg.songTransCnChars += stageCnChars / n;
            } else if (st === 'proof') {
              agg.songProofCount += 1;
              agg.songProofMin += stageExactMin / n;
              agg.songProofJpChars += stageJpChars / n;
              agg.songProofCnChars += stageCnChars / n;
            }
          } else if (category === 'weekly' && st === 'weekly_part') {
            agg.weeklyPieces += 1;
          }
        }
      }

      const stageAssigneesDto: Record<string, string[]> = {};
      for (const [st, people] of stageAssigneesByStd.entries()) {
        stageAssigneesDto[st] = people.map((p) => p.displayName);
      }

      items.push({
        taskId: task.id,
        worksheetId: ws.id,
        worksheetName: ws.name,
        workId: work?.id ?? null,
        workTitle: work?.name ?? null,
        title: task.title,
        publishedAt,
        publishUrl: task.publishUrl ?? work?.publishUrl ?? null,
        category,
        status,
        durationSec,
        durationMin,
        cnChars,
        jpChars,
        pageCount,
        stageOverrides,
        stageAssignees: stageAssigneesDto,
        evidence: snap?.evidence ?? [],
        aiReasons: snap?.aiReasons ?? [],
        missingReasons: snap?.missingReasons ?? (snap ? [] : ['尚未计算，请点击重算']),
        manualOverride: snap?.manualOverride ?? false,
        computedAt: snap?.computedAt?.toISOString() ?? null,
      });
    }

    const round1 = (v: number) => Math.round(v * 10) / 10;
    const people = [...peopleMap.values()]
      .map((p) => ({
        ...p,
        avTimingMin: round1(p.avTimingMin),
        avTransMin: round1(p.avTransMin),
        avProofMin: round1(p.avProofMin),
        avPostMin: round1(p.avPostMin),
        comicTransPages: round1(p.comicTransPages),
        comicProofPages: round1(p.comicProofPages),
        comicTypesetPages: round1(p.comicTypesetPages),
        magTransJpChars: Math.round(p.magTransJpChars),
        magTransCnChars: Math.round(p.magTransCnChars),
        magProofJpChars: Math.round(p.magProofJpChars),
        magProofCnChars: Math.round(p.magProofCnChars),
        magTypesetPages: round1(p.magTypesetPages),
        songTransMin: round1(p.songTransMin),
        songTransJpChars: Math.round(p.songTransJpChars),
        songTransCnChars: Math.round(p.songTransCnChars),
        songProofMin: round1(p.songProofMin),
        songProofJpChars: Math.round(p.songProofJpChars),
        songProofCnChars: Math.round(p.songProofCnChars),
      }))
      .sort((a, b) => {
        const scoreA =
          a.avTimingMin +
          a.avTransMin +
          a.avProofMin +
          a.avPostMin +
          a.comicTypesetPages +
          a.comicTransPages +
          a.weeklyPieces * 10 +
          a.songTransCount * 5;
        const scoreB =
          b.avTimingMin +
          b.avTransMin +
          b.avProofMin +
          b.avPostMin +
          b.comicTypesetPages +
          b.comicTransPages +
          b.weeklyPieces * 10 +
          b.songTransCount * 5;
        return scoreB - scoreA;
      });

    return {
      overview: {
        totalTasks: items.length,
        autoOk,
        aiNeeded,
        missingSource,
        manual,
        aiConfigured: Boolean(this.#config.workloadAiApiKey),
        undatedExcludedCount,
        byCategory: TRACKED_CATEGORIES.flatMap((c) => {
          const item = byCategoryMap.get(c);
          return item ? [item] : [];
        }),
      },
      people,
      tasks: items,
    };
  }
}
