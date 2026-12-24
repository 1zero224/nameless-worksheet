import {
  type Assignee,
  type ColumnChangedPayload,
  type ColumnConfig,
  getEffectivePublishInfo,
  getEffectiveStageCell,
  type PresencePeer,
  type Priority,
  type PublishStatus,
  type StageCell,
  type StageStatus,
  type StageUpdatedPayload,
  type SystemColumnsConfig,
  type TaskCreatedPayload,
  type TaskDeletedPayload,
  type TaskDetail,
  type TaskRestoredPayload,
  type TasksReorderedPayload,
  type TaskUpdatedPayload,
  type UngroupWorkResponse,
  type UpdateWorkNaStagesBody,
  type UpdateWorkNaStagesResponse,
  type UserListItem,
  type Work,
  type WorksheetFullResponse,
  type WorksheetUpdatedPayload,
  type WorkUpdatedPayload,
} from '@nw/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpDown, History, RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { ApiError, apiFetch } from '@/api/client.js';
import { queryKeys } from '@/api/keys.js';
import { TopBarRightSlot } from '@/app/AppShell.js';
import { useMe } from '@/app/AuthContext.js';
import { KeywordSearchInput } from '@/components/search/KeywordSearchInput.js';
import {
  buildStagesFromTaskDetail,
  copyTaskOrStageShare,
  copyWorkShare,
} from '@/components/task/share-utils.js';
import { TaskDetailDrawer } from '@/components/task/TaskDetailDrawer.js';
import { peerColorForUser } from '@/components/ui/colors.js';
import { ConfirmDialog, ModalDialog, useToast } from '@/components/ui/overlays.js';
import { Button, cn } from '@/components/ui/primitives.js';
import { SelectField } from '@/components/ui/select.js';
import { AddColumnPopover } from '@/components/worksheet/AddColumnPopover.js';
import type { ActiveCellConflict, StageCellConflict } from '@/components/worksheet/CellEditors.js';
import {
  type CellChangeLogScope,
  ChangeLogDrawer,
} from '@/components/worksheet/ChangeLogDrawer.js';
import { ColumnManagerModal } from '@/components/worksheet/ColumnManagerModal.js';
import { FieldVisibilityPopover } from '@/components/worksheet/FieldVisibilityPopover.js';
import {
  type GridDisplayBlock,
  WorksheetCanvasGrid,
} from '@/components/worksheet/WorksheetCanvasGrid.js';
import { useRealtimeClient, useRealtimeScope } from '@/realtime/context.js';

const EMPTY_TASKS: TaskDetail[] = [];

type StatusChip = 'all' | 'mine' | 'not_started' | 'in_progress' | 'all_stages_done';
type LocalSort = 'manual' | 'title' | 'priority' | 'work';

const PRIORITY_RANK: Record<Priority, number> = { urgent: 0, high: 1, normal: 2 };

