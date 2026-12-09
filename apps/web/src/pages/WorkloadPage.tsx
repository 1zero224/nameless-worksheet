import {
  type PersonWorkloadSummaryDto,
  type RecomputeWorkloadResponse,
  type TaskWorkloadItemDto,
  type UpdateTaskWorkloadBody,
  WORKLOAD_CATEGORY_LABELS,
  WORKLOAD_STATUS_LABELS,
  type WorkloadCategory,
  type WorkloadSnapshotStatus,
  type WorkloadSummaryResponse,
} from '@nw/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Download,
  ExternalLink,
  Pencil,
  RefreshCw,
  RotateCcw,
  Search,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { apiFetch } from '@/api/client.js';
import { queryKeys } from '@/api/keys.js';
import { useToast } from '@/components/ui/overlays.js';
import { cn } from '@/components/ui/primitives.js';

const STATUS_BADGE_CLASS: Record<WorkloadSnapshotStatus, string> = {
  auto_ok: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  ai_needed: 'bg-amber-50 text-amber-700 border-amber-200',
  missing_source: 'bg-rose-50 text-rose-700 border-rose-200',
  manual: 'bg-sky-50 text-sky-700 border-sky-200',
};

const STAGE_LABEL: Record<string, string> = {
  timing: '时轴',
  trans: '翻译',
  proof: '校对',
  post: '后期',
  typeset: '嵌字',
  weekly_part: '周报',
};

