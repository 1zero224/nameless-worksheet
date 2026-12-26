import type {
  WorkloadCategory,
  WorkloadDurationSource,
  WorkloadPageSource,
  WorkloadRuleConfig,
  WorkloadSnapshotStatus,
  WorkloadStandardStage,
  WorkloadTextSource,
} from '@nw/shared';

export const ACTIVE_WORKLOAD_CATEGORIES: Array<Exclude<WorkloadCategory, 'excluded'>> = [
  'av',
  'comic',
  'magazine',
  'song',
  'weekly',
];

export const ALL_WORKLOAD_CATEGORIES: WorkloadCategory[] = [
  'av',
  'comic',
  'magazine',
  'song',
  'weekly',
  'excluded',
];

export const WORKLOAD_STANDARD_STAGE_LABELS: Record<WorkloadStandardStage, string> = {
  timing: '时轴',
  trans: '翻译',
  proof: '校对',
  post: '后期',
  typeset: '嵌字',
  weekly_part: '周报参与制作',
};

export const WORKLOAD_DURATION_SOURCE_OPTIONS: Array<{
  value: WorkloadDurationSource;
  label: string;
  hint: string;
}> = [
  { value: 'title_range', label: '标题时间段', hint: '如 0:00:00 - 0:30:00' },
  { value: 'duration_col', label: '工作表时长列', hint: '读取已有「时长」自定义列' },
  { value: 'bili_video', label: 'B站视频时长', hint: '按 publishUrl 中的 BV 号获取时长' },
  { value: 'subtitle', label: '字幕文件时长', hint: '解析挂载的 .ass / .srt 最大时间戳' },
];

export const WORKLOAD_TEXT_SOURCE_OPTIONS: Array<{
  value: WorkloadTextSource;
  label: string;
  hint: string;
}> = [
  { value: 'docx', label: 'Word 文档 (.docx)', hint: '提取段落文本并区分日文/中文字数' },
  { value: 'txt', label: '纯文本 (.txt)', hint: '按行区分日文/中文字数' },
  { value: 'md', label: 'Markdown (.md)', hint: '去除标记后统计日文/中文字数' },
  { value: 'subtitle', label: '字幕文稿 (.ass/.srt)', hint: '去除特效标签与注释后统计字数' },
];

export const WORKLOAD_PAGE_SOURCE_OPTIONS: Array<{
  value: WorkloadPageSource;
  label: string;
  hint: string;
}> = [
  { value: 'page_col', label: '工作表张数/页数列', hint: '读取已有「张数/页数」自定义列' },
  { value: 'images_zip', label: '图包/图片附件', hint: '统计 .zip 内或直接挂载的图片张数' },
  { value: 'bili_dynamic', label: 'B站动态图片数', hint: '从 publishUrl 对应动态获取图片数' },
  { value: 'title_page_range', label: '标题页码区间', hint: '如 (006--046)' },
];

export function statusBadgeVariant(
  status: WorkloadSnapshotStatus,
): 'success' | 'warning' | 'danger' | 'default' {
  if (status === 'auto_ok') return 'success';
  if (status === 'ai_needed') return 'warning';
  if (status === 'missing_source') return 'danger';
  return 'default';
}

export function formatMinutes(min: number): string {
  if (!Number.isFinite(min) || min === 0) return '0';
  return Number.isInteger(min) ? String(min) : min.toFixed(1);
}

export function formatInt(n: number): string {
  if (!Number.isFinite(n)) return '0';
  return Math.round(n).toLocaleString('zh-CN');
}

export function formatWorkloadMetricByCategory(item: {
  category: WorkloadCategory;
  durationMin: number;
  jpChars: number;
  cnChars: number;
  pageCount: number;
}): string {
  if (item.category === 'av') {
    return `${formatMinutes(item.durationMin)} 分`;
  }
  if (item.category === 'comic') {
    return `${formatInt(item.pageCount)} 张`;
  }
  if (item.category === 'magazine') {
    return `日 ${formatInt(item.jpChars)} 字 · 中 ${formatInt(item.cnChars)} 字 · ${formatInt(item.pageCount)} 页`;
  }
  if (item.category === 'song') {
    return `日 ${formatInt(item.jpChars)} 字 · 中 ${formatInt(item.cnChars)} 字 · ${formatMinutes(item.durationMin)} 分`;
  }
  if (item.category === 'weekly') {
    return '1 篇';
  }
  return '不计入统计';
}

export function createDefaultRuleConfig(category: WorkloadCategory = 'av'): WorkloadRuleConfig {
  if (category === 'comic') {
    return {
      category: 'comic',
      includeMode: 'published_or_done',
      stageMappings: {},
      durationSources: [],
      textSources: [],
      pageSources: ['page_col', 'images_zip', 'bili_dynamic'],
      multiAttachmentStrategy: 'prefer_proofread',
      dedupSameSizeAttachments: true,
      ignoreUnmappedStageNotes: true,
    };
  }
  if (category === 'magazine') {
    return {
      category: 'magazine',
      includeMode: 'published_or_done',
      stageMappings: {},
      durationSources: [],
      textSources: ['docx', 'txt', 'md', 'subtitle'],
      pageSources: ['page_col', 'title_page_range', 'images_zip'],
      multiAttachmentStrategy: 'prefer_proofread',
      dedupSameSizeAttachments: true,
      ignoreUnmappedStageNotes: true,
    };
  }
  if (category === 'song') {
    return {
      category: 'song',
      includeMode: 'published_or_done',
      stageMappings: {},
      durationSources: ['duration_col', 'bili_video', 'subtitle'],
      textSources: ['docx', 'txt', 'md', 'subtitle'],
      pageSources: [],
      multiAttachmentStrategy: 'prefer_proofread',
      dedupSameSizeAttachments: true,
      ignoreUnmappedStageNotes: true,
    };
  }
  if (category === 'weekly') {
    return {
      category: 'weekly',
      includeMode: 'published_or_done',
      stageMappings: {},
      durationSources: [],
      textSources: [],
      pageSources: [],
      multiAttachmentStrategy: 'prefer_proofread',
      dedupSameSizeAttachments: true,
      ignoreUnmappedStageNotes: true,
    };
  }
  if (category === 'excluded') {
    return {
      category: 'excluded',
      includeMode: 'published_only',
      stageMappings: {},
      durationSources: [],
      textSources: [],
      pageSources: [],
      multiAttachmentStrategy: 'prefer_proofread',
      dedupSameSizeAttachments: true,
      ignoreUnmappedStageNotes: true,
    };
  }
  return {
    category: 'av',
    includeMode: 'published_or_done',
    stageMappings: {},
    durationSources: ['title_range', 'duration_col', 'bili_video', 'subtitle'],
    textSources: [],
    pageSources: [],
    multiAttachmentStrategy: 'prefer_proofread',
    dedupSameSizeAttachments: true,
    ignoreUnmappedStageNotes: true,
  };
}
