export type WorkloadCategory = 'av' | 'comic' | 'magazine' | 'song' | 'weekly' | 'excluded';

export type WorkloadSnapshotStatus = 'auto_ok' | 'ai_needed' | 'missing_source' | 'manual';

export type WorkloadIncludeMode = 'published_or_done' | 'published_only' | 'published_or_artifact';

export type WorkloadDurationSource = 'title_range' | 'duration_col' | 'bili_video' | 'subtitle';

export type WorkloadTextSource = 'txt' | 'docx' | 'md' | 'subtitle';

export type WorkloadPageSource = 'page_col' | 'images_zip' | 'bili_dynamic' | 'title_page_range';

export type WorkloadMultiAttachmentStrategy = 'ai_needed' | 'latest' | 'prefer_proofread';

export type WorkloadStandardStage =
  | 'timing'
  | 'trans'
  | 'proof'
  | 'post'
  | 'typeset'
  | 'weekly_part';

export interface WorkloadStageMetricOverride {
  durationSec?: number;
  cnChars?: number;
  jpChars?: number;
  pageCount?: number;
}

export type WorkloadStageOverrides = Partial<
  Record<WorkloadStandardStage, WorkloadStageMetricOverride>
>;

export const WORKLOAD_CATEGORY_LABELS: Record<WorkloadCategory, string> = {
  av: '音视频',
  comic: '漫画',
  magazine: '杂志/访谈',
  song: '歌曲',
  weekly: '周报',
  excluded: '不计入统计',
};

export const WORKLOAD_STATUS_LABELS: Record<WorkloadSnapshotStatus, string> = {
  auto_ok: '自动完成',
  ai_needed: '待 AI 复核',
  missing_source: '缺附件/链接',
  manual: '已手动修正',
};

export const WORKLOAD_INCLUDE_MODE_LABELS: Record<WorkloadIncludeMode, string> = {
  published_or_done: '已发布或已完成/有附件工序',
  published_only: '仅已发布任务',
  published_or_artifact: '已发布或有任意附件',
};

export const WORKLOAD_MULTI_ATTACHMENT_STRATEGY_LABELS: Record<
  WorkloadMultiAttachmentStrategy,
  string
> = {
  prefer_proofread: '优先选校对/终稿',
  latest: '取最新上传',
  ai_needed: '标记待 AI 复核',
};

export interface WorkloadRuleConfig {
  category: WorkloadCategory;
  includeMode: WorkloadIncludeMode;
  stageMappings: Record<string, WorkloadStandardStage>;
  durationSources: WorkloadDurationSource[];
  textSources: WorkloadTextSource[];
  pageSources: WorkloadPageSource[];
  multiAttachmentStrategy: WorkloadMultiAttachmentStrategy;
  dedupSameSizeAttachments: boolean;
  ignoreUnmappedStageNotes: boolean;
}