function sortTasksByKey(list: TaskDetail[]): TaskDetail[] {
  return [...list].sort((a, b) => {
    if (a.sortOrder < b.sortOrder) return -1;
    if (a.sortOrder > b.sortOrder) return 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export function WorksheetDetailPage({
  embeddedWorksheetId,
  onEmbeddedDeleted,
}: {
  embeddedWorksheetId?: string;
  onEmbeddedDeleted?: () => void;
} = {}) {
  const { id: routeWorksheetId } = useParams<{ id: string }>();
  const worksheetId = embeddedWorksheetId ?? routeWorksheetId;
  const isEmbedded = Boolean(embeddedWorksheetId);
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { data: me } = useMe();
  const queryClient = useQueryClient();
  const realtime = useRealtimeClient();
  const { pushToast } = useToast();

  const [subscribedReady, setSubscribedReady] = useState(false);
  const [peers, setPeers] = useState<Map<string, PresencePeer>>(new Map());
  const [selectedCell, setSelectedCell] = useState<{ taskId: string; columnKey: string } | null>(
    null,
  );
  const activeEditorRef = useRef<{ taskId: string; columnKey: string } | null>(null);

  const [textConflicts, setTextConflicts] = useState<Map<string, ActiveCellConflict>>(new Map());
  const [stageConflicts, setStageConflicts] = useState<Map<string, StageCellConflict>>(new Map());

  const [colModalOpen, setColModalOpen] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);
  const [cellHistoryScope, setCellHistoryScope] = useState<CellChangeLogScope | null>(null);
  const [detailTaskId, setDetailTaskId] = useState<string | null>(null);
  const [detailFocusFiles, setDetailFocusFiles] = useState(false);
  const [detailFocusStageId, setDetailFocusStageId] = useState<string | null>(null);
  const [stageResourcesRequest, setStageResourcesRequest] = useState<{
    taskId: string;
    stageColumnId: string;
    nonce: number;
  } | null>(null);
  const [publishedExpanded, setPublishedExpanded] = useState(false);
  const [shelvedExpanded, setShelvedExpanded] = useState(false);
  const [highlightedTaskId, setHighlightedTaskId] = useState<string | null>(null);

  // 作品大标题横幅状态
  const [pendingWorks, setPendingWorks] = useState<Work[]>([]);
  const [collapsedWorkIds, setCollapsedWorkIds] = useState<Set<string>>(new Set());
  const [addingSegmentWorkId, setAddingSegmentWorkId] = useState<string | null>(null);
  const [ungroupingWork, setUngroupingWork] = useState<{
    work: Work;
    tasks: TaskDetail[];
    sharedArtifactCount: number;
  } | null>(null);
  const [ungroupDeleteShared, setUngroupDeleteShared] = useState(false);
  const [ungroupPending, setUngroupPending] = useState(false);

  const [statusChip, setStatusChip] = useState<StatusChip>('all');
  const [assigneeFilter, setAssigneeFilter] = useState<string>('');
  const [workFilter, setWorkFilter] = useState<string>('');
  const [keyword, setKeyword] = useState('');
  const [localSort, setLocalSort] = useState<LocalSort>('manual');

  const wsScope = useMemo(
    () => (worksheetId ? { type: 'worksheet', id: worksheetId } : null),
    [worksheetId],
  );

  useEffect(() => {
    if (!worksheetId) return;
    setSubscribedReady(false);
    setPeers(new Map());
    setSelectedCell(null);
    activeEditorRef.current = null;
    setTextConflicts(new Map());
    setStageConflicts(new Map());
    setPublishedExpanded(false);
    setShelvedExpanded(false);
    setPendingWorks([]);
    setCollapsedWorkIds(new Set());
    setAddingSegmentWorkId(null);
    setUngroupingWork(null);
  }, [worksheetId]);

  const refetchWorksheet = useCallback(() => {
    if (worksheetId) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.worksheet(worksheetId) });
    }
  }, [queryClient, worksheetId]);

  useRealtimeScope(wsScope, {
    onSubscribed: () => {
      setSubscribedReady(true);
    },
    onResync: () => {
      refetchWorksheet();
    },
    onPresenceSnapshot: (list) => {
      setPeers(new Map(list.map((p) => [p.connId, p])));
    },
    onPresenceUpdate: (peer) => {
      setPeers((prev) => {
        const next = new Map(prev);
        next.set(peer.connId, peer);
        return next;
      });
    },
    onPresenceLeave: (connId) => {
      setPeers((prev) => {
        if (!prev.has(connId)) return prev;
        const next = new Map(prev);
        next.delete(connId);
        return next;
      });
    },
    onEvent: (ev) => {
      if (!worksheetId) return;
      const qKey = queryKeys.worksheet(worksheetId);

      if (ev.type === 'worksheet.deleted') {
        const p = ev.payload as { worksheetId: string };
        if (p.worksheetId === worksheetId) {
          pushToast({ message: '此工作表已被删除', variant: 'info' });
          if (isEmbedded) {
            onEmbeddedDeleted?.();
          } else {
            navigate('/worksheets', { replace: true });
          }
        }
        return;
      }

      if (ev.type === 'worksheet.updated') {
        const { worksheet } = ev.payload as WorksheetUpdatedPayload;
        queryClient.setQueryData<WorksheetFullResponse>(qKey, (old) =>
          old ? { ...old, worksheet } : old,
        );
        return;
      }

      if (ev.type === 'column.changed') {
        const p = ev.payload as ColumnChangedPayload;
        const nextCols = p.columns;
        if (p.action === 'reordered' && nextCols) {
          queryClient.setQueryData<WorksheetFullResponse>(qKey, (old) =>
            old ? { ...old, columns: nextCols } : old,
          );
        } else {
          refetchWorksheet();
        }
        return;
      }

      if (ev.type === 'work.updated') {
        const { work, updatedCells } = ev.payload as WorkUpdatedPayload;
        queryClient.setQueryData<WorksheetFullResponse>(qKey, (old) => {
          if (!old) return old;
          const nextWorks = old.works.map((w) => (w.id === work.id ? work : w));
          if (!updatedCells || updatedCells.length === 0) {
            return { ...old, works: nextWorks };
          }
          const byTask = new Map<string, StageCell[]>();
          for (const cell of updatedCells) {
            const arr = byTask.get(cell.taskId);
            if (arr) arr.push(cell);
            else byTask.set(cell.taskId, [cell]);
          }
          const nextTasks = old.tasks.map((t) => {
            const cells = byTask.get(t.id);
            if (!cells) return t;
            const nextStageCells = { ...t.stageCells };
            for (const c of cells) nextStageCells[c.columnId] = c;
            return { ...t, stageCells: nextStageCells };
          });
          return { ...old, works: nextWorks, tasks: nextTasks };
        });
        setPendingWorks((prev) => prev.map((w) => (w.id === work.id ? work : w)));
        return;
      }

      if (ev.type === 'work.ungrouped') {
        refetchWorksheet();
        return;
      }

      if (ev.type === 'artifact.changed') {
        refetchWorksheet();
        void queryClient.invalidateQueries({ queryKey: queryKeys.workArtifactsAll });
        void queryClient.invalidateQueries({ queryKey: queryKeys.taskArtifactsAll });
        void queryClient.invalidateQueries({ queryKey: queryKeys.changeLogs(worksheetId, null) });
        return;
      }

      if (ev.type === 'task.created') {
        const { task, work } = ev.payload as TaskCreatedPayload;
        queryClient.setQueryData<WorksheetFullResponse>(qKey, (old) => {
          if (!old) return old;
          if (old.tasks.some((t) => t.id === task.id)) return old;
          const nextWorks =
            work && !old.works.some((w) => w.id === work.id) ? [...old.works, work] : old.works;
          return { ...old, works: nextWorks, tasks: sortTasksByKey([...old.tasks, task]) };
        });
        if (work) {
          setPendingWorks((prev) => prev.filter((w) => w.id !== work.id));
        }
        return;
      }

      if (ev.type === 'task.restored') {
        const { task, work } = ev.payload as TaskRestoredPayload;
        queryClient.setQueryData<WorksheetFullResponse>(qKey, (old) => {
          if (!old) return old;
          const filtered = old.tasks.filter((t) => t.id !== task.id);
          const nextWorks =
            work && !old.works.some((w) => w.id === work.id) ? [...old.works, work] : old.works;
          return { ...old, works: nextWorks, tasks: sortTasksByKey([...filtered, task]) };
        });
        return;
      }

      if (ev.type === 'task.deleted') {
        const { taskId } = ev.payload as TaskDeletedPayload;
        if (activeEditorRef.current?.taskId === taskId) {
          pushToast({ message: '该任务已被他人删除', variant: 'error' });
        }
        queryClient.setQueryData<WorksheetFullResponse>(qKey, (old) =>
          old ? { ...old, tasks: old.tasks.filter((t) => t.id !== taskId) } : old,
        );
        return;
      }

      if (ev.type === 'tasks.reordered') {
        const { updates } = ev.payload as TasksReorderedPayload;
        const map = new Map(updates.map((u) => [u.taskId, u.sortOrder]));
        queryClient.setQueryData<WorksheetFullResponse>(qKey, (old) => {
          if (!old) return old;
          const updated = old.tasks.map((t) => {
            const nextOrder = map.get(t.id);
            return nextOrder !== undefined ? { ...t, sortOrder: nextOrder } : t;
          });
          return { ...old, tasks: sortTasksByKey(updated) };
        });
        return;
      }

      if (ev.type === 'task.updated') {
        const payload = ev.payload as TaskUpdatedPayload;
        const active = activeEditorRef.current;

        if (active && active.taskId === payload.taskId) {
          const colKey = active.columnKey;
          let hit = false;
          let remoteVal = '';
          if (colKey === 'title' && payload.patch.title !== undefined) {
            hit = true;
            remoteVal = payload.patch.title;
          } else if (colKey === 'divisionNote' && payload.patch.divisionNote !== undefined) {
            hit = true;
            remoteVal = payload.patch.divisionNote;
          } else if (payload.patch.customValues && colKey in payload.patch.customValues) {
            hit = true;
            remoteVal = payload.patch.customValues[colKey] ?? '';
          }
          if (hit) {
            setTextConflicts((prev) => {
              const next = new Map(prev);
              next.set(`${payload.taskId}:${colKey}`, {
                actorDisplayName: payload.actorDisplayName,
                remoteValue: remoteVal,
              });
              return next;
            });
          }
        }

        let needRefetch = false;
        queryClient.setQueryData<WorksheetFullResponse>(qKey, (old) => {
          if (!old) return old;
          const existing = old.tasks.find((t) => t.id === payload.taskId);
          if (!existing) {
            needRefetch = true;
            return old;
          }
          if (payload.revision > existing.revision + 1) {
            needRefetch = true;
            return old;
          }
          if (payload.revision <= existing.revision) return old;

          const nextTask: TaskDetail = {
            ...existing,
            ...payload.patch,
            revision: payload.revision,
            customValues: payload.patch.customValues
              ? { ...existing.customValues, ...payload.patch.customValues }
              : existing.customValues,
          };
          const nextWorks =
            payload.work && !old.works.some((w) => w.id === payload.work?.id)
              ? [...old.works, payload.work]
              : old.works;
          return {
            ...old,
            works: nextWorks,
            tasks: old.tasks.map((t) => (t.id === payload.taskId ? nextTask : t)),
          };
        });
        if (needRefetch) refetchWorksheet();
        return;
      }

      if (ev.type === 'stage.updated') {
        const payload = ev.payload as StageUpdatedPayload;
        const active = activeEditorRef.current;
        if (active && active.taskId === payload.taskId && active.columnKey === payload.columnId) {
          setStageConflicts((prev) => {
            const next = new Map(prev);
            next.set(`${payload.taskId}:${payload.columnId}`, {
              actorDisplayName: payload.actorDisplayName,
              remoteCell: payload.cell,
            });
            return next;
          });
        }
        queryClient.setQueryData<WorksheetFullResponse>(qKey, (old) => {
          if (!old) return old;
          return {
            ...old,
            tasks: old.tasks.map((t) => {
              if (t.id !== payload.taskId) return t;
              const cur = t.stageCells[payload.columnId];
              if (cur && payload.cell.revision <= cur.revision) return t;
              return {
                ...t,
                stageCells: { ...t.stageCells, [payload.columnId]: payload.cell },
              };
            }),
          };
        });
      }
    },
  });

  useEffect(() => {
    if (!wsScope || subscribedReady) return;
    if (realtime.getStatus() === 'connected' && realtime.getCursor(wsScope) !== null) {
      setSubscribedReady(true);
      return;
    }
    const fallback = setTimeout(() => setSubscribedReady(true), 800);
    return () => clearTimeout(fallback);
  }, [wsScope, realtime, subscribedReady]);

  const { data, isLoading, error } = useQuery<WorksheetFullResponse, ApiError>({
    queryKey: worksheetId ? queryKeys.worksheet(worksheetId) : ['worksheets', 'none'],
    queryFn: () => apiFetch<WorksheetFullResponse>(`/api/worksheets/${worksheetId}`),
    enabled: Boolean(worksheetId && subscribedReady),
  });

  const { data: users = [] } = useQuery<UserListItem[]>({
    queryKey: queryKeys.users,
    queryFn: () => apiFetch<UserListItem[]>('/api/users'),
  });

  const userMap = useMemo(() => new Map(users.map((u) => [u.id, u.displayName])), [users]);

  const allWorks = useMemo(() => {
    const serverWorks = data?.works ?? [];
    const seen = new Set(serverWorks.map((w) => w.id));
    const extras = pendingWorks.filter((pw) => !seen.has(pw.id));
    return [...serverWorks, ...extras];
  }, [data?.works, pendingWorks]);

  const workMap = useMemo(() => new Map(allWorks.map((w) => [w.id, w])), [allWorks]);

  const locateTaskId = searchParams.get('taskId');
  const locateWorkId = searchParams.get('workId');
  const locateStageId = searchParams.get('stageId');
  const locateOpen = searchParams.get('open');
  const locateStageMissing = searchParams.get('stageMissing') === '1';

  useEffect(() => {
    if (!highlightedTaskId) return;
    const timer = setTimeout(() => setHighlightedTaskId(null), 2200);
    return () => clearTimeout(timer);
  }, [highlightedTaskId]);

  useEffect(() => {
    if (!locateTaskId || !data) return;
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('taskId');
    nextParams.delete('stageId');
    nextParams.delete('open');
    nextParams.delete('stageMissing');

    const target = data.tasks.find((t) => t.id === locateTaskId);
    if (!target) {
      pushToast({ message: '该任务不存在或已被删除', variant: 'info' });
      setSearchParams(nextParams, { replace: true });
      return;
    }

    // 清除可能遮挡目标任务的筛选条件
    setStatusChip('all');
    setAssigneeFilter('');
    setWorkFilter('');
    setKeyword('');

    const targetWork = target.workId ? (workMap.get(target.workId) ?? null) : null;
    const effectiveTargetPublishStatus = getEffectivePublishInfo(target, targetWork).publishStatus;
    if (effectiveTargetPublishStatus === 'published') {
      setPublishedExpanded(true);
    } else if (effectiveTargetPublishStatus === 'shelved') {
      setShelvedExpanded(true);
    }
    if (target.workId) {
      const targetWorkId = target.workId;
      setCollapsedWorkIds((prev) => {
        if (!prev.has(targetWorkId)) return prev;
        const next = new Set(prev);
        next.delete(targetWorkId);
        return next;
      });
    }

    setHighlightedTaskId(target.id);

    if (locateStageMissing) {
      pushToast({ message: '原工序列已被移除，已为你打开任务详情', variant: 'info' });
      setDetailFocusStageId(null);
      setDetailFocusFiles(true);
      setDetailTaskId(target.id);
    } else if (locateStageId && locateOpen === 'resources') {
      const targetStageCol = data.columns.find((c) => c.id === locateStageId && c.type === 'stage');
      const isDesktop = typeof window !== 'undefined' ? window.innerWidth >= 640 : true;
      if (
        isDesktop &&
        data.worksheet.kind === 'task' &&
        effectiveTargetPublishStatus === 'unpublished' &&
        targetStageCol &&
        !targetStageCol.hidden
      ) {
        setDetailTaskId(null);
        setDetailFocusStageId(null);
        setDetailFocusFiles(false);
        setStageResourcesRequest({
          taskId: target.id,
          stageColumnId: targetStageCol.id,
          nonce: Date.now(),
        });
      } else {
        if (!targetStageCol) {
          pushToast({ message: '原工序列已被移除，已为你打开任务详情', variant: 'info' });
        }
        setDetailFocusStageId(targetStageCol ? targetStageCol.id : null);
        setDetailFocusFiles(!targetStageCol);
        setDetailTaskId(target.id);
      }
    } else {
      setDetailFocusStageId(null);
      setDetailFocusFiles(false);
      setDetailTaskId(target.id);
    }

    setSearchParams(nextParams, { replace: true });
  }, [
    locateTaskId,
    locateStageId,
    locateOpen,
    locateStageMissing,
    data,
    workMap,
    searchParams,
    setSearchParams,
    pushToast,
  ]);

  useEffect(() => {
    if (!locateWorkId || locateTaskId || !data) return;
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('workId');

    const targetWork = workMap.get(locateWorkId);
    if (!targetWork) {
      pushToast({ message: '该作品不存在或已被删除', variant: 'info' });
      setSearchParams(nextParams, { replace: true });
      return;
    }

    setStatusChip('all');
    setAssigneeFilter('');
    setWorkFilter('');
    setKeyword('');

    if (targetWork.publishStatus === 'published') {
      setPublishedExpanded(true);
    } else if (targetWork.publishStatus === 'shelved') {
      setShelvedExpanded(true);
    }

    setCollapsedWorkIds((prev) => {
      if (!prev.has(locateWorkId)) return prev;
      const next = new Set(prev);
      next.delete(locateWorkId);
      return next;
    });

    const firstTask = data.tasks.find((t) => t.workId === locateWorkId);
    if (firstTask) {
      setHighlightedTaskId(firstTask.id);
    }

    setSearchParams(nextParams, { replace: true });
  }, [locateWorkId, locateTaskId, data, workMap, searchParams, setSearchParams, pushToast]);

  const consumeStageResourcesRequest = useCallback(() => {
    setStageResourcesRequest(null);
  }, []);

  const handleShareTask = useCallback(
    async (task: TaskDetail, stageCol?: ColumnConfig | null) => {
      if (!data) return;
      const stages = buildStagesFromTaskDetail(task, data.columns, data.artifactSummary);
      const workName = task.workId ? (workMap.get(task.workId)?.name ?? null) : null;
      const { ok, message } = await copyTaskOrStageShare({
        taskId: task.id,
        taskTitle: task.title,
        workName,
        stages,
        userMap,
        focusStageColumnId: stageCol?.id ?? null,
        focusStageName: stageCol?.name ?? null,
      });
      pushToast({ message, variant: ok ? 'success' : 'error' });
    },
    [data, workMap, userMap, pushToast],
  );

  const handleShareWork = useCallback(
    async (block: Extract<GridDisplayBlock, { kind: 'work' }>) => {
      if (!data) return;
      const { ok, message } = await copyWorkShare({
        worksheetId: data.worksheet.id,
        workId: block.work.id,
        workName: block.work.name,
        tasks: block.tasks,
        columns: data.columns,
        artifactSummary: data.artifactSummary,
        userMap,
      });
      pushToast({ message, variant: ok ? 'success' : 'error' });
    },
    [data, userMap, pushToast],
  );

  const setEditingFocus = useCallback(
    (taskId: string | null, columnKey: string | null, editing: boolean) => {
      if (!wsScope) return;
      if (taskId && columnKey) {
        if (editing) {
          activeEditorRef.current = { taskId, columnKey };
        } else if (
          activeEditorRef.current?.taskId === taskId &&
          activeEditorRef.current?.columnKey === columnKey
        ) {
          activeEditorRef.current = null;
        }
        realtime.sendPresence(wsScope, { taskId, columnKey, editing });
      } else {
        activeEditorRef.current = null;
        realtime.sendPresence(wsScope, null);
      }
    },
    [wsScope, realtime],
  );

  const selectCell = useCallback(
    (taskId: string, columnKey: string) => {
      setSelectedCell({ taskId, columnKey });
      setEditingFocus(taskId, columnKey, false);
    },
    [setEditingFocus],
  );

  const onlineUsers = useMemo(() => {
    const byUser = new Map<string, PresencePeer>();
    for (const peer of peers.values()) {
      const prev = byUser.get(peer.userId);
      if (!prev || (!prev.focus && peer.focus)) {
        byUser.set(peer.userId, peer);
      }
    }
    return [...byUser.values()];
  }, [peers]);

  const textAssigneeOptions = useMemo(() => {
    const set = new Set<string>();
    for (const task of data?.tasks ?? []) {
      for (const cell of Object.values(task.stageCells)) {
        for (const a of cell.assignees) {
          if (a.type === 'text') set.add(a.name);
        }
      }
    }
    return [...set].sort();
  }, [data?.tasks]);

  const stageCols = useMemo(
    () => (data?.columns ?? []).filter((c) => c.type === 'stage'),
    [data?.columns],
  );

  const isFilteredOrSorted =
    statusChip !== 'all' ||
    assigneeFilter !== '' ||
    workFilter !== '' ||
    keyword.trim() !== '' ||
    localSort !== 'manual';

  const applyFilterAndSort = useCallback(
    (list: TaskDetail[]) => {
      const kw = keyword.trim().toLowerCase();
      const filtered = list.filter((task) => {
        if (workFilter && task.workId !== workFilter) return false;

        const applicableCells = stageCols
          .map((c) => getEffectiveStageCell(task, c.id))
          .filter((cell) => cell.status !== 'na');

        if (statusChip === 'mine' && me) {
          const hit = applicableCells.some((c) =>
            c.assignees.some((a) => a.type === 'user' && a.userId === me.user.id),
          );
          if (!hit) return false;
        } else if (statusChip === 'not_started') {
          if (!applicableCells.some((c) => c.status === 'not_started')) return false;
        } else if (statusChip === 'in_progress') {
          if (!applicableCells.some((c) => c.status === 'in_progress')) return false;
        } else if (statusChip === 'all_stages_done') {
          if (applicableCells.length === 0 || !applicableCells.every((c) => c.status === 'done')) {
            return false;
          }
        }

        if (assigneeFilter) {
          const [kind, val] = assigneeFilter.split(':');
          const hit = applicableCells.some((c) =>
            c.assignees.some((a) =>
              kind === 'u'
                ? a.type === 'user' && a.userId === val
                : a.type === 'text' && a.name === val,
            ),
          );
          if (!hit) return false;
        }

        if (kw) {
          const wName = task.workId ? (workMap.get(task.workId)?.name ?? '') : '';
          const customHit = Object.values(task.customValues).some((v) =>
            (v ?? '').toLowerCase().includes(kw),
          );
          const stageHit = applicableCells.some(
            (c) =>
              c.note.toLowerCase().includes(kw) ||
              c.assignees.some((a) => {
                const n = a.type === 'user' ? (userMap.get(a.userId) ?? '') : a.name;
                return n.toLowerCase().includes(kw);
              }),
          );
          const hit =
            task.title.toLowerCase().includes(kw) ||
            task.divisionNote.toLowerCase().includes(kw) ||
            wName.toLowerCase().includes(kw) ||
            customHit ||
            stageHit;
          if (!hit) return false;
        }
        return true;
      });

      if (localSort === 'manual') return filtered;
      return [...filtered].sort((a, b) => {
        if (localSort === 'title') return a.title.localeCompare(b.title, 'zh-CN');
        if (localSort === 'priority') return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
        const wa = a.workId ? (workMap.get(a.workId)?.name ?? 'я') : 'я';
        const wb = b.workId ? (workMap.get(b.workId)?.name ?? 'я') : 'я';
        return wa.localeCompare(wb, 'zh-CN');
      });
    },
    [keyword, workFilter, stageCols, statusChip, me, assigneeFilter, workMap, userMap, localSort],
  );

  const isFreeTable = data?.worksheet.kind === 'free';

  const getTaskPublishStatus = useCallback(
    (task: TaskDetail): PublishStatus => {
      const work = task.workId ? (workMap.get(task.workId) ?? null) : null;
      return getEffectivePublishInfo(task, work).publishStatus;
    },
    [workMap],
  );

  const publishedTasks = useMemo(
    () =>
      applyFilterAndSort(
        (data?.tasks ?? EMPTY_TASKS).filter((t) => getTaskPublishStatus(t) === 'published'),
      ),
    [data?.tasks, applyFilterAndSort, getTaskPublishStatus],
  );
  const shelvedTasks = useMemo(
    () =>
      applyFilterAndSort(
        (data?.tasks ?? EMPTY_TASKS).filter((t) => getTaskPublishStatus(t) === 'shelved'),
      ),
    [data?.tasks, applyFilterAndSort, getTaskPublishStatus],
  );
  const unpublishedTasks = useMemo(
    () =>
      applyFilterAndSort(
        isFreeTable
          ? (data?.tasks ?? EMPTY_TASKS)
          : (data?.tasks ?? EMPTY_TASKS).filter((t) => getTaskPublishStatus(t) === 'unpublished'),
      ),
    [data?.tasks, isFreeTable, applyFilterAndSort, getTaskPublishStatus],
  );
  const totalPublishedCount = useMemo(
    () =>
      (data?.tasks ?? EMPTY_TASKS).filter((t) => getTaskPublishStatus(t) === 'published').length,
    [data?.tasks, getTaskPublishStatus],
  );
  const totalShelvedCount = useMemo(
    () => (data?.tasks ?? EMPTY_TASKS).filter((t) => getTaskPublishStatus(t) === 'shelved').length,
    [data?.tasks, getTaskPublishStatus],
  );

  // 按「已发布 / 已搁置 / 未发布（正常）」独立分区组织块序列，使展开后的任务紧跟在各自折叠行下方并独立计算行号
  const displayBlocks = useMemo<GridDisplayBlock[]>(() => {
    const kw = keyword.trim().toLowerCase();
    const workIdsWithAnyTask = new Set<string>();
    for (const t of data?.tasks ?? EMPTY_TASKS) {
      if (t.workId) workIdsWithAnyTask.add(t.workId);
    }

    const buildSectionBlocks = (
      tasks: TaskDetail[],
      section: 'published' | 'shelved' | 'normal',
      includePendingWorks: boolean,
    ): GridDisplayBlock[] => {
      const blocks: GridDisplayBlock[] = [];
      const tasksByWorkId = new Map<string, TaskDetail[]>();
      for (const task of tasks) {
        if (task.workId) {
          const list = tasksByWorkId.get(task.workId);
          if (list) list.push(task);
          else tasksByWorkId.set(task.workId, [task]);
        }
      }

      const emittedWorkIds = new Set<string>();
      for (const task of tasks) {
        if (!task.workId) {
          const last = blocks[blocks.length - 1];
          if (last && last.kind === 'standalone') {
            last.tasks.push(task);
          } else {
            blocks.push({
              kind: 'standalone',
              key: `${section}-standalone-${blocks.length}`,
              tasks: [task],
              section,
            });
          }
        } else if (!emittedWorkIds.has(task.workId)) {
          emittedWorkIds.add(task.workId);
          const work = workMap.get(task.workId) ?? {
            id: task.workId,
            worksheetId: worksheetId ?? '',
            name: '未命名作品',
            publishStatus: 'unpublished' as const,
            publishedAt: null,
            publishUrl: null,
            naStageColumnIds: [],
            createdAt: '',
            updatedAt: '',
          };
          blocks.push({
            kind: 'work',
            key: `${section}-work-${work.id}`,
            work,
            tasks: tasksByWorkId.get(task.workId) ?? [],
            isEmptyPending: false,
            section,
          });
        }
      }

      // 服务端返回的“0 任务但有共用资源”的作品按 publishStatus 归入对应分区
      for (const w of data?.works ?? []) {
        if (emittedWorkIds.has(w.id)) continue;
        if ((data?.artifactSummary?.workArtifactCounts[w.id] ?? 0) <= 0) continue;
        const targetSection =
          !isFreeTable && w.publishStatus === 'published'
            ? 'published'
            : !isFreeTable && w.publishStatus === 'shelved'
              ? 'shelved'
              : 'normal';
        if (targetSection !== section) continue;
        if (workIdsWithAnyTask.has(w.id) && workFilter !== w.id) continue;
        if (workFilter && workFilter !== w.id) continue;
        if (kw && !w.name.toLowerCase().includes(kw)) continue;
        emittedWorkIds.add(w.id);
        blocks.push({
          kind: 'work',
          key: `${section}-work-${w.id}`,
          work: w,
          tasks: [],
          isEmptyPending: false,
          section,
        });
      }

      if (includePendingWorks) {
        for (const pw of pendingWorks) {
          if (emittedWorkIds.has(pw.id)) continue;
          if (workFilter && workFilter !== pw.id) continue;
          if (kw && !pw.name.toLowerCase().includes(kw)) continue;
          blocks.push({
            kind: 'work',
            key: `${section}-work-${pw.id}`,
            work: pw,
            tasks: [],
            isEmptyPending: true,
            section,
          });
        }
      }

      return blocks;
    };

    const publishedBlocks =
      !isFreeTable && publishedExpanded
        ? buildSectionBlocks(publishedTasks, 'published', false)
        : [];
    const shelvedBlocks =
      !isFreeTable && shelvedExpanded ? buildSectionBlocks(shelvedTasks, 'shelved', false) : [];
    const normalBlocks = buildSectionBlocks(unpublishedTasks, 'normal', true);

    return [...publishedBlocks, ...shelvedBlocks, ...normalBlocks];
  }, [
    publishedTasks,
    shelvedTasks,
    unpublishedTasks,
    workMap,
    worksheetId,
    data?.tasks,
    data?.works,
    data?.artifactSummary,
    pendingWorks,
    workFilter,
    keyword,
    isFreeTable,
    publishedExpanded,
    shelvedExpanded,
  ]);

  const visualActiveTasks = useMemo(() => {
    const list: TaskDetail[] = [];
    for (const block of displayBlocks) {
      if (block.kind === 'standalone') {
        list.push(...block.tasks);
      } else if (!collapsedWorkIds.has(block.work.id)) {
        list.push(...block.tasks);
      }
    }
    return list;
  }, [displayBlocks, collapsedWorkIds]);

  const createTaskMutation = useMutation({
    mutationFn: (payload: {
      title?: string;
      afterTaskId?: string | null;
      workId?: string | null;
      customValues?: Record<string, string | null>;
    }) =>
      apiFetch<TaskDetail>(`/api/worksheets/${worksheetId}/tasks`, {
        method: 'POST',
        body: payload,
      }),
    onSuccess: (created) => {
      if (!worksheetId) return;
      const pendingMatch = created.workId
        ? pendingWorks.find((w) => w.id === created.workId)
        : undefined;
      queryClient.setQueryData<WorksheetFullResponse>(queryKeys.worksheet(worksheetId), (old) => {
        if (!old || old.tasks.some((t) => t.id === created.id)) return old;
        const nextWorks =
          pendingMatch && !old.works.some((w) => w.id === pendingMatch.id)
            ? [...old.works, pendingMatch]
            : old.works;
        return { ...old, works: nextWorks, tasks: sortTasksByKey([...old.tasks, created]) };
      });
      if (pendingMatch) {
        setPendingWorks((prev) => prev.filter((w) => w.id !== pendingMatch.id));
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.worksheets, exact: true });
      void queryClient.invalidateQueries({ queryKey: queryKeys.board });
    },
    onError: (err) => {
      pushToast({
        message: err instanceof ApiError ? err.message : '新建任务失败',
        variant: 'error',
      });
    },
  });

  const createWorkMutation = useMutation({
    mutationFn: (name: string) =>
      apiFetch<Work>(`/api/worksheets/${worksheetId}/works`, {
        method: 'POST',
        body: { name },
      }),
    onSuccess: (createdWork) => {
      if (!worksheetId) return;
      setPendingWorks((prev) =>
        prev.some((w) => w.id === createdWork.id) ||
        (data?.works ?? []).some((w) => w.id === createdWork.id)
          ? prev
          : [...prev, createdWork],
      );
      setCollapsedWorkIds((prev) => {
        if (!prev.has(createdWork.id)) return prev;
        const next = new Set(prev);
        next.delete(createdWork.id);
        return next;
      });
      setAddingSegmentWorkId(createdWork.id);
      pushToast({ message: `已创建作品「${createdWork.name}」`, variant: 'success' });
      void queryClient.invalidateQueries({ queryKey: queryKeys.board });
    },
    onError: (err) => {
      pushToast({
        message: err instanceof ApiError ? err.message : '新建作品失败',
        variant: 'error',
      });
    },
  });

  const patchTask = useCallback(
    async (
      taskId: string,
      changes: Record<string, unknown>,
      baseValues?: Record<string, unknown>,
      force = false,
    ) => {
      const updated = await apiFetch<TaskDetail>(`/api/tasks/${taskId}`, {
        method: 'PATCH',
        body: { changes, baseValues, force },
      });
      if (!worksheetId) return;
      const prevTask = data?.tasks.find((t) => t.id === taskId);
      if (prevTask?.publishStatus === 'unpublished' && updated.publishStatus === 'published') {
        pushToast({ message: '已移入顶部“已发布”折叠区', variant: 'info' });
      } else if (prevTask?.publishStatus === 'unpublished' && updated.publishStatus === 'shelved') {
        pushToast({ message: '已移入顶部“已搁置”折叠区', variant: 'info' });
      }
      queryClient.setQueryData<WorksheetFullResponse>(queryKeys.worksheet(worksheetId), (old) =>
        old
          ? {
              ...old,
              tasks: old.tasks.map((t) =>
                t.id === updated.id && updated.revision >= t.revision ? updated : t,
              ),
            }
          : old,
      );
      if (changes.workName !== undefined || changes.workId !== undefined) {
        if (updated.workId) {
          setPendingWorks((prev) => prev.filter((w) => w.id !== updated.workId));
        }
        refetchWorksheet();
      }
      // 仅刷新工作表列表计数，避免前缀匹配误触发当前 ['worksheets', id] 整表重拉覆盖刚抵达的实时事件
      void queryClient.invalidateQueries({ queryKey: queryKeys.worksheets, exact: true });
      void queryClient.invalidateQueries({ queryKey: queryKeys.board });
    },
    [worksheetId, data?.tasks, queryClient, pushToast, refetchWorksheet],
  );

  const patchStage = useCallback(
    async (
      taskId: string,
      columnId: string,
      payload: {
        assignees: Assignee[];
        status: StageStatus;
        note: string;
        baseRevision: number;
        force: boolean;
      },
    ) => {
      const { cell } = await apiFetch<{ cell: StageCell }>(
        `/api/tasks/${taskId}/stages/${columnId}`,
        {
          method: 'PATCH',
          body: payload,
        },
      );
      if (!worksheetId) return;
      queryClient.setQueryData<WorksheetFullResponse>(queryKeys.worksheet(worksheetId), (old) =>
        old
          ? {
              ...old,
              tasks: old.tasks.map((t) => {
                if (t.id !== taskId) return t;
                const cur = t.stageCells[columnId];
                if (cur && cell.revision < cur.revision) return t;
                return { ...t, stageCells: { ...t.stageCells, [columnId]: cell } };
              }),
            }
          : old,
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.board });
      void queryClient.invalidateQueries({ queryKey: queryKeys.myTasks });
      void queryClient.invalidateQueries({ queryKey: queryKeys.stageAssigneeStats });
    },
    [worksheetId, queryClient],
  );

  const deleteTask = useCallback(
    async (task: TaskDetail) => {
      try {
        await apiFetch(`/api/tasks/${task.id}`, { method: 'DELETE' });
        if (!worksheetId) return;
        queryClient.setQueryData<WorksheetFullResponse>(queryKeys.worksheet(worksheetId), (old) =>
          old ? { ...old, tasks: old.tasks.filter((t) => t.id !== task.id) } : old,
        );
        void queryClient.invalidateQueries({ queryKey: queryKeys.worksheets, exact: true });
        void queryClient.invalidateQueries({ queryKey: queryKeys.board });
        pushToast({
          message: `已删除任务「${task.title}」`,
          variant: 'info',
          actionLabel: '撤销',
          onAction: async () => {
            await apiFetch(`/api/tasks/${task.id}/restore`, { method: 'POST' });
            refetchWorksheet();
            void queryClient.invalidateQueries({ queryKey: queryKeys.worksheets, exact: true });
            void queryClient.invalidateQueries({ queryKey: queryKeys.board });
            pushToast({ message: '任务已恢复', variant: 'success' });
          },
        });
      } catch (err) {
        pushToast({
          message: err instanceof ApiError ? err.message : '删除失败',
          variant: 'error',
        });
      }
    },
    [worksheetId, queryClient, pushToast, refetchWorksheet],
  );

  const handleReorderRows = useCallback(
    async (movingTaskId: string, dropRowIndex: number) => {
      if (isFilteredOrSorted || !worksheetId) return;
      const movingTask = visualActiveTasks.find((t) => t.id === movingTaskId);
      if (!movingTask) return;
      const clampedIdx = Math.max(0, Math.min(visualActiveTasks.length - 1, dropRowIndex));
      const overTask = visualActiveTasks[clampedIdx];
      const targetWorkId = overTask ? overTask.workId : null;
      const targetList = visualActiveTasks.filter((t) => t.id !== movingTaskId);
      const afterTaskId = clampedIdx > 0 ? (targetList[clampedIdx - 1]?.id ?? null) : null;
      const beforeTaskId =
        clampedIdx < targetList.length ? (targetList[clampedIdx]?.id ?? null) : null;

      try {
        if (movingTask.workId !== targetWorkId) {
          await patchTask(
            movingTaskId,
            { workId: targetWorkId },
            { workId: movingTask.workId },
            true,
          );
        }
        const { updates } = await apiFetch<{
          updates: Array<{ taskId: string; sortOrder: string }>;
        }>(`/api/worksheets/${worksheetId}/tasks/reorder`, {
          method: 'POST',
          body: { taskId: movingTaskId, afterTaskId, beforeTaskId },
        });
        const map = new Map(updates.map((u) => [u.taskId, u.sortOrder]));
        queryClient.setQueryData<WorksheetFullResponse>(queryKeys.worksheet(worksheetId), (old) => {
          if (!old) return old;
          const next = old.tasks.map((t) => {
            const s = map.get(t.id);
            return s !== undefined ? { ...t, sortOrder: s } : t;
          });
          return { ...old, tasks: sortTasksByKey(next) };
        });
      } catch {
        refetchWorksheet();
      }
    },
    [isFilteredOrSorted, worksheetId, visualActiveTasks, patchTask, queryClient, refetchWorksheet],
  );

  const handleResizeColumn = useCallback(
    (colId: string, width: number, isSystem: boolean) => {
      if (!worksheetId) return;
      if (isSystem) {
        const sysKey = colId as keyof SystemColumnsConfig;
        void apiFetch(`/api/worksheets/${worksheetId}`, {
          method: 'PATCH',
          body: { systemColumns: { [sysKey]: { width } } },
        }).then(() => refetchWorksheet());
      } else {
        void apiFetch(`/api/worksheets/${worksheetId}/columns/${colId}`, {
          method: 'PATCH',
          body: { width },
        }).then(() => refetchWorksheet());
      }
    },
    [worksheetId, refetchWorksheet],
  );

  const patchWork = useCallback(
    async (
      targetWorkId: string,
      body: {
        name?: string;
        publishStatus?: PublishStatus;
        publishedAt?: string | null;
        publishUrl?: string | null;
      },
    ) => {
      if (!worksheetId) return;
      const prevWork = workMap.get(targetWorkId);
      try {
        const updated = await apiFetch<Work>(
          `/api/worksheets/${worksheetId}/works/${targetWorkId}`,
          {
            method: 'PATCH',
            body,
          },
        );
        queryClient.setQueryData<WorksheetFullResponse>(queryKeys.worksheet(worksheetId), (old) =>
          old ? { ...old, works: old.works.map((w) => (w.id === updated.id ? updated : w)) } : old,
        );
        setPendingWorks((prev) => prev.map((w) => (w.id === updated.id ? updated : w)));
        void queryClient.invalidateQueries({ queryKey: queryKeys.worksheets, exact: true });
        void queryClient.invalidateQueries({ queryKey: queryKeys.board });
        if (body.name !== undefined && prevWork?.name !== updated.name) {
          pushToast({ message: '作品名已更新', variant: 'success' });
        } else if (
          prevWork?.publishStatus === 'unpublished' &&
          updated.publishStatus === 'published'
        ) {
          pushToast({
            message: `作品「${updated.name}」已标记发布，已隐藏至表头下方「已发布」`,
            variant: 'success',
          });
        } else if (
          prevWork?.publishStatus === 'unpublished' &&
          updated.publishStatus === 'shelved'
        ) {
          pushToast({
            message: `作品「${updated.name}」已标记搁置，已隐藏至表头下方「已搁置」`,
            variant: 'info',
          });
        } else if (
          prevWork &&
          prevWork.publishStatus !== 'unpublished' &&
          updated.publishStatus === 'unpublished'
        ) {
          pushToast({
            message: `作品「${updated.name}」已恢复为未发布`,
            variant: 'success',
          });
        }
      } catch (err) {
        pushToast({
          message: err instanceof ApiError ? err.message : '更新作品失败',
          variant: 'error',
        });
        throw err;
      }
    },
    [worksheetId, workMap, queryClient, pushToast],
  );

  const updateWorkNaStages = useCallback(
    async (
      targetWorkId: string,
      body: UpdateWorkNaStagesBody,
    ): Promise<UpdateWorkNaStagesResponse | undefined> => {
      if (!worksheetId) return undefined;
      try {
        const res = await apiFetch<UpdateWorkNaStagesResponse>(
          `/api/worksheets/${worksheetId}/works/${targetWorkId}/na-stages`,
          {
            method: 'PUT',
            body,
          },
        );
        queryClient.setQueryData<WorksheetFullResponse>(queryKeys.worksheet(worksheetId), (old) => {
          if (!old) return old;
          const nextWorks = old.works.map((w) => (w.id === res.work.id ? res.work : w));
          if (res.updatedCells.length === 0) {
            return { ...old, works: nextWorks };
          }
          const byTask = new Map<string, StageCell[]>();
          for (const cell of res.updatedCells) {
            const arr = byTask.get(cell.taskId);
            if (arr) arr.push(cell);
            else byTask.set(cell.taskId, [cell]);
          }
          const nextTasks = old.tasks.map((t) => {
            const cells = byTask.get(t.id);
            if (!cells) return t;
            const nextStageCells = { ...t.stageCells };
            for (const c of cells) nextStageCells[c.columnId] = c;
            return { ...t, stageCells: nextStageCells };
          });
          return { ...old, works: nextWorks, tasks: nextTasks };
        });
        setPendingWorks((prev) => prev.map((w) => (w.id === res.work.id ? res.work : w)));
        void queryClient.invalidateQueries({ queryKey: queryKeys.board });
        const summaryParts: string[] = [];
        if (res.filledCount > 0) summaryParts.push(`填充 ${res.filledCount} 格为不适用`);
        if (res.skippedCount > 0) summaryParts.push(`跳过 ${res.skippedCount} 格已有内容`);
        if (res.restoredCount > 0) summaryParts.push(`恢复 ${res.restoredCount} 格为未开始`);
        pushToast({
          message:
            summaryParts.length > 0
              ? `作品「${res.work.name}」不适用工序已更新：${summaryParts.join('，')}`
              : `作品「${res.work.name}」不适用工序已更新`,
          variant: 'success',
        });
        return res;
      } catch (err) {
        pushToast({
          message: err instanceof ApiError ? err.message : '更新作品级不适用工序失败',
          variant: 'error',
        });
        throw err;
      }
    },
    [worksheetId, queryClient, pushToast],
  );

  const renameWork = useCallback(
    async (targetWorkId: string, newName: string) => {
      await patchWork(targetWorkId, { name: newName });
    },
    [patchWork],
  );

  const handleConfirmUngroupWork = useCallback(async () => {
    if (!ungroupingWork || !worksheetId) return;
    setUngroupPending(true);
    try {
      const { work } = ungroupingWork;
      const res = await apiFetch<UngroupWorkResponse>(
        `/api/worksheets/${worksheetId}/works/${work.id}/ungroup`,
        {
          method: 'POST',
          body: { deleteSharedArtifacts: ungroupDeleteShared },
        },
      );
      setUngroupingWork(null);
      setUngroupDeleteShared(false);
      if (addingSegmentWorkId === work.id) setAddingSegmentWorkId(null);
      setPendingWorks((prev) => prev.filter((w) => w.id !== work.id));
      refetchWorksheet();
      void queryClient.invalidateQueries({ queryKey: queryKeys.workArtifacts(work.id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.board });
      void queryClient.invalidateQueries({ queryKey: queryKeys.changeLogs(worksheetId, null) });
      pushToast({
        message:
          res.deletedArtifactCount > 0
            ? `已解散「${work.name}」（移出 ${res.ungroupedTaskCount} 条任务，软删 ${res.deletedArtifactCount} 个共用资源）`
            : `已将「${work.name}」下 ${res.ungroupedTaskCount} 条任务移出为独立任务`,
        variant: 'info',
      });
    } catch (err) {
      pushToast({
        message: err instanceof ApiError ? err.message : '解散分组失败',
        variant: 'error',
      });
    } finally {
      setUngroupPending(false);
    }
  }, [
    ungroupingWork,
    ungroupDeleteShared,
    worksheetId,
    addingSegmentWorkId,
    refetchWorksheet,
    queryClient,
    pushToast,
  ]);

  const toggleWorkCollapsed = useCallback((workId: string) => {
    setCollapsedWorkIds((prev) => {
      const next = new Set(prev);
      if (next.has(workId)) next.delete(workId);
      else next.add(workId);
      return next;
    });
  }, []);

  const openAddSegmentForWork = useCallback((workId: string) => {
    setCollapsedWorkIds((prev) => {
      if (!prev.has(workId)) return prev;
      const next = new Set(prev);
      next.delete(workId);
      return next;
    });
    setAddingSegmentWorkId(workId);
  }, []);

  const clearTextConflict = useCallback((key: string) => {
    setTextConflicts((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Map(prev);
      next.delete(key);
      return next;
    });
  }, []);

  const clearStageConflict = useCallback((key: string) => {
    setStageConflicts((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Map(prev);
      next.delete(key);
      return next;
    });
  }, []);

  const acceptRemoteField = useCallback(
    (taskId: string, field: string, remoteVal: string) => {
      if (!worksheetId) return;
      queryClient.setQueryData<WorksheetFullResponse>(queryKeys.worksheet(worksheetId), (old) => {
        if (!old) return old;
        return {
          ...old,
          tasks: old.tasks.map((t) => {
            if (t.id !== taskId) return t;
            if (field === 'title') return { ...t, title: remoteVal };
            if (field === 'divisionNote') return { ...t, divisionNote: remoteVal };
            return { ...t, customValues: { ...t.customValues, [field]: remoteVal || null } };
          }),
        };
      });
    },
    [worksheetId, queryClient],
  );

  if (isLoading || !subscribedReady) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-zinc-400">
        正在加载工作表…
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center py-16 text-center">
        <p className="text-sm text-zinc-600">工作表不存在或已被删除</p>
        <Button
          type="button"
          variant="secondary"
          className="mt-3"
          onClick={() => navigate('/worksheets')}
        >
          返回工作表总览
        </Button>
      </div>
    );
  }

  const dragEnabled = !isFilteredOrSorted;

  return (
    <div className="flex h-full min-h-0 flex-col bg-white">
      <h1 className="sr-only">{data.worksheet.name}</h1>

      {/* 注入全局单行顶栏右侧：在线状态 + 修改记录（紧邻用户头像左侧） */}
      <TopBarRightSlot>
        {onlineUsers.length > 0 && (
          <div
            data-testid="presence-bar"
            className="flex items-center gap-2 px-1.5 text-[11px] text-zinc-500"
          >
            <span className="hidden text-zinc-400 sm:inline">在线</span>
            {onlineUsers.map((peer) => {
              const color = peerColorForUser(peer.userId);
              return (
                <span
                  key={peer.userId}
                  title={
                    peer.focus
                      ? `${peer.displayName}${peer.focus.editing ? '（正在编辑）' : '（正在查看）'}`
                      : `${peer.displayName}（在线）`
                  }
                  className="inline-flex items-center gap-1 font-medium text-zinc-700"
                >
                  <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', color.bg)} />
                  <span>{peer.displayName}</span>
                </span>
              );
            })}
          </div>
        )}

        <button
          type="button"
          onClick={() => {
            setCellHistoryScope(null);
            setLogsOpen(true);
          }}
          className="inline-flex h-7 items-center gap-1 rounded-[2px] px-2 text-xs font-medium text-zinc-600 transition-colors hover:bg-black/[0.04] hover:text-zinc-950 cursor-pointer"
        >
          <History className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
          <span className="hidden sm:inline">修改记录</span>
          <span className="sr-only sm:hidden">修改记录</span>
        </button>
      </TopBarRightSlot>

      {/* 工具栏（36px）：去边框盒子化，无框 Ghost 按钮与纯文本筛选 */}
      <div className="flex min-h-[36px] shrink-0 flex-wrap items-center gap-1 border-b border-black/[0.08] bg-[#fafafa]/60 px-3 py-1">
        <FieldVisibilityPopover
          worksheet={data.worksheet}
          columns={data.columns}
          onOpenFullModal={() => setColModalOpen(true)}
        />
        <AddColumnPopover
          worksheetId={data.worksheet.id}
          worksheetKind={data.worksheet.kind}
          columns={data.columns}
          boardColumns={data.boardColumns}
        />
        {!isFreeTable && (
          <span className="mx-1 hidden h-3.5 w-px bg-black/[0.08] sm:inline-block" />
        )}

        {!isFreeTable && (
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                ['all', '全部'],
                ['mine', '我的'],
                ['not_started', '未开始'],
                ['in_progress', '进行中'],
                ['all_stages_done', '全工序已完成'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setStatusChip(val)}
                className={cn(
                  'relative inline-flex h-7 items-center px-2 text-xs transition-colors cursor-pointer',
                  statusChip === val
                    ? 'font-semibold text-zinc-950 after:absolute after:right-1.5 after:bottom-0 after:left-1.5 after:h-[1.5px] after:bg-zinc-900'
                    : 'font-medium text-zinc-500 hover:text-zinc-900',
                )}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-1.5 sm:ml-auto">
          <KeywordSearchInput
            value={keyword}
            onChange={setKeyword}
            placeholder="筛选或跨表检索关键词…"
            aria-label="表内筛选关键词"
            align="right"
            className="w-36 sm:w-44"
          />

          {(!isFreeTable || allWorks.length > 0) && (
            <SelectField
              aria-label="按作品筛选"
              size="xs"
              variant="ghost"
              value={workFilter}
              onValueChange={setWorkFilter}
              className="max-w-[136px]"
              options={[
                { value: '', label: '全部作品' },
                ...allWorks.map((w) => ({ value: w.id, label: w.name })),
              ]}
            />
          )}

          {!isFreeTable && (
            <SelectField
              aria-label="按负责人筛选"
              size="xs"
              variant="ghost"
              value={assigneeFilter}
              onValueChange={setAssigneeFilter}
              className="max-w-[136px]"
              options={[
                { value: '', label: '全部负责人' },
                ...users.map((u) => ({
                  value: `u:${u.id}`,
                  label: u.displayName,
                  group: '项目用户',
                })),
                ...textAssigneeOptions.map((name) => ({
                  value: `t:${name}`,
                  label: name,
                  group: '纯文本负责人',
                })),
              ]}
            />
          )}

          <SelectField
            aria-label="本地排序"
            size="xs"
            variant="ghost"
            align="end"
            leadingIcon={<ArrowUpDown className="h-3 w-3" />}
            value={localSort}
            onValueChange={(v) => setLocalSort(v as LocalSort)}
            className="max-w-[144px]"
            options={
              isFreeTable
                ? [
                    { value: 'manual', label: '默认顺序' },
                    { value: 'title', label: '按首列排序' },
                    { value: 'work', label: '按作品排序' },
                  ]
                : [
                    { value: 'manual', label: '默认顺序' },
                    { value: 'title', label: '按标题排序' },
                    { value: 'priority', label: '按优先级排序' },
                    { value: 'work', label: '按作品排序' },
                  ]
            }
          />

          {isFilteredOrSorted && (
            <button
              type="button"
              title="恢复默认顺序后可拖动调整行序"
              onClick={() => {
                setStatusChip('all');
                setAssigneeFilter('');
                setWorkFilter('');
                setKeyword('');
                setLocalSort('manual');
              }}
              className="inline-flex h-7 items-center gap-1 rounded-[2px] px-1.5 text-xs font-medium text-zinc-600 hover:bg-black/[0.04] hover:text-zinc-950 cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              重置
            </button>
          )}
        </div>
      </div>

      {/* 主视图区：Teable Canvas Grid（含表头正下方的已发布/已搁置原生行折叠开关条） */}
      <WorksheetCanvasGrid
        worksheet={data.worksheet}
        columns={data.columns}
        boardColumns={data.boardColumns}
        works={allWorks}
        workMap={workMap}
        artifactSummary={data.artifactSummary}
        displayBlocks={displayBlocks}
        visualActiveTasks={visualActiveTasks}
        stageCols={stageCols}
        users={users}
        userMap={userMap}
        peers={peers}
        selectedCell={selectedCell}
        textConflicts={textConflicts}
        stageConflicts={stageConflicts}
        highlightedTaskId={highlightedTaskId}
        collapsedWorkIds={collapsedWorkIds}
        addingSegmentWorkId={addingSegmentWorkId}
        dragEnabled={dragEnabled}
        isFilteredOrSorted={isFilteredOrSorted}
        createTaskPending={createTaskMutation.isPending}
        createWorkPending={createWorkMutation.isPending}
        totalPublishedCount={totalPublishedCount}
        publishedCount={publishedTasks.length}
        publishedExpanded={publishedExpanded}
        onTogglePublished={() => setPublishedExpanded((v) => !v)}
        totalShelvedCount={totalShelvedCount}
        shelvedCount={shelvedTasks.length}
        shelvedExpanded={shelvedExpanded}
        onToggleShelved={() => setShelvedExpanded((v) => !v)}
        onSelectCell={selectCell}
        onSetEditingFocus={setEditingFocus}
        onPatchTask={patchTask}
        onPatchWork={patchWork}
        onUpdateWorkNaStages={updateWorkNaStages}
        onPatchStage={patchStage}
        onCreateTask={(payload) => createTaskMutation.mutate(payload)}
        onCreateWork={async (name) => {
          await createWorkMutation.mutateAsync(name);
        }}
        onDeleteTask={(t) => void deleteTask(t)}
        onReorderRows={(movingTaskId, dropRowIndex) =>
          void handleReorderRows(movingTaskId, dropRowIndex)
        }
        onResizeColumn={handleResizeColumn}
        onToggleWorkCollapsed={toggleWorkCollapsed}
        onRenameWork={renameWork}
        onOpenAddSegment={openAddSegmentForWork}
        onCloseAddSegment={() => setAddingSegmentWorkId(null)}
        onUngroupWork={(block) => {
          const sharedCount = data.artifactSummary.workArtifactCounts[block.work.id] ?? 0;
          if ((block.isEmptyPending || block.tasks.length === 0) && sharedCount === 0) {
            setPendingWorks((prev) => prev.filter((w) => w.id !== block.work.id));
            if (addingSegmentWorkId === block.work.id) setAddingSegmentWorkId(null);
            pushToast({ message: '已关闭空作品横幅', variant: 'info' });
          } else {
            setUngroupDeleteShared(false);
            setUngroupingWork({
              work: block.work,
              tasks: block.tasks,
              sharedArtifactCount: sharedCount,
            });
          }
        }}
        onOpenDetail={(tid, opts) => {
          setDetailFocusStageId(null);
          setDetailFocusFiles(Boolean(opts?.focusFiles));
          setDetailTaskId(tid);
        }}
        onOpenCellHistory={(scope) => {
          setCellHistoryScope(scope);
          setLogsOpen(true);
        }}
        onShareTask={(t, stageCol) => void handleShareTask(t, stageCol)}
        onShareWork={(block) => void handleShareWork(block)}
        openStageResourcesRequest={stageResourcesRequest}
        onConsumeStageResourcesRequest={consumeStageResourcesRequest}
        onClearTextConflict={clearTextConflict}
        onClearStageConflict={clearStageConflict}
        onAcceptRemoteField={acceptRemoteField}
      />

      {/* 解散作品分组二次确认（含共用资源保护选项） */}
      {ungroupingWork && ungroupingWork.sharedArtifactCount > 0 ? (
        <ModalDialog
          open
          onOpenChange={(open) => {
            if (!open) {
              setUngroupingWork(null);
              setUngroupDeleteShared(false);
            }
          }}
          title="确认解散作品分组"
          maxWidthClass="max-w-md"
        >
          <div className="space-y-3" data-testid="ungroup-shared-dialog">
            <p className="text-sm text-zinc-700">
              作品「{ungroupingWork.work.name}」下还有{' '}
              <span className="font-semibold text-zinc-950">
                {ungroupingWork.sharedArtifactCount} 个共用资源
              </span>
              。默认操作仅将 {ungroupingWork.tasks.length}{' '}
              条任务移出为独立任务，并保留作品横幅与共用资源。
            </p>
            <label className="flex items-start gap-2 rounded-lg border border-black/[0.08] bg-[#fafafa] p-2.5 text-xs text-zinc-700 cursor-pointer select-none">
              <input
                type="checkbox"
                data-testid="ungroup-delete-shared-checkbox"
                checked={ungroupDeleteShared}
                onChange={(e) => setUngroupDeleteShared(e.target.checked)}
                className="mt-0.5 h-3.5 w-3.5 rounded border-zinc-300"
              />
              <span>
                同时删除这 {ungroupingWork.sharedArtifactCount} 个共用资源（可在修改记录中恢复）
              </span>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="secondary"
                disabled={ungroupPending}
                onClick={() => {
                  setUngroupingWork(null);
                  setUngroupDeleteShared(false);
                }}
              >
                取消
              </Button>
              <Button
                type="button"
                variant={ungroupDeleteShared ? 'danger' : 'primary'}
                data-testid="ungroup-confirm-btn"
                disabled={ungroupPending}
                onClick={() => void handleConfirmUngroupWork()}
              >
                {ungroupPending ? '处理中…' : '确认解散'}
              </Button>
            </div>
          </div>
        </ModalDialog>
      ) : (
        <ConfirmDialog
          open={Boolean(ungroupingWork)}
          onOpenChange={(open) => {
            if (!open) setUngroupingWork(null);
          }}
          title="确认解散作品分组"
          message={`确定要解散作品「${ungroupingWork?.work.name ?? ''}」的分组吗？旗下 ${ungroupingWork?.tasks.length ?? 0} 条任务将转为无作品独立任务，不会删除任何任务或分工数据。`}
          confirmLabel="确认解散"
          danger={false}
          pending={ungroupPending}
          onConfirm={() => void handleConfirmUngroupWork()}
        />
      )}

      <ColumnManagerModal
        open={colModalOpen}
        onOpenChange={setColModalOpen}
        worksheet={data.worksheet}
        columns={data.columns}
        boardColumns={data.boardColumns}
      />

      <ChangeLogDrawer
        worksheetId={data.worksheet.id}
        cellScope={cellHistoryScope}
        open={logsOpen}
        onOpenChange={setLogsOpen}
      />

      <TaskDetailDrawer
        worksheetId={data.worksheet.id}
        taskId={detailTaskId}
        open={Boolean(detailTaskId)}
        focusFiles={detailFocusFiles}
        focusStageColumnId={detailFocusStageId}
        onClose={() => {
          setDetailTaskId(null);
          setDetailFocusFiles(false);
          setDetailFocusStageId(null);
        }}
        showLocateButton={false}
      />
    </div>
  );
}
