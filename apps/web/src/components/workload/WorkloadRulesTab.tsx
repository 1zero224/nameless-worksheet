import {
  type CreateWorkloadRuleSetBody,
  type PreviewWorkloadRuleBody,
  type RecomputeWorkloadResponse,
  type TaskWorkloadItemDto,
  type UpdateTaskWorkloadBody,
  type UpdateWorkloadRuleSetBody,
  WORKLOAD_CATEGORY_LABELS,
  WORKLOAD_INCLUDE_MODE_LABELS,
  WORKLOAD_MULTI_ATTACHMENT_STRATEGY_LABELS,
  WORKLOAD_STATUS_LABELS,
  type WorkloadCategory,
  type WorkloadIncludeMode,
  type WorkloadMultiAttachmentStrategy,
  type WorkloadRuleConfig,
  type WorkloadRulePreviewItemDto,
  type WorkloadRulePreviewResponse,
  type WorkloadRuleSetDto,
  type WorkloadRuleSetsResponse,
  type WorkloadSnapshotStatus,
  type WorkloadStandardStage,
  type WorkloadSummaryResponse,
} from '@nw/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Eye,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { ApiError, apiFetch } from '@/api/client.js';
import { queryKeys } from '@/api/keys.js';
import { TaskDetailDrawer } from '@/components/task/TaskDetailDrawer.js';
import { ConfirmDialog, ModalDialog, useToast } from '@/components/ui/overlays.js';
import { Alert, Badge, Button, Card, cn, Input, Label } from '@/components/ui/primitives.js';
import { SelectField } from '@/components/ui/select.js';
import {
  ALL_WORKLOAD_CATEGORIES,
  createDefaultRuleConfig,
  formatWorkloadMetricByCategory,
  statusBadgeVariant,
  WORKLOAD_DURATION_SOURCE_OPTIONS,
  WORKLOAD_PAGE_SOURCE_OPTIONS,
  WORKLOAD_STANDARD_STAGE_LABELS,
  WORKLOAD_TEXT_SOURCE_OPTIONS,
} from './constants.js';
import { TaskManualEditDialog } from './TaskManualEditDialog.js';

const DEFAULT_BINDING_VALUE = '__default__';

type WorkbenchStatusFilter = 'all' | WorkloadSnapshotStatus;

interface StageMappingRow {
  id: string;
  columnName: string;
  stage: WorkloadStandardStage;
}

interface WorkbenchRow {
  taskId: string;
  title: string;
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

function recordToStageRows(record: Record<string, WorkloadStandardStage>): StageMappingRow[] {
  return Object.entries(record).map(([columnName, stage], idx) => ({
    id: `${idx}-${columnName}`,
    columnName,
    stage,
  }));
}

function stageRowsToRecord(rows: StageMappingRow[]): Record<string, WorkloadStandardStage> {
  const out: Record<string, WorkloadStandardStage> = {};
  for (const row of rows) {
    const key = row.columnName.trim();
    if (key) {
      out[key] = row.stage;
    }
  }
  return out;
}

function OrderedSourceSelector<T extends string>({
  title,
  options,
  selected,
  onChange,
}: {
  title: string;
  options: Array<{ value: T; label: string; hint: string }>;
  selected: T[];
  onChange: (next: T[]) => void;
}) {
  const optionMap = useMemo(() => new Map(options.map((o) => [o.value, o])), [options]);
  const unselected = options.filter((o) => !selected.includes(o.value));

  const toggle = (val: T) => {
    if (selected.includes(val)) {
      onChange(selected.filter((item) => item !== val));
    } else {
      onChange([...selected, val]);
    }
  };

  const move = (idx: number, dir: -1 | 1) => {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= selected.length) return;
    const copy = [...selected];
    const tmp = copy[idx];
    const target = copy[nextIdx];
    if (tmp === undefined || target === undefined) return;
    copy[idx] = target;
    copy[nextIdx] = tmp;
    onChange(copy);
  };