function escapeCsvCell(v: string | number): string {
  const s = String(v);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function downloadPeopleCsv(people: PersonWorkloadSummaryDto[]): void {
  const headers = [
    '用户',
    '音视频·时轴(分)',
    '音视频·翻译(分)',
    '音视频·翻译(中字)',
    '音视频·校对(分)',
    '音视频·校对(中字)',
    '音视频·后期(分)',
    '漫画·翻译(张)',
    '漫画·翻译(篇)',
    '漫画·校对(张)',
    '漫画·校对(篇)',
    '漫画·嵌字(张)',
    '漫画·嵌字(篇)',
    '杂志·翻译(日字)',
    '杂志·翻译(中字)',
    '杂志·校对(日字)',
    '杂志·校对(中字)',
    '杂志·嵌字(张)',
    '歌曲·翻译(首)',
    '歌曲·翻译(分)',
    '歌曲·翻译(日字)',
    '歌曲·翻译(中字)',
    '歌曲·校对(首)',
    '歌曲·校对(分)',
    '歌曲·校对(日字)',
    '歌曲·校对(中字)',
    '周报(篇)',
  ];
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...people.map((p) =>
      [
        p.displayName,
        p.avTimingMin,
        p.avTransMin,
        p.avTransCnChars,
        p.avProofMin,
        p.avProofCnChars,
        p.avPostMin,
        p.comicTransPages,
        p.comicTransPieces,
        p.comicProofPages,
        p.comicProofPieces,
        p.comicTypesetPages,
        p.comicTypesetPieces,
        p.magTransJpChars,
        p.magTransCnChars,
        p.magProofJpChars,
        p.magProofCnChars,
        p.magTypesetPages,
        p.songTransCount,
        p.songTransMin,
        p.songTransJpChars,
        p.songTransCnChars,
        p.songProofCount,
        p.songProofMin,
        p.songProofJpChars,
        p.songProofCnChars,
        p.weeklyPieces,
      ]
        .map(escapeCsvCell)
        .join(','),
    ),
  ];
  const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `workload-summary-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export function WorkloadPage() {
  const queryClient = useQueryClient();
  const { pushToast } = useToast();

  const [tab, setTab] = useState<'people' | 'tasks'>('people');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [searchText, setSearchText] = useState('');
  const [editingTask, setEditingTask] = useState<TaskWorkloadItemDto | null>(null);
  const [editForm, setEditForm] = useState({
    category: 'av' as WorkloadCategory,
    durationMin: '0',
    cnChars: '0',
    jpChars: '0',
    pageCount: '0',
  });

  const queryParams = useMemo(() => {
    const p: Record<string, string> = {};
    if (fromDate) p.from = fromDate;
    if (toDate) p.to = toDate;
    return p;
  }, [fromDate, toDate]);

  const { data, isLoading, error } = useQuery<WorkloadSummaryResponse>({
    queryKey: queryKeys.workload(queryParams),
    queryFn: () => {
      const qs = new URLSearchParams(queryParams).toString();
      return apiFetch<WorkloadSummaryResponse>(`/api/workload/summary${qs ? `?${qs}` : ''}`);
    },
  });

  const recomputeMutation = useMutation({
    mutationFn: (taskId?: string) =>
      apiFetch<RecomputeWorkloadResponse>('/api/workload/recompute', {
        method: 'POST',
        body: taskId ? { taskId } : {},
      }),
    onSuccess: (res, taskId) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.workloadAll });
      pushToast({
        message: taskId
          ? '单条任务已重新解析'
          : `全量重算完成：处理 ${res.processed} 条（自动完成 ${res.autoOk}，待 AI ${res.aiNeeded}，缺素材 ${res.missingSource}）`,
        variant: 'success',
      });
    },
    onError: (err) => {
      pushToast({
        message: err instanceof Error ? err.message : '重算失败',
        variant: 'error',
      });
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ taskId, body }: { taskId: string; body: UpdateTaskWorkloadBody }) =>
      apiFetch<{ ok: true }>(`/api/workload/tasks/${taskId}`, {
        method: 'PATCH',
        body,
      }),
    onSuccess: (_res, vars) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.workloadAll });
      setEditingTask(null);
      pushToast({
        message: vars.body.manualOverride === false ? '已恢复自动解析' : '已保存手动修正',
        variant: 'success',
      });
    },
    onError: (err) => {
      pushToast({
        message: err instanceof Error ? err.message : '保存失败',
        variant: 'error',
      });
    },
  });

  const filteredPeople = useMemo(() => {
    const list = data?.people ?? [];
    const q = searchText.trim().toLowerCase();
    if (!q) return list;
    return list.filter((p) => p.displayName.toLowerCase().includes(q));
  }, [data?.people, searchText]);

  const filteredTasks = useMemo(() => {
    const list = data?.tasks ?? [];
    const q = searchText.trim().toLowerCase();
    return list.filter((t) => {
      if (categoryFilter && t.category !== categoryFilter) return false;
      if (statusFilter && t.status !== statusFilter) return false;
      if (q) {
        const hay = [
          t.title,
          t.worksheetName,
          t.workTitle ?? '',
          ...Object.values(t.stageAssignees).flat(),
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [data?.tasks, categoryFilter, statusFilter, searchText]);

  const openEditModal = (t: TaskWorkloadItemDto) => {
    setEditingTask(t);
    setEditForm({
      category: t.category,
      durationMin: String(t.durationMin),
      cnChars: String(t.cnChars),
      jpChars: String(t.jpChars),
      pageCount: String(t.pageCount),
    });
  };

  const handleSaveEdit = () => {
    if (!editingTask) return;
    const durMin = Number(editForm.durationMin);
    const cn = Number(editForm.cnChars);
    const jp = Number(editForm.jpChars);
    const pages = Number(editForm.pageCount);
    updateMutation.mutate({
      taskId: editingTask.taskId,
      body: {
        category: editForm.category,
        durationSec: Number.isFinite(durMin) && durMin >= 0 ? Math.round(durMin * 60) : 0,
        cnChars: Number.isFinite(cn) && cn >= 0 ? Math.round(cn) : 0,
        jpChars: Number.isFinite(jp) && jp >= 0 ? Math.round(jp) : 0,
        pageCount: Number.isFinite(pages) && pages >= 0 ? Math.round(pages) : 0,
        manualOverride: true,
      },
    });
  };

  const overview = data?.overview;

  return (
    <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-4 px-3 py-4 sm:px-6">
      {/* 顶部标题与全局操作 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-zinc-950">工作量统计</h1>
          <p className="text-xs text-zinc-500">
            任务变为「已发布」或变更附件时自动解析统计 · 无需额外填表
            {overview && (
              <span className="ml-2">
                {overview.aiConfigured
                  ? '（已启用 AI 语义兜底）'
                  : '（纯代码解析模式，未配置 AI Key）'}
              </span>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded border border-zinc-200 bg-white px-2 py-1 text-xs">
            <button
              type="button"
              onClick={() => {
                setFromDate('');
                setToDate('');
              }}
              className={cn(
                'rounded px-1.5 py-0.5 cursor-pointer',
                !fromDate && !toDate ? 'bg-zinc-900 text-white' : 'text-zinc-600 hover:bg-zinc-100',
              )}
            >
              全部
            </button>
            <button
              type="button"
              onClick={() => {
                setFromDate('2026-01-01');
                setToDate('2026-12-31');
              }}
              className={cn(
                'rounded px-1.5 py-0.5 cursor-pointer',
                fromDate === '2026-01-01' && toDate === '2026-12-31'
                  ? 'bg-zinc-900 text-white'
                  : 'text-zinc-600 hover:bg-zinc-100',
              )}
            >
              2026
            </button>
            <button
              type="button"
              onClick={() => {
                setFromDate('2025-01-01');
                setToDate('2025-12-31');
              }}
              className={cn(
                'rounded px-1.5 py-0.5 cursor-pointer',
                fromDate === '2025-01-01' && toDate === '2025-12-31'
                  ? 'bg-zinc-900 text-white'
                  : 'text-zinc-600 hover:bg-zinc-100',
              )}
            >
              2025
            </button>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              aria-label="开始日期"
              className="w-28 border-l border-zinc-200 pl-1.5 text-xs outline-none"
            />
            <span className="text-zinc-400">~</span>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              aria-label="结束日期"
              className="w-28 text-xs outline-none"
            />
          </div>

          <button
            type="button"
            data-testid="workload-recompute-btn"
            disabled={recomputeMutation.isPending}
            onClick={() => recomputeMutation.mutate(undefined)}
            className="inline-flex items-center gap-1.5 rounded border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw
              className={cn('h-3.5 w-3.5', recomputeMutation.isPending && 'animate-spin')}
            />
            <span>{recomputeMutation.isPending ? '重算中...' : '全量重算'}</span>
          </button>

          <button
            type="button"
            disabled={!data || data.people.length === 0}
            onClick={() => data && downloadPeopleCsv(data.people)}
            className="inline-flex items-center gap-1.5 rounded bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            <span>导出 CSV</span>
          </button>
        </div>
      </div>

      {/* KPI 卡片 */}
      {overview && (
        <div
          className="grid grid-cols-2 gap-3 sm:grid-cols-4"
          data-testid="workload-overview-cards"
        >
          <div className="rounded-md border border-zinc-200 bg-white p-3.5">
            <div className="text-xs text-zinc-500">已发布统计任务</div>
            <div className="mt-1 text-2xl font-semibold text-zinc-950">{overview.totalTasks}</div>
          </div>
          <div className="rounded-md border border-zinc-200 bg-white p-3.5">
            <div className="flex items-center gap-1 text-xs text-emerald-700">
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>自动完成 / 手动修正</span>
            </div>
            <div className="mt-1 text-2xl font-semibold text-emerald-700">
              {overview.autoOk + overview.manual}
            </div>
          </div>
          <div className="rounded-md border border-zinc-200 bg-white p-3.5">
            <div className="flex items-center gap-1 text-xs text-amber-700">
              <Bot className="h-3.5 w-3.5" />
              <span>待 AI / 歧义复核</span>
            </div>
            <div className="mt-1 text-2xl font-semibold text-amber-700">{overview.aiNeeded}</div>
          </div>
          <div className="rounded-md border border-zinc-200 bg-white p-3.5">
            <div className="flex items-center gap-1 text-xs text-rose-700">
              <AlertTriangle className="h-3.5 w-3.5" />
              <span>缺附件或发布链接</span>
            </div>
            <div className="mt-1 text-2xl font-semibold text-rose-700">
              {overview.missingSource}
            </div>
          </div>
        </div>
      )}

      {/* 标签切换 + 搜索筛选 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 pb-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="workload-tab-people"
            onClick={() => setTab('people')}
            className={cn(
              'rounded px-3 py-1.5 text-xs font-medium cursor-pointer',
              tab === 'people'
                ? 'bg-zinc-900 text-white'
                : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900',
            )}
          >
            按人汇总 ({data?.people.length ?? 0})
          </button>
          <button
            type="button"
            data-testid="workload-tab-tasks"
            onClick={() => setTab('tasks')}
            className={cn(
              'rounded px-3 py-1.5 text-xs font-medium cursor-pointer',
              tab === 'tasks'
                ? 'bg-zinc-900 text-white'
                : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900',
            )}
          >
            逐任务解析依据 ({data?.tasks.length ?? 0})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {tab === 'tasks' && (
            <>
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="rounded border border-zinc-200 bg-white px-2 py-1 text-xs text-zinc-700"
              >
                <option value="">全部类型</option>
                <option value="av">音视频</option>
                <option value="comic">漫画</option>
                <option value="magazine">杂志/访谈</option>
                <option value="song">歌曲</option>
                <option value="weekly">周报</option>
              </select>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="rounded border border-zinc-200 bg-white px-2 py-1 text-xs text-zinc-700"
              >
                <option value="">全部状态</option>
                <option value="auto_ok">自动完成</option>
                <option value="manual">已手动修正</option>
                <option value="ai_needed">待 AI 复核</option>
                <option value="missing_source">缺附件/链接</option>
              </select>
            </>
          )}
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder={tab === 'people' ? '搜索用户...' : '搜索任务 / 工作表 / 人员...'}
              className="w-52 rounded border border-zinc-200 bg-white py-1 pr-2.5 pl-8 text-xs outline-none focus:border-zinc-400"
            />
          </div>
        </div>
      </div>

      {/* 主内容表格 */}
      {isLoading ? (
        <div className="rounded-md border border-zinc-200 bg-white p-8 text-center text-xs text-zinc-500">
          正在加载工作量统计...
        </div>
      ) : error ? (
        <div className="rounded-md border border-rose-200 bg-rose-50 p-4 text-xs text-rose-700">
          加载失败：{error instanceof Error ? error.message : '未知错误'}
        </div>
      ) : tab === 'people' ? (
        <div className="overflow-x-auto rounded-md border border-zinc-200 bg-white">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="border-b border-zinc-200 bg-zinc-50 text-zinc-600">
              <tr>
                <th className="px-3 py-2.5 font-medium">用户</th>
                <th className="px-3 py-2.5 font-medium">音视频·时轴</th>
                <th className="px-3 py-2.5 font-medium">音视频·翻译</th>
                <th className="px-3 py-2.5 font-medium">音视频·校对</th>
                <th className="px-3 py-2.5 font-medium">音视频·后期</th>
                <th className="px-3 py-2.5 font-medium">漫画 (翻/校/嵌张数)</th>
                <th className="px-3 py-2.5 font-medium">杂志/访谈</th>
                <th className="px-3 py-2.5 font-medium">歌曲</th>
                <th className="px-3 py-2.5 font-medium">周报</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {filteredPeople.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-3 py-8 text-center text-zinc-400">
                    暂无已发布的统计记录
                  </td>
                </tr>
              ) : (
                filteredPeople.map((p) => (
                  <tr key={p.personKey} className="hover:bg-zinc-50/70">
                    <td className="px-3 py-2 font-medium text-zinc-950">{p.displayName}</td>
                    <td className="px-3 py-2 text-zinc-700">
                      {p.avTimingMin > 0 ? `${p.avTimingMin} 分` : '-'}
                    </td>
                    <td className="px-3 py-2 text-zinc-700">
                      {p.avTransMin > 0 || p.avTransCnChars > 0
                        ? `${p.avTransMin} 分 / ${p.avTransCnChars} 字`
                        : '-'}
                    </td>
                    <td className="px-3 py-2 text-zinc-700">
                      {p.avProofMin > 0 || p.avProofCnChars > 0
                        ? `${p.avProofMin} 分 / ${p.avProofCnChars} 字`
                        : '-'}
                    </td>
                    <td className="px-3 py-2 text-zinc-700">
                      {p.avPostMin > 0 ? `${p.avPostMin} 分` : '-'}
                    </td>
                    <td className="px-3 py-2 text-zinc-700">
                      {p.comicTransPages + p.comicProofPages + p.comicTypesetPages > 0
                        ? `${p.comicTransPages} / ${p.comicProofPages} / ${p.comicTypesetPages} 张`
                        : '-'}
                    </td>
                    <td className="px-3 py-2 text-zinc-600">
                      {p.magTransJpChars +
                        p.magTransCnChars +
                        p.magProofJpChars +
                        p.magProofCnChars +
                        p.magTypesetPages >
                      0
                        ? `翻:${p.magTransJpChars}日/${p.magTransCnChars}中 · 校:${p.magProofJpChars}日/${p.magProofCnChars}中 · 嵌:${p.magTypesetPages}张`
                        : '-'}
                    </td>
                    <td className="px-3 py-2 text-zinc-600">
                      {p.songTransCount + p.songProofCount > 0
                        ? `翻:${p.songTransCount}首(${p.songTransMin}分) · 校:${p.songProofCount}首`
                        : '-'}
                    </td>
                    <td className="px-3 py-2 font-medium text-zinc-900">
                      {p.weeklyPieces > 0 ? `${p.weeklyPieces} 篇` : '-'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-md border border-zinc-200 bg-white">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="border-b border-zinc-200 bg-zinc-50 text-zinc-600">
              <tr>
                <th className="px-3 py-2.5 font-medium">状态</th>
                <th className="px-3 py-2.5 font-medium">类型 / 工作表</th>
                <th className="px-3 py-2.5 font-medium">任务标题</th>
                <th className="px-3 py-2.5 font-medium">提取指标</th>
                <th className="px-3 py-2.5 font-medium">工序负责人</th>
                <th className="px-3 py-2.5 font-medium">提取依据 / 缺口提示</th>
                <th className="px-3 py-2.5 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {filteredTasks.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-3 py-8 text-center text-zinc-400">
                    暂无匹配任务
                  </td>
                </tr>
              ) : (
                filteredTasks.map((t) => (
                  <tr key={t.taskId} className="align-top hover:bg-zinc-50/70">
                    <td className="px-3 py-2">
                      <span
                        className={cn(
                          'inline-flex rounded border px-1.5 py-0.5 text-[11px] font-medium',
                          STATUS_BADGE_CLASS[t.status],
                        )}
                      >
                        {WORKLOAD_STATUS_LABELS[t.status]}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      <div className="font-medium text-zinc-900">
                        {WORKLOAD_CATEGORY_LABELS[t.category]}
                      </div>
                      <div className="text-[11px] text-zinc-500">{t.worksheetName}</div>
                    </td>
                    <td className="max-w-xs px-3 py-2">
                      {t.workTitle && (
                        <div className="text-[11px] text-zinc-500">[{t.workTitle}]</div>
                      )}
                      <div className="font-medium text-zinc-900">{t.title}</div>
                      {t.publishUrl && (
                        <a
                          href={t.publishUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="mt-0.5 inline-flex items-center gap-0.5 text-[11px] text-blue-600 hover:underline"
                        >
                          <span>发布链接</span>
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </td>
                    <td className="px-3 py-2 text-zinc-700">
                      {t.durationMin > 0 && <div>时长 {t.durationMin} 分</div>}
                      {t.cnChars > 0 && <div>中文 {t.cnChars} 字</div>}
                      {t.jpChars > 0 && <div>日文 {t.jpChars} 字</div>}
                      {t.pageCount > 0 && <div>{t.pageCount} 张</div>}
                      {t.category === 'weekly' && <div>1 篇</div>}
                      {t.durationMin === 0 &&
                        t.cnChars === 0 &&
                        t.jpChars === 0 &&
                        t.pageCount === 0 &&
                        t.category !== 'weekly' && <span className="text-zinc-400">-</span>}
                    </td>
                    <td className="px-3 py-2 text-[11px] text-zinc-600">
                      {Object.entries(t.stageAssignees).length === 0 ? (
                        <span className="text-zinc-400">-</span>
                      ) : (
                        Object.entries(t.stageAssignees).map(([st, names]) => (
                          <div key={st}>
                            <span className="font-medium text-zinc-800">
                              {STAGE_LABEL[st] ?? st}：
                            </span>
                            {names.join('、')}
                          </div>
                        ))
                      )}
                    </td>
                    <td className="max-w-xs px-3 py-2 text-[11px]">
                      {t.evidence.map((e) => (
                        <div key={`ev-${e}`} className="text-zinc-600">
                          ✓ {e}
                        </div>
                      ))}
                      {t.aiReasons.map((r) => (
                        <div key={`ai-${r}`} className="text-amber-700">
                          AI: {r}
                        </div>
                      ))}
                      {t.missingReasons.map((r) => (
                        <div key={`ms-${r}`} className="text-rose-700">
                          缺: {r}
                        </div>
                      ))}
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          title="手动修正"
                          onClick={() => openEditModal(t)}
                          className="rounded border border-zinc-200 p-1 text-zinc-600 hover:bg-zinc-100 cursor-pointer"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          title={t.manualOverride ? '解除手动锁定并重新自动解析' : '重新解析'}
                          onClick={() => recomputeMutation.mutate(t.taskId)}
                          className="rounded border border-zinc-200 p-1 text-zinc-600 hover:bg-zinc-100 cursor-pointer"
                        >
                          {t.manualOverride ? (
                            <RotateCcw className="h-3.5 w-3.5" />
                          ) : (
                            <RefreshCw className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* 手动修正弹窗 */}
      {editingTask && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4">
          <div className="w-full max-w-md rounded-lg border border-zinc-200 bg-white p-5 shadow-lg">
            <h2 className="text-sm font-semibold text-zinc-950">手动修正工作量指标</h2>
            <p className="mt-1 truncate text-xs text-zinc-500">{editingTask.title}</p>

            <div className="mt-4 grid grid-cols-2 gap-3 text-xs">
              <label className="col-span-2 flex flex-col gap-1">
                <span className="text-zinc-600">统计类型</span>
                <select
                  value={editForm.category}
                  onChange={(e) =>
                    setEditForm((f) => ({ ...f, category: e.target.value as WorkloadCategory }))
                  }
                  className="rounded border border-zinc-300 px-2.5 py-1.5"
                >
                  <option value="av">音视频</option>
                  <option value="comic">漫画</option>
                  <option value="magazine">杂志/访谈</option>
                  <option value="song">歌曲</option>
                  <option value="weekly">周报</option>
                  <option value="excluded">不计入统计</option>
                </select>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-zinc-600">时长（分钟）</span>
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  value={editForm.durationMin}
                  onChange={(e) => setEditForm((f) => ({ ...f, durationMin: e.target.value }))}
                  className="rounded border border-zinc-300 px-2.5 py-1.5"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-zinc-600">张数（漫画/嵌字）</span>
                <input
                  type="number"
                  min="0"
                  value={editForm.pageCount}
                  onChange={(e) => setEditForm((f) => ({ ...f, pageCount: e.target.value }))}
                  className="rounded border border-zinc-300 px-2.5 py-1.5"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-zinc-600">中文字数</span>
                <input
                  type="number"
                  min="0"
                  value={editForm.cnChars}
                  onChange={(e) => setEditForm((f) => ({ ...f, cnChars: e.target.value }))}
                  className="rounded border border-zinc-300 px-2.5 py-1.5"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-zinc-600">日文字数</span>
                <input
                  type="number"
                  min="0"
                  value={editForm.jpChars}
                  onChange={(e) => setEditForm((f) => ({ ...f, jpChars: e.target.value }))}
                  className="rounded border border-zinc-300 px-2.5 py-1.5"
                />
              </label>
            </div>

            <div className="mt-5 flex items-center justify-between">
              {editingTask.manualOverride ? (
                <button
                  type="button"
                  onClick={() =>
                    updateMutation.mutate({
                      taskId: editingTask.taskId,
                      body: { manualOverride: false },
                    })
                  }
                  className="text-xs text-zinc-500 underline hover:text-zinc-800 cursor-pointer"
                >
                  恢复自动解析
                </button>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditingTask(null)}
                  className="rounded border border-zinc-300 px-3 py-1.5 text-xs text-zinc-700 hover:bg-zinc-50 cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={updateMutation.isPending}
                  onClick={handleSaveEdit}
                  className="rounded bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 cursor-pointer"
                >
                  保存修正
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
