import path from 'node:path';
import type {
  PersonWorkloadSummaryDto,
  RecomputeWorkloadResponse,
  TaskWorkloadItemDto,
  UpdateTaskWorkloadBody,
  WorkloadCategory,
  WorkloadCategoryOverviewDto,
  WorkloadSnapshotStatus,
  WorkloadSummaryResponse,
} from '@nw/shared';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { Config } from '../config.js';
import { type Db, schema } from '../db/index.js';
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
  isArchiveFreeWorksheet,
  isArchiveLegendRow,
  isImageFilename,
  mapStageColumnToStandard,
  parseAssText,
  parseDocxBuffer,
  parseDurationSec,
  parsePlainText,
  parseSrtText,
  parseTitlePageRange,
  parseTitleTimeRangeSec,
  parseZipImageCount,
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

interface ParsedAttachment {
  filename: string;
  ext: string;
  cnChars: number;
  jpChars: number;
  durationSec: number;
  imageCount: number;
  fromWork: boolean;
}

export interface AssigneeIdentity {
  personKey: string;
  userId: string | null;
  displayName: string;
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

  async #parseMountedAttachments(
    projectId: string,
    taskId: string,
    workId: string | null,
  ): Promise<ParsedAttachment[]> {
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

    if (arts.length === 0) return [];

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

      if (isImageFilename(filename)) {
        parsed.push({
          filename,
          ext,
          cnChars: 0,
          jpChars: 0,
          durationSec: 0,
          imageCount: 1,
          fromWork,
        });
        continue;
      }

      if (!['.ass', '.srt', '.txt', '.docx', '.zip'].includes(ext)) {
        continue;
      }

      const loc = ver ? locByVersionId.get(ver.id) : undefined;
      const blob = loc?.blobId ? blobById.get(loc.blobId) : undefined;
      if (!blob || blob.sizeBytes > MAX_PARSE_BYTES) continue;

      const buf = await this.#storage.getObjectBuffer(blob.r2Key, MAX_PARSE_BYTES);
      if (!buf) continue;

      try {
        if (ext === '.ass') {
          const r = parseAssText(buf.toString('utf8'));
          parsed.push({ filename, ext, ...r, imageCount: 0, fromWork });
        } else if (ext === '.srt') {
          const r = parseSrtText(buf.toString('utf8'));
          parsed.push({ filename, ext, ...r, imageCount: 0, fromWork });
        } else if (ext === '.txt') {
          const r = parsePlainText(buf.toString('utf8'));
          parsed.push({ filename, ext, ...r, durationSec: 0, imageCount: 0, fromWork });
        } else if (ext === '.docx') {
          const r = parseDocxBuffer(buf);
          parsed.push({ filename, ext, ...r, durationSec: 0, imageCount: 0, fromWork });
        } else if (ext === '.zip') {
          const count = parseZipImageCount(buf);
          if (count > 0) {
            parsed.push({
              filename,
              ext,
              cnChars: 0,
              jpChars: 0,
              durationSec: 0,
              imageCount: count,
              fromWork,
            });
          }
        }
      } catch (err) {
        this.#logger.warn({ err, filename, taskId }, 'failed to parse attachment for workload');
      }
    }

    return parsed;
  }

  /**
   * 单任务统计流水线：
   * 1. 检查发布状态与工作表类别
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

    const defaultCategory = classifyWorksheet(ws.name, ws.kind);
    if (defaultCategory === 'excluded') {
      if (existing) {
        await this.#db
          .delete(schema.taskWorkloadSnapshots)
          .where(eq(schema.taskWorkloadSnapshots.taskId, taskId));
      }
      return { status: 'removed' };
    }

    const isArchive = isArchiveFreeWorksheet(ws.name);
    if (isArchive && isArchiveLegendRow(task.title, task.customValues)) {
      if (existing) {
        await this.#db
          .delete(schema.taskWorkloadSnapshots)
          .where(eq(schema.taskWorkloadSnapshots.taskId, taskId));
      }
      return { status: 'removed' };
    }
    const work = task.workId
      ? ((await this.#db.select().from(schema.works).where(eq(schema.works.id, task.workId)))[0] ??
        null)
      : null;

    const effPublished =
      isArchive || task.publishStatus === 'published' || work?.publishStatus === 'published';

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

    const attachments = await this.#parseMountedAttachments(projectId, task.id, work?.id ?? null);

    // 统计与发布状态解耦：只要已发布（含留念表）或挂载了有效附件（含未发布/已搁置），均纳入统计
    if (!effPublished && attachments.length === 0) {
      if (existing) {
        await this.#db
          .delete(schema.taskWorkloadSnapshots)
          .where(eq(schema.taskWorkloadSnapshots.taskId, taskId));
      }
      return { status: 'removed' };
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

    // Extract stage presence & notes
    let category: WorkloadCategory = defaultCategory;
    const stageNotes: string[] = [];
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

    for (const sc of cells) {
      const col = colById.get(sc.columnId);
      if (col && sc.note.trim()) {
        stageNotes.push(`${col.name}: ${sc.note.trim()}`);
      }
    }

    const textAttachments = attachments.filter((a) =>
      ['.ass', '.srt', '.txt', '.docx'].includes(a.ext),
    );
    if (textAttachments.length > 1 && (category === 'magazine' || category === 'song')) {
      aiReasons.push(`多候选附件(${textAttachments.length}个)需确认终稿`);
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
    if (aiReasons.length > 0 && this.#config.workloadAiApiKey) {
      const candidates: AiJudgeAttachmentCandidate[] = textAttachments.map((a, idx) => ({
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
          defaultCategory,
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

    // Aggregate attachment metrics
    let docCnChars = 0;
    let docJpChars = 0;
    let artDurationSec = 0;
    let artDurationFromWork = false;
    let artImageCount = 0;

    const selectedTextAttachment =
      selectedTextIdx !== null ? textAttachments[selectedTextIdx] : undefined;
    const chosenTextAttachments = selectedTextAttachment
      ? [selectedTextAttachment]
      : textAttachments;

    for (const a of chosenTextAttachments) {
      if (a.ext === '.ass' || a.ext === '.srt') {
        if (category === 'magazine' || category === 'song') {
          docCnChars = Math.max(docCnChars, a.cnChars);
          docJpChars = Math.max(docJpChars, a.jpChars);
        }
        if (a.durationSec > artDurationSec) {
          artDurationSec = a.durationSec;
          artDurationFromWork = a.fromWork;
        }
        if (category === 'av') {
          evidence.push(`字幕附件[${a.filename}]: ${(a.durationSec / 60).toFixed(1)}分`);
        } else {
          evidence.push(
            `字幕附件[${a.filename}]: ${a.jpChars}日/${a.cnChars}中/${(a.durationSec / 60).toFixed(1)}分`,
          );
        }
      } else {
        docCnChars = Math.max(docCnChars, a.cnChars);
        docJpChars = Math.max(docJpChars, a.jpChars);
        evidence.push(`文稿附件[${a.filename}]: ${a.jpChars}日/${a.cnChars}中`);
      }
    }

    for (const a of attachments) {
      if (a.imageCount > 0) {
        artImageCount += a.imageCount;
      }
    }
    if (artImageCount > 0) {
      evidence.push(`图片/图包附件: ${artImageCount}张`);
    }

    // Duration extraction
    const durCol = cols.find((c) => c.name === '时长');
    const rawDurVal = durCol ? customValues[durCol.id] : null;
    const titleRangeSec = parseTitleTimeRangeSec(task.title);

    let durationSec = 0;
    if (titleRangeSec > 0) {
      durationSec = titleRangeSec;
      evidence.push(`标题时间段: ${(durationSec / 60).toFixed(1)}分`);
    } else if (rawDurVal && parseDurationSec(rawDurVal) > 0) {
      durationSec = parseDurationSec(rawDurVal);
      evidence.push(`时长列[${rawDurVal}]: ${(durationSec / 60).toFixed(1)}分`);
    } else {
      // 独立视频优先取 B 站视频真实时长（避免片头空镜/遮罩占位导致字幕时长失真）；
      // 若多个任务共用同一个合集 BV，优先取各自任务级字幕有效时长，无字幕时按同 BV 任务数均分
      let bvSec: number | null = null;
      let bvid: string | null = null;
      let sameBvidCount = 1;
      if (this.#config.workloadFetchExternal && (category === 'av' || category === 'song')) {
        bvid = extractBvid(effUrl);
        if (bvid) {
          bvSec = await fetchBiliVideoDurationSec(bvid);
          if (bvSec && bvSec > 0) {
            const wsTasks = await this.#db
              .select({ id: schema.tasks.id, publishUrl: schema.tasks.publishUrl })
              .from(schema.tasks)
              .where(
                and(
                  eq(schema.tasks.projectId, projectId),
                  eq(schema.tasks.worksheetId, task.worksheetId),
                  isNull(schema.tasks.deletedAt),
                ),
              );
            const shared = wsTasks.filter(
              (t) => t.publishUrl && extractBvid(t.publishUrl) === bvid,
            ).length;
            if (shared > sameBvidCount) {
              sameBvidCount = shared;
            }
          }
        }
      }

      const isSharedCollectionBv =
        (work && !task.publishUrl?.trim() && workTaskCount > 1) || sameBvidCount > 1;

      if (bvSec && bvSec > 0 && !isSharedCollectionBv) {
        durationSec = bvSec;
        evidence.push(`B站视频(${bvid}): ${(durationSec / 60).toFixed(1)}分`);
      } else if (artDurationSec > 0 && !artDurationFromWork) {
        durationSec = artDurationSec;
        evidence.push(`字幕时间戳: ${(durationSec / 60).toFixed(1)}分`);
      } else if (bvSec && bvSec > 0 && isSharedCollectionBv) {
        const divisor = Math.max(sameBvidCount, workTaskCount, 1);
        durationSec = Math.round(bvSec / divisor);
        evidence.push(`合集B站(${bvid})均分/${divisor}段: ${(durationSec / 60).toFixed(1)}分`);
      } else if (artDurationSec > 0) {
        if (artDurationFromWork && workTaskCount > 1) {
          durationSec = Math.round(artDurationSec / workTaskCount);
          evidence.push(`作品全场字幕均分/${workTaskCount}段: ${(durationSec / 60).toFixed(1)}分`);
        } else {
          durationSec = artDurationSec;
          evidence.push(`字幕时间戳: ${(durationSec / 60).toFixed(1)}分`);
        }
      }
    }

    // Page count extraction
    const cntCol = cols.find((c) => c.name === '张数' || c.name === '页数');
    const rawCntVal = cntCol ? customValues[cntCol.id] : null;
    let pageCount = 0;
    if (rawCntVal && /^\d+$/.test(rawCntVal.trim())) {
      pageCount = Number(rawCntVal.trim());
      evidence.push(`张数列: ${pageCount}张`);
    } else if (artImageCount > 0) {
      pageCount = artImageCount;
    } else if (category === 'comic' && this.#config.workloadFetchExternal) {
      const dynId = extractBiliDynamicId(effUrl);
      if (dynId) {
        const picCnt = await fetchBiliDynamicPicCount(dynId);
        if (picCnt && picCnt > 0) {
          pageCount = picCnt;
          evidence.push(`B站动态(${dynId}): ${pageCount}张`);
        }
      }
    } else if (category === 'magazine') {
      const titlePages = parseTitlePageRange(task.title);
      if (titlePages > 0) {
        pageCount = titlePages;
        evidence.push(`标题页码区间: ${pageCount}张`);
      }
    }

    // Determine active stages for missing-source checks
    const activeStages = new Set<StandardWorkloadStage>();
    if (!isArchive) {
      for (const sc of cells) {
        const col = colById.get(sc.columnId);
        if (!col || !Array.isArray(sc.assignees) || sc.assignees.length === 0) continue;
        const st = mapStageColumnToStandard(category, col.name);
        if (st) activeStages.add(st);
      }
    } else {
      for (const col of cols) {
        const st = mapStageColumnToStandard(category, col.name);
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
        missingReasons.push('缺文稿(.docx/.txt)算日中字数');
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

    const now = new Date();
    await this.#db
      .insert(schema.taskWorkloadSnapshots)
      .values({
        taskId: task.id,
        projectId,
        worksheetId: ws.id,
        category,
        status,
        durationSec,
        cnChars,
        jpChars,
        pageCount,
        evidence,
        aiReasons,
        missingReasons,
        manualOverride: false,
        computedAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: schema.taskWorkloadSnapshots.taskId,
        set: {
          worksheetId: ws.id,
          category,
          status,
          durationSec,
          cnChars,
          jpChars,
          pageCount,
          evidence,
          aiReasons,
          missingReasons,
          manualOverride: false,
          computedAt: now,
          updatedAt: now,
        },
      });

    return { status };
  }

  async recomputeProject(projectId: string): Promise<RecomputeWorkloadResponse> {
    const wsRows = await this.#db
      .select()
      .from(schema.worksheets)
      .where(and(eq(schema.worksheets.projectId, projectId), isNull(schema.worksheets.deletedAt)));

    const includedWsIds = wsRows
      .filter((w) => classifyWorksheet(w.name, w.kind) !== 'excluded')
      .map((w) => w.id);

    if (includedWsIds.length === 0) {
      return { processed: 0, autoOk: 0, aiNeeded: 0, missingSource: 0, skippedManual: 0 };
    }

    const [taskRows, workRows, artifactRows] = await Promise.all([
      this.#db
        .select({
          id: schema.tasks.id,
          worksheetId: schema.tasks.worksheetId,
          workId: schema.tasks.workId,
          publishStatus: schema.tasks.publishStatus,
        })
        .from(schema.tasks)
        .where(
          and(
            eq(schema.tasks.projectId, projectId),
            inArray(schema.tasks.worksheetId, includedWsIds),
            isNull(schema.tasks.deletedAt),
          ),
        ),
      this.#db
        .select({ id: schema.works.id, publishStatus: schema.works.publishStatus })
        .from(schema.works)
        .where(eq(schema.works.projectId, projectId)),
      this.#db
        .select({
          taskId: schema.artifacts.taskId,
          workId: schema.artifacts.workId,
        })
        .from(schema.artifacts)
        .where(and(eq(schema.artifacts.projectId, projectId), isNull(schema.artifacts.deletedAt))),
    ]);

    const wsById = new Map(wsRows.map((w) => [w.id, w]));
    const workById = new Map(workRows.map((w) => [w.id, w]));
    const tasksWithArtifact = new Set<string>();
    const worksWithArtifact = new Set<string>();
    for (const a of artifactRows) {
      if (a.taskId) tasksWithArtifact.add(a.taskId);
      if (a.workId && !a.taskId) worksWithArtifact.add(a.workId);
    }

    const result: RecomputeWorkloadResponse = {
      processed: 0,
      autoOk: 0,
      aiNeeded: 0,
      missingSource: 0,
      skippedManual: 0,
    };

    for (const t of taskRows) {
      const ws = wsById.get(t.worksheetId);
      if (!ws) continue;
      const wk = t.workId ? workById.get(t.workId) : undefined;
      const isPub =
        isArchiveFreeWorksheet(ws.name) ||
        t.publishStatus === 'published' ||
        wk?.publishStatus === 'published';
      const hasArtifact =
        tasksWithArtifact.has(t.id) || (t.workId ? worksWithArtifact.has(t.workId) : false);
      if (!isPub && !hasArtifact) continue;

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

    const now = new Date();
    const category = body.category ?? existing?.category ?? classifyWorksheet(ws.name, ws.kind);
    const durationSec = body.durationSec ?? existing?.durationSec ?? 0;
    const cnChars = body.cnChars ?? existing?.cnChars ?? 0;
    const jpChars = body.jpChars ?? existing?.jpChars ?? 0;
    const pageCount = body.pageCount ?? existing?.pageCount ?? 0;
    const evidence = [
      ...(existing?.evidence ?? []).filter((e) => !e.startsWith('手动修正')),
      '手动修正',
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
          evidence,
          aiReasons: [],
          missingReasons: [],
          manualOverride: true,
          updatedAt: now,
        },
      });
  }

  async getWorkloadSummary(
    projectId: string,
    filter?: { from?: string; to?: string; category?: WorkloadCategory },
  ): Promise<WorkloadSummaryResponse> {
    const [wsRows, workRows, colRows, userRows, snapshotRows, artifactRows] = await Promise.all([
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
        .where(and(eq(schema.artifacts.projectId, projectId), isNull(schema.artifacts.deletedAt))),
    ]);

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

    const includedWsIds = wsRows
      .filter((w) => classifyWorksheet(w.name, w.kind) !== 'excluded')
      .map((w) => w.id);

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
              ),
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

    for (const task of taskRows) {
      const ws = wsById.get(task.worksheetId);
      if (!ws) continue;
      const isArchive = isArchiveFreeWorksheet(ws.name);
      if (isArchive && isArchiveLegendRow(task.title, task.customValues)) continue;
      const work = task.workId ? workById.get(task.workId) : undefined;
      const effPub =
        isArchive || task.publishStatus === 'published' || work?.publishStatus === 'published';
      const snap = snapshotByTaskId.get(task.id);
      const hasArtifact =
        tasksWithArtifact.has(task.id) ||
        (task.workId ? worksWithArtifact.has(task.workId) : false);
      if (!effPub && !hasArtifact && !snap?.manualOverride) continue;

      const category = snap?.category ?? classifyWorksheet(ws.name, ws.kind);
      if (category === 'excluded') continue;

      const publishedAt = task.publishedAt ?? work?.publishedAt ?? null;
      if (filter?.from && publishedAt && publishedAt < filter.from) continue;
      if (filter?.to && publishedAt && publishedAt > filter.to) continue;
      if (filter?.category && filter.category !== category) continue;

      const status: WorkloadSnapshotStatus = snap?.status ?? 'missing_source';
      const durationSec = snap?.durationSec ?? 0;
      const durationMin = Number((durationSec / 60).toFixed(2));
      const cnChars = snap?.cnChars ?? 0;
      const jpChars = snap?.jpChars ?? 0;
      const pageCount = snap?.pageCount ?? 0;

      // Resolve stage assignees with dedup within each standard stage
      const stageAssigneesByStd = new Map<StandardWorkloadStage, AssigneeIdentity[]>();
      const addAssignee = (st: StandardWorkloadStage, id: AssigneeIdentity) => {
        const list = stageAssigneesByStd.get(st) ?? [];
        if (!list.some((x) => x.personKey === id.personKey)) {
          list.push(id);
          stageAssigneesByStd.set(st, list);
        }
      };

      if (!isArchive) {
        const taskCells = cellsByTask.get(task.id) ?? [];
        const mountedStageCols = stageColsWithArtifactByTask.get(task.id);
        const hasStageScopedQualification =
          !effPub &&
          taskCells.some(
            (c) =>
              Array.isArray(c.assignees) &&
              c.assignees.length > 0 &&
              (c.status === 'done' || mountedStageCols?.has(c.columnId)),
          );
        for (const sc of taskCells) {
          if (
            hasStageScopedQualification &&
            sc.status !== 'done' &&
            !mountedStageCols?.has(sc.columnId)
          ) {
            continue;
          }
          const col = colById.get(sc.columnId);
          if (!col) continue;
          const st = mapStageColumnToStandard(category, col.name);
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
          const st = mapStageColumnToStandard(category, col.name);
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

      // Aggregate per person
      const exactMin = durationSec / 60;

      for (const [st, people] of stageAssigneesByStd.entries()) {
        const n = people.length;
        if (n === 0) continue;
        for (const p of people) {
          const agg = getOrCreatePerson(p);
          if (category === 'av') {
            if (st === 'timing') agg.avTimingMin += exactMin / n;
            else if (st === 'trans') agg.avTransMin += exactMin / n;
            else if (st === 'proof') agg.avProofMin += exactMin / n;
            else if (st === 'post') agg.avPostMin += exactMin / n;
          } else if (category === 'comic') {
            if (st === 'trans') {
              agg.comicTransPages += pageCount / n;
              agg.comicTransPieces += 1;
            } else if (st === 'proof') {
              agg.comicProofPages += pageCount / n;
              agg.comicProofPieces += 1;
            } else if (st === 'typeset') {
              agg.comicTypesetPages += pageCount / n;
              agg.comicTypesetPieces += 1;
            }
          } else if (category === 'magazine') {
            if (st === 'trans') {
              agg.magTransJpChars += jpChars / n;
              agg.magTransCnChars += cnChars / n;
            } else if (st === 'proof') {
              agg.magProofJpChars += jpChars / n;
              agg.magProofCnChars += cnChars / n;
            } else if (st === 'typeset') {
              agg.magTypesetPages += pageCount / n;
            }
          } else if (category === 'song') {
            if (st === 'trans') {
              agg.songTransCount += 1;
              agg.songTransMin += exactMin / n;
              agg.songTransJpChars += jpChars / n;
              agg.songTransCnChars += cnChars / n;
            } else if (st === 'proof') {
              agg.songProofCount += 1;
              agg.songProofMin += exactMin / n;
              agg.songProofJpChars += jpChars / n;
              agg.songProofCnChars += cnChars / n;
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