  return (
    <div className="space-y-2 rounded-[3px] border border-black/[0.08] bg-zinc-50/50 p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-zinc-800">{title}</span>
        <span className="text-[11px] text-zinc-400">按从上到下优先级解析</span>
      </div>

      {selected.length > 0 && (
        <div className="space-y-1">
          {selected.map((val, idx) => {
            const opt = optionMap.get(val);
            if (!opt) return null;
            return (
              <div
                key={val}
                className="flex items-center justify-between gap-2 rounded-[2px] border border-black/[0.08] bg-white px-2.5 py-1.5 text-xs"
              >
                <label className="flex min-w-0 flex-1 items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked
                    onChange={() => toggle(val)}
                    className="h-3.5 w-3.5 rounded border-zinc-300 accent-zinc-900"
                  />
                  <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded bg-zinc-900 text-[10px] font-semibold text-white">
                    {idx + 1}
                  </span>
                  <span className="font-medium text-zinc-900">{opt.label}</span>
                  <span className="hidden truncate text-[11px] text-zinc-400 sm:inline">
                    {opt.hint}
                  </span>
                </label>
                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    aria-label={`上移 ${opt.label}`}
                    disabled={idx === 0}
                    onClick={() => move(idx, -1)}
                    className="rounded p-1 text-zinc-500 hover:bg-black/[0.05] hover:text-zinc-900 disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                  >
                    <ArrowUp className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    aria-label={`下移 ${opt.label}`}
                    disabled={idx === selected.length - 1}
                    onClick={() => move(idx, 1)}
                    className="rounded p-1 text-zinc-500 hover:bg-black/[0.05] hover:text-zinc-900 disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                  >
                    <ArrowDown className="h-3 w-3" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {unselected.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {unselected.map((opt) => (
            <label
              key={opt.value}
              className="inline-flex items-center gap-1.5 rounded-[2px] border border-dashed border-black/[0.14] bg-white/70 px-2 py-1 text-xs text-zinc-600 hover:border-zinc-400 hover:text-zinc-900 cursor-pointer"
              title={opt.hint}
            >
              <input
                type="checkbox"
                checked={false}
                onChange={() => toggle(opt.value)}
                className="h-3.5 w-3.5 rounded border-zinc-300 accent-zinc-900"
              />
              <span>{opt.label}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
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
    return <span className="whitespace-nowrap tabular-nums text-zinc-800">{currentText}</span>;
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
      <div className="inline-flex flex-wrap items-center gap-1 rounded-[2px] bg-blue-50 px-1.5 py-0.5 font-medium tabular-nums text-blue-800">
        <span className="line-through opacity-70">{prevMetric}</span>
        <ArrowRight className="h-2.5 w-2.5 shrink-0" />
        <span>{currentText}</span>
      </div>
    );
  }

  return <span className="whitespace-nowrap tabular-nums text-zinc-800">{currentText}</span>;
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

function buildPreviewRow(
  item: WorkloadRulePreviewItemDto,
  persisted: TaskWorkloadItemDto | undefined,
  previewCategory: WorkloadCategory,
): WorkbenchRow {
  const statusChanged = item.prevStatus !== null && item.prevStatus !== item.status;
  const valueChanged =
    (item.prevDurationMin !== null && item.prevDurationMin !== item.durationMin) ||
    (item.prevJpChars !== null && item.prevJpChars !== item.jpChars) ||
    (item.prevCnChars !== null && item.prevCnChars !== item.cnChars) ||
    (item.prevPageCount !== null && item.prevPageCount !== item.pageCount);

  return {
    taskId: item.taskId,
    title: item.title,
    workTitle: item.workTitle,
    publishedAt: item.publishedAt,
    publishUrl: persisted?.publishUrl ?? null,
    category: previewCategory,
    status: item.status,
    prevStatus: item.prevStatus,
    durationSec: Math.round(item.durationMin * 60),
    durationMin: item.durationMin,
    prevDurationMin: item.prevDurationMin,
    jpChars: item.jpChars,
    prevJpChars: item.prevJpChars,
    cnChars: item.cnChars,
    prevCnChars: item.prevCnChars,
    pageCount: item.pageCount,
    prevPageCount: item.prevPageCount,
    stageAssignees: persisted?.stageAssignees ?? {},
    selectedFiles: item.selectedFiles,
    evidence: item.evidence,
    aiReasons: item.aiReasons,
    missingReasons: item.missingReasons,
    warnings: item.warnings,
    manualOverride: item.status === 'manual',
    hasDiff: statusChanged || valueChanged || !persisted,
    sourceItem: persisted ?? null,
  };
}

export function WorkloadRulesTab({ canManage }: { canManage: boolean }) {
  const queryClient = useQueryClient();
  const { pushToast } = useToast();

  const ruleSetsQuery = useQuery<WorkloadRuleSetsResponse, ApiError>({
    queryKey: queryKeys.workloadRuleSets,
    queryFn: () => apiFetch<WorkloadRuleSetsResponse>('/api/workload/rule-sets'),
  });

  const ruleSets = ruleSetsQuery.data?.ruleSets ?? [];
  const bindings = ruleSetsQuery.data?.bindings ?? [];

  const [selectedRuleId, setSelectedRuleId] = useState<string>('');
  const [draftName, setDraftName] = useState('');
  const [draftDescription, setDraftDescription] = useState('');
  const [draftConfig, setDraftConfig] = useState<WorkloadRuleConfig>(() =>
    createDefaultRuleConfig('av'),
  );
  const [stageRows, setStageRows] = useState<StageMappingRow[]>([]);
  const [stageRowSeq, setStageRowSeq] = useState(1);
  const [editorExpanded, setEditorExpanded] = useState(true);

  // 新建规则集弹窗
  const [createOpen, setCreateOpen] = useState(false);
  const [newRuleName, setNewRuleName] = useState('');
  const [newRuleDesc, setNewRuleDesc] = useState('');
  const [newRuleCat, setNewRuleCat] = useState<WorkloadCategory>('av');
  const [createError, setCreateError] = useState<string | null>(null);

  // 删除确认弹窗
  const [deletingRule, setDeletingRule] = useState<WorkloadRuleSetDto | null>(null);

  // 单表核对台与试跑预览状态
  const [selectedWorksheetId, setSelectedWorksheetId] = useState<string>('');
  const [workbenchStatusFilter, setWorkbenchStatusFilter] = useState<WorkbenchStatusFilter>('all');
  const [workbenchSearch, setWorkbenchSearch] = useState('');
  const [previewResult, setPreviewResult] = useState<WorkloadRulePreviewResponse | null>(null);
  const [previewCategory, setPreviewCategory] = useState<WorkloadCategory>('av');
  const [onlyShowChanged, setOnlyShowChanged] = useState(false);

  // 原地编辑抽屉与手动修正弹窗
  const [activeDrawerTaskId, setActiveDrawerTaskId] = useState<string | null>(null);
  const [manualEditTask, setManualEditTask] = useState<TaskWorkloadItemDto | null>(null);

  const selectedRule = useMemo(
    () => ruleSets.find((r) => r.id === selectedRuleId) ?? ruleSets[0] ?? null,
    [ruleSets, selectedRuleId],
  );

  // 初始化选中第一条规则集
  useEffect(() => {
    if (!selectedRuleId && ruleSets.length > 0 && ruleSets[0]) {
      setSelectedRuleId(ruleSets[0].id);
    }
  }, [selectedRuleId, ruleSets]);

  // 选中规则集切换时同步草稿与默认选中的工作表
  useEffect(() => {
    if (!selectedRule) return;
    setDraftName(selectedRule.name);
    setDraftDescription(selectedRule.description);
    setDraftConfig(selectedRule.config);
    setStageRows(recordToStageRows(selectedRule.config.stageMappings));
    setPreviewResult(null);
    setOnlyShowChanged(false);

    const boundWs = bindings.find((b) => b.ruleSetId === selectedRule.id);
    if (boundWs) {
      setSelectedWorksheetId(boundWs.worksheetId);
    } else if (bindings[0]) {
      setSelectedWorksheetId((prev) => prev || bindings[0]?.worksheetId || '');
    }
  }, [selectedRule, bindings]);

  const selectedBinding = useMemo(
    () => bindings.find((b) => b.worksheetId === selectedWorksheetId) ?? null,
    [bindings, selectedWorksheetId],
  );

  const boundWorksheetsForSelectedRule = useMemo(
    () => (selectedRule ? bindings.filter((b) => b.ruleSetId === selectedRule.id) : []),
    [bindings, selectedRule],
  );

  const currentDraftConfig: WorkloadRuleConfig = useMemo(
    () => ({
      ...draftConfig,
      stageMappings: stageRowsToRecord(stageRows),
    }),
    [draftConfig, stageRows],
  );

  // 单表工作量真实快照查询（选中任意工作表后自动加载，无需试跑）
  const workbenchSummaryQuery = useQuery<WorkloadSummaryResponse, ApiError>({
    queryKey: queryKeys.workloadSummary({ worksheetId: selectedWorksheetId || undefined }),
    queryFn: () =>
      apiFetch<WorkloadSummaryResponse>(
        `/api/workload/summary?worksheetId=${encodeURIComponent(selectedWorksheetId)}`,
      ),
    enabled: Boolean(selectedWorksheetId),
  });

  const invalidateWorkbench = () => {
    if (selectedWorksheetId) {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.workloadSummary({ worksheetId: selectedWorksheetId }),
      });
    }
    void queryClient.invalidateQueries({ queryKey: queryKeys.workloadAll });
  };

  const createRuleMutation = useMutation({
    mutationFn: (body: CreateWorkloadRuleSetBody) =>
      apiFetch<WorkloadRuleSetDto>('/api/workload/rule-sets', {
        method: 'POST',
        body,
      }),
    onSuccess: (created) => {
      setCreateOpen(false);
      setCreateError(null);
      setNewRuleName('');
      setNewRuleDesc('');
      setSelectedRuleId(created.id);
      pushToast({ variant: 'success', message: `已创建规则集「${created.name}」` });
      void queryClient.invalidateQueries({ queryKey: queryKeys.workloadRuleSets });
    },
    onError: (err) => {
      setCreateError(err instanceof ApiError ? err.message : '创建规则集失败');
    },
  });

  const copyRuleMutation = useMutation({
    mutationFn: (source: WorkloadRuleSetDto) =>
      apiFetch<WorkloadRuleSetDto>('/api/workload/rule-sets', {
        method: 'POST',
        body: {
          name: `${source.name}（副本）`.slice(0, 80),
          description: source.description,
          config: source.config,
        } satisfies CreateWorkloadRuleSetBody,
      }),
    onSuccess: (created) => {
      setSelectedRuleId(created.id);
      pushToast({ variant: 'success', message: `已复制为「${created.name}」` });
      void queryClient.invalidateQueries({ queryKey: queryKeys.workloadRuleSets });
    },
    onError: (err) => {
      pushToast({
        variant: 'error',
        message: err instanceof ApiError ? err.message : '复制规则集失败',
      });
    },
  });

  const deleteRuleMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ ok: boolean }>(`/api/workload/rule-sets/${id}`, {
        method: 'DELETE',
      }),
    onSuccess: (_res, deletedId) => {
      setDeletingRule(null);
      if (selectedRuleId === deletedId) {
        const fallback = ruleSets.find((r) => r.id !== deletedId);
        setSelectedRuleId(fallback?.id ?? '');
      }
      pushToast({ variant: 'success', message: '已删除自定义规则集' });
      void queryClient.invalidateQueries({ queryKey: queryKeys.workloadRuleSets });
    },
    onError: (err) => {
      setDeletingRule(null);
      pushToast({
        variant: 'error',
        message: err instanceof ApiError ? err.message : '删除规则集失败',
      });
    },
  });

  const saveRuleMutation = useMutation({
    mutationFn: async ({
      ruleSetId,
      body,
      recomputeAfter,
    }: {
      ruleSetId: string;
      body: UpdateWorkloadRuleSetBody;
      recomputeAfter: boolean;
    }) => {
      const updated = await apiFetch<WorkloadRuleSetDto>(`/api/workload/rule-sets/${ruleSetId}`, {
        method: 'PATCH',
        body,
      });
      let recomputeRes: RecomputeWorkloadResponse | null = null;
      if (recomputeAfter) {
        recomputeRes = await apiFetch<RecomputeWorkloadResponse>('/api/workload/recompute', {
          method: 'POST',
          body: { ruleSetId },
        });
      }
      return { updated, recomputeRes };
    },
    onSuccess: ({ updated, recomputeRes }) => {
      if (recomputeRes) {
        pushToast({
          variant: 'success',
          message: `已保存「${updated.name}」并重算绑定工作表：处理 ${recomputeRes.processed} 条（自动完成 ${recomputeRes.autoOk}）`,
        });
      } else {
        pushToast({ variant: 'success', message: `已保存规则集「${updated.name}」` });
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.workloadRuleSets });
      invalidateWorkbench();
    },
    onError: (err) => {
      pushToast({
        variant: 'error',
        message: err instanceof ApiError ? err.message : '保存规则集失败',
      });
    },
  });

  const bindWorksheetMutation = useMutation({
    mutationFn: ({ worksheetId, ruleSetId }: { worksheetId: string; ruleSetId: string | null }) =>
      apiFetch(`/api/workload/worksheets/${worksheetId}/rule`, {
        method: 'PUT',
        body: { ruleSetId },
      }),
    onSuccess: () => {
      pushToast({ variant: 'success', message: '已更新工作表规则集绑定' });
      void queryClient.invalidateQueries({ queryKey: queryKeys.workloadRuleSets });
      invalidateWorkbench();
    },
    onError: (err) => {
      pushToast({
        variant: 'error',
        message: err instanceof ApiError ? err.message : '更新绑定失败',
      });
    },
  });

  const previewMutation = useMutation({
    mutationFn: (body: PreviewWorkloadRuleBody) =>
      apiFetch<WorkloadRulePreviewResponse>('/api/workload/rule-sets/preview', {
        method: 'POST',
        body,
      }),
    onSuccess: (res) => {
      setPreviewResult(res);
      setPreviewCategory(currentDraftConfig.category);
    },
    onError: (err) => {
      pushToast({
        variant: 'error',
        message: err instanceof ApiError ? err.message : '试跑预览失败',
      });
    },
  });

  const recomputeWorksheetMutation = useMutation({
    mutationFn: (worksheetId: string) =>
      apiFetch<RecomputeWorkloadResponse>('/api/workload/recompute', {
        method: 'POST',
        body: { worksheetId },
      }),
    onSuccess: (res) => {
      pushToast({
        variant: 'success',
        message: `重算本表完成：处理 ${res.processed} 条（自动完成 ${res.autoOk} / 待复核 ${res.aiNeeded} / 缺来源 ${res.missingSource}）`,
      });
      setPreviewResult(null);
      setOnlyShowChanged(false);
      invalidateWorkbench();
    },
    onError: (err) => {
      pushToast({
        variant: 'error',
        message: err instanceof ApiError ? err.message : '重算本表失败',
      });
    },
  });

  const recomputeTaskMutation = useMutation({
    mutationFn: (taskId: string) =>
      apiFetch<RecomputeWorkloadResponse>('/api/workload/recompute', {
        method: 'POST',
        body: { taskId },
      }),
    onSuccess: (res) => {
      pushToast({
        variant: 'success',
        message:
          res.skippedManual > 0
            ? '该任务已手动锁定，未覆盖手动值'
            : '已重新解析并更新该任务工作量快照',
      });
      invalidateWorkbench();
    },
    onError: (err) => {
      pushToast({
        variant: 'error',
        message: err instanceof ApiError ? err.message : '重算此任务失败',
      });
    },
  });

  const patchTaskWorkloadMutation = useMutation({
    mutationFn: ({ taskId, body }: { taskId: string; body: UpdateTaskWorkloadBody }) =>
      apiFetch<{ ok: boolean }>(`/api/workload/tasks/${taskId}`, {
        method: 'PATCH',
        body,
      }),
    onSuccess: (_res, variables) => {
      if (variables.body.category === 'excluded') {
        pushToast({ variant: 'success', message: '已将该任务标记为「不计入统计」' });
        setActiveDrawerTaskId(null);
      } else if (variables.body.manualOverride === false) {
        pushToast({ variant: 'success', message: '已恢复自动解析并重算快照' });
      } else {
        pushToast({ variant: 'success', message: '已更新任务工作量状态' });
      }
      invalidateWorkbench();
    },
    onError: (err) => {
      pushToast({
        variant: 'error',
        message: err instanceof ApiError ? err.message : '更新任务工作量失败',
      });
    },
  });

  const handleSelectWorksheet = (wsId: string) => {
    setSelectedWorksheetId(wsId);
    setActiveDrawerTaskId(null);
    if (previewResult && previewResult.worksheetId !== wsId) {
      setPreviewResult(null);
      setOnlyShowChanged(false);
    }
  };

  const handleRunPreview = () => {
    if (!selectedRule || !selectedWorksheetId) {
      pushToast({ variant: 'error', message: '请先选择要试跑的工作表' });
      return;
    }
    previewMutation.mutate({
      ruleSetId: selectedRule.id,
      worksheetId: selectedWorksheetId,
      configOverride: currentDraftConfig,
    });
  };

  const handleSaveRule = (recomputeAfter: boolean) => {
    if (!selectedRule || !canManage) return;
    const trimmedName = draftName.trim();
    if (!trimmedName) {
      pushToast({ variant: 'error', message: '规则集名称不能为空' });
      return;
    }
    saveRuleMutation.mutate({
      ruleSetId: selectedRule.id,
      body: {
        name: trimmedName,
        description: draftDescription.trim(),
        config: currentDraftConfig,
      },
      recomputeAfter,
    });
  };

  const worksheetSelectOptions = useMemo(() => {
    if (!selectedRule) return [];
    const bound = bindings.filter((b) => b.ruleSetId === selectedRule.id);
    const others = bindings.filter((b) => b.ruleSetId !== selectedRule.id);
    return [
      ...bound.map((b) => ({
        value: b.worksheetId,
        label: b.worksheetName,
        group: '已绑定此规则集的工作表',
      })),
      ...others.map((b) => ({
        value: b.worksheetId,
        label: `${b.worksheetName}（当前：${b.ruleSetName}）`,
        group: '其他工作表',
      })),
    ];
  }, [bindings, selectedRule]);

  const isPreviewMode = Boolean(previewResult && previewResult.worksheetId === selectedWorksheetId);

  const persistedTasks = workbenchSummaryQuery.data?.tasks ?? [];
  const persistedTaskById = useMemo(
    () => new Map(persistedTasks.map((t) => [t.taskId, t])),
    [persistedTasks],
  );

  // 合并真实核对台行与试跑预览行
  const allWorkbenchRows: WorkbenchRow[] = useMemo(() => {
    if (isPreviewMode && previewResult) {
      return previewResult.items.map((item) =>
        buildPreviewRow(item, persistedTaskById.get(item.taskId), previewCategory),
      );
    }
    return persistedTasks.map((t) => ({
      taskId: t.taskId,
      title: t.title,
      workTitle: t.workTitle,
      publishedAt: t.publishedAt,
      publishUrl: t.publishUrl,
      category: t.category,
      status: t.status,
      prevStatus: null,
      durationSec: t.durationSec,
      durationMin: t.durationMin,
      prevDurationMin: null,
      jpChars: t.jpChars,
      prevJpChars: null,
      cnChars: t.cnChars,
      prevCnChars: null,
      pageCount: t.pageCount,
      prevPageCount: null,
      stageAssignees: t.stageAssignees,
      selectedFiles: [],
      evidence: t.evidence,
      aiReasons: t.aiReasons,
      missingReasons: t.missingReasons,
      warnings: [],
      manualOverride: t.manualOverride,
      hasDiff: false,
      sourceItem: t,
    }));
  }, [isPreviewMode, previewResult, persistedTaskById, persistedTasks, previewCategory]);

  const statusCounts = useMemo(() => {
    const counts: Record<WorkbenchStatusFilter, number> = {
      all: allWorkbenchRows.length,
      auto_ok: 0,
      ai_needed: 0,
      missing_source: 0,
      manual: 0,
    };
    for (const r of allWorkbenchRows) {
      counts[r.status] += 1;
    }
    return counts;
  }, [allWorkbenchRows]);

  const changedCount = useMemo(
    () => allWorkbenchRows.filter((r) => r.hasDiff).length,
    [allWorkbenchRows],
  );

  const filteredWorkbenchRows = useMemo(() => {
    const kw = workbenchSearch.trim().toLowerCase();
    return allWorkbenchRows.filter((row) => {
      if (isPreviewMode && onlyShowChanged && !row.hasDiff) return false;
      if (workbenchStatusFilter !== 'all' && row.status !== workbenchStatusFilter) return false;
      if (kw) {
        const hitTitle = row.title.toLowerCase().includes(kw);
        const hitWork = (row.workTitle ?? '').toLowerCase().includes(kw);
        const hitEvidence = row.evidence.some((e) => e.toLowerCase().includes(kw));
        const hitAssignee = Object.values(row.stageAssignees).some((names) =>
          names.some((n) => n.toLowerCase().includes(kw)),
        );
        if (!hitTitle && !hitWork && !hitEvidence && !hitAssignee) return false;
      }
      return true;
    });
  }, [allWorkbenchRows, isPreviewMode, onlyShowChanged, workbenchStatusFilter, workbenchSearch]);

  // 当前抽屉打开的任务对应的工作量上下文
  const activeDrawerWorkloadItem: TaskWorkloadItemDto | null = useMemo(() => {
    if (!activeDrawerTaskId || !selectedWorksheetId) return null;
    const persisted = persistedTaskById.get(activeDrawerTaskId);
    if (persisted) return persisted;
    const row = allWorkbenchRows.find((r) => r.taskId === activeDrawerTaskId);
    if (!row) return null;
    return {
      taskId: row.taskId,
      worksheetId: selectedWorksheetId,
      worksheetName: selectedBinding?.worksheetName ?? '',
      workId: null,
      workTitle: row.workTitle,
      title: row.title,
      publishedAt: row.publishedAt,
      publishUrl: row.publishUrl,
      category: row.category,
      status: row.status,
      durationSec: row.durationSec,
      durationMin: row.durationMin,
      cnChars: row.cnChars,
      jpChars: row.jpChars,
      pageCount: row.pageCount,
      stageAssignees: row.stageAssignees,
      evidence: row.evidence,
      aiReasons: row.aiReasons,
      missingReasons: row.missingReasons,
      manualOverride: row.manualOverride,
      computedAt: null,
    };
  }, [
    activeDrawerTaskId,
    selectedWorksheetId,
    persistedTaskById,
    allWorkbenchRows,
    selectedBinding,
  ]);

  if (ruleSetsQuery.isLoading) {
    return <p className="py-10 text-center text-sm text-zinc-500">正在加载规则集配置…</p>;
  }

  if (ruleSetsQuery.isError) {
    return (
      <Alert variant="error">{ruleSetsQuery.error?.message ?? '加载规则集失败，请稍后重试'}</Alert>
    );
  }

  return (
    <div className="space-y-4" data-testid="workload-rules-panel">
      {!canManage && (
        <Alert variant="info">
          当前角色仅有只读与试跑预览权限：你可以修改下方草稿并点击「试跑预览（不落库）」查看效果，但保存规则集与修改工作表绑定需要管理员权限。
        </Alert>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* 左侧栏：可复用规则集列表 + 工作表绑定区 */}
        <div className="min-w-0 space-y-4 lg:col-span-4">
          <Card className="space-y-3 p-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-zinc-950">可复用规则集</h2>
              {canManage && (
                <Button
                  type="button"
                  size="sm"
                  data-testid="workload-ruleset-create-btn"
                  onClick={() => {
                    setCreateError(null);
                    setNewRuleName('');
                    setNewRuleDesc('');
                    setNewRuleCat('av');
                    setCreateOpen(true);
                  }}
                  className="gap-1"
                >
                  <Plus className="h-3.5 w-3.5" />
                  新建
                </Button>
              )}
            </div>

            <div className="space-y-1.5" data-testid="workload-ruleset-list">
              {ruleSets.map((rs) => {
                const active = selectedRule?.id === rs.id;
                return (
                  <div
                    key={rs.id}
                    className={cn(
                      'rounded-[3px] border p-2.5 transition-colors',
                      active
                        ? 'border-zinc-900 bg-zinc-50'
                        : 'border-black/[0.08] bg-white hover:border-black/[0.18]',
                    )}
                  >
                    <button
                      type="button"
                      data-testid={`workload-ruleset-item-${rs.id}`}
                      onClick={() => setSelectedRuleId(rs.id)}
                      className="w-full text-left cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-medium text-zinc-950">
                          {rs.name}
                        </span>
                        <Badge variant={rs.isBuiltin ? 'muted' : 'default'}>
                          {rs.isBuiltin ? '内置' : '自定义'}
                        </Badge>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
                        <span>{WORKLOAD_CATEGORY_LABELS[rs.config.category]}</span>
                        <span>·</span>
                        <span>已绑定 {rs.boundWorksheetIds.length} 张工作表</span>
                      </div>
                    </button>

                    {canManage && active && (
                      <div className="mt-2 flex items-center gap-1.5 border-t border-black/[0.06] pt-2">
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          data-testid="workload-ruleset-copy-btn"
                          disabled={copyRuleMutation.isPending}
                          onClick={() => copyRuleMutation.mutate(rs)}
                          className="h-7 gap-1 px-2 text-[11px]"
                        >
                          <Copy className="h-3 w-3" />
                          复制
                        </Button>
                        {!rs.isBuiltin && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            data-testid="workload-ruleset-delete-btn"
                            disabled={deleteRuleMutation.isPending}
                            onClick={() => setDeletingRule(rs)}
                            className="h-7 gap-1 px-2 text-[11px] text-red-600 hover:bg-red-50 hover:text-red-700"
                          >
                            <Trash2 className="h-3 w-3" />
                            删除
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </Card>

          {/* 工作表绑定区 */}
          <Card className="space-y-3 p-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-zinc-950">工作表绑定</h2>
              <span className="text-[11px] text-zinc-400">{bindings.length} 张</span>
            </div>

            {bindings.length === 0 ? (
              <p className="py-4 text-center text-xs text-zinc-500">暂无工作表</p>
            ) : (
              <div className="space-y-2" data-testid="workload-worksheet-bindings">
                {bindings.map((b) => {
                  const isViewing = b.worksheetId === selectedWorksheetId;
                  return (
                    <div
                      key={b.worksheetId}
                      className={cn(
                        'space-y-1.5 rounded-[3px] border p-2.5 transition-colors',
                        isViewing
                          ? 'border-zinc-900/50 bg-zinc-50'
                          : 'border-black/[0.07] bg-zinc-50/40',
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => handleSelectWorksheet(b.worksheetId)}
                          className="truncate text-left text-xs font-medium text-zinc-900 hover:underline cursor-pointer"
                          title={`在核对台查看「${b.worksheetName}」`}
                        >
                          {b.worksheetName}
                        </button>
                        <div className="flex shrink-0 items-center gap-1">
                          <Badge variant={b.isExplicit ? 'default' : 'muted'}>
                            {b.isExplicit ? '显式绑定' : '默认推断'}
                          </Badge>
                        </div>
                      </div>

                      {canManage ? (
                        <SelectField
                          aria-label={`为 ${b.worksheetName} 绑定规则集`}
                          size="xs"
                          disabled={bindWorksheetMutation.isPending}
                          value={b.isExplicit ? b.ruleSetId : DEFAULT_BINDING_VALUE}
                          onValueChange={(val) => {
                            bindWorksheetMutation.mutate({
                              worksheetId: b.worksheetId,
                              ruleSetId: val === DEFAULT_BINDING_VALUE ? null : val,
                            });
                          }}
                          options={[
                            {
                              value: DEFAULT_BINDING_VALUE,
                              label: `默认推断（当前：${b.ruleSetName}）`,
                            },
                            ...ruleSets.map((rs) => ({
                              value: rs.id,
                              label: `${rs.name}（${WORKLOAD_CATEGORY_LABELS[rs.config.category]}）`,
                            })),
                          ]}
                        />
                      ) : (
                        <div className="text-[11px] text-zinc-500">规则集：{b.ruleSetName}</div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </div>

        {/* 右侧栏：绑定工作表快选条 + 可折叠规则集编辑器 + 单表核对台 */}
        <div className="min-w-0 space-y-4 lg:col-span-8">
          {selectedRule ? (
            <>
              {/* 绑定工作表快选条 */}
              <Card className="space-y-3 p-4" data-testid="workload-bound-worksheets-bar">
                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-center gap-2">
                    <Table2 className="h-4 w-4 text-zinc-500" />
                    <span className="text-sm font-semibold text-zinc-950">绑定工作表快选</span>
                    <Badge variant="muted">{boundWorksheetsForSelectedRule.length} 张</Badge>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <SelectField
                      aria-label="选择试跑工作表"
                      size="sm"
                      className="w-full sm:w-64"
                      value={selectedWorksheetId}
                      onValueChange={handleSelectWorksheet}
                      placeholder="切换查看任意工作表"
                      options={worksheetSelectOptions}
                    />
                  </div>
                </div>

                {boundWorksheetsForSelectedRule.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {boundWorksheetsForSelectedRule.map((b) => {
                      const active = b.worksheetId === selectedWorksheetId;
                      return (
                        <button
                          key={b.worksheetId}
                          type="button"
                          data-testid={`workload-ws-pill-${b.worksheetId}`}
                          onClick={() => handleSelectWorksheet(b.worksheetId)}
                          className={cn(
                            'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors cursor-pointer',
                            active
                              ? 'border-zinc-900 bg-zinc-900 text-white'
                              : 'border-black/[0.1] bg-zinc-50 text-zinc-700 hover:border-zinc-400 hover:bg-zinc-100 hover:text-zinc-950',
                          )}
                        >
                          <span className="max-w-[180px] truncate">{b.worksheetName}</span>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-xs text-zinc-500">
                    当前规则集暂无绑定工作表，可通过右侧下拉框选择任意工作表进行核对或试跑预览。
                  </p>
                )}
              </Card>

              {/* 可折叠规则集编辑器 */}
              <Card className="p-4 sm:p-5" data-testid="workload-ruleset-editor">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    data-testid="workload-ruleset-editor-toggle"
                    onClick={() => setEditorExpanded((v) => !v)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
                  >
                    {editorExpanded ? (
                      <ChevronDown className="h-4 w-4 shrink-0 text-zinc-500" />
                    ) : (
                      <ChevronRight className="h-4 w-4 shrink-0 text-zinc-500" />
                    )}
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-base font-semibold text-zinc-950">规则集编辑器</h2>
                        <Badge variant={selectedRule.isBuiltin ? 'muted' : 'default'}>
                          {selectedRule.isBuiltin ? '内置规则集' : '自定义规则集'}
                        </Badge>
                        {!editorExpanded && (
                          <span className="truncate text-xs text-zinc-500">
                            {draftName} · {WORKLOAD_CATEGORY_LABELS[draftConfig.category]}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>

                  <div className="flex shrink-0 items-center gap-2">
                    {!editorExpanded && (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        data-testid="workload-preview-btn"
                        disabled={previewMutation.isPending || !selectedWorksheetId}
                        onClick={handleRunPreview}
                        className="gap-1.5"
                      >
                        <Play className="h-3.5 w-3.5" />
                        {previewMutation.isPending ? '试跑中…' : '试跑预览（不落库）'}
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setEditorExpanded((v) => !v)}
                      className="text-xs text-zinc-500"
                    >
                      {editorExpanded ? '收起配置' : '展开配置'}
                    </Button>
                  </div>
                </div>

                {editorExpanded && (
                  <div className="mt-4 space-y-4 border-t border-black/[0.06] pt-4">
                    <p className="text-xs text-zinc-500">
                      调整下方解析口径后可直接点击「试跑预览（不落库）」，在下方核对台中实时叠加差异对比。
                    </p>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <Label htmlFor="wl-rule-name">规则集名称</Label>
                        <Input
                          id="wl-rule-name"
                          data-testid="workload-ruleset-name-input"
                          value={draftName}
                          onChange={(e) => setDraftName(e.target.value)}
                          maxLength={80}
                        />
                      </div>
                      <div>
                        <Label htmlFor="wl-rule-category">统计大类</Label>
                        <SelectField
                          id="wl-rule-category"
                          value={draftConfig.category}
                          onValueChange={(val) =>
                            setDraftConfig((prev) => ({
                              ...prev,
                              category: val as WorkloadCategory,
                            }))
                          }
                          options={ALL_WORKLOAD_CATEGORIES.map((c) => ({
                            value: c,
                            label: WORKLOAD_CATEGORY_LABELS[c],
                          }))}
                        />
                      </div>
                    </div>

                    <div>
                      <Label htmlFor="wl-rule-desc">说明</Label>
                      <Input
                        id="wl-rule-desc"
                        value={draftDescription}
                        onChange={(e) => setDraftDescription(e.target.value)}
                        placeholder="可选：记录该规则集适用的工作表与解析口径"
                        maxLength={400}
                      />
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <Label htmlFor="wl-rule-include-mode">纳入统计范围</Label>
                        <SelectField
                          id="wl-rule-include-mode"
                          value={draftConfig.includeMode}
                          onValueChange={(val) =>
                            setDraftConfig((prev) => ({
                              ...prev,
                              includeMode: val as WorkloadIncludeMode,
                            }))
                          }
                          options={(
                            Object.keys(WORKLOAD_INCLUDE_MODE_LABELS) as WorkloadIncludeMode[]
                          ).map((m) => ({
                            value: m,
                            label: WORKLOAD_INCLUDE_MODE_LABELS[m],
                          }))}
                        />
                      </div>
                      <div>
                        <Label htmlFor="wl-rule-multi-attach">多附件冲突策略</Label>
                        <SelectField
                          id="wl-rule-multi-attach"
                          value={draftConfig.multiAttachmentStrategy}
                          onValueChange={(val) =>
                            setDraftConfig((prev) => ({
                              ...prev,
                              multiAttachmentStrategy: val as WorkloadMultiAttachmentStrategy,
                            }))
                          }
                          options={(
                            Object.keys(
                              WORKLOAD_MULTI_ATTACHMENT_STRATEGY_LABELS,
                            ) as WorkloadMultiAttachmentStrategy[]
                          ).map((s) => ({
                            value: s,
                            label: WORKLOAD_MULTI_ATTACHMENT_STRATEGY_LABELS[s],
                          }))}
                        />
                      </div>
                    </div>

                    {/* 指标来源多选与顺序调整 */}
                    <div className="space-y-3">
                      <OrderedSourceSelector
                        title="时长来源（durationSources）"
                        options={WORKLOAD_DURATION_SOURCE_OPTIONS}
                        selected={draftConfig.durationSources}
                        onChange={(next) =>
                          setDraftConfig((prev) => ({ ...prev, durationSources: next }))
                        }
                      />
                      <OrderedSourceSelector
                        title="文本字数来源（textSources）"
                        options={WORKLOAD_TEXT_SOURCE_OPTIONS}
                        selected={draftConfig.textSources}
                        onChange={(next) =>
                          setDraftConfig((prev) => ({ ...prev, textSources: next }))
                        }
                      />
                      <OrderedSourceSelector
                        title="张数 / 页数来源（pageSources）"
                        options={WORKLOAD_PAGE_SOURCE_OPTIONS}
                        selected={draftConfig.pageSources}
                        onChange={(next) =>
                          setDraftConfig((prev) => ({ ...prev, pageSources: next }))
                        }
                      />
                    </div>

                    {/* 布尔选项 */}
                    <div className="flex flex-col gap-2.5 rounded-[3px] border border-black/[0.08] bg-zinc-50/50 p-3 sm:flex-row sm:flex-wrap sm:gap-6">
                      <label className="inline-flex items-center gap-2 text-xs text-zinc-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={draftConfig.dedupSameSizeAttachments}
                          onChange={(e) =>
                            setDraftConfig((prev) => ({
                              ...prev,
                              dedupSameSizeAttachments: e.target.checked,
                            }))
                          }
                          className="h-3.5 w-3.5 rounded border-zinc-300 accent-zinc-900"
                        />
                        <span>同名同大小附件自动去重</span>
                      </label>

                      <label className="inline-flex items-center gap-2 text-xs text-zinc-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={draftConfig.ignoreUnmappedStageNotes}
                          onChange={(e) =>
                            setDraftConfig((prev) => ({
                              ...prev,
                              ignoreUnmappedStageNotes: e.target.checked,
                            }))
                          }
                          className="h-3.5 w-3.5 rounded border-zinc-300 accent-zinc-900"
                        />
                        <span>忽略未映射工序列的备注（不触发歧义告警）</span>
                      </label>
                    </div>

                    {/* 自定义工序列映射表 */}
                    <div className="space-y-2 rounded-[3px] border border-black/[0.08] p-3">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <div className="text-xs font-semibold text-zinc-800">
                            自定义工序列映射（stageMappings）
                          </div>
                          <div className="text-[11px] text-zinc-400">
                            留空时使用系统默认工序列映射；添加条目可将特定列名显式映射到标准工序。
                          </div>
                        </div>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            setStageRows((prev) => [
                              ...prev,
                              { id: `new-${stageRowSeq}`, columnName: '', stage: 'trans' },
                            ]);
                            setStageRowSeq((n) => n + 1);
                          }}
                          className="h-7 gap-1 px-2 text-xs"
                        >
                          <Plus className="h-3 w-3" />
                          添加映射
                        </Button>
                      </div>

                      {stageRows.length === 0 ? (
                        <p className="py-2 text-xs text-zinc-400">
                          当前为空，将使用系统默认工序映射。
                        </p>
                      ) : (
                        <div className="space-y-2 pt-1">
                          {stageRows.map((row) => (
                            <div
                              key={row.id}
                              className="flex flex-wrap items-center gap-2 sm:flex-nowrap"
                            >
                              <Input
                                value={row.columnName}
                                onChange={(e) =>
                                  setStageRows((prev) =>
                                    prev.map((r) =>
                                      r.id === row.id ? { ...r, columnName: e.target.value } : r,
                                    ),
                                  )
                                }
                                placeholder="工作表工序列名（如：打轴、二校）"
                                className="h-8 flex-1 text-xs"
                              />
                              <ArrowRight className="hidden h-3.5 w-3.5 shrink-0 text-zinc-400 sm:block" />
                              <SelectField
                                aria-label="映射到标准工序"
                                size="sm"
                                className="w-36 shrink-0"
                                value={row.stage}
                                onValueChange={(val) =>
                                  setStageRows((prev) =>
                                    prev.map((r) =>
                                      r.id === row.id
                                        ? { ...r, stage: val as WorkloadStandardStage }
                                        : r,
                                    ),
                                  )
                                }
                                options={(
                                  Object.keys(
                                    WORKLOAD_STANDARD_STAGE_LABELS,
                                  ) as WorkloadStandardStage[]
                                ).map((st) => ({
                                  value: st,
                                  label: WORKLOAD_STANDARD_STAGE_LABELS[st],
                                }))}
                              />
                              <button
                                type="button"
                                aria-label="删除该映射"
                                onClick={() =>
                                  setStageRows((prev) => prev.filter((r) => r.id !== row.id))
                                }
                                className="rounded p-1.5 text-zinc-400 hover:bg-red-50 hover:text-red-600 cursor-pointer"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* 操作按钮栏 */}
                    <div className="flex flex-wrap items-center justify-end gap-2 border-t border-black/[0.06] pt-3">
                      <Button
                        type="button"
                        variant="secondary"
                        data-testid="workload-preview-btn"
                        disabled={previewMutation.isPending || !selectedWorksheetId}
                        onClick={handleRunPreview}
                        className="gap-1.5"
                      >
                        <Play className="h-3.5 w-3.5" />
                        {previewMutation.isPending ? '试跑中…' : '试跑预览（不落库）'}
                      </Button>

                      {canManage && (
                        <>
                          <Button
                            type="button"
                            variant="secondary"
                            data-testid="workload-ruleset-save-btn"
                            disabled={saveRuleMutation.isPending}
                            onClick={() => handleSaveRule(false)}
                            className="gap-1.5"
                          >
                            <Save className="h-3.5 w-3.5" />
                            保存规则集
                          </Button>
                          <Button
                            type="button"
                            data-testid="workload-ruleset-save-recompute-btn"
                            disabled={saveRuleMutation.isPending}
                            onClick={() => handleSaveRule(true)}
                            className="gap-1.5"
                          >
                            <RefreshCw
                              className={cn(
                                'h-3.5 w-3.5',
                                saveRuleMutation.isPending && 'animate-spin',
                              )}
                            />
                            保存并重算绑定工作表
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </Card>

              {/* 单表轻量核对台（普通 HTML 表格，零 Canvas） */}
              <Card className="space-y-4 p-4 sm:p-5" data-testid="workload-workbench-panel">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-base font-semibold text-zinc-950">单表核对台</h2>
                      {selectedBinding && (
                        <>
                          <span className="truncate text-sm font-medium text-zinc-700">
                            {selectedBinding.worksheetName}
                          </span>
                          <Badge variant="muted">{selectedBinding.ruleSetName}</Badge>
                        </>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-zinc-500">
                      点击任意任务行即可从右侧滑出原表详情抽屉，直接修改字段、工序或附件并实时刷新核算结果。
                    </p>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      data-testid="workload-workbench-recompute-btn"
                      disabled={recomputeWorksheetMutation.isPending || !selectedWorksheetId}
                      onClick={() => {
                        if (selectedWorksheetId) {
                          recomputeWorksheetMutation.mutate(selectedWorksheetId);
                        }
                      }}
                      className="gap-1.5"
                    >
                      <RefreshCw
                        className={cn(
                          'h-3.5 w-3.5',
                          recomputeWorksheetMutation.isPending && 'animate-spin',
                        )}
                      />
                      {recomputeWorksheetMutation.isPending ? '重算中…' : '重算本表'}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      data-testid="workload-workbench-preview-btn"
                      disabled={previewMutation.isPending || !selectedWorksheetId}
                      onClick={handleRunPreview}
                      className="gap-1.5"
                    >
                      <Play className="h-3.5 w-3.5" />
                      {previewMutation.isPending ? '试跑中…' : '试跑预览'}
                    </Button>
                  </div>
                </div>

                {/* 试跑预览模式叠加横幅 */}
                {isPreviewMode && previewResult && (
                  <div
                    data-testid="workload-preview-banner"
                    className="flex flex-col gap-2.5 rounded-[3px] border border-blue-200 bg-blue-50/80 px-3 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div
                      className="flex flex-wrap items-center gap-2"
                      data-testid="workload-preview-summary"
                    >
                      <span className="inline-flex items-center gap-1 font-semibold text-blue-950">
                        <Eye className="h-3.5 w-3.5 text-blue-600" />
                        试跑预览模式（不落库）
                      </span>
                      <span className="text-blue-400">·</span>
                      <span className="font-medium text-blue-900">
                        {previewResult.worksheetName}
                      </span>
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
                          onChange={(e) => setOnlyShowChanged(e.target.checked)}
                          className="h-3.5 w-3.5 rounded border-blue-300 accent-blue-700"
                        />
                        <span>仅看有变动 ({changedCount})</span>
                      </label>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        data-testid="workload-preview-exit-btn"
                        onClick={() => {
                          setPreviewResult(null);
                          setOnlyShowChanged(false);
                        }}
                        className="h-7 px-2 text-xs"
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
                          ['missing_source', '缺源'],
                          ['manual', '手动锁定'],
                        ] as const
                      ).map(([key, label]) => {
                        const active = workbenchStatusFilter === key;
                        return (
                          <button
                            key={key}
                            type="button"
                            data-testid={`workload-workbench-status-${key}`}
                            onClick={() => setWorkbenchStatusFilter(key)}
                            className={cn(
                              'inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer',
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

                    <div className="relative w-full sm:w-56">
                      <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
                      <Input
                        data-testid="workload-workbench-search"
                        value={workbenchSearch}
                        onChange={(e) => setWorkbenchSearch(e.target.value)}
                        placeholder="搜索任务、作品、负责人…"
                        aria-label="搜索核对台任务"
                        className="h-8 pr-7 pl-8 text-xs"
                      />
                      {workbenchSearch && (
                        <button
                          type="button"
                          onClick={() => setWorkbenchSearch('')}
                          aria-label="清空搜索"
                          className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-zinc-400 hover:text-zinc-700 cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* 核对台表格内容 */}
                {!selectedWorksheetId ? (
                  <div className="rounded-[3px] border border-dashed border-black/[0.12] bg-zinc-50/50 px-4 py-8 text-center text-xs text-zinc-500">
                    请先在上方选择一张工作表以加载核对台数据。
                  </div>
                ) : workbenchSummaryQuery.isLoading && !isPreviewMode ? (
                  <p className="py-8 text-center text-xs text-zinc-500">正在加载工作表核算数据…</p>
                ) : workbenchSummaryQuery.isError && !isPreviewMode ? (
                  <Alert variant="error">
                    {workbenchSummaryQuery.error?.message ?? '加载单表工作量数据失败'}
                  </Alert>
                ) : filteredWorkbenchRows.length === 0 ? (
                  <div className="rounded-[3px] border border-dashed border-black/[0.12] bg-zinc-50/50 px-4 py-8 text-center text-xs text-zinc-500">
                    {allWorkbenchRows.length === 0
                      ? '当前工作表下暂无纳入统计的任务（若刚修改规则或补充了附件，可点击「重算本表」）'
                      : '当前筛选条件下没有匹配的任务'}
                  </div>
                ) : (
                  <div
                    className="overflow-x-auto"
                    data-testid={isPreviewMode ? 'workload-preview-table' : undefined}
                  >
                    <table
                      className="w-full min-w-[760px] text-left text-xs"
                      data-testid="workload-workbench-table"
                    >
                      <thead className="border-b border-black/[0.08] text-zinc-500">
                        <tr>
                          <th className="py-2 pr-3 font-medium">任务 / 作品</th>
                          <th className="py-2 pr-3 font-medium">发布日期 & 链接</th>
                          <th className="py-2 pr-3 font-medium">负责人</th>
                          <th className="py-2 pr-3 font-medium">统计状态</th>
                          <th className="py-2 pr-3 font-medium">算值结果</th>
                          <th className="py-2 font-medium">命中来源 / 证据</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-black/[0.05]">
                        {filteredWorkbenchRows.map((row) => {
                          const statusChanged =
                            isPreviewMode &&
                            row.prevStatus !== null &&
                            row.prevStatus !== row.status;
                          const hasWarnings =
                            row.warnings.length > 0 ||
                            row.aiReasons.length > 0 ||
                            row.missingReasons.length > 0;
                          const assigneeEntries = formatStageAssigneesSummary(row.stageAssignees);
                          const isSelected = activeDrawerTaskId === row.taskId;

                          return (
                            <tr
                              key={row.taskId}
                              data-testid="workload-workbench-row"
                              onClick={() => setActiveDrawerTaskId(row.taskId)}
                              className={cn(
                                'align-top transition-colors cursor-pointer hover:bg-zinc-100/70',
                                isSelected && 'bg-indigo-50/60',
                                !isSelected && isPreviewMode && row.hasDiff && 'bg-blue-50/40',
                                !isSelected &&
                                  !(isPreviewMode && row.hasDiff) &&
                                  hasWarnings &&
                                  'bg-amber-50/25',
                              )}
                            >
                              <td className="max-w-[220px] py-2.5 pr-3">
                                <div className="font-medium text-zinc-900 break-words">
                                  {row.title}
                                </div>
                                {row.workTitle && (
                                  <div className="mt-0.5 text-[11px] text-zinc-400 break-words">
                                    {row.workTitle}
                                  </div>
                                )}
                              </td>

                              <td className="py-2.5 pr-3 whitespace-nowrap text-zinc-600">
                                <div className="flex items-center gap-1.5">
                                  <span className="tabular-nums">
                                    {row.publishedAt ? row.publishedAt.slice(0, 10) : '—'}
                                  </span>
                                  {row.publishUrl && (
                                    <a
                                      href={row.publishUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      aria-label={`打开「${row.title}」发布链接`}
                                      onClick={(e) => e.stopPropagation()}
                                      className="inline-flex items-center rounded p-0.5 text-zinc-400 hover:bg-black/[0.06] hover:text-zinc-800"
                                    >
                                      <ExternalLink className="h-3 w-3" />
                                    </a>
                                  )}
                                </div>
                              </td>

                              <td className="max-w-[180px] py-2.5 pr-3">
                                {assigneeEntries.length > 0 ? (
                                  <div className="space-y-0.5 text-[11px] text-zinc-600">
                                    {assigneeEntries.map((entry) => (
                                      <div key={entry.stage} className="truncate">
                                        <span className="text-zinc-400">{entry.stage}：</span>
                                        <span className="text-zinc-700">{entry.names}</span>
                                      </div>
                                    ))}
                                  </div>
                                ) : (
                                  <span className="text-zinc-400">—</span>
                                )}
                              </td>

                              <td className="max-w-[220px] py-2.5 pr-3 space-y-1">
                                <div className="whitespace-nowrap">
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
                                {row.warnings.length > 0 && (
                                  <div className="flex items-start gap-1 rounded-[2px] bg-amber-100/80 px-1.5 py-0.5 text-[11px] text-amber-900">
                                    <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                                    <span>{row.warnings.join('；')}</span>
                                  </div>
                                )}
                                {row.aiReasons.length > 0 && (
                                  <div className="rounded-[2px] bg-amber-50 px-1.5 py-0.5 text-[11px] text-amber-800">
                                    待复核：{row.aiReasons.join('；')}
                                  </div>
                                )}
                                {row.missingReasons.length > 0 && (
                                  <div className="rounded-[2px] bg-red-50 px-1.5 py-0.5 text-[11px] text-red-700">
                                    缺来源：{row.missingReasons.join('；')}
                                  </div>
                                )}
                              </td>

                              <td className="py-2.5 pr-3">
                                <WorkbenchMetricCell row={row} isPreviewMode={isPreviewMode} />
                              </td>

                              <td className="max-w-[220px] py-2.5 space-y-1 text-zinc-600">
                                {row.selectedFiles.length > 0 && (
                                  <div className="font-medium text-zinc-800 break-all">
                                    文件：{row.selectedFiles.join('、')}
                                  </div>
                                )}
                                {row.evidence.length > 0 ? (
                                  <div className="text-[11px] text-zinc-500 break-words">
                                    {row.evidence.join('；')}
                                  </div>
                                ) : (
                                  <span className="text-zinc-400">—</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            </>
          ) : (
            <Card className="p-8 text-center text-sm text-zinc-500">
              请先在左侧选择或新建规则集
            </Card>
          )}
        </div>
      </div>

      {/* 原地修改任务详情抽屉（复用原版 TaskDetailDrawer + 顶部工作量解析明细卡） */}
      <TaskDetailDrawer
        worksheetId={selectedWorksheetId || null}
        taskId={activeDrawerTaskId}
        open={Boolean(activeDrawerTaskId && selectedWorksheetId)}
        onClose={() => {
          setActiveDrawerTaskId(null);
          invalidateWorkbench();
        }}
        onMutated={invalidateWorkbench}
        workloadContext={
          activeDrawerWorkloadItem
            ? {
                item: activeDrawerWorkloadItem,
                ruleSetName: selectedBinding?.ruleSetName ?? selectedRule?.name,
                recomputing: recomputeTaskMutation.isPending,
                onRecomputeTask: () => {
                  recomputeTaskMutation.mutate(activeDrawerWorkloadItem.taskId);
                },
                onManualEdit: () => {
                  setManualEditTask(activeDrawerWorkloadItem);
                },
                onExcludeTask: () => {
                  patchTaskWorkloadMutation.mutate({
                    taskId: activeDrawerWorkloadItem.taskId,
                    body: { category: 'excluded', manualOverride: true },
                  });
                },
                onRestoreAuto: () => {
                  patchTaskWorkloadMutation.mutate({
                    taskId: activeDrawerWorkloadItem.taskId,
                    body: { manualOverride: false },
                  });
                },
              }
            : undefined
        }
      />

      {/* 手动修正工作量弹窗 */}
      {manualEditTask && (
        <TaskManualEditDialog
          key={manualEditTask.taskId}
          task={manualEditTask}
          onClose={() => setManualEditTask(null)}
          onSaved={invalidateWorkbench}
        />
      )}

      {/* 新建规则集弹窗 */}
      <ModalDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        title="新建可复用规则集"
        description="选择统计大类后会预填充该大类的推荐来源配置，创建后可继续细调并试跑。"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setCreateError(null);
            const trimmed = newRuleName.trim();
            if (!trimmed) {
              setCreateError('请输入规则集名称');
              return;
            }
            createRuleMutation.mutate({
              name: trimmed,
              description: newRuleDesc.trim() || undefined,
              config: createDefaultRuleConfig(newRuleCat),
            });
          }}
          className="space-y-4"
        >
          {createError && <Alert variant="error">{createError}</Alert>}
          <div>
            <Label htmlFor="wl-new-rule-name">规则集名称</Label>
            <Input
              id="wl-new-rule-name"
              data-testid="workload-new-ruleset-name-input"
              value={newRuleName}
              onChange={(e) => setNewRuleName(e.target.value)}
              placeholder="例如：广播剧专用规则"
              maxLength={80}
            />
          </div>
          <div>
            <Label htmlFor="wl-new-rule-cat">统计大类</Label>
            <SelectField
              id="wl-new-rule-cat"
              value={newRuleCat}
              onValueChange={(v) => setNewRuleCat(v as WorkloadCategory)}
              options={ALL_WORKLOAD_CATEGORIES.map((c) => ({
                value: c,
                label: WORKLOAD_CATEGORY_LABELS[c],
              }))}
            />
          </div>
          <div>
            <Label htmlFor="wl-new-rule-desc">说明（可选）</Label>
            <Input
              id="wl-new-rule-desc"
              value={newRuleDesc}
              onChange={(e) => setNewRuleDesc(e.target.value)}
              placeholder="简述该规则集的适用场景"
              maxLength={400}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button
              type="submit"
              data-testid="workload-new-ruleset-submit-btn"
              disabled={createRuleMutation.isPending}
            >
              {createRuleMutation.isPending ? '创建中…' : '创建规则集'}
            </Button>
          </div>
        </form>
      </ModalDialog>

      {/* 删除自定义规则集确认弹窗 */}
      <ConfirmDialog
        open={Boolean(deletingRule)}
        onOpenChange={(open) => {
          if (!open) setDeletingRule(null);
        }}
        title="删除自定义规则集"
        message={`确定要删除规则集「${deletingRule?.name ?? ''}」吗？此前显式绑定到该规则集的工作表将恢复默认推断。`}
        pending={deleteRuleMutation.isPending}
        onConfirm={() => {
          if (deletingRule) deleteRuleMutation.mutate(deletingRule.id);
        }}
      />
    </div>
  );
}
