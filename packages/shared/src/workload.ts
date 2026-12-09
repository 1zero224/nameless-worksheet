export type WorkloadCategory = 'av' | 'comic' | 'magazine' | 'song' | 'weekly' | 'excluded';

export type WorkloadSnapshotStatus = 'auto_ok' | 'ai_needed' | 'missing_source' | 'manual';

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
  avTransCnChars: number;
  avProofMin: number;
  avProofCnChars: number;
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
  manualOverride?: boolean;
}

export interface RecomputeWorkloadResponse {
  processed: number;
  autoOk: number;
  aiNeeded: number;
  missingSource: number;
  skippedManual: number;
}
