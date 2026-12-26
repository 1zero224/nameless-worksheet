import {
  type ArtifactDetail,
  type ArtifactScope,
  type Assignee,
  type ChangeLogsResponse,
  getEffectiveStageCell,
  PRIORITIES,
  PRIORITY_LABELS,
  PUBLISH_STATUS_LABELS,
  PUBLISH_STATUSES,
  STAGE_STATUS_LABELS,
  STAGE_STATUSES,
  type StageCell,
  type StageStatus,
  type TaskArtifactsResponse,
  type TaskDetail,
  type TaskWorkloadItemDto,
  type UserListItem,
  WORKLOAD_CATEGORY_LABELS,
  WORKLOAD_STATUS_LABELS,
  type WorksheetFullResponse,
} from '@nw/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Ban,
  Calculator,
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FolderOpen,
  History,
  Info,
  MapPin,
  Paperclip,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Share2,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { ApiError, apiFetch } from '@/api/client.js';
import { queryKeys } from '@/api/keys.js';
import { ArtifactCardList } from '@/components/artifact/ArtifactCardList.js';
import { CreateArtifactModal } from '@/components/artifact/ArtifactFormModal.js';
import {
  buildDefaultArtifactName,
  buildScopeTags,
  type ScopeTagItem,
} from '@/components/artifact/utils.js';
import { buildStagesFromTaskDetail, copyTaskOrStageShare } from '@/components/task/share-utils.js';
import { PRIORITY_DOT_STYLES, STAGE_STATUS_STYLES } from '@/components/ui/colors.js';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
  Sheet,
  useToast,
} from '@/components/ui/overlays.js';
import { Badge, Button, cn, Input, Label } from '@/components/ui/primitives.js';
import { SelectField } from '@/components/ui/select.js';
import {
  formatWorkloadMetricByCategory,
  statusBadgeVariant,
} from '@/components/workload/constants.js';
import { StageAssigneeInput } from '@/components/worksheet/StageAssigneeInput.js';

export interface TaskDrawerWorkloadContext {
  item: TaskWorkloadItemDto;
  ruleSetName?: string;
  onRecomputeTask?: () => void;
  onManualEdit?: () => void;
  onExcludeTask?: () => void;
  onRestoreAuto?: () => void;
  recomputing?: boolean;
}

