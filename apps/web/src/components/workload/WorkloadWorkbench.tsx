import {
  type TaskWorkloadItemDto,
  WORKLOAD_STATUS_LABELS,
  type WorkloadCategory,
  type WorkloadRulePreviewResponse,
  type WorkloadSnapshotStatus,
  type WorkloadStandardStage,
  type WorkloadWorksheetBindingDto,
} from '@nw/shared';
import {
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  ExternalLink,
  Eye,
  FolderOpen,
  Layers,
  Play,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { Alert, Badge, Button, Card, cn, Input } from '@/components/ui/primitives.js';
import {
  formatWorkloadMetricByCategory,
  statusBadgeVariant,
  WORKLOAD_STANDARD_STAGE_LABELS,
} from './constants.js';

export type WorkbenchStatusFilter = 'all' | WorkloadSnapshotStatus;

export interface WorkbenchRow {
  taskId: string;
  title: string;
  workId: string | null;
  workTitle: string | null;
  publishedAt: string | null;
  publishUrl: string | null;
  category: WorkloadCategory;
  status: WorkloadSnapshotStatus;
  prevStatus: WorkloadSnapshotStatus | null;
  durationSec: number;
  durationMin: number;
  prevDurationMin: number | null;
  jpChars: number;
  prevJpChars: number | null;
  cnChars: number;
  prevCnChars: number | null;
  pageCount: number;
  prevPageCount: number | null;
  stageAssignees: Record<string, string[]>;
  selectedFiles: string[];
  evidence: string[];
  aiReasons: string[];
  missingReasons: string[];
  warnings: string[];
  manualOverride: boolean;
  hasDiff: boolean;
  sourceItem: TaskWorkloadItemDto | null;
}

interface WorkGroup {
  key: string;
  workId: string | null;
  title: string;
  isUngrouped: boolean;
  rows: WorkbenchRow[];
  publishedAt: string | null;
  publishUrl: string | null;
  category: WorkloadCategory;
  totalDurationMin: number;
  totalJpChars: number;
  totalCnChars: number;
  totalPageCount: number;
  autoOkCount: number;
  aiNeededCount: number;
  missingCount: number;
  manualCount: number;
  diffCount: number;
}

function formatStageAssigneesSummary(stageAssignees: Record<string, string[]>): Array<{
  stage: string;
  names: string;
}> {
  const out: Array<{ stage: string; names: string }> = [];
  for (const [key, list] of Object.entries(stageAssignees)) {
    if (!list || list.length === 0) continue;
    const label = WORKLOAD_STANDARD_STAGE_LABELS[key as WorkloadStandardStage] ?? key;
    out.push({ stage: label, names: list.join('、') });
  }
  return out;
}

function formatGroupSubtotal(group: {
  category: WorkloadCategory;
  rowsCount: number;
  totalDurationMin: number;
  totalJpChars: number;
  totalCnChars: number;
  totalPageCount: number;
}): string {
  const roundedMin = Math.round(group.totalDurationMin * 10) / 10;
  if (group.category === 'av') {
    return roundedMin > 0 ? `${roundedMin} 分` : '0 分';
  }
  if (group.category === 'comic') {
    return `${group.totalPageCount} 张`;
  }
  if (group.category === 'magazine') {
    const parts: string[] = [];
    if (group.totalJpChars > 0 || group.totalCnChars > 0) {
      parts.push(
        `${group.totalJpChars.toLocaleString()}日 / ${group.totalCnChars.toLocaleString()}中`,
      );
    }
    if (group.totalPageCount > 0) {
      parts.push(`${group.totalPageCount} 张`);
    }
    return parts.length > 0 ? parts.join(' · ') : '0 字';
  }
  if (group.category === 'song') {
    const parts: string[] = [];
    if (group.totalJpChars > 0 || group.totalCnChars > 0) {
      parts.push(
        `${group.totalJpChars.toLocaleString()}日 / ${group.totalCnChars.toLocaleString()}中`,
      );
    }
    if (roundedMin > 0) {
      parts.push(`${roundedMin} 分`);
    }
    return parts.length > 0 ? parts.join(' · ') : '0 字';
  }
  if (group.category === 'weekly') {
    return `${group.rowsCount} 篇`;
  }
  return '不计入';
}

function WorkbenchMetricCell({
  row,
  isPreviewMode,
}: {
  row: WorkbenchRow;
  isPreviewMode: boolean;
}) {
  const currentText = formatWorkloadMetricByCategory(row);

  if (!isPreviewMode) {
    return (
      <span className="whitespace-nowrap text-[13px] font-semibold tabular-nums text-zinc-900">
        {currentText}
      </span>
    );
  }

  const prevMetric =
    row.prevDurationMin !== null ||
    row.prevJpChars !== null ||
    row.prevCnChars !== null ||
    row.prevPageCount !== null
      ? formatWorkloadMetricByCategory({
          category: row.category,
          durationMin: row.prevDurationMin ?? 0,
          jpChars: row.prevJpChars ?? 0,
          cnChars: row.prevCnChars ?? 0,
          pageCount: row.prevPageCount ?? 0,
        })
      : null;

  const valueChanged =
    (row.prevDurationMin !== null && row.prevDurationMin !== row.durationMin) ||
    (row.prevJpChars !== null && row.prevJpChars !== row.jpChars) ||
    (row.prevCnChars !== null && row.prevCnChars !== row.cnChars) ||
    (row.prevPageCount !== null && row.prevPageCount !== row.pageCount);

  if (valueChanged && prevMetric !== null) {
    return (
      <div className="inline-flex flex-wrap items-center gap-1 rounded-[3px] bg-blue-100/80 px-2 py-0.5 text-xs font-semibold tabular-nums text-blue-900">
        <span className="line-through opacity-65">{prevMetric}</span>
        <ArrowRight className="h-3 w-3 shrink-0" />
        <span>{currentText}</span>
      </div>
    );
  }

  return (
    <span className="whitespace-nowrap text-[13px] font-semibold tabular-nums text-zinc-900">
      {currentText}
    </span>
  );
}

export interface WorkloadWorkbenchProps {
  selectedWorksheetId: string;
  selectedBinding: WorkloadWorksheetBindingDto | null;
  allRows: WorkbenchRow[];
  filteredRows: WorkbenchRow[];
  statusCounts: Record<WorkbenchStatusFilter, number>;
  changedCount: number;
  statusFilter: WorkbenchStatusFilter;
  onStatusFilterChange: (next: WorkbenchStatusFilter) => void;
  search: string;
  onSearchChange: (next: string) => void;
  isPreviewMode: boolean;
  previewResult: WorkloadRulePreviewResponse | null;
  onlyShowChanged: boolean;
  onOnlyShowChangedChange: (next: boolean) => void;
  onExitPreview: () => void;
  onRunPreview: () => void;
  previewPending: boolean;
  onRecomputeWorksheet: () => void;
  recomputePending: boolean;
  isLoading: boolean;
  errorMessage: string | null;
  activeDrawerTaskId: string | null;
  onSelectTask: (taskId: string) => void;
}

export function WorkloadWorkbench({
  selectedWorksheetId,
  selectedBinding,
  allRows,
  filteredRows,
  statusCounts,
  changedCount,
  statusFilter,
  onStatusFilterChange,
  search,
  onSearchChange,
  isPreviewMode,
  previewResult,
  onlyShowChanged,
  onOnlyShowChangedChange,
  onExitPreview,
  onRunPreview,
  previewPending,
  onRecomputeWorksheet,
  recomputePending,
  isLoading,
  errorMessage,
  activeDrawerTaskId,
  onSelectTask,
}: WorkloadWorkbenchProps) {
  const [collapsedGroupKeys, setCollapsedGroupKeys] = useState<Set<string>>(() => new Set());

  const workGroups = useMemo<WorkGroup[]>(() => {
    const map = new Map<string, WorkGroup>();
    const order: WorkGroup[] = [];

    for (const row of filteredRows) {
      const hasWork = Boolean(row.workId || row.workTitle?.trim());
      const key = row.workId
        ? `work:${row.workId}`
        : row.workTitle?.trim()
          ? `title:${row.workTitle.trim()}`
          : '__ungrouped__';

      let group = map.get(key);
      if (!group) {
        group = {
          key,
          workId: row.workId,
          title: hasWork ? row.workTitle?.trim() || '未命名作品' : '未分组任务',
          isUngrouped: !hasWork,
          rows: [],
          publishedAt: row.publishedAt,
          publishUrl: row.publishUrl,
          category: row.category,
          totalDurationMin: 0,
          totalJpChars: 0,
          totalCnChars: 0,
          totalPageCount: 0,
          autoOkCount: 0,
          aiNeededCount: 0,
          missingCount: 0,
          manualCount: 0,
          diffCount: 0,
        };
        map.set(key, group);
        order.push(group);
      }

      group.rows.push(row);
      if (!group.publishedAt && row.publishedAt) group.publishedAt = row.publishedAt;
      if (!group.publishUrl && row.publishUrl) group.publishUrl = row.publishUrl;
      group.totalDurationMin += row.durationMin;
      group.totalJpChars += row.jpChars;
      group.totalCnChars += row.cnChars;
      group.totalPageCount += row.pageCount;
      if (row.status === 'auto_ok') group.autoOkCount += 1;
      else if (row.status === 'ai_needed') group.aiNeededCount += 1;
      else if (row.status === 'missing_source') group.missingCount += 1;
      else if (row.status === 'manual') group.manualCount += 1;
      if (row.hasDiff) group.diffCount += 1;
    }

    return order;
  }, [filteredRows]);

  const sheetSubtotal = useMemo(() => {
    if (filteredRows.length === 0) return null;
    const category = filteredRows[0]?.category ?? 'av';
    let totalDurationMin = 0;
    let totalJpChars = 0;
    let totalCnChars = 0;
    let totalPageCount = 0;
    for (const r of filteredRows) {
      totalDurationMin += r.durationMin;
      totalJpChars += r.jpChars;
      totalCnChars += r.cnChars;
      totalPageCount += r.pageCount;
    }
    return formatGroupSubtotal({
      category,
      rowsCount: filteredRows.length,
      totalDurationMin,
      totalJpChars,
      totalCnChars,
      totalPageCount,
    });
  }, [filteredRows]);

  const allCollapsed =
    workGroups.length > 0 && workGroups.every((g) => collapsedGroupKeys.has(g.key));

  const toggleGroup = (key: string) => {
    setCollapsedGroupKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleAllGroups = () => {
    if (allCollapsed) {
      setCollapsedGroupKeys(new Set());
    } else {
      setCollapsedGroupKeys(new Set(workGroups.map((g) => g.key)));
    }
  };

  return (
    <Card className="space-y-4 p-4 sm:p-5" data-testid="workload-workbench-panel">
      {/* 核对台标题与操作栏 */}
      <div className="flex flex-col gap-3 border-b border-black/[0.06] pb-3.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-zinc-950">
              {selectedBinding ? selectedBinding.worksheetName : '单表核对台'}
            </h2>
            {selectedBinding && (
              <Badge variant={selectedBinding.isExplicit ? 'default' : 'muted'}>
                规则：{selectedBinding.ruleSetName}
              </Badge>
            )}
            {filteredRows.length > 0 && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-zinc-100 px-2.5 py-0.5 text-xs font-medium text-zinc-700 tabular-nums">
                <span>{workGroups.length} 个作品</span>
                <span className="text-zinc-300">·</span>
                <span>{filteredRows.length} 条任务</span>
                {sheetSubtotal && (
                  <>
                    <span className="text-zinc-300">·</span>
                    <span className="font-semibold text-zinc-900">合计 {sheetSubtotal}</span>
                  </>
                )}
              </span>
            )}
          </div>
          <p className="text-xs text-zinc-500">
            按「作品 →
            任务」分组展示核算结果；点击任意任务即可从右侧滑出详情抽屉原地修改字段、工序或附件。
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {workGroups.length > 1 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="workload-toggle-all-groups-btn"
              onClick={toggleAllGroups}
              className="gap-1.5 text-zinc-600"
            >
              {allCollapsed ? (
                <>
                  <ChevronsUpDown className="h-3.5 w-3.5" />
                  全部展开
                </>
              ) : (
                <>
                  <ChevronsDownUp className="h-3.5 w-3.5" />
                  全部折叠
                </>
              )}
            </Button>
          )}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            data-testid="workload-workbench-recompute-btn"
            disabled={recomputePending || !selectedWorksheetId}
            onClick={onRecomputeWorksheet}
            className="gap-1.5"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', recomputePending && 'animate-spin')} />
            {recomputePending ? '重算中…' : '重算本表'}
          </Button>
          <Button
            type="button"
            size="sm"
            data-testid="workload-workbench-preview-btn"
            disabled={previewPending || !selectedWorksheetId}
            onClick={onRunPreview}
            className="gap-1.5"
          >
            <Play className="h-3.5 w-3.5" />
            {previewPending ? '试跑中…' : '试跑预览'}
          </Button>
        </div>
      </div>

      {/* 试跑预览模式叠加横幅 */}
      {isPreviewMode && previewResult && (
        <div
          data-testid="workload-preview-banner"
          className="flex flex-col gap-2.5 rounded-[4px] border border-blue-200 bg-blue-50/85 px-3.5 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex flex-wrap items-center gap-2" data-testid="workload-preview-summary">
            <span className="inline-flex items-center gap-1 font-semibold text-blue-950">
              <Eye className="h-3.5 w-3.5 text-blue-600" />
              试跑预览模式（不落库）
            </span>
            <span className="text-blue-300">·</span>
            <span className="font-medium text-blue-900">{previewResult.worksheetName}</span>
            <span className="text-blue-800">
              总计 <strong>{previewResult.totalTasks}</strong> 条
            </span>
            <Badge variant="success">自动完成 {previewResult.autoOk}</Badge>
            <Badge variant="warning">待 AI 复核 {previewResult.aiNeeded}</Badge>
            <Badge variant="danger">缺来源 {previewResult.missingSource}</Badge>
            <Badge variant="default">已手动 {previewResult.manual}</Badge>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-1.5 font-medium text-blue-900 cursor-pointer">
              <input
                type="checkbox"
                data-testid="workload-preview-only-changed-toggle"
                checked={onlyShowChanged}
                onChange={(e) => onOnlyShowChangedChange(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-blue-300 accent-blue-700"
              />
              <span>仅看有变动 ({changedCount})</span>
            </label>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="workload-preview-exit-btn"
              onClick={onExitPreview}
              className="h-7 px-2.5 text-xs"
            >
              退出预览
            </Button>
          </div>
        </div>
      )}

      {/* 状态筛选胶囊 + 关键词搜索 */}
      {selectedWorksheetId && (
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['all', '全部'],
                ['auto_ok', '自动完成'],
                ['ai_needed', '待复核'],
                ['missing_source', '缺来源'],
                ['manual', '手动锁定'],
              ] as const
            ).map(([key, label]) => {
              const active = statusFilter === key;
              return (
                <button
                  key={key}
                  type="button"
                  data-testid={`workload-workbench-status-${key}`}
                  onClick={() => onStatusFilterChange(key)}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors cursor-pointer',
                    active
                      ? 'bg-zinc-900 text-white'
                      : 'bg-zinc-100 text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-950',
                  )}
                >
                  <span>{label}</span>
                  <span
                    className={cn(
                      'rounded-full px-1.5 text-[10px] tabular-nums',
                      active ? 'bg-white/20 text-white' : 'bg-white text-zinc-500',
                    )}
                  >
                    {statusCounts[key]}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
            <Input
              data-testid="workload-workbench-search"
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="搜索作品、任务、负责人、证据…"
              aria-label="搜索核对台任务"
              className="h-8 pr-7 pl-8 text-xs"
            />
            {search && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                aria-label="清空搜索"
                className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-zinc-400 hover:text-zinc-700 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* 核对台内容：按「作品 → 任务」分组展示 */}
      {!selectedWorksheetId ? (
        <div className="rounded-[4px] border border-dashed border-black/[0.12] bg-zinc-50/50 px-4 py-10 text-center text-xs text-zinc-500">
          请先在上方选择一张工作表以加载核对台数据。
        </div>
      ) : isLoading && !isPreviewMode ? (
        <p className="py-10 text-center text-xs text-zinc-500">正在加载工作表核算数据…</p>
      ) : errorMessage && !isPreviewMode ? (
        <Alert variant="error">{errorMessage}</Alert>
      ) : filteredRows.length === 0 ? (
        <div className="rounded-[4px] border border-dashed border-black/[0.12] bg-zinc-50/50 px-4 py-10 text-center text-xs text-zinc-500">
          {allRows.length === 0
            ? '当前工作表下暂无纳入统计的任务（若刚修改规则或补充了附件，可点击「重算本表」）'
            : '当前筛选条件下没有匹配的任务'}
        </div>
      ) : (
        <div
          className="space-y-3"
          data-testid={isPreviewMode ? 'workload-preview-table' : undefined}
        >
          <div className="space-y-3" data-testid="workload-workbench-table">
            {workGroups.map((group) => {
              const collapsed = collapsedGroupKeys.has(group.key);
              const subtotalText = formatGroupSubtotal({
                category: group.category,
                rowsCount: group.rows.length,
                totalDurationMin: group.totalDurationMin,
                totalJpChars: group.totalJpChars,
                totalCnChars: group.totalCnChars,
                totalPageCount: group.totalPageCount,
              });
              const hasIssues = group.aiNeededCount > 0 || group.missingCount > 0;

              return (
                <section
                  key={group.key}
                  data-testid="workload-work-group"
                  className={cn(
                    'overflow-hidden rounded-[6px] border transition-colors',
                    isPreviewMode && group.diffCount > 0
                      ? 'border-blue-200 bg-white'
                      : hasIssues
                        ? 'border-amber-200/90 bg-white'
                        : 'border-black/[0.09] bg-white',
                  )}
                >
                  {/* 作品分组头 */}
                  <div
                    className={cn(
                      'flex flex-col gap-2 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between',
                      isPreviewMode && group.diffCount > 0
                        ? 'bg-blue-50/60'
                        : hasIssues
                          ? 'bg-amber-50/45'
                          : 'bg-zinc-50/80',
                      !collapsed && 'border-b border-black/[0.06]',
                    )}
                  >
                    <button
                      type="button"
                      data-testid="workload-work-group-toggle"
                      onClick={() => toggleGroup(group.key)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
                    >
                      {collapsed ? (
                        <ChevronRight className="h-4 w-4 shrink-0 text-zinc-400" />
                      ) : (
                        <ChevronDown className="h-4 w-4 shrink-0 text-zinc-500" />
                      )}
                      {group.isUngrouped ? (
                        <Layers className="h-4 w-4 shrink-0 text-zinc-400" />
                      ) : (
                        <FolderOpen className="h-4 w-4 shrink-0 text-zinc-600" />
                      )}
                      <span className="truncate text-sm font-semibold text-zinc-950">
                        {group.title}
                      </span>
                      <span className="shrink-0 rounded-full bg-black/[0.06] px-2 py-0.5 text-[11px] font-medium text-zinc-600 tabular-nums">
                        {group.rows.length} 条任务
                      </span>
                      {group.publishedAt && (
                        <span className="hidden shrink-0 text-xs tabular-nums text-zinc-500 md:inline">
                          {group.publishedAt.slice(0, 10)}
                        </span>
                      )}
                    </button>

                    <div className="flex shrink-0 flex-wrap items-center gap-2 pl-6 sm:pl-0">
                      {isPreviewMode && group.diffCount > 0 && (
                        <Badge variant="default">变动 {group.diffCount}</Badge>
                      )}
                      {group.aiNeededCount > 0 && (
                        <Badge variant="warning">待复核 {group.aiNeededCount}</Badge>
                      )}
                      {group.missingCount > 0 && (
                        <Badge variant="danger">缺来源 {group.missingCount}</Badge>
                      )}
                      <span className="rounded-[3px] border border-black/[0.08] bg-white px-2 py-0.5 text-xs font-semibold tabular-nums text-zinc-900">
                        小计：{subtotalText}
                      </span>
                    </div>
                  </div>

                  {/* 作品下的任务列表 */}
                  {!collapsed && (
                    <div className="divide-y divide-black/[0.05]">
                      {group.rows.map((row) => {
                        const statusChanged =
                          isPreviewMode && row.prevStatus !== null && row.prevStatus !== row.status;
                        const hasWarnings =
                          row.warnings.length > 0 ||
                          row.aiReasons.length > 0 ||
                          row.missingReasons.length > 0;
                        const assigneeEntries = formatStageAssigneesSummary(row.stageAssignees);
                        const isSelected = activeDrawerTaskId === row.taskId;

                        return (
                          <div
                            key={row.taskId}
                            data-testid="workload-workbench-row"
                            className={cn(
                              'group relative grid grid-cols-1 gap-2.5 px-4 py-3 text-left transition-colors hover:bg-zinc-50/90 md:grid-cols-12 md:items-start md:gap-4',
                              isSelected && 'bg-indigo-50/65 hover:bg-indigo-50/80',
                              !isSelected && isPreviewMode && row.hasDiff && 'bg-blue-50/35',
                              !isSelected &&
                                !(isPreviewMode && row.hasDiff) &&
                                hasWarnings &&
                                'bg-amber-50/20',
                            )}
                          >
                            {/* 整行点击热区（语义化 button，外链按钮通过 z-10 置顶） */}
                            <button
                              type="button"
                              aria-label={`查看并编辑任务「${row.title}」`}
                              onClick={() => onSelectTask(row.taskId)}
                              className="absolute inset-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-zinc-900"
                            />

                            {/* 左侧树状归属指示条 */}
                            <span
                              aria-hidden="true"
                              className={cn(
                                'pointer-events-none absolute top-2 bottom-2 left-1.5 w-0.5 rounded-full transition-colors',
                                isSelected
                                  ? 'bg-indigo-500'
                                  : row.status === 'missing_source'
                                    ? 'bg-red-300'
                                    : row.status === 'ai_needed'
                                      ? 'bg-amber-300'
                                      : 'bg-zinc-200 group-hover:bg-zinc-400',
                              )}
                            />

                            {/* 列 1（5/12）：任务标题 + 日期/链接 + 负责人 */}
                            <div className="pointer-events-none relative min-w-0 space-y-1.5 pl-1 md:col-span-5">
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                <span className="text-[13px] font-medium text-zinc-950 break-words group-hover:underline">
                                  {row.title}
                                </span>
                                {row.publishedAt && (
                                  <span className="text-[11px] tabular-nums text-zinc-400">
                                    {row.publishedAt.slice(0, 10)}
                                  </span>
                                )}
                                {row.publishUrl && (
                                  <a
                                    href={row.publishUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    aria-label={`打开「${row.title}」发布链接`}
                                    onClick={(e) => e.stopPropagation()}
                                    className="pointer-events-auto relative z-10 inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[11px] text-zinc-500 hover:bg-black/[0.06] hover:text-zinc-900"
                                  >
                                    <ExternalLink className="h-3 w-3" />
                                    <span className="hidden sm:inline">链接</span>
                                  </a>
                                )}
                              </div>

                              {assigneeEntries.length > 0 ? (
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {assigneeEntries.map((entry) => (
                                    <span
                                      key={entry.stage}
                                      className="inline-flex max-w-full items-center gap-1 rounded-[3px] bg-zinc-100/90 px-1.5 py-0.5 text-[11px] text-zinc-700"
                                    >
                                      <span className="shrink-0 text-zinc-400">{entry.stage}</span>
                                      <span className="truncate font-medium text-zinc-800">
                                        {entry.names}
                                      </span>
                                    </span>
                                  ))}
                                </div>
                              ) : (
                                <div className="text-[11px] text-zinc-400">无工序负责人</div>
                              )}
                            </div>

                            {/* 列 2（3/12）：算值结果 + 统计状态 */}
                            <div className="flex flex-wrap items-center gap-2 pl-1 md:col-span-3 md:flex-col md:items-start md:gap-1.5 md:pl-0">
                              <WorkbenchMetricCell row={row} isPreviewMode={isPreviewMode} />
                              <div className="flex flex-wrap items-center gap-1">
                                {statusChanged && row.prevStatus ? (
                                  <div className="inline-flex items-center gap-1">
                                    <Badge variant="muted">
                                      {WORKLOAD_STATUS_LABELS[row.prevStatus]}
                                    </Badge>
                                    <ArrowRight className="h-3 w-3 text-zinc-400" />
                                    <Badge variant={statusBadgeVariant(row.status)}>
                                      {WORKLOAD_STATUS_LABELS[row.status]}
                                    </Badge>
                                  </div>
                                ) : (
                                  <Badge variant={statusBadgeVariant(row.status)}>
                                    {WORKLOAD_STATUS_LABELS[row.status]}
                                  </Badge>
                                )}
                              </div>
                            </div>

                            {/* 列 3（4/12）：命中来源 / 证据 / 异常说明 */}
                            <div className="min-w-0 space-y-1 pl-1 text-xs md:col-span-4 md:pl-0">
                              {row.selectedFiles.length > 0 && (
                                <div className="text-[11px] font-medium text-zinc-800 break-all">
                                  命中文件：{row.selectedFiles.join('、')}
                                </div>
                              )}
                              {row.evidence.length > 0 ? (
                                <div className="text-[11px] leading-relaxed text-zinc-500 break-words">
                                  {row.evidence.join('；')}
                                </div>
                              ) : (
                                !hasWarnings && <div className="text-[11px] text-zinc-400">—</div>
                              )}
                              {row.warnings.length > 0 && (
                                <div className="flex items-start gap-1 rounded-[3px] bg-amber-100/80 px-2 py-1 text-[11px] text-amber-900">
                                  <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                                  <span className="break-words">{row.warnings.join('；')}</span>
                                </div>
                              )}
                              {row.aiReasons.length > 0 && (
                                <div className="rounded-[3px] bg-amber-50 px-2 py-1 text-[11px] text-amber-800 break-words">
                                  待复核：{row.aiReasons.join('；')}
                                </div>
                              )}
                              {row.missingReasons.length > 0 && (
                                <div className="rounded-[3px] bg-red-50 px-2 py-1 text-[11px] text-red-700 break-words">
                                  缺来源：{row.missingReasons.join('；')}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        </div>
      )}
    </Card>
  );
}
