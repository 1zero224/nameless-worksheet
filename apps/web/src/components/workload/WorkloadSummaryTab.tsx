import {
  type PersonWorkloadSummaryDto,
  type RecomputeWorkloadResponse,
  type TaskWorkloadItemDto,
  WORKLOAD_CATEGORY_LABELS,
  WORKLOAD_STATUS_LABELS,
  type WorkloadCategory,
  type WorkloadSnapshotStatus,
  type WorkloadSummaryResponse,
} from '@nw/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Pencil,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { ApiError, apiFetch } from '@/api/client.js';
import { queryKeys } from '@/api/keys.js';
import { useToast } from '@/components/ui/overlays.js';
import { Alert, Badge, Button, Card, cn, Input } from '@/components/ui/primitives.js';
import { SelectField } from '@/components/ui/select.js';
import {
  ACTIVE_WORKLOAD_CATEGORIES,
  formatInt,
  formatMinutes,
  statusBadgeVariant,
} from './constants.js';
import { TaskManualEditDialog } from './TaskManualEditDialog.js';

type DatePreset = 'all' | '2026' | '2025' | '2024' | 'custom';
type ActiveCategory = Exclude<WorkloadCategory, 'excluded'>;
type TaskStatusFilter = 'all' | WorkloadSnapshotStatus;

function hasAnyCategoryValue(p: PersonWorkloadSummaryDto, cat: ActiveCategory): boolean {
  if (cat === 'av') {
    return p.avTimingMin > 0 || p.avTransMin > 0 || p.avProofMin > 0 || p.avPostMin > 0;
  }
  if (cat === 'comic') {
    return (
      p.comicTransPages > 0 ||
      p.comicTransPieces > 0 ||
      p.comicProofPages > 0 ||
      p.comicProofPieces > 0 ||
      p.comicTypesetPages > 0 ||
      p.comicTypesetPieces > 0
    );
  }
  if (cat === 'magazine') {
    return (
      p.magTransJpChars > 0 ||
      p.magTransCnChars > 0 ||
      p.magProofJpChars > 0 ||
      p.magProofCnChars > 0 ||
      p.magTypesetPages > 0
    );
  }
  if (cat === 'song') {
    return (
      p.songTransCount > 0 ||
      p.songTransMin > 0 ||
      p.songTransJpChars > 0 ||
      p.songTransCnChars > 0 ||
      p.songProofCount > 0 ||
      p.songProofMin > 0 ||
      p.songProofJpChars > 0 ||
      p.songProofCnChars > 0
    );
  }
  return p.weeklyPieces > 0;
}

function personSortScore(p: PersonWorkloadSummaryDto, cat: ActiveCategory): number {
  if (cat === 'av') return p.avTimingMin + p.avTransMin + p.avProofMin + p.avPostMin;
  if (cat === 'comic') {
    return (
      p.comicTransPages +
      p.comicProofPages +
      p.comicTypesetPages +
      (p.comicTransPieces + p.comicProofPieces + p.comicTypesetPieces) * 0.001
    );
  }
  if (cat === 'magazine') {
    return (
      p.magTransJpChars +
      p.magTransCnChars +
      p.magProofJpChars +
      p.magProofCnChars +
      p.magTypesetPages * 10
    );
  }
  if (cat === 'song') {
    return (
      (p.songTransCount + p.songProofCount) * 1000 +
      p.songTransMin +
      p.songProofMin +
      (p.songTransJpChars + p.songTransCnChars + p.songProofJpChars + p.songProofCnChars) * 0.01
    );
  }
  return p.weeklyPieces;
}

function formatTaskMetric(task: TaskWorkloadItemDto): string {
  const parts: string[] = [];
  if (task.durationMin > 0) parts.push(`${formatMinutes(task.durationMin)} 分`);
  if (task.jpChars > 0 || task.cnChars > 0) {
    parts.push(`日 ${formatInt(task.jpChars)} / 中 ${formatInt(task.cnChars)}`);
  }
  if (task.pageCount > 0) parts.push(`${formatInt(task.pageCount)} 张`);
  if (parts.length === 0) {
    return task.category === 'weekly' ? '1 篇' : '—';
  }
  return parts.join(' · ');
}

