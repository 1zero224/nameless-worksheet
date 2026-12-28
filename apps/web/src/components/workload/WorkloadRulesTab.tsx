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
  type WorkloadCategory,
  type WorkloadIncludeMode,
  type WorkloadMultiAttachmentStrategy,
  type WorkloadRuleConfig,
  type WorkloadRulePreviewItemDto,
  type WorkloadRulePreviewResponse,
  type WorkloadRuleSetDto,
  type WorkloadRuleSetsResponse,
  type WorkloadStandardStage,
  type WorkloadSummaryResponse,
} from '@nw/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Copy,
  Link2,
  Play,
  Plus,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Table2,
  Trash2,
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
  WORKLOAD_DURATION_SOURCE_OPTIONS,
  WORKLOAD_PAGE_SOURCE_OPTIONS,
  WORKLOAD_STANDARD_STAGE_LABELS,
  WORKLOAD_TEXT_SOURCE_OPTIONS,
} from './constants.js';
import { TaskManualEditDialog } from './TaskManualEditDialog.js';
import {
  type WorkbenchRow,
  type WorkbenchStatusFilter,
  WorkloadWorkbench,
} from './WorkloadWorkbench.js';

const DEFAULT_BINDING_VALUE = '__default__';

interface StageMappingRow {
  id: string;
  columnName: string;
  stage: WorkloadStandardStage;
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

function summarizeSourceLabels<T extends string>(
  selected: T[],
  options: Array<{ value: T; label: string }>,
): string {
  if (selected.length === 0) return '';
  const map = new Map(options.map((o) => [o.value, o.label]));
  return selected.map((v) => map.get(v) ?? v).join(' → ');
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
    workId: item.workId ?? persisted?.workId ?? null,
    workTitle: item.workTitle ?? persisted?.workTitle ?? null,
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
    stageOverrides: persisted?.stageOverrides ?? {},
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

  // 默认折叠编辑器与工作表绑定区，让全宽核对台成为首屏主角
  const [editorExpanded, setEditorExpanded] = useState(false);
  const [bindingsExpanded, setBindingsExpanded] = useState(false);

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
      setEditorExpanded(true);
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
      setEditorExpanded(true);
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
      workId: t.workId,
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
      stageOverrides: t.stageOverrides ?? {},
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
      workId: row.workId,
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
      stageOverrides: row.stageOverrides,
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

  const ruleSummaryTags = useMemo(() => {
    const tags: string[] = [];
    tags.push(WORKLOAD_INCLUDE_MODE_LABELS[draftConfig.includeMode]);
    const dur = summarizeSourceLabels(
      draftConfig.durationSources,
      WORKLOAD_DURATION_SOURCE_OPTIONS,
    );
    if (dur) tags.push(`时长：${dur}`);
    const txt = summarizeSourceLabels(draftConfig.textSources, WORKLOAD_TEXT_SOURCE_OPTIONS);
    if (txt) tags.push(`字数：${txt}`);
    const pg = summarizeSourceLabels(draftConfig.pageSources, WORKLOAD_PAGE_SOURCE_OPTIONS);
    if (pg) tags.push(`张数：${pg}`);
    return tags;
  }, [draftConfig]);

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

      {/* 区域 1：顶部紧凑控制条（规则集切换 + 绑定工作表快选 + 按需展开工作表绑定管理） */}
      <Card className="space-y-3.5 p-4" data-testid="workload-bound-worksheets-bar">
        {/* 第一排：规则集切换条 */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <SlidersHorizontal className="h-4 w-4 text-zinc-500" />
              <span className="text-sm font-semibold text-zinc-950">规则集</span>
              <span className="text-xs text-zinc-400">{ruleSets.length} 套</span>
            </div>

            {canManage && (
              <div className="flex flex-wrap items-center gap-1.5">
                {selectedRule && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    data-testid="workload-ruleset-copy-btn"
                    disabled={copyRuleMutation.isPending}
                    onClick={() => copyRuleMutation.mutate(selectedRule)}
                    className="h-7 gap-1 px-2.5 text-xs"
                  >
                    <Copy className="h-3 w-3" />
                    复制当前
                  </Button>
                )}
                {selectedRule && !selectedRule.isBuiltin && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    data-testid="workload-ruleset-delete-btn"
                    disabled={deleteRuleMutation.isPending}
                    onClick={() => setDeletingRule(selectedRule)}
                    className="h-7 gap-1 px-2 text-xs text-red-600 hover:bg-red-50 hover:text-red-700"
                  >
                    <Trash2 className="h-3 w-3" />
                    删除
                  </Button>
                )}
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
                  className="h-7 gap-1 px-2.5 text-xs"
                >
                  <Plus className="h-3.5 w-3.5" />
                  新建规则集
                </Button>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5" data-testid="workload-ruleset-list">
            {ruleSets.map((rs) => {
              const active = selectedRule?.id === rs.id;
              const effectiveBoundCount = bindings.filter((b) => b.ruleSetId === rs.id).length;
              return (
                <button
                  key={rs.id}
                  type="button"
                  data-testid={`workload-ruleset-item-${rs.id}`}
                  onClick={() => setSelectedRuleId(rs.id)}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-[4px] border px-2.5 py-1.5 text-xs transition-colors cursor-pointer',
                    active
                      ? 'border-zinc-900 bg-zinc-900 text-white'
                      : 'border-black/[0.09] bg-white text-zinc-700 hover:border-zinc-400 hover:text-zinc-950',
                  )}
                >
                  <span className="max-w-[180px] truncate font-medium">{rs.name}</span>
                  <span
                    className={cn(
                      'rounded px-1 py-0.5 text-[10px]',
                      active ? 'bg-white/15 text-zinc-100' : 'bg-zinc-100 text-zinc-500',
                    )}
                  >
                    {rs.isBuiltin ? '内置' : '自定义'}
                  </span>
                  <span
                    className={cn(
                      'text-[11px] tabular-nums',
                      active ? 'text-zinc-300' : 'text-zinc-400',
                    )}
                  >
                    {effectiveBoundCount}表
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 第二排：工作表快选条 + 切换任意表 + 绑定管理开关 */}
        <div className="space-y-2 border-t border-black/[0.06] pt-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <Table2 className="h-4 w-4 text-zinc-500" />
              <span className="text-xs font-semibold text-zinc-800">查看工作表</span>
              <span className="text-[11px] text-zinc-400">
                当前规则集适用 {boundWorksheetsForSelectedRule.length} 张
              </span>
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
              <Button
                type="button"
                variant="secondary"
                size="sm"
                data-testid="workload-bindings-toggle-btn"
                onClick={() => setBindingsExpanded((v) => !v)}
                className="gap-1.5 text-xs"
              >
                <Link2 className="h-3.5 w-3.5" />
                {bindingsExpanded ? '收起表绑定' : `表绑定设置 (${bindings.length})`}
              </Button>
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
                    <span className="max-w-[200px] truncate">{b.worksheetName}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="text-xs text-zinc-500">
              当前规则集暂无绑定工作表，可通过右侧下拉框选择任意工作表进行核对或试跑预览。
            </p>
          )}

          {/* 按需展开的全部工作表绑定网格 */}
          {bindingsExpanded && (
            <div
              className="mt-2 rounded-[4px] border border-black/[0.08] bg-zinc-50/60 p-3"
              data-testid="workload-worksheet-bindings"
            >
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-zinc-800">
                  全部工作表规则绑定（点击表名可直接切换下方核对台）
                </span>
                <span className="text-[11px] text-zinc-400">{bindings.length} 张</span>
              </div>
              {bindings.length === 0 ? (
                <p className="py-3 text-center text-xs text-zinc-500">暂无工作表</p>
              ) : (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {bindings.map((b) => {
                    const isViewing = b.worksheetId === selectedWorksheetId;
                    return (
                      <div
                        key={b.worksheetId}
                        className={cn(
                          'space-y-1.5 rounded-[3px] border bg-white p-2.5 transition-colors',
                          isViewing ? 'border-zinc-900/60' : 'border-black/[0.07]',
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
                          <Badge variant={b.isExplicit ? 'default' : 'muted'}>
                            {b.isExplicit ? '显式' : '默认'}
                          </Badge>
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
                                label: `默认推断（${b.ruleSetName}）`,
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
            </div>
          )}
        </div>
      </Card>

      {selectedRule ? (
        <>
          {/* 区域 2：可折叠规则集编辑器（默认折叠为单行摘要条，避免遮挡核对台） */}
          <Card className="p-3.5 sm:px-4" data-testid="workload-ruleset-editor">
            <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
              <button
                type="button"
                data-testid="workload-ruleset-editor-toggle"
                onClick={() => setEditorExpanded((v) => !v)}
                className="flex min-w-0 flex-1 items-start gap-2 text-left cursor-pointer sm:items-center"
              >
                {editorExpanded ? (
                  <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-zinc-500 sm:mt-0" />
                ) : (
                  <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-zinc-500 sm:mt-0" />
                )}
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-zinc-950">
                      规则配置：{draftName}
                    </span>
                    <Badge variant={selectedRule.isBuiltin ? 'muted' : 'default'}>
                      {selectedRule.isBuiltin ? '内置' : '自定义'}
                    </Badge>
                    <Badge variant="muted">{WORKLOAD_CATEGORY_LABELS[draftConfig.category]}</Badge>
                  </div>
                  {!editorExpanded && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-zinc-500">
                      {ruleSummaryTags.map((tag) => (
                        <span key={tag}>{tag}</span>
                      ))}
                    </div>
                  )}
                </div>
              </button>

              <div className="flex shrink-0 flex-wrap items-center gap-2 pl-6 sm:pl-0">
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
                  className="text-xs text-zinc-600"
                >
                  {editorExpanded ? '收起配置' : '展开编辑规则'}
                </Button>
              </div>
            </div>

            {editorExpanded && (
              <div className="mt-4 space-y-4 border-t border-black/[0.06] pt-4">
                <p className="text-xs text-zinc-500">
                  调整下方解析口径后可直接点击「试跑预览（不落库）」，在下方核对台中实时叠加差异对比。
                </p>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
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
                  <div>
                    <Label htmlFor="wl-rule-desc">说明</Label>
                    <Input
                      id="wl-rule-desc"
                      value={draftDescription}
                      onChange={(e) => setDraftDescription(e.target.value)}
                      placeholder="可选：适用场景说明"
                      maxLength={400}
                    />
                  </div>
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
                <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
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
                    onChange={(next) => setDraftConfig((prev) => ({ ...prev, textSources: next }))}
                  />
                  <OrderedSourceSelector
                    title="张数 / 页数来源（pageSources）"
                    options={WORKLOAD_PAGE_SOURCE_OPTIONS}
                    selected={draftConfig.pageSources}
                    onChange={(next) => setDraftConfig((prev) => ({ ...prev, pageSources: next }))}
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
                    <p className="py-1 text-xs text-zinc-400">当前为空，将使用系统默认工序映射。</p>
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
                              Object.keys(WORKLOAD_STANDARD_STAGE_LABELS) as WorkloadStandardStage[]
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

          {/* 区域 3：全宽单表核对台（作品 → 任务分组视图） */}
          <WorkloadWorkbench
            selectedWorksheetId={selectedWorksheetId}
            selectedBinding={selectedBinding}
            allRows={allWorkbenchRows}
            filteredRows={filteredWorkbenchRows}
            statusCounts={statusCounts}
            changedCount={changedCount}
            statusFilter={workbenchStatusFilter}
            onStatusFilterChange={setWorkbenchStatusFilter}
            search={workbenchSearch}
            onSearchChange={setWorkbenchSearch}
            isPreviewMode={isPreviewMode}
            previewResult={previewResult}
            onlyShowChanged={onlyShowChanged}
            onOnlyShowChangedChange={setOnlyShowChanged}
            onExitPreview={() => {
              setPreviewResult(null);
              setOnlyShowChanged(false);
            }}
            onRunPreview={handleRunPreview}
            previewPending={previewMutation.isPending}
            onRecomputeWorksheet={() => {
              if (selectedWorksheetId) {
                recomputeWorksheetMutation.mutate(selectedWorksheetId);
              }
            }}
            recomputePending={recomputeWorksheetMutation.isPending}
            isLoading={workbenchSummaryQuery.isLoading}
            errorMessage={
              workbenchSummaryQuery.isError
                ? (workbenchSummaryQuery.error?.message ?? '加载单表工作量数据失败')
                : null
            }
            activeDrawerTaskId={activeDrawerTaskId}
            onSelectTask={(taskId) => setActiveDrawerTaskId(taskId)}
          />
        </>
      ) : (
        <Card className="p-8 text-center text-sm text-zinc-500">请先新建或选择一个规则集</Card>
      )}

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