export interface WorkloadRuleSetDto {
  id: string;
  name: string;
  description: string;
  isBuiltin: boolean;
  config: WorkloadRuleConfig;
  boundWorksheetIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface WorkloadWorksheetBindingDto {
  worksheetId: string;
  worksheetName: string;
  worksheetKind: 'task' | 'free';
  ruleSetId: string;
  ruleSetName: string;
  isExplicit: boolean;
}

export interface WorkloadRuleSetsResponse {
  ruleSets: WorkloadRuleSetDto[];
  bindings: WorkloadWorksheetBindingDto[];
}

export interface WorkloadRulePreviewItemDto {
  taskId: string;
  title: string;
  workId: string | null;
  workTitle: string | null;
  publishedAt: string | null;
  status: WorkloadSnapshotStatus;
  prevStatus: WorkloadSnapshotStatus | null;
  durationMin: number;
  prevDurationMin: number | null;
  jpChars: number;
  prevJpChars: number | null;
  cnChars: number;
  prevCnChars: number | null;
  pageCount: number;
  prevPageCount: number | null;
  selectedFiles: string[];
  evidence: string[];
  aiReasons: string[];
  missingReasons: string[];
  warnings: string[];
}

export interface WorkloadRulePreviewResponse {
  worksheetId: string;
  worksheetName: string;
  ruleSetId: string;
  ruleSetName: string;
  totalTasks: number;
  autoOk: number;
  aiNeeded: number;
  missingSource: number;
  manual: number;
  items: WorkloadRulePreviewItemDto[];
}

export interface WorkloadAliasDto {
  id: string;
  aliasName: string;
  targetDisplayName: string;
  targetUserId: string | null;
  createdAt: string;
}

export interface CreateWorkloadRuleSetBody {
  name: string;
  description?: string;
  config: WorkloadRuleConfig;
}

export interface UpdateWorkloadRuleSetBody {
  name?: string;
  description?: string;
  config?: WorkloadRuleConfig;
}

export interface BindWorksheetWorkloadRuleBody {
  ruleSetId: string | null;
}

export interface PreviewWorkloadRuleBody {
  ruleSetId: string;
  worksheetId: string;
  configOverride?: WorkloadRuleConfig;
}

export interface CreateWorkloadAliasBody {
  aliasName: string;
  targetDisplayName: string;
  targetUserId?: string | null;
}

export interface RecomputeWorkloadBody {
  taskId?: string;
  worksheetId?: string;
  ruleSetId?: string;
}

export interface TaskWorkloadItemDto {
  taskId: string;
  worksheetId: string;
  worksheetName: string;
  workId: string | null;
  workTitle: string | null;
  title: string;
  publishedAt: string | null;
  publishUrl: string | null;
  category: WorkloadCategory;
  status: WorkloadSnapshotStatus;
  durationSec: number;
  durationMin: number;
  cnChars: number;
  jpChars: number;
  pageCount: number;
  stageOverrides: WorkloadStageOverrides;
  stageAssignees: Record<string, string[]>;
  evidence: string[];
  aiReasons: string[];
  missingReasons: string[];
  manualOverride: boolean;
  computedAt: string | null;
}

export interface PersonWorkloadSummaryDto {
  personKey: string;
  userId: string | null;
  displayName: string;
  avTimingMin: number;
  avTransMin: number;
  avProofMin: number;
  avPostMin: number;
  comicTransPages: number;
  comicTransPieces: number;
  comicProofPages: number;
  comicProofPieces: number;
  comicTypesetPages: number;
  comicTypesetPieces: number;
  magTransJpChars: number;
  magTransCnChars: number;
  magProofJpChars: number;
  magProofCnChars: number;
  magTypesetPages: number;
  songTransCount: number;
  songTransMin: number;
  songTransJpChars: number;
  songTransCnChars: number;
  songProofCount: number;
  songProofMin: number;
  songProofJpChars: number;
  songProofCnChars: number;
  weeklyPieces: number;
}

export interface WorkloadCategoryOverviewDto {
  category: Exclude<WorkloadCategory, 'excluded'>;
  total: number;
  autoOk: number;
  aiNeeded: number;
  missingSource: number;
  manual: number;
}

export interface WorkloadSummaryResponse {
  overview: {
    totalTasks: number;
    autoOk: number;
    aiNeeded: number;
    missingSource: number;
    manual: number;
    aiConfigured: boolean;
    undatedExcludedCount: number;
    byCategory: WorkloadCategoryOverviewDto[];
  };
  people: PersonWorkloadSummaryDto[];
  tasks: TaskWorkloadItemDto[];
}

export interface UpdateTaskWorkloadBody {
  category?: WorkloadCategory;
  durationSec?: number;
  cnChars?: number;
  jpChars?: number;
  pageCount?: number;
  stageOverrides?: WorkloadStageOverrides;
  manualOverride?: boolean;
}

export interface RecomputeWorkloadResponse {
  processed: number;
  autoOk: number;
  aiNeeded: number;
  missingSource: number;
  skippedManual: number;
}