export function WorkloadSummaryTab() {
  const queryClient = useQueryClient();
  const { pushToast } = useToast();

  // 顶部筛选状态
  const [datePreset, setDatePreset] = useState<DatePreset>('all');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<ActiveCategory | 'all'>('all');

  // 榜单子 Tab 与搜索
  const [boardCategory, setBoardCategory] = useState<ActiveCategory>('av');
  const [personSearch, setPersonSearch] = useState('');

  // 任务明细折叠与筛选
  const [tasksExpanded, setTasksExpanded] = useState(false);
  const [taskStatusFilter, setTaskStatusFilter] = useState<TaskStatusFilter>('all');
  const [taskWorksheetFilter, setTaskWorksheetFilter] = useState<string>('all');
  const [taskSearch, setTaskSearch] = useState('');
  const [editingTask, setEditingTask] = useState<TaskWorkloadItemDto | null>(null);

  const dateRange = useMemo(() => {
    if (datePreset === 'all') return { from: undefined, to: undefined };
    if (datePreset === 'custom') {
      return {
        from: customFrom.trim() || undefined,
        to: customTo.trim() || undefined,
      };
    }
    return {
      from: `${datePreset}-01-01`,
      to: `${datePreset}-12-31`,
    };
  }, [datePreset, customFrom, customTo]);

  const queryParams = useMemo(
    () => ({
      from: dateRange.from,
      to: dateRange.to,
      category: categoryFilter === 'all' ? undefined : categoryFilter,
    }),
    [dateRange, categoryFilter],
  );

  const summaryQuery = useQuery<WorkloadSummaryResponse, ApiError>({
    queryKey: queryKeys.workloadSummary(queryParams),
    queryFn: () => {
      const qs = new URLSearchParams();
      if (queryParams.from) qs.set('from', queryParams.from);
      if (queryParams.to) qs.set('to', queryParams.to);
      if (queryParams.category) qs.set('category', queryParams.category);
      const q = qs.toString();
      return apiFetch<WorkloadSummaryResponse>(`/api/workload/summary${q ? `?${q}` : ''}`);
    },
  });

  const recomputeMutation = useMutation({
    mutationFn: () =>
      apiFetch<RecomputeWorkloadResponse>('/api/workload/recompute', {
        method: 'POST',
        body: {},
      }),
    onSuccess: (res) => {
      pushToast({
        variant: 'success',
        message: `全量重算完成：处理 ${res.processed} 条（自动完成 ${res.autoOk} / 待复核 ${res.aiNeeded} / 缺来源 ${res.missingSource} / 手动跳过 ${res.skippedManual}）`,
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.workloadAll });
    },
    onError: (err) => {
      pushToast({
        variant: 'error',
        message: err instanceof ApiError ? err.message : '全量重算失败',
      });
    },
  });

  const data = summaryQuery.data;
  const overview = data?.overview;
  const people = data?.people ?? [];
  const tasks = data?.tasks ?? [];

  // 如果顶部筛选了特定大类，榜单子 Tab 自动对齐
  const effectiveBoardCategory: ActiveCategory =
    categoryFilter === 'all' ? boardCategory : categoryFilter;

  const peopleCountByCategory = useMemo(() => {
    const counts: Record<ActiveCategory, number> = {
      av: 0,
      comic: 0,
      magazine: 0,
      song: 0,
      weekly: 0,
    };
    for (const p of people) {
      for (const cat of ACTIVE_WORKLOAD_CATEGORIES) {
        if (hasAnyCategoryValue(p, cat)) counts[cat] += 1;
      }
    }
    return counts;
  }, [people]);

  const filteredBoardPeople = useMemo(() => {
    const kw = personSearch.trim().toLowerCase();
    return people
      .filter((p) => {
        if (!hasAnyCategoryValue(p, effectiveBoardCategory)) return false;
        if (kw && !p.displayName.toLowerCase().includes(kw)) return false;
        return true;
      })
      .sort(
        (a, b) =>
          personSortScore(b, effectiveBoardCategory) - personSortScore(a, effectiveBoardCategory),
      );
  }, [people, effectiveBoardCategory, personSearch]);

  const worksheetFilterOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of tasks) {
      if (!map.has(t.worksheetId)) map.set(t.worksheetId, t.worksheetName);
    }
    return [
      { value: 'all', label: '全部工作表' },
      ...Array.from(map.entries()).map(([id, name]) => ({ value: id, label: name })),
    ];
  }, [tasks]);

  const filteredTasks = useMemo(() => {
    const kw = taskSearch.trim().toLowerCase();
    return tasks.filter((t) => {
      if (taskStatusFilter !== 'all' && t.status !== taskStatusFilter) return false;
      if (taskWorksheetFilter !== 'all' && t.worksheetId !== taskWorksheetFilter) return false;
      if (kw) {
        const hitTitle = t.title.toLowerCase().includes(kw);
        const hitWork = (t.workTitle ?? '').toLowerCase().includes(kw);
        const hitWs = t.worksheetName.toLowerCase().includes(kw);
        if (!hitTitle && !hitWork && !hitWs) return false;
      }
      return true;
    });
  }, [tasks, taskStatusFilter, taskWorksheetFilter, taskSearch]);

  const hasDateFilter = Boolean(dateRange.from || dateRange.to);
  const totalCovered = (overview?.autoOk ?? 0) + (overview?.manual ?? 0);
  const totalCoveragePct =
    overview && overview.totalTasks > 0
      ? Math.round((totalCovered / overview.totalTasks) * 100)
      : 0;

  return (
    <div className="space-y-5" data-testid="workload-summary-panel">
      {/* 顶部筛选栏 */}
      <Card className="p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <fieldset
              className="inline-flex flex-wrap rounded-[3px] border border-black/[0.08] bg-zinc-50 p-0.5 text-xs"
              aria-label="统计时间范围"
            >
              {(
                [
                  ['all', '全量'],
                  ['2026', '2026'],
                  ['2025', '2025'],
                  ['2024', '2024'],
                  ['custom', '自定义'],
                ] as const
              ).map(([preset, label]) => (
                <button
                  key={preset}
                  type="button"
                  data-testid={`workload-date-preset-${preset}`}
                  onClick={() => setDatePreset(preset)}
                  className={cn(
                    'rounded-[2px] px-2.5 py-1 font-medium transition-colors cursor-pointer',
                    datePreset === preset
                      ? 'bg-white text-zinc-950 shadow-xs'
                      : 'text-zinc-500 hover:text-zinc-900',
                  )}
                >
                  {label}
                </button>
              ))}
            </fieldset>

            {datePreset === 'custom' && (
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <Input
                  type="date"
                  aria-label="开始日期"
                  value={customFrom}
                  onChange={(e) => setCustomFrom(e.target.value)}
                  className="h-8 w-36 px-2 py-1 text-xs"
                />
                <span className="text-zinc-400">至</span>
                <Input
                  type="date"
                  aria-label="结束日期"
                  value={customTo}
                  onChange={(e) => setCustomTo(e.target.value)}
                  className="h-8 w-36 px-2 py-1 text-xs"
                />
              </div>
            )}

            <SelectField
              aria-label="按统计大类筛选"
              size="sm"
              className="w-36"
              value={categoryFilter}
              onValueChange={(val) => {
                const next = val as ActiveCategory | 'all';
                setCategoryFilter(next);
                if (next !== 'all') setBoardCategory(next);
              }}
              options={[
                { value: 'all', label: '全部大类' },
                ...ACTIVE_WORKLOAD_CATEGORIES.map((c) => ({
                  value: c,
                  label: WORKLOAD_CATEGORY_LABELS[c],
                })),
              ]}
            />
          </div>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="workload-recompute-all-btn"
              disabled={recomputeMutation.isPending}
              onClick={() => recomputeMutation.mutate()}
              className="gap-1.5"
            >
              <RefreshCw
                className={cn('h-3.5 w-3.5', recomputeMutation.isPending && 'animate-spin')}
              />
              {recomputeMutation.isPending ? '重算中…' : '全量重算'}
            </Button>
          </div>
        </div>
      </Card>

      {/* 无日期排除提示横幅 */}
      {hasDateFilter && (overview?.undatedExcludedCount ?? 0) > 0 && (
        <Alert variant="warning">
          <div className="flex items-start gap-2" data-testid="workload-undated-banner">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              当前按日期筛选，已排除 <strong>{overview?.undatedExcludedCount}</strong>{' '}
              条无发布日期的任务（无日期任务仅计入全量总榜）。
            </span>
          </div>
        </Alert>
      )}

      {summaryQuery.isError && (
        <Alert variant="error">
          {summaryQuery.error?.message ?? '加载工作量统计失败，请稍后重试'}
        </Alert>
      )}

      {/* 覆盖率总览卡片 + 5 大类独立概览卡片 */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <Card className="p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-zinc-500">总覆盖率</span>
            <Badge variant={totalCoveragePct >= 90 ? 'success' : 'default'}>
              {totalCoveragePct}%
            </Badge>
          </div>
          <div className="mt-2 text-2xl font-semibold tracking-tight text-zinc-950">
            {totalCovered}
            <span className="text-sm font-normal text-zinc-400">
              {' '}
              / {overview?.totalTasks ?? 0}
            </span>
          </div>
          <div className="mt-2 flex flex-wrap gap-x-2.5 gap-y-1 text-[11px] text-zinc-500">
            <span>自动 {overview?.autoOk ?? 0}</span>
            <span>手动 {overview?.manual ?? 0}</span>
            <span className="text-amber-700">待复核 {overview?.aiNeeded ?? 0}</span>
            <span className="text-red-700">缺来源 {overview?.missingSource ?? 0}</span>
          </div>
        </Card>

        {ACTIVE_WORKLOAD_CATEGORIES.map((cat) => {
          const item = overview?.byCategory.find((c) => c.category === cat);
          const total = item?.total ?? 0;
          const covered = (item?.autoOk ?? 0) + (item?.manual ?? 0);
          const pct = total > 0 ? Math.round((covered / total) * 100) : 0;
          return (
            <Card key={cat} className="p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-zinc-600">
                  {WORKLOAD_CATEGORY_LABELS[cat]}
                </span>
                <span className="text-[11px] text-zinc-400">{pct}%</span>
              </div>
              <div className="mt-2 text-xl font-semibold tracking-tight text-zinc-950">
                {covered}
                <span className="text-xs font-normal text-zinc-400"> / {total}</span>
              </div>
              <div className="mt-2 flex flex-wrap gap-x-2.5 gap-y-1 text-[11px]">
                <span className="text-amber-700">待复核 {item?.aiNeeded ?? 0}</span>
                <span className="text-red-700">缺来源 {item?.missingSource ?? 0}</span>
              </div>
            </Card>
          );
        })}
      </div>

      {/* 人员工作量榜单（严格 5 大类独立子 Tab，绝不合并跨类字数） */}
      <Card className="space-y-4 p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-zinc-950">用户工作量榜单</h2>
            <p className="mt-0.5 text-xs text-zinc-500">
              5 大统计类型严格分块独立展示；歌曲歌词字数与杂志/访谈文稿字数绝不合并相加。
            </p>
          </div>
          <div className="relative w-full sm:w-56">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
            <Input
              value={personSearch}
              onChange={(e) => setPersonSearch(e.target.value)}
              placeholder="按显示名筛选…"
              aria-label="筛选榜单用户"
              className="h-8 pr-7 pl-8 text-xs"
            />
            {personSearch && (
              <button
                type="button"
                onClick={() => setPersonSearch('')}
                aria-label="清空筛选"
                className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-zinc-400 hover:text-zinc-700 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* 5 大类子 Tab */}
        <div
          className="flex flex-wrap gap-1.5 border-b border-black/[0.06] pb-3"
          role="tablist"
          aria-label="工作量榜单分类"
        >
          {ACTIVE_WORKLOAD_CATEGORIES.map((cat) => {
            const active = effectiveBoardCategory === cat;
            const disabled = categoryFilter !== 'all' && categoryFilter !== cat;
            return (
              <button
                key={cat}
                type="button"
                role="tab"
                aria-selected={active}
                disabled={disabled}
                data-testid={`workload-board-tab-${cat}`}
                onClick={() => setBoardCategory(cat)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-[3px] px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-40',
                  active
                    ? 'bg-zinc-900 text-white'
                    : 'bg-zinc-100 text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-950',
                )}
              >
                <span>{WORKLOAD_CATEGORY_LABELS[cat]}</span>
                <span
                  className={cn(
                    'rounded-[2px] px-1 text-[11px]',
                    active ? 'bg-white/20 text-white' : 'bg-white text-zinc-500',
                  )}
                >
                  {peopleCountByCategory[cat]}
                </span>
              </button>
            );
          })}
        </div>

        {effectiveBoardCategory === 'song' && (
          <div className="rounded-[3px] border border-blue-200/80 bg-blue-50/60 px-3 py-2 text-xs text-blue-900">
            歌曲类（含 MV
            熟肉）独立统计首数、歌曲时长与歌词日/中文字数，绝不与杂志/访谈文稿字数合并。
          </div>
        )}

        {summaryQuery.isLoading ? (
          <p className="py-8 text-center text-sm text-zinc-500">正在加载工作量数据…</p>
        ) : filteredBoardPeople.length === 0 ? (
          <p className="py-8 text-center text-sm text-zinc-500">
            当前筛选条件下暂无「{WORKLOAD_CATEGORY_LABELS[effectiveBoardCategory]}」工作量记录
          </p>
        ) : (
          <div className="overflow-x-auto">
            {effectiveBoardCategory === 'av' && (
              <table
                className="w-full min-w-[540px] text-left text-sm"
                data-testid="workload-board-table-av"
              >
                <thead className="border-b border-black/[0.08] text-xs text-zinc-500">
                  <tr>
                    <th className="py-2 pr-3 font-medium">用户 / 负责人</th>
                    <th className="py-2 pr-3 text-right font-medium">时轴 (分)</th>
                    <th className="py-2 pr-3 text-right font-medium">翻译 (分)</th>
                    <th className="py-2 pr-3 text-right font-medium">校对 (分)</th>
                    <th className="py-2 pr-3 text-right font-medium">后期 (分)</th>
                    <th className="py-2 text-right font-medium">合计 (分)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/[0.05]">
                  {filteredBoardPeople.map((p) => {
                    const sum = p.avTimingMin + p.avTransMin + p.avProofMin + p.avPostMin;
                    return (
                      <tr key={p.personKey} className="hover:bg-zinc-50/70">
                        <td className="py-2.5 pr-3 font-medium text-zinc-900">
                          <span>{p.displayName}</span>
                          {!p.userId && (
                            <span className="ml-1.5 text-[11px] font-normal text-zinc-400">
                              (未关联用户)
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 pr-3 text-right tabular-nums text-zinc-700">
                          {formatMinutes(p.avTimingMin)}
                        </td>
                        <td className="py-2.5 pr-3 text-right tabular-nums text-zinc-700">
                          {formatMinutes(p.avTransMin)}
                        </td>
                        <td className="py-2.5 pr-3 text-right tabular-nums text-zinc-700">
                          {formatMinutes(p.avProofMin)}
                        </td>
                        <td className="py-2.5 pr-3 text-right tabular-nums text-zinc-700">
                          {formatMinutes(p.avPostMin)}
                        </td>
                        <td className="py-2.5 text-right font-semibold tabular-nums text-zinc-950">
                          {formatMinutes(sum)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}

            {effectiveBoardCategory === 'comic' && (
              <table
                className="w-full min-w-[520px] text-left text-sm"
                data-testid="workload-board-table-comic"
              >
                <thead className="border-b border-black/[0.08] text-xs text-zinc-500">
                  <tr>
                    <th className="py-2 pr-3 font-medium">用户 / 负责人</th>
                    <th className="py-2 pr-3 text-right font-medium">翻译 (张 / 篇)</th>
                    <th className="py-2 pr-3 text-right font-medium">校对 (张 / 篇)</th>
                    <th className="py-2 text-right font-medium">嵌字 (张 / 篇)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/[0.05]">
                  {filteredBoardPeople.map((p) => (
                    <tr key={p.personKey} className="hover:bg-zinc-50/70">
                      <td className="py-2.5 pr-3 font-medium text-zinc-900">
                        <span>{p.displayName}</span>
                        {!p.userId && (
                          <span className="ml-1.5 text-[11px] font-normal text-zinc-400">
                            (未关联用户)
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 pr-3 text-right tabular-nums text-zinc-700">
                        {formatInt(p.comicTransPages)} 张 / {formatInt(p.comicTransPieces)} 篇
                      </td>
                      <td className="py-2.5 pr-3 text-right tabular-nums text-zinc-700">
                        {formatInt(p.comicProofPages)} 张 / {formatInt(p.comicProofPieces)} 篇
                      </td>
                      <td className="py-2.5 text-right tabular-nums text-zinc-700">
                        {formatInt(p.comicTypesetPages)} 张 / {formatInt(p.comicTypesetPieces)} 篇
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {effectiveBoardCategory === 'magazine' && (
              <table
                className="w-full min-w-[560px] text-left text-sm"
                data-testid="workload-board-table-magazine"
              >
                <thead className="border-b border-black/[0.08] text-xs text-zinc-500">
                  <tr>
                    <th className="py-2 pr-3 font-medium">用户 / 负责人</th>
                    <th className="py-2 pr-3 text-right font-medium">翻译 (日字 / 中字)</th>
                    <th className="py-2 pr-3 text-right font-medium">校对 (日字 / 中字)</th>
                    <th className="py-2 text-right font-medium">嵌字 (张)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/[0.05]">
                  {filteredBoardPeople.map((p) => (
                    <tr key={p.personKey} className="hover:bg-zinc-50/70">
                      <td className="py-2.5 pr-3 font-medium text-zinc-900">
                        <span>{p.displayName}</span>
                        {!p.userId && (
                          <span className="ml-1.5 text-[11px] font-normal text-zinc-400">
                            (未关联用户)
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 pr-3 text-right tabular-nums text-zinc-700">
                        {formatInt(p.magTransJpChars)} / {formatInt(p.magTransCnChars)}
                      </td>
                      <td className="py-2.5 pr-3 text-right tabular-nums text-zinc-700">
                        {formatInt(p.magProofJpChars)} / {formatInt(p.magProofCnChars)}
                      </td>
                      <td className="py-2.5 text-right tabular-nums text-zinc-700">
                        {formatInt(p.magTypesetPages)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {effectiveBoardCategory === 'song' && (
              <table
                className="w-full min-w-[680px] text-left text-sm"
                data-testid="workload-board-table-song"
              >
                <thead className="border-b border-black/[0.08] text-xs text-zinc-500">
                  <tr>
                    <th className="py-2 pr-3 font-medium">用户 / 负责人</th>
                    <th className="py-2 pr-3 text-right font-medium">
                      翻译 (首 / 分 / 日字 / 中字)
                    </th>
                    <th className="py-2 text-right font-medium">校对 (首 / 分 / 日字 / 中字)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/[0.05]">
                  {filteredBoardPeople.map((p) => (
                    <tr key={p.personKey} className="hover:bg-zinc-50/70">
                      <td className="py-2.5 pr-3 font-medium text-zinc-900">
                        <span>{p.displayName}</span>
                        {!p.userId && (
                          <span className="ml-1.5 text-[11px] font-normal text-zinc-400">
                            (未关联用户)
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 pr-3 text-right tabular-nums text-zinc-700">
                        {formatInt(p.songTransCount)} 首 · {formatMinutes(p.songTransMin)} 分 · 日{' '}
                        {formatInt(p.songTransJpChars)} / 中 {formatInt(p.songTransCnChars)}
                      </td>
                      <td className="py-2.5 text-right tabular-nums text-zinc-700">
                        {formatInt(p.songProofCount)} 首 · {formatMinutes(p.songProofMin)} 分 · 日{' '}
                        {formatInt(p.songProofJpChars)} / 中 {formatInt(p.songProofCnChars)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {effectiveBoardCategory === 'weekly' && (
              <table
                className="w-full min-w-[360px] text-left text-sm"
                data-testid="workload-board-table-weekly"
              >
                <thead className="border-b border-black/[0.08] text-xs text-zinc-500">
                  <tr>
                    <th className="py-2 pr-3 font-medium">用户 / 负责人</th>
                    <th className="py-2 text-right font-medium">参与制作 (篇)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/[0.05]">
                  {filteredBoardPeople.map((p) => (
                    <tr key={p.personKey} className="hover:bg-zinc-50/70">
                      <td className="py-2.5 pr-3 font-medium text-zinc-900">
                        <span>{p.displayName}</span>
                        {!p.userId && (
                          <span className="ml-1.5 text-[11px] font-normal text-zinc-400">
                            (未关联用户)
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 text-right font-semibold tabular-nums text-zinc-950">
                        {formatInt(p.weeklyPieces)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </Card>

      {/* 可折叠的任务明细表 */}
      <Card className="p-4 sm:p-5">
        <button
          type="button"
          data-testid="workload-tasks-toggle"
          onClick={() => setTasksExpanded((prev) => !prev)}
          className="flex w-full items-center justify-between gap-2 text-left cursor-pointer"
        >
          <div className="flex items-center gap-2">
            {tasksExpanded ? (
              <ChevronDown className="h-4 w-4 text-zinc-500" />
            ) : (
              <ChevronRight className="h-4 w-4 text-zinc-500" />
            )}
            <h2 className="text-base font-semibold text-zinc-950">任务明细</h2>
            <Badge variant="default">{tasks.length} 条</Badge>
            {(overview?.aiNeeded ?? 0) > 0 && (
              <Badge variant="warning">待 AI 复核 {overview?.aiNeeded}</Badge>
            )}
            {(overview?.missingSource ?? 0) > 0 && (
              <Badge variant="danger">缺来源 {overview?.missingSource}</Badge>
            )}
          </div>
          <span className="text-xs text-zinc-500">{tasksExpanded ? '收起' : '展开查看与修正'}</span>
        </button>

        {tasksExpanded && (
          <div className="mt-4 space-y-3" data-testid="workload-tasks-section">
            <div className="flex flex-wrap items-center gap-2">
              <SelectField
                aria-label="按解析状态筛选"
                size="sm"
                className="w-36"
                value={taskStatusFilter}
                onValueChange={(v) => setTaskStatusFilter(v as TaskStatusFilter)}
                options={[
                  { value: 'all', label: '全部状态' },
                  { value: 'ai_needed', label: WORKLOAD_STATUS_LABELS.ai_needed },
                  { value: 'missing_source', label: WORKLOAD_STATUS_LABELS.missing_source },
                  { value: 'manual', label: WORKLOAD_STATUS_LABELS.manual },
                  { value: 'auto_ok', label: WORKLOAD_STATUS_LABELS.auto_ok },
                ]}
              />
              <SelectField
                aria-label="按工作表筛选"
                size="sm"
                className="w-44"
                value={taskWorksheetFilter}
                onValueChange={setTaskWorksheetFilter}
                options={worksheetFilterOptions}
              />
              <div className="relative w-full sm:w-56">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
                <Input
                  value={taskSearch}
                  onChange={(e) => setTaskSearch(e.target.value)}
                  placeholder="搜索任务或作品名…"
                  aria-label="搜索任务明细"
                  className="h-8 pr-7 pl-8 text-xs"
                />
                {taskSearch && (
                  <button
                    type="button"
                    onClick={() => setTaskSearch('')}
                    aria-label="清空任务搜索"
                    className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-zinc-400 hover:text-zinc-700 cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <span className="text-xs text-zinc-400">共匹配 {filteredTasks.length} 条</span>
            </div>

            {filteredTasks.length === 0 ? (
              <p className="py-6 text-center text-sm text-zinc-500">没有符合条件的任务明细</p>
            ) : (
              <div className="overflow-x-auto">
                <table
                  className="w-full min-w-[760px] text-left text-xs"
                  data-testid="workload-tasks-table"
                >
                  <thead className="border-b border-black/[0.08] text-zinc-500">
                    <tr>
                      <th className="py-2 pr-3 font-medium">任务 / 作品</th>
                      <th className="py-2 pr-3 font-medium">类型</th>
                      <th className="py-2 pr-3 font-medium">状态</th>
                      <th className="py-2 pr-3 font-medium">统计数值</th>
                      <th className="py-2 pr-3 font-medium">命中证据与告警</th>
                      <th className="py-2 text-right font-medium">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/[0.05]">
                    {filteredTasks.map((t) => (
                      <tr key={t.taskId} className="align-top hover:bg-zinc-50/70">
                        <td className="py-2.5 pr-3">
                          <div className="font-medium text-zinc-900">{t.title}</div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-400">
                            <span>{t.worksheetName}</span>
                            {t.workTitle && <span>· {t.workTitle}</span>}
                            {t.publishedAt && <span>· {t.publishedAt.slice(0, 10)}</span>}
                          </div>
                        </td>
                        <td className="py-2.5 pr-3 whitespace-nowrap text-zinc-700">
                          {WORKLOAD_CATEGORY_LABELS[t.category]}
                        </td>
                        <td className="py-2.5 pr-3 whitespace-nowrap">
                          <Badge variant={statusBadgeVariant(t.status)}>
                            {WORKLOAD_STATUS_LABELS[t.status]}
                          </Badge>
                        </td>
                        <td className="py-2.5 pr-3 whitespace-nowrap tabular-nums text-zinc-800">
                          {formatTaskMetric(t)}
                        </td>
                        <td className="max-w-xs py-2.5 pr-3 space-y-1">
                          {t.evidence.length > 0 && (
                            <div className="text-zinc-600">{t.evidence.join('；')}</div>
                          )}
                          {t.aiReasons.length > 0 && (
                            <div className="rounded-[2px] bg-amber-50 px-1.5 py-0.5 text-amber-800">
                              待复核：{t.aiReasons.join('；')}
                            </div>
                          )}
                          {t.missingReasons.length > 0 && (
                            <div className="rounded-[2px] bg-red-50 px-1.5 py-0.5 text-red-700">
                              缺来源：{t.missingReasons.join('；')}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 text-right whitespace-nowrap">
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            data-testid={`workload-task-edit-${t.taskId}`}
                            onClick={() => setEditingTask(t)}
                            className="gap-1"
                          >
                            <Pencil className="h-3 w-3" />
                            修正
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </Card>

      {editingTask && (
        <TaskManualEditDialog
          key={editingTask.taskId}
          task={editingTask}
          onClose={() => setEditingTask(null)}
          onSaved={() => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.workloadAll });
          }}
        />
      )}
    </div>
  );
}