export function TaskDetailDrawer({
  worksheetId,
  taskId,
  open,
  focusFiles = false,
  focusStageColumnId = null,
  onClose,
  showLocateButton = true,
  workloadContext,
  onMutated,
}: {
  worksheetId: string | null;
  taskId: string | null;
  open: boolean;
  focusFiles?: boolean;
  focusStageColumnId?: string | null;
  onClose: () => void;
  showLocateButton?: boolean;
  workloadContext?: TaskDrawerWorkloadContext;
  onMutated?: () => void;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { pushToast } = useToast();
  const [logsExpanded, setLogsExpanded] = useState(false);
  const [highlightedStageId, setHighlightedStageId] = useState<string | null>(null);
  const [createArtConfig, setCreateArtConfig] = useState<{
    scope: ArtifactScope;
    scopeLabel: string;
    scopeTags: ScopeTagItem[];
    defaultName?: string;
  } | null>(null);
  const filesSectionRef = useRef<HTMLDivElement | null>(null);

  const { data: wsData, isLoading } = useQuery<WorksheetFullResponse>({
    queryKey: worksheetId ? queryKeys.worksheet(worksheetId) : ['worksheets', 'none'],
    queryFn: () => apiFetch<WorksheetFullResponse>(`/api/worksheets/${worksheetId}`),
    enabled: Boolean(open && worksheetId),
  });

  const { data: users = [] } = useQuery<UserListItem[]>({
    queryKey: queryKeys.users,
    queryFn: () => apiFetch<UserListItem[]>('/api/users'),
    enabled: open,
  });

  const { data: taskLogs } = useQuery<ChangeLogsResponse>({
    queryKey:
      worksheetId && taskId ? queryKeys.changeLogs(worksheetId, taskId) : ['change-logs', 'none'],
    queryFn: () =>
      apiFetch<ChangeLogsResponse>(
        `/api/worksheets/${worksheetId}/change-logs?taskId=${taskId}&limit=30`,
      ),
    enabled: Boolean(open && worksheetId && taskId && logsExpanded),
  });

  const { data: taskArtifactsData } = useQuery<TaskArtifactsResponse>({
    queryKey: taskId ? queryKeys.taskArtifacts(taskId) : ['task-artifacts', 'none'],
    queryFn: () => apiFetch<TaskArtifactsResponse>(`/api/tasks/${taskId}/artifacts`),
    enabled: Boolean(open && taskId),
  });

  useEffect(() => {
    if (!open) {
      setHighlightedStageId(null);
      return;
    }
    if (focusStageColumnId && wsData) {
      let clearTimer: ReturnType<typeof setTimeout> | null = null;
      const raf = requestAnimationFrame(() => {
        const el = document.querySelector(
          `[data-testid="drawer-stage-files-${focusStageColumnId}"]`,
        );
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setHighlightedStageId(focusStageColumnId);
        clearTimer = setTimeout(() => setHighlightedStageId(null), 2400);
      });
      return () => {
        cancelAnimationFrame(raf);
        if (clearTimer) clearTimeout(clearTimer);
      };
    }
    if (focusFiles && filesSectionRef.current) {
      const raf = requestAnimationFrame(() => {
        filesSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      return () => cancelAnimationFrame(raf);
    }
  }, [open, focusFiles, focusStageColumnId, wsData]);

  const task = wsData?.tasks.find((t) => t.id === taskId) ?? null;
  const currentWork =
    task?.workId && wsData ? (wsData.works.find((w) => w.id === task.workId) ?? null) : null;
  const userMap = new Map(users.map((u) => [u.id, u.displayName]));

  // 本地表单态同步
  const [title, setTitle] = useState('');
  const [workNameInput, setWorkNameInput] = useState('');
  const [workMenuOpen, setWorkMenuOpen] = useState(false);
  const [divisionNote, setDivisionNote] = useState('');
  const [publishedAt, setPublishedAt] = useState('');
  const [publishUrl, setPublishUrl] = useState('');
  const [customDrafts, setCustomDrafts] = useState<Record<string, string>>({});
  const titleRef = useRef<HTMLTextAreaElement | null>(null);
  const workInputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!task || !wsData) return;
    setTitle(task.title);
    const w = task.workId ? wsData.works.find((x) => x.id === task.workId) : null;
    setWorkNameInput(w?.name ?? '');
    setWorkMenuOpen(false);
    setDivisionNote(task.divisionNote);
    setPublishedAt(task.publishedAt ?? '');
    setPublishUrl(task.publishUrl ?? '');
    const nextCustom: Record<string, string> = {};
    for (const c of wsData.columns) {
      if (c.type !== 'stage') {
        nextCustom[c.id] = task.customValues[c.id] ?? '';
      }
    }
    setCustomDrafts(nextCustom);
  }, [task, wsData]);

  useEffect(() => {
    if (!open || !task) return;
    requestAnimationFrame(() => {
      for (const el of [titleRef.current, workInputRef.current]) {
        if (!el) continue;
        el.style.height = 'auto';
        el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
      }
    });
  }, [open, task]);

  const invalidateAll = () => {
    if (worksheetId) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.worksheet(worksheetId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.changeLogs(worksheetId, taskId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.changeLogs(worksheetId, null) });
    }
    void queryClient.invalidateQueries({ queryKey: queryKeys.board });
    void queryClient.invalidateQueries({ queryKey: queryKeys.myTasks });
    void queryClient.invalidateQueries({ queryKey: queryKeys.worksheets, exact: true });
    void queryClient.invalidateQueries({ queryKey: queryKeys.stageAssigneeStats });
    onMutated?.();
  };

  const patchTaskMutation = useMutation({
    mutationFn: (changes: Record<string, unknown>) =>
      apiFetch<TaskDetail>(`/api/tasks/${taskId}`, {
        method: 'PATCH',
        body: { changes, force: true },
      }),
    onSuccess: () => {
      invalidateAll();
    },
    onError: (err) => {
      pushToast({
        message: err instanceof ApiError ? err.message : '保存失败',
        variant: 'error',
      });
    },
  });

  const patchWorkMutation = useMutation({
    mutationFn: (payload: { workId: string; body: Record<string, unknown> }) =>
      apiFetch(`/api/worksheets/${worksheetId}/works/${payload.workId}`, {
        method: 'PATCH',
        body: payload.body,
      }),
    onSuccess: () => {
      invalidateAll();
    },
    onError: (err) => {
      pushToast({
        message: err instanceof ApiError ? err.message : '保存作品发布信息失败',
        variant: 'error',
      });
    },
  });

  const patchStageMutation = useMutation({
    mutationFn: ({
      columnId,
      body,
    }: {
      columnId: string;
      body: { assignees?: Assignee[]; status?: StageStatus; note?: string; baseRevision: number };
    }) =>
      apiFetch<{ cell: StageCell }>(`/api/tasks/${taskId}/stages/${columnId}`, {
        method: 'PATCH',
        body: { ...body, force: true },
      }),
    onSuccess: () => {
      invalidateAll();
    },
    onError: (err) => {
      pushToast({
        message: err instanceof ApiError ? err.message : '更新工序失败',
        variant: 'error',
      });
    },
  });

  const deleteTaskMutation = useMutation({
    mutationFn: () => apiFetch(`/api/tasks/${taskId}`, { method: 'DELETE' }),
    onSuccess: () => {
      const deletedId = taskId;
      onClose();
      invalidateAll();
      pushToast({
        message: `已删除任务「${task?.title ?? ''}」`,
        variant: 'info',
        actionLabel: '撤销',
        onAction: async () => {
          if (!deletedId) return;
          await apiFetch(`/api/tasks/${deletedId}/restore`, { method: 'POST' });
          invalidateAll();
          pushToast({ message: '任务已恢复', variant: 'success' });
        },
      });
    },
    onError: (err) => {
      pushToast({
        message: err instanceof ApiError ? err.message : '删除失败',
        variant: 'error',
      });
    },
  });

  const stageCols = wsData?.columns.filter((c) => c.type === 'stage') ?? [];
  const customCols = wsData?.columns.filter((c) => c.type !== 'stage') ?? [];
  const isFreeTable = wsData?.worksheet.kind === 'free';

  const handleShare = async (focusStageCol?: { id: string; name: string } | null) => {
    if (!task || !wsData) return;
    const stages = buildStagesFromTaskDetail(task, wsData.columns, wsData.artifactSummary).map(
      (s) => {
        const loadedCount = taskArtifactsData?.stageArtifacts[s.columnId]?.length;
        return typeof loadedCount === 'number' ? { ...s, artifactCount: loadedCount } : s;
      },
    );
    const { ok, message } = await copyTaskOrStageShare({
      taskId: task.id,
      taskTitle: task.title,
      workName: currentWork?.name ?? null,
      stages,
      userMap,
      focusStageColumnId: focusStageCol?.id ?? null,
      focusStageName: focusStageCol?.name ?? null,
    });
    pushToast({ message, variant: ok ? 'success' : 'error' });
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="任务详情"
      headerActions={
        task && wsData ? (
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="drawer-share-task-btn"
              onClick={() => void handleShare(null)}
            >
              <Share2 className="mr-1 h-3.5 w-3.5" />
              分享
            </Button>
            {showLocateButton && worksheetId && taskId && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  onClose();
                  navigate(`/worksheets/${worksheetId}?taskId=${taskId}`);
                }}
              >
                <MapPin className="mr-1 h-3.5 w-3.5" />
                在工作表中定位
              </Button>
            )}
          </div>
        ) : undefined
      }
    >
      {isLoading ? (
        <div className="py-10 text-center text-sm text-slate-500">正在加载任务…</div>
      ) : !task || !wsData ? (
        <div className="py-10 text-center text-sm text-slate-500">任务不存在或已被删除</div>
      ) : (
        <div className="space-y-5" data-testid="task-detail-drawer">
          {/* 所属工作表标签 */}
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center rounded-md border border-black/[0.08] bg-zinc-50 px-2 py-0.5 text-xs font-medium text-zinc-700">
              {wsData.worksheet.name}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-red-600 hover:bg-red-50 hover:text-red-700"
              onClick={() => deleteTaskMutation.mutate()}
              disabled={deleteTaskMutation.isPending}
            >
              <Trash2 className="mr-1 h-3.5 w-3.5" />
              删除任务
            </Button>
          </div>

          {/* 标题（仅制作工作表展示；自由表由首列自动镜像） */}
          {!isFreeTable && (
            <div>
              <Label htmlFor="detail-title">标题</Label>
              <textarea
                ref={titleRef}
                id="detail-title"
                rows={1}
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value);
                  e.target.style.height = 'auto';
                  e.target.style.height = `${Math.min(e.target.scrollHeight, 140)}px`;
                }}
                onBlur={() => {
                  const trimmed = title.replace(/\r?\n/g, ' ').trim();
                  if (trimmed && trimmed !== task.title) {
                    setTitle(trimmed);
                    patchTaskMutation.mutate({ title: trimmed });
                  } else if (!trimmed) {
                    setTitle(task.title);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    e.currentTarget.blur();
                  }
                }}
                maxLength={200}
                className="block min-h-[38px] w-full resize-none rounded-[3px] border border-black/[0.12] bg-white px-3 py-2 text-sm leading-snug text-zinc-950 placeholder:text-zinc-400 focus:border-zinc-900 focus:outline-none focus:ring-1 focus:ring-zinc-900/20"
              />
            </div>
          )}

          {/* 工作量解析明细卡片（仅在传入 workloadContext 时渲染，对原工作表零侵入） */}
          {workloadContext && (
            <div
              data-testid="task-drawer-workload-card"
              className="space-y-2.5 rounded-lg border border-indigo-200/80 bg-indigo-50/40 p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Calculator className="h-3.5 w-3.5 text-indigo-600" />
                  <span className="text-xs font-semibold text-zinc-900">工作量解析明细</span>
                  <Badge variant={statusBadgeVariant(workloadContext.item.status)}>
                    {WORKLOAD_STATUS_LABELS[workloadContext.item.status]}
                  </Badge>
                  <Badge variant="muted">
                    {WORKLOAD_CATEGORY_LABELS[workloadContext.item.category]}
                  </Badge>
                </div>
                {workloadContext.ruleSetName && (
                  <span className="text-[11px] text-zinc-500">
                    规则集：{workloadContext.ruleSetName}
                  </span>
                )}
              </div>

              <div className="rounded-md border border-black/[0.06] bg-white/90 px-2.5 py-2 text-xs">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-zinc-500">算值结果</span>
                  <span className="font-semibold tabular-nums text-zinc-950">
                    {formatWorkloadMetricByCategory(workloadContext.item)}
                  </span>
                </div>
                {workloadContext.item.evidence.length > 0 && (
                  <div className="mt-1.5 border-t border-black/[0.05] pt-1.5 text-[11px] text-zinc-600">
                    <span className="font-medium text-zinc-500">命中证据：</span>
                    {workloadContext.item.evidence.join('；')}
                  </div>
                )}
                {workloadContext.item.aiReasons.length > 0 && (
                  <div className="mt-1.5 rounded-[2px] bg-amber-50 px-1.5 py-1 text-[11px] text-amber-800">
                    待复核：{workloadContext.item.aiReasons.join('；')}
                  </div>
                )}
                {workloadContext.item.missingReasons.length > 0 && (
                  <div className="mt-1.5 rounded-[2px] bg-red-50 px-1.5 py-1 text-[11px] text-red-700">
                    缺来源：{workloadContext.item.missingReasons.join('；')}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {workloadContext.onRecomputeTask && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    data-testid="task-drawer-workload-recompute-btn"
                    disabled={workloadContext.recomputing}
                    onClick={workloadContext.onRecomputeTask}
                    className="h-7 gap-1 px-2 text-xs"
                  >
                    <RefreshCw
                      className={cn('h-3 w-3', workloadContext.recomputing && 'animate-spin')}
                    />
                    {workloadContext.recomputing ? '重算中…' : '重算此任务'}
                  </Button>
                )}
                {workloadContext.onManualEdit && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    data-testid="task-drawer-workload-manual-btn"
                    onClick={workloadContext.onManualEdit}
                    className="h-7 gap-1 px-2 text-xs"
                  >
                    <Pencil className="h-3 w-3" />
                    手动修正/锁定
                  </Button>
                )}
                {workloadContext.item.manualOverride && workloadContext.onRestoreAuto ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    data-testid="task-drawer-workload-restore-btn"
                    onClick={workloadContext.onRestoreAuto}
                    className="h-7 gap-1 px-2 text-xs"
                  >
                    <RotateCcw className="h-3 w-3" />
                    恢复自动解析
                  </Button>
                ) : (
                  workloadContext.onExcludeTask && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      data-testid="task-drawer-workload-exclude-btn"
                      onClick={workloadContext.onExcludeTask}
                      className="h-7 gap-1 px-2 text-xs text-red-600 hover:bg-red-50 hover:text-red-700"
                    >
                      <Ban className="h-3 w-3" />
                      不计入统计
                    </Button>
                  )
                )}
              </div>
            </div>
          )}

          {/* 所属作品 + 优先级 */}
          <div className={cn('grid grid-cols-1 gap-3', !isFreeTable && 'sm:grid-cols-[1fr_140px]')}>
            <div className="relative">
              <Label htmlFor="detail-work">{isFreeTable ? '所属分区 / 分组' : '所属作品'}</Label>
              <div className="relative">
                <textarea
                  ref={workInputRef}
                  id="detail-work"
                  rows={1}
                  value={workNameInput}
                  onFocus={() => setWorkMenuOpen(true)}
                  onChange={(e) => {
                    setWorkNameInput(e.target.value);
                    if (!workMenuOpen) setWorkMenuOpen(true);
                    e.target.style.height = 'auto';
                    e.target.style.height = `${Math.min(e.target.scrollHeight, 140)}px`;
                  }}
                  onBlur={() => {
                    setWorkMenuOpen(false);
                    const trimmed = workNameInput.replace(/\r?\n/g, ' ').trim();
                    const curName = currentWork?.name ?? '';
                    if (trimmed !== curName) {
                      setWorkNameInput(trimmed);
                      patchTaskMutation.mutate({ workName: trimmed || null });
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      setWorkMenuOpen(false);
                      e.currentTarget.blur();
                    } else if (e.key === 'Escape' && workMenuOpen) {
                      e.preventDefault();
                      e.stopPropagation();
                      setWorkMenuOpen(false);
                    }
                  }}
                  placeholder={isFreeTable ? '输入或选择分区名' : '输入或选择作品名'}
                  maxLength={80}
                  className="block min-h-[38px] w-full resize-none rounded-[3px] border border-black/[0.12] bg-white py-2 pl-3 pr-8 text-sm leading-snug text-zinc-950 placeholder:text-zinc-400 focus:border-zinc-900 focus:outline-none focus:ring-1 focus:ring-zinc-900/20"
                />
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label="展开所属作品列表"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    if (workMenuOpen) {
                      setWorkMenuOpen(false);
                    } else {
                      workInputRef.current?.focus();
                      setWorkMenuOpen(true);
                    }
                  }}
                  className="absolute right-1.5 top-2 flex h-6 w-6 items-center justify-center rounded-[2px] text-zinc-400 hover:bg-black/[0.04] hover:text-zinc-700 cursor-pointer"
                >
                  <ChevronDown
                    className={cn('h-3.5 w-3.5 transition-transform', workMenuOpen && 'rotate-180')}
                  />
                </button>
              </div>

              {workMenuOpen &&
                (() => {
                  const query = workNameInput.replace(/\r?\n/g, ' ').trim();
                  const curName = currentWork?.name ?? '';
                  const isFiltering = query !== '' && query !== curName;
                  const filteredWorks = isFiltering
                    ? wsData.works.filter((w) => w.name.toLowerCase().includes(query.toLowerCase()))
                    : wsData.works;
                  const exactMatch = wsData.works.some(
                    (w) => w.name.toLowerCase() === query.toLowerCase(),
                  );
                  const commitWorkSelection = (nextName: string) => {
                    setWorkNameInput(nextName);
                    setWorkMenuOpen(false);
                    if (nextName !== curName) {
                      patchTaskMutation.mutate({ workName: nextName || null });
                    }
                  };
                  return (
                    <div
                      role="listbox"
                      data-testid="detail-work-dropdown"
                      className="absolute left-0 right-0 top-full z-40 mt-1 max-h-60 overflow-y-auto rounded-[4px] border border-black/[0.1] bg-white p-1 shadow-[0_10px_28px_-8px_rgba(0,0,0,0.22)]"
                    >
                      {curName !== '' && (
                        <button
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            commitWorkSelection('');
                          }}
                          className="flex w-full items-center gap-2 rounded-[3px] px-2.5 py-1.5 text-left text-xs text-zinc-500 transition-colors hover:bg-black/[0.04] hover:text-zinc-900 cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5 shrink-0" />
                          <span>
                            {isFreeTable ? '不归属任何分区（清空）' : '不归属任何作品（清空）'}
                          </span>
                        </button>
                      )}
                      {isFiltering && !exactMatch && (
                        <button
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            commitWorkSelection(query);
                          }}
                          className="flex w-full items-start gap-2 rounded-[3px] px-2.5 py-1.5 text-left text-xs font-medium text-indigo-700 transition-colors hover:bg-indigo-50 cursor-pointer"
                        >
                          <Plus className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span className="whitespace-normal break-words">
                            {isFreeTable ? `新建分区「${query}」` : `新建作品「${query}」`}
                          </span>
                        </button>
                      )}
                      {filteredWorks.length === 0 && !isFiltering ? (
                        <div className="px-2.5 py-2 text-xs text-zinc-400">
                          {isFreeTable ? '暂无分区，可直接输入新建' : '暂无作品，可直接输入新建'}
                        </div>
                      ) : (
                        filteredWorks.map((w) => {
                          const isSelected = w.id === task.workId;
                          return (
                            <button
                              key={w.id}
                              type="button"
                              role="option"
                              aria-selected={isSelected}
                              onMouseDown={(e) => {
                                e.preventDefault();
                                commitWorkSelection(w.name);
                              }}
                              className={cn(
                                'flex w-full items-start justify-between gap-2 rounded-[3px] px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer',
                                isSelected
                                  ? 'bg-indigo-50/80 font-medium text-indigo-900'
                                  : 'text-zinc-800 hover:bg-black/[0.04]',
                              )}
                            >
                              <span className="whitespace-normal break-words leading-snug">
                                {w.name}
                              </span>
                              {isSelected && (
                                <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-600" />
                              )}
                            </button>
                          );
                        })
                      )}
                    </div>
                  );
                })()}
            </div>
            {!isFreeTable && (
              <div>
                <Label htmlFor="detail-priority">优先级</Label>
                <SelectField
                  id="detail-priority"
                  value={task.priority}
                  onValueChange={(val) => patchTaskMutation.mutate({ priority: val })}
                  options={PRIORITIES.map((p) => ({
                    value: p,
                    label: PRIORITY_LABELS[p],
                    dotClass: PRIORITY_DOT_STYLES[p],
                  }))}
                />
              </div>
            )}
          </div>

          {/* 分工说明 + 发布信息（仅制作工作表展示） */}
          {!isFreeTable && (
            <>
              <div>
                <Label htmlFor="detail-division">分工说明</Label>
                <Input
                  id="detail-division"
                  value={divisionNote}
                  onChange={(e) => setDivisionNote(e.target.value)}
                  onBlur={() => {
                    if (divisionNote.trim() !== task.divisionNote) {
                      patchTaskMutation.mutate({ divisionNote: divisionNote.trim() });
                    }
                  }}
                  placeholder="例如：P1 00:00–13:00"
                  maxLength={500}
                />
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <div className="text-xs font-semibold text-slate-700">
                    {currentWork ? `作品发布信息 · ${currentWork.name}` : '发布信息'}
                  </div>
                  {currentWork && (
                    <span className="text-[11px] text-indigo-600/80">对所属作品下全部任务生效</span>
                  )}
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div>
                    <Label htmlFor="detail-publish-status" className="text-xs">
                      发布状态
                    </Label>
                    <SelectField
                      id="detail-publish-status"
                      value={currentWork ? currentWork.publishStatus : task.publishStatus}
                      onValueChange={(val) => {
                        if (currentWork) {
                          patchWorkMutation.mutate({
                            workId: currentWork.id,
                            body: { publishStatus: val },
                          });
                        } else {
                          patchTaskMutation.mutate({ publishStatus: val });
                        }
                      }}
                      options={PUBLISH_STATUSES.map((s) => ({
                        value: s,
                        label: PUBLISH_STATUS_LABELS[s],
                        dotClass:
                          s === 'published'
                            ? 'bg-emerald-500'
                            : s === 'shelved'
                              ? 'bg-zinc-400'
                              : 'bg-amber-400',
                      }))}
                    />
                  </div>
                  <div>
                    <Label htmlFor="detail-published-at" className="text-xs">
                      发布日期
                    </Label>
                    <Input
                      id="detail-published-at"
                      type="date"
                      value={publishedAt}
                      onChange={(e) => {
                        setPublishedAt(e.target.value);
                        patchTaskMutation.mutate({ publishedAt: e.target.value || null });
                      }}
                    />
                  </div>
                </div>
                <div>
                  <Label htmlFor="detail-publish-url" className="text-xs">
                    发布链接
                  </Label>
                  <div className="flex items-center gap-1.5">
                    <Input
                      id="detail-publish-url"
                      type="url"
                      value={publishUrl}
                      onChange={(e) => setPublishUrl(e.target.value)}
                      onBlur={() => {
                        const prevUrl = task.publishUrl;
                        if ((publishUrl.trim() || null) !== prevUrl) {
                          patchTaskMutation.mutate({ publishUrl: publishUrl.trim() || null });
                        }
                      }}
                      placeholder={
                        currentWork?.publishUrl
                          ? `留空继承作品：${currentWork.publishUrl}`
                          : 'https://...'
                      }
                    />
                    {(task.publishUrl || currentWork?.publishUrl) && (
                      <a
                        href={(task.publishUrl || currentWork?.publishUrl) ?? undefined}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label="打开外链"
                        className="rounded-md border border-slate-300 bg-white p-2 text-slate-600 hover:bg-slate-50"
                      >
                        <ExternalLink className="h-4 w-4" />
                      </a>
                    )}
                  </div>
                </div>
              </div>
            </>
          )}

          {/* 自定义列 / 自由列 */}
          {customCols.length > 0 && (
            <div className="space-y-2.5">
              <div className="text-xs font-semibold text-slate-700">
                {isFreeTable ? '字段内容' : '自定义字段'}
              </div>
              {customCols.map((col) => {
                const val = customDrafts[col.id] ?? '';
                const useTextarea = col.type === 'text' && (isFreeTable || val.includes('\n'));
                return (
                  <div key={col.id}>
                    <Label htmlFor={`detail-custom-${col.id}`} className="text-xs">
                      {col.name}
                    </Label>
                    <div className="flex items-start gap-1.5">
                      {useTextarea ? (
                        <textarea
                          id={`detail-custom-${col.id}`}
                          rows={val.includes('\n') ? Math.min(6, val.split('\n').length + 1) : 2}
                          value={val}
                          onChange={(e) => {
                            const next = e.target.value;
                            setCustomDrafts((prev) => ({ ...prev, [col.id]: next }));
                          }}
                          onBlur={() => {
                            const cur = task.customValues[col.id] ?? '';
                            if (val.trim() !== cur) {
                              patchTaskMutation.mutate({
                                customValues: { [col.id]: val.trim() || null },
                              });
                            }
                          }}
                          placeholder="填写内容（支持多行）"
                          maxLength={2000}
                          className="w-full rounded-md border border-black/[0.12] bg-white px-2.5 py-1.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-900 focus:outline-none"
                        />
                      ) : (
                        <Input
                          id={`detail-custom-${col.id}`}
                          type={col.type === 'date' ? 'date' : col.type === 'link' ? 'url' : 'text'}
                          value={val}
                          onChange={(e) => {
                            const next = e.target.value;
                            setCustomDrafts((prev) => ({ ...prev, [col.id]: next }));
                            if (col.type === 'date') {
                              patchTaskMutation.mutate({
                                customValues: { [col.id]: next || null },
                              });
                            }
                          }}
                          onBlur={() => {
                            if (col.type === 'date') return;
                            const cur = task.customValues[col.id] ?? '';
                            if (val.trim() !== cur) {
                              patchTaskMutation.mutate({
                                customValues: { [col.id]: val.trim() || null },
                              });
                            }
                          }}
                          placeholder={col.type === 'link' ? 'https://...' : '填写内容'}
                        />
                      )}
                      {col.type === 'link' && task.customValues[col.id] && (
                        <a
                          href={task.customValues[col.id] ?? '#'}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="rounded-md border border-slate-300 bg-white p-2 text-slate-600 hover:bg-slate-50"
                          aria-label={`打开 ${col.name} 链接`}
                        >
                          <ExternalLink className="h-4 w-4" />
                        </a>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* 统一「工序与交付」区（自由表格不展示工序区） */}
          {!isFreeTable && (
            <div
              ref={filesSectionRef}
              data-testid="task-files-section"
              className="space-y-3 border-t border-black/[0.08] pt-4"
            >
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-900">
                <FolderOpen className="h-3.5 w-3.5 text-zinc-500" />
                {stageCols.length > 0 ? '工序与交付' : '任务文件与交付'}
              </div>

              <div
                data-testid="task-artifact-level-hint"
                className="flex items-start gap-1.5 rounded-md border border-sky-200/70 bg-sky-50/60 px-2.5 py-1.5 text-[11px] leading-relaxed text-sky-900"
              >
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-600" />
                <span>文件挂在任务级即可自动计入该任务所有已完成工序，无需逐格重复上传。</span>
              </div>

              {stageCols.length > 0 && (
                <div className="space-y-2.5">
                  {stageCols.map((col) => {
                    const cell = getEffectiveStageCell(task, col.id);
                    const stageList = taskArtifactsData?.stageArtifacts[col.id] ?? [];
                    return (
                      <DetailStageCard
                        key={col.id}
                        columnId={col.id}
                        columnName={col.name}
                        cell={cell}
                        artifacts={stageList}
                        highlighted={highlightedStageId === col.id}
                        users={users}
                        userMap={userMap}
                        onShare={() => void handleShare({ id: col.id, name: col.name })}
                        onSave={(next) =>
                          patchStageMutation.mutate({
                            columnId: col.id,
                            body: { ...next, baseRevision: cell.revision },
                          })
                        }
                        onAddArtifact={() =>
                          setCreateArtConfig({
                            scope: { kind: 'stage', taskId: task.id, stageColumnId: col.id },
                            scopeLabel: [
                              wsData.worksheet.name,
                              currentWork?.name,
                              task.title,
                              col.name,
                            ]
                              .filter(Boolean)
                              .join(' - '),
                            scopeTags: buildScopeTags({
                              worksheetName: wsData.worksheet.name,
                              workName: currentWork?.name,
                              taskTitle: task.title,
                              stageColumnName: col.name,
                            }),
                            defaultName: buildDefaultArtifactName({
                              workName: currentWork?.name,
                              taskTitle: task.title,
                              stageColumnName: col.name,
                            }),
                          })
                        }
                      />
                    );
                  })}
                </div>
              )}

              {/* 任务其他资源 */}
              <div data-testid="drawer-task-other-files" className="space-y-1.5 pt-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-zinc-700">
                    任务其他资源
                    {(taskArtifactsData?.taskArtifacts.length ?? 0) > 0 && (
                      <span className="ml-1.5 text-[11px] text-zinc-400 tabular-nums">
                        ({taskArtifactsData?.taskArtifacts.length})
                      </span>
                    )}
                  </span>
                  <button
                    type="button"
                    data-testid="drawer-add-task-artifact"
                    onClick={() =>
                      setCreateArtConfig({
                        scope: { kind: 'task', taskId: task.id },
                        scopeLabel: [wsData.worksheet.name, currentWork?.name, task.title]
                          .filter(Boolean)
                          .join(' - '),
                        scopeTags: buildScopeTags({
                          worksheetName: wsData.worksheet.name,
                          workName: currentWork?.name,
                          taskTitle: task.title,
                        }),
                        defaultName: buildDefaultArtifactName({
                          workName: currentWork?.name,
                          taskTitle: task.title,
                        }),
                      })
                    }
                    className="inline-flex h-6 items-center gap-0.5 rounded-md px-1.5 text-[11px] font-medium text-zinc-500 transition-colors hover:bg-black/[0.05] hover:text-zinc-900 cursor-pointer"
                  >
                    <Plus className="h-3 w-3" />
                    添加
                  </button>
                </div>
                <div className="rounded-lg border border-black/[0.06] bg-[#fafafa] px-2.5 py-1.5">
                  <ArtifactCardList
                    artifacts={taskArtifactsData?.taskArtifacts ?? []}
                    compact
                    variant="list"
                    emptyText="暂无任务级其他资源"
                  />
                </div>
              </div>
            </div>
          )}

          {createArtConfig && (
            <CreateArtifactModal
              open
              onOpenChange={(o) => {
                if (!o) setCreateArtConfig(null);
              }}
              scope={createArtConfig.scope}
              scopeLabel={createArtConfig.scopeLabel}
              scopeTags={createArtConfig.scopeTags}
              defaultName={createArtConfig.defaultName}
              worksheetId={worksheetId}
            />
          )}

          {/* 本任务修改记录 */}
          <div className="border-t border-slate-200 pt-3">
            <button
              type="button"
              onClick={() => setLogsExpanded((v) => !v)}
              className="flex w-full items-center justify-between text-left text-xs font-semibold text-slate-700 hover:text-slate-900 cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5">
                <History className="h-3.5 w-3.5" />
                本任务修改记录
              </span>
              {logsExpanded ? (
                <ChevronDown className="h-4 w-4" />
              ) : (
                <ChevronRight className="h-4 w-4" />
              )}
            </button>
            {logsExpanded && (
              <div className="mt-2.5 space-y-2">
                {!taskLogs ? (
                  <p className="text-xs text-slate-500">加载中…</p>
                ) : taskLogs.items.length === 0 ? (
                  <p className="text-xs text-slate-500">暂无修改记录</p>
                ) : (
                  taskLogs.items.map((item) => (
                    <div
                      key={item.id}
                      className="rounded border border-slate-200 bg-slate-50/60 p-2 text-xs"
                    >
                      <div className="flex items-center justify-between text-slate-500">
                        <span className="font-medium text-slate-700">{item.actor.displayName}</span>
                        <span>{new Date(item.createdAt).toLocaleString('zh-CN')}</span>
                      </div>
                      <div className="mt-1 text-slate-800">{item.summary}</div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>

          {/* 所属作品共用资源（置于详情侧栏最下方，采用紧凑平铺列表） */}
          {currentWork && (
            <div
              data-testid="work-shared-attachments-slot"
              className="space-y-2 rounded-lg bg-indigo-50/45 p-2.5 ring-1 ring-indigo-200/60"
            >
              <div className="flex items-center justify-between gap-2 px-0.5">
                <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-semibold text-indigo-950">
                  <Paperclip className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
                  <span className="truncate">所属作品「{currentWork.name}」共用资源</span>
                </span>
                <button
                  type="button"
                  data-testid="drawer-add-work-artifact"
                  onClick={() =>
                    setCreateArtConfig({
                      scope: { kind: 'work', workId: currentWork.id },
                      scopeLabel: `${wsData.worksheet.name} - ${currentWork.name}`,
                      scopeTags: buildScopeTags({
                        worksheetName: wsData.worksheet.name,
                        workName: currentWork.name,
                      }),
                    })
                  }
                  className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded-md px-1.5 text-[11px] font-medium text-indigo-700 transition-colors hover:bg-indigo-100/70 hover:text-indigo-950 cursor-pointer"
                >
                  <Plus className="h-3 w-3" />
                  添加共用资源
                </button>
              </div>
              <div className="rounded-md bg-white/95 px-2.5 py-1">
                <ArtifactCardList
                  artifacts={taskArtifactsData?.workArtifacts ?? []}
                  compact
                  variant="list"
                  emptyText="暂无作品共用资源，可点击右上角添加整片原片或通用字体包"
                />
              </div>
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}

function DetailStageCard({
  columnId,
  columnName,
  cell,
  artifacts,
  highlighted = false,
  users,
  userMap,
  onShare,
  onSave,
  onAddArtifact,
}: {
  columnId: string;
  columnName: string;
  cell: StageCell;
  artifacts: ArtifactDetail[];
  highlighted?: boolean;
  users: UserListItem[];
  userMap: Map<string, string>;
  onShare: () => void;
  onSave: (next: { assignees?: Assignee[]; status?: StageStatus; note?: string }) => void;
  onAddArtifact: () => void;
}) {
  const [note, setNote] = useState(cell.note);
  const [pickerOpen, setPickerOpen] = useState(false);

  useEffect(() => {
    setNote(cell.note);
  }, [cell.note]);

  const statusStyle = STAGE_STATUS_STYLES[cell.status];

  const toggleAssignee = (target: Assignee) => {
    const exists =
      target.type === 'user'
        ? cell.assignees.some((a) => a.type === 'user' && a.userId === target.userId)
        : cell.assignees.some((a) => a.type === 'text' && a.name === target.name);
    const next = exists
      ? target.type === 'user'
        ? cell.assignees.filter((a) => !(a.type === 'user' && a.userId === target.userId))
        : cell.assignees.filter((a) => !(a.type === 'text' && a.name === target.name))
      : [...cell.assignees, target];
    onSave({ assignees: next });
  };

  const addAssignee = (target: Assignee) => {
    const exists =
      target.type === 'user'
        ? cell.assignees.some((a) => a.type === 'user' && a.userId === target.userId)
        : cell.assignees.some((a) => a.type === 'text' && a.name === target.name);
    if (!exists) {
      onSave({ assignees: [...cell.assignees, target] });
    }
  };

  const removeAssignee = (idx: number) => {
    const next = cell.assignees.filter((_, i) => i !== idx);
    onSave({ assignees: next });
  };

  return (
    <div
      data-testid={`drawer-stage-files-${columnId}`}
      className={cn(
        'overflow-hidden rounded-lg border border-black/[0.08] bg-white transition-shadow duration-300',
        highlighted && 'ring-2 ring-zinc-900/30',
      )}
    >
      {/* 上半部（纯白）：工序分工层 — 工序名 + 负责人 + 状态 + 备注 */}
      <div className="space-y-2 p-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
            <span className="text-sm font-semibold text-zinc-950">{columnName}</span>

            {cell.assignees.map((a, idx) => {
              const label = a.type === 'user' ? (userMap.get(a.userId) ?? '未知用户') : a.name;
              const key = a.type === 'user' ? `u:${a.userId}` : `t:${a.name}`;
              return (
                <span
                  key={key}
                  className="inline-flex items-center gap-1 rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-700"
                >
                  {label}
                  {a.type === 'text' && <span className="text-[10px] text-zinc-400">文本</span>}
                  <button
                    type="button"
                    onClick={() => removeAssignee(idx)}
                    aria-label={`移除负责人 ${label}`}
                    className="text-zinc-400 hover:text-zinc-800 cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              );
            })}

            <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  aria-label={`为 ${columnName} 选择负责人`}
                  className="inline-flex h-5 items-center gap-0.5 rounded-full border border-dashed border-zinc-300 px-1.5 text-[11px] text-zinc-500 transition-colors hover:border-zinc-500 hover:text-zinc-900 cursor-pointer"
                >
                  <Plus className="h-3 w-3" />
                  {cell.assignees.length === 0 && <span>负责人</span>}
                </button>
              </PopoverTrigger>
              <PopoverContent align="start" sideOffset={6} className="w-72 p-2.5">
                <StageAssigneeInput
                  columnName={columnName}
                  assignees={cell.assignees}
                  users={users}
                  onToggleAssignee={toggleAssignee}
                  onAddAssignee={addAssignee}
                  showCheckIcon
                />
              </PopoverContent>
            </Popover>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              data-testid={`drawer-share-stage-${columnId}`}
              aria-label={`分享 ${columnName} 工序`}
              title={`复制「${columnName}」工序进度与资源卡片链接`}
              onClick={onShare}
              className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-black/[0.05] hover:text-zinc-900 cursor-pointer"
            >
              <Share2 className="h-3.5 w-3.5" />
            </button>
            <SelectField
              aria-label={`${columnName} 状态`}
              variant="pill"
              size="sm"
              align="end"
              value={cell.status}
              onValueChange={(val) => onSave({ status: val as StageStatus })}
              className={statusStyle.cell}
              options={STAGE_STATUSES.map((s) => ({
                value: s,
                label: STAGE_STATUS_LABELS[s],
                dotClass: STAGE_STATUS_STYLES[s].dot,
              }))}
            />
          </div>
        </div>

        {/* 轻量带语义标签的工序备注 */}
        <div className="flex items-center gap-1.5 rounded-md bg-zinc-50/90 px-2 py-1 transition-colors focus-within:bg-white focus-within:ring-1 focus-within:ring-zinc-300">
          <StickyNote className="h-3 w-3 shrink-0 text-zinc-400" />
          <span className="shrink-0 text-[11px] font-medium text-zinc-400">备注</span>
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onBlur={() => {
              if (note.trim() !== cell.note) {
                onSave({ note: note.trim() });
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.currentTarget.blur();
              }
            }}
            placeholder="添加工序备注…"
            aria-label={`${columnName} 备注`}
            maxLength={200}
            className="h-5 min-w-0 flex-1 bg-transparent text-xs text-zinc-800 placeholder:text-zinc-400 focus:outline-none"
          />
        </div>
      </div>

      {/* 下半部（微灰底托盘）：交付资源层，与上方工序分工清晰区分 */}
      <div className="border-t border-black/[0.06] bg-[#fafafa] px-2.5 py-2">
        {artifacts.length === 0 ? (
          <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
            <span className="inline-flex items-center gap-1">
              <Paperclip className="h-3 w-3" />
              暂无交付资源
            </span>
            <button
              type="button"
              data-testid={`drawer-add-stage-artifact-${columnId}`}
              onClick={onAddArtifact}
              className="inline-flex h-5 items-center gap-0.5 rounded px-1.5 text-[11px] font-medium text-zinc-500 transition-colors hover:bg-black/[0.05] hover:text-zinc-900 cursor-pointer"
            >
              <Plus className="h-3 w-3" />
              添加资源
            </button>
          </div>
        ) : (
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-zinc-500">
                <Paperclip className="h-3 w-3 text-zinc-400" />
                交付资源
                <span className="tabular-nums text-zinc-400">({artifacts.length})</span>
              </span>
              <button
                type="button"
                data-testid={`drawer-add-stage-artifact-${columnId}`}
                onClick={onAddArtifact}
                className="inline-flex h-5 items-center gap-0.5 rounded px-1.5 text-[11px] font-medium text-zinc-500 transition-colors hover:bg-black/[0.05] hover:text-zinc-900 cursor-pointer"
              >
                <Plus className="h-3 w-3" />
                添加
              </button>
            </div>
            <ArtifactCardList artifacts={artifacts} compact variant="list" />
          </div>
        )}
      </div>
    </div>
  );
}
