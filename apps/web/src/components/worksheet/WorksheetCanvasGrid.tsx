import {
  type ArtifactDetail,
  type Assignee,
  type BoardColumn,
  type ColumnConfig,
  getEffectivePublishInfo,
  getEffectiveStageCell,
  PRIORITIES,
  PRIORITY_LABELS,
  type PresencePeer,
  type Priority,
  PUBLISH_STATUS_LABELS,
  PUBLISH_STATUSES,
  type PublishStatus,
  STAGE_STATUS_LABELS,
  STAGE_STATUSES,
  type StageCell,
  type StageStatus,
  type SystemColumnsConfig,
  type TaskDetail,
  type UpdateWorkNaStagesBody,
  type UpdateWorkNaStagesResponse,
  type UserListItem,
  type Work,
  type WorkCapsuleSummary,
  type Worksheet,
  type WorksheetArtifactSummary,
} from '@nw/shared';
import {
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FolderPlus,
  History,
  ListPlus,
  MoreHorizontal,
  PanelRightOpen,
  Paperclip,
  Pencil,
  Plus,
  RotateCcw,
  Share2,
  SlidersHorizontal,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import {
  type FormEvent,
  forwardRef,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ApiError } from '@/api/client.js';
import { CreateArtifactModal } from '@/components/artifact/ArtifactFormModal.js';
import {
  AnchoredArtifactQuickPopover,
  type QuickCreateRequest,
} from '@/components/artifact/ArtifactQuickPopover.js';
import {
  AttachFileToVersionModal,
  CreateVersionModal,
  LocationFormModal,
} from '@/components/artifact/VersionAndLocationModals.js';
import { peerColorForUser } from '@/components/ui/colors.js';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  ModalDialog,
  Popover,
  PopoverAnchor,
  PopoverContent,
} from '@/components/ui/overlays.js';
import { Button, cn, Input } from '@/components/ui/primitives.js';
import { FilePreviewModal, type FilePreviewTarget } from '@/components/upload/FilePreviewModal.js';
import { AddColumnPopover } from '@/components/worksheet/AddColumnPopover.js';
import type {
  ActiveCellConflict,
  StageAttachmentSummary,
  StageCellConflict,
} from '@/components/worksheet/CellEditors.js';
import type { CellChangeLogScope } from '@/components/worksheet/ChangeLogDrawer.js';
import { ColumnHeaderMenu } from '@/components/worksheet/ColumnHeaderMenu.js';
import { isSystemColumnHidden } from '@/components/worksheet/FieldVisibilityPopover.js';
import { StageAssigneeInput } from '@/components/worksheet/StageAssigneeInput.js';
import { WorkAttachmentSlots } from '@/components/worksheet/WorkBannerRow.js';
import { gridTheme } from '@/vendor/teable-grid/configs/gridTheme.js';
import {
  CellType,
  CombinedSelection,
  DraggableType,
  Grid,
  type ICell,
  type ICellItem,
  type ICollaborator,
  type IEditorProps,
  type IEditorRef,
  type IGridColumn,
  type IGridRef,
  type IGroupPoint,
  type IInnerCell,
  type IRectangle,
  LinearRowType,
  RegionType,
  RowControlType,
  SelectionRegionType,
} from '@/vendor/teable-grid/index.js';
import { drawMultiLineText } from '@/vendor/teable-grid/renderers/base-renderer/baseRenderer.js';

export type GridDisplaySection = 'published' | 'shelved' | 'normal';

export type GridDisplayBlock =
  | { kind: 'standalone'; key: string; tasks: TaskDetail[]; section?: GridDisplaySection }
  | {
      kind: 'work';
      key: string;
      work: Work;
      tasks: TaskDetail[];
      isEmptyPending: boolean;
      section?: GridDisplaySection;
    };

export interface CanvasColumnDef {
  id: string;
  name: string;
  width: number;
  isSystem: boolean;
  systemKey?: keyof SystemColumnsConfig;
  columnConfig?: ColumnConfig;
  kind: 'title' | 'stage' | 'work' | 'priority' | 'publish' | 'files' | 'divisionNote' | 'custom';
  isTextCell: boolean;
}

const PRIORITY_CANVAS_CHOICES: Record<
  Priority,
  { id: string; name: string; color: string; dotColor?: string }
> = {
  normal: {
    id: 'normal',
    name: PRIORITY_LABELS.normal,
    color: '#71717A',
  },
  high: {
    id: 'high',
    name: PRIORITY_LABELS.high,
    color: '#B45309',
    dotColor: '#D97706',
  },
  urgent: {
    id: 'urgent',
    name: PRIORITY_LABELS.urgent,
    color: '#B91C1C',
    dotColor: '#DC2626',
  },
};

function isTaskAllStagesDone(task: TaskDetail, stageCols: ColumnConfig[]): boolean {
  const applicable = stageCols
    .map((c) => getEffectiveStageCell(task, c.id))
    .filter((cell) => cell.status !== 'na');
  return applicable.length > 0 && applicable.every((cell) => cell.status === 'done');
}

let cachedMeasureCtx: CanvasRenderingContext2D | null = null;
function getMeasureCtx(font: string): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null;
  if (!cachedMeasureCtx) {
    const c = document.createElement('canvas');
    cachedMeasureCtx = c.getContext('2d');
  }
  if (cachedMeasureCtx) {
    cachedMeasureCtx.font = font;
  }
  return cachedMeasureCtx;
}

/** 复用 teable-grid 的 drawMultiLineText 计算文本在给定可用宽度下的精确换行行数（最多 3 行） */
function estimateWrappedLines(
  text: string,
  availableWidth: number,
  maxLines = 3,
  isHtmlStandalone = false,
): number {
  if (!text || availableWidth <= 24) return 1;
  const fontSize = isHtmlStandalone ? 13 : gridTheme.fontSizeSM;
  const font = isHtmlStandalone
    ? `500 13px ${gridTheme.fontFamily}`
    : `${gridTheme.fontSizeSM}px ${gridTheme.fontFamily}`;
  const ctx = getMeasureCtx(font);
  if (!ctx) {
    const paragraphs = text.split(/\r?\n/);
    let totalLines = 0;
    for (const para of paragraphs) {
      totalLines += para ? Math.max(1, Math.ceil((para.length * fontSize) / availableWidth)) : 1;
      if (totalLines >= maxLines) return maxLines;
    }
    return Math.max(1, Math.min(maxLines, totalLines));
  }
  const lines = drawMultiLineText(ctx, {
    text,
    maxLines,
    fontSize,
    lineHeight: 22,
    maxWidth: availableWidth,
    needRender: false,
  });
  return Math.max(1, Math.min(maxLines, lines.length));
}

// ---- Canvas Work Group Banner Overlay Item ----

function CanvasWorkBannerOverlay({
  worksheetId,
  worksheetName,
  work,
  capsules,
  top,
  height,
  left,
  width,
  rowHeadWidth,
  layout = 'banner',
  taskCount,
  doneCount,
  stageCols,
  isFreeTable,
  collapsed,
  isEmptyPending,
  onToggleCollapse,
  onRename,
  onPatchPublish,
  onUpdateNaStages,
  onAddSegment,
  onUngroup,
  onShare,
}: {
  worksheetId: string;
  worksheetName: string;
  work: Work;
  capsules: WorkCapsuleSummary[];
  top: number;
  height: number;
  left?: number;
  width?: number;
  rowHeadWidth?: number;
  layout?: 'banner' | 'merged';
  taskCount: number;
  doneCount: number;
  stageCols: ColumnConfig[];
  isFreeTable: boolean;
  collapsed: boolean;
  isEmptyPending: boolean;
  onToggleCollapse: () => void;
  onRename: (newName: string) => Promise<void>;
  onPatchPublish: (patch: {
    publishStatus: PublishStatus;
    publishedAt: string | null;
    publishUrl: string | null;
  }) => Promise<void>;
  onUpdateNaStages: (
    body: UpdateWorkNaStagesBody,
  ) => Promise<UpdateWorkNaStagesResponse | undefined>;
  onAddSegment: () => void;
  onUngroup: () => void;
  onShare?: () => void;
}) {
  const hasStages = stageCols.length > 0;
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState(work.name);
  const [savingName, setSavingName] = useState(false);
  const [pubOpen, setPubOpen] = useState(false);
  const [pubStatus, setPubStatus] = useState<PublishStatus>(work.publishStatus);
  const [pubDate, setPubDate] = useState(work.publishedAt ?? '');
  const [pubUrl, setPubUrl] = useState(work.publishUrl ?? '');
  const [pubErr, setPubErr] = useState<string | null>(null);
  const [savingPub, setSavingPub] = useState(false);
  const [naOpen, setNaOpen] = useState(false);
  const [naSelected, setNaSelected] = useState<Set<string>>(new Set());
  const [naOverwrite, setNaOverwrite] = useState(false);
  const [naRestoreRemoved, setNaRestoreRemoved] = useState(false);
  const [naErr, setNaErr] = useState<string | null>(null);
  const [savingNa, setSavingNa] = useState(false);
  const isComposingRef = useRef(false);
  const renameInputRef = useRef<HTMLTextAreaElement | null>(null);
  const skipMenuCloseFocusRef = useRef(false);

  const activeStageIdSet = useMemo(() => new Set(stageCols.map((c) => c.id)), [stageCols]);
  const activeWorkNaIds = useMemo(
    () => (work.naStageColumnIds ?? []).filter((id) => activeStageIdSet.has(id)),
    [work.naStageColumnIds, activeStageIdSet],
  );

  useEffect(() => {
    if (!renaming) setNameDraft(work.name);
  }, [work.name, renaming]);

  useEffect(() => {
    if (naOpen) {
      setNaSelected(new Set(activeWorkNaIds));
      setNaOverwrite(false);
      setNaRestoreRemoved(false);
      setNaErr(null);
    }
  }, [naOpen, activeWorkNaIds]);

  const removedNaCount = useMemo(
    () => activeWorkNaIds.filter((id) => !naSelected.has(id)).length,
    [activeWorkNaIds, naSelected],
  );

  const handleSaveNaStages = async () => {
    setSavingNa(true);
    setNaErr(null);
    try {
      await onUpdateNaStages({
        naStageColumnIds: stageCols.map((c) => c.id).filter((id) => naSelected.has(id)),
        overwriteExisting: naOverwrite,
        restoreRemovedToNotStarted: removedNaCount > 0 ? naRestoreRemoved : false,
      });
      setNaOpen(false);
    } catch (e) {
      setNaErr(e instanceof ApiError ? e.message : '保存失败');
    } finally {
      setSavingNa(false);
    }
  };

  useEffect(() => {
    if (pubOpen) {
      setPubStatus(work.publishStatus);
      setPubDate(work.publishedAt ?? '');
      setPubUrl(work.publishUrl ?? '');
      setPubErr(null);
    }
  }, [pubOpen, work.publishStatus, work.publishedAt, work.publishUrl]);

  const handleSavePublish = async () => {
    setSavingPub(true);
    setPubErr(null);
    try {
      await onPatchPublish({
        publishStatus: pubStatus,
        publishedAt: pubDate.trim() || null,
        publishUrl: pubUrl.trim() || null,
      });
      setPubOpen(false);
    } catch (e) {
      setPubErr(e instanceof ApiError ? e.message : '保存失败');
    } finally {
      setSavingPub(false);
    }
  };

  useEffect(() => {
    if (renaming) {
      requestAnimationFrame(() => {
        const el = renameInputRef.current;
        if (!el) return;
        el.focus();
        el.select();
        el.style.height = 'auto';
        el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
      });
    }
  }, [renaming]);

  const commitRename = async () => {
    if (savingName) return;
    const trimmed = nameDraft.trim();
    if (!trimmed || trimmed === work.name) {
      setNameDraft(work.name);
      setRenaming(false);
      return;
    }
    setSavingName(true);
    try {
      await onRename(trimmed);
      setRenaming(false);
    } catch {
      setNameDraft(work.name);
      setRenaming(false);
    } finally {
      setSavingName(false);
    }
  };

  const progressText =
    taskCount === 0
      ? '待添加分段'
      : hasStages
        ? `共 ${taskCount} 条 · 已完成 ${doneCount}/${taskCount}`
        : `共 ${taskCount} 条`;
  const allDone = hasStages && taskCount > 0 && doneCount === taskCount;
  const donePercent = taskCount > 0 ? Math.round((doneCount / taskCount) * 100) : 0;

  const isMerged = layout === 'merged';
  const hasCapsules = capsules.length > 0;
  const isSingleRowMerged = isMerged && height < 54 && !hasCapsules;
  const maxTitleLines = height < 84 ? (hasCapsules ? 1 : 2) : height < 115 ? 2 : 3;
  const titleAvailWidth = Math.max(40, (width ?? 220) - 16);
  const estimatedTitleLines = isSingleRowMerged
    ? 1
    : estimateWrappedLines(work.name, titleAvailWidth, maxTitleLines, true);
  const estimatedTitleHeight = estimatedTitleLines * 19;
  const availableForResources = height - 8 - estimatedTitleHeight - 3 - 22;
  const maxVisibleCapsules = Math.max(1, Math.min(6, Math.floor((availableForResources + 1) / 20)));
  const estimatedContentHeight = isSingleRowMerged
    ? 36
    : 8 +
      estimatedTitleHeight +
      3 +
      (hasCapsules ? Math.min(capsules.length, maxVisibleCapsules) * 20 + 2 : 0) +
      20;
  const stickyOffset = isMerged
    ? top < 0
      ? Math.min(-top, Math.max(0, height - estimatedContentHeight))
      : 0
    : 0;

  const collapseBtn = (
    <button
      type="button"
      onClick={onToggleCollapse}
      aria-label={collapsed ? `展开作品 ${work.name}` : `折叠作品 ${work.name}`}
      aria-expanded={!collapsed}
      title={collapsed ? '展开分段' : '折叠分段'}
      className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] text-zinc-400 transition-colors hover:bg-black/[0.06] hover:text-zinc-900 cursor-pointer"
    >
      {collapsed ? (
        <ChevronRight className="h-3.5 w-3.5" />
      ) : (
        <ChevronDown className="h-3.5 w-3.5" />
      )}
    </button>
  );

  const publishDot = work.publishStatus !== 'unpublished' && (
    <span
      title={
        work.publishStatus === 'published' && work.publishedAt
          ? `${PUBLISH_STATUS_LABELS.published} · ${work.publishedAt}`
          : PUBLISH_STATUS_LABELS[work.publishStatus]
      }
      className={cn(
        'mr-0.5 h-1.5 w-1.5 shrink-0 rounded-full',
        work.publishStatus === 'published' ? 'bg-emerald-500' : 'bg-zinc-400',
      )}
    />
  );

  const shareWorkBtn = onShare && (
    <button
      type="button"
      data-testid={`work-share-btn-${work.id}`}
      onClick={(e) => {
        e.stopPropagation();
        onShare();
      }}
      aria-label={`分享作品 ${work.name}`}
      title="复制作品进度与链接"
      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] text-zinc-400 transition-colors hover:bg-black/[0.06] hover:text-zinc-900 cursor-pointer"
    >
      <Share2 className="h-3 w-3" />
    </button>
  );

  const addSegmentBtn = (
    <button
      type="button"
      onClick={onAddSegment}
      aria-label={`在 ${work.name} 下添加分段`}
      title={`在 ${work.name} 下添加分段`}
      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] text-zinc-400 transition-colors hover:bg-black/[0.06] hover:text-zinc-900 cursor-pointer"
    >
      <Plus className="h-3.5 w-3.5" />
    </button>
  );

  const menuTriggerBtn = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`作品操作 ${work.name}`}
          title="更多操作"
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] text-zinc-400 transition-colors hover:bg-black/[0.06] hover:text-zinc-900 cursor-pointer"
        >
          <MoreHorizontal className="h-3.5 w-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="min-w-[164px]"
        onCloseAutoFocus={(e) => {
          if (skipMenuCloseFocusRef.current) {
            skipMenuCloseFocusRef.current = false;
            e.preventDefault();
          }
        }}
      >
        <DropdownMenuItem
          onSelect={() => {
            skipMenuCloseFocusRef.current = true;
            setRenaming(true);
          }}
        >
          <Pencil className="h-3.5 w-3.5 text-zinc-400" />
          重命名作品
        </DropdownMenuItem>
        {!isFreeTable && (
          <DropdownMenuItem
            data-testid={`work-publish-btn-${work.id}`}
            onSelect={() => {
              skipMenuCloseFocusRef.current = true;
              setPubOpen(true);
            }}
          >
            <ExternalLink className="h-3.5 w-3.5 text-zinc-400" />
            <span className="flex-1">发布状态</span>
            <span className="text-[11px] text-zinc-400">
              {PUBLISH_STATUS_LABELS[work.publishStatus]}
            </span>
          </DropdownMenuItem>
        )}
        {!isFreeTable && hasStages && (
          <DropdownMenuItem
            data-testid={`work-edit-stages-${work.id}`}
            onSelect={() => {
              skipMenuCloseFocusRef.current = true;
              setNaOpen(true);
            }}
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-zinc-400" />
            <span className="flex-1">工序编辑</span>
            {activeWorkNaIds.length > 0 && (
              <span className="text-[11px] text-zinc-400 tabular-nums">
                {activeWorkNaIds.length} 项不适用
              </span>
            )}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={onToggleCollapse}>
          {collapsed ? (
            <ChevronDown className="h-3.5 w-3.5 text-zinc-400" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 text-zinc-400" />
          )}
          {collapsed ? '展开分段' : '折叠分段'}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onUngroup}>
          <Unlink className="h-3.5 w-3.5 text-zinc-400" />
          {isEmptyPending ? '关闭空作品横幅' : '解散分组（移出任务）'}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const renameEditor = (
    <div className="relative z-20 min-w-0 flex-1">
      <textarea
        ref={renameInputRef}
        rows={isMerged && !isSingleRowMerged ? 2 : 1}
        value={nameDraft}
        disabled={savingName}
        onChange={(e) => {
          setNameDraft(e.target.value);
          e.target.style.height = 'auto';
          e.target.style.height = `${Math.min(e.target.scrollHeight, 120)}px`;
        }}
        onCompositionStart={() => {
          isComposingRef.current = true;
        }}
        onCompositionEnd={() => {
          isComposingRef.current = false;
        }}
        onBlur={() => {
          if (!isComposingRef.current) void commitRename();
        }}
        onKeyDown={(e) => {
          if (isComposingRef.current || e.nativeEvent.isComposing) return;
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            void commitRename();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            setNameDraft(work.name);
            setRenaming(false);
          }
        }}
        aria-label={`重命名作品 ${work.name}`}
        maxLength={80}
        className="block w-full resize-none rounded-none bg-white px-1.5 py-0.5 text-[13px] font-medium leading-[19px] text-zinc-900 ring-2 ring-inset ring-blue-600 outline-none"
      />
    </div>
  );

  const modals = (
    <>
      {!isFreeTable && (
        <ModalDialog
          open={pubOpen}
          onOpenChange={setPubOpen}
          title={`作品发布信息 · ${work.name}`}
          maxWidthClass="max-w-xs"
        >
          <div className="space-y-3" data-testid="work-publish-popover">
            {pubErr && (
              <div className="rounded bg-red-50 px-2 py-1 text-xs text-red-700">{pubErr}</div>
            )}
            <div className="flex gap-1.5">
              {PUBLISH_STATUSES.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setPubStatus(s)}
                  className={cn(
                    'flex-1 rounded-[3px] border py-1.5 text-xs font-medium cursor-pointer',
                    pubStatus === s
                      ? 'border-zinc-900 bg-zinc-900 text-white'
                      : 'border-black/[0.1] bg-white text-zinc-700 hover:bg-black/[0.04]',
                  )}
                >
                  {PUBLISH_STATUS_LABELS[s]}
                </button>
              ))}
            </div>
            <div>
              <label
                htmlFor={`work-pub-date-${work.id}`}
                className="mb-1 block text-xs text-zinc-500"
              >
                发布日期
              </label>
              <Input
                id={`work-pub-date-${work.id}`}
                type="date"
                value={pubDate}
                onChange={(e) => setPubDate(e.target.value)}
                className="h-8 text-xs"
              />
            </div>
            <div>
              <label
                htmlFor={`work-pub-url-${work.id}`}
                className="mb-1 block text-xs text-zinc-500"
              >
                发布链接
              </label>
              <Input
                id={`work-pub-url-${work.id}`}
                type="url"
                value={pubUrl}
                onChange={(e) => setPubUrl(e.target.value)}
                placeholder="https://..."
                className="h-8 text-xs"
              />
            </div>
            <div className="flex justify-end gap-1.5">
              <Button type="button" size="sm" variant="secondary" onClick={() => setPubOpen(false)}>
                取消
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={savingPub}
                onClick={() => void handleSavePublish()}
              >
                {savingPub ? '保存中…' : '保存'}
              </Button>
            </div>
          </div>
        </ModalDialog>
      )}

      {!isFreeTable && hasStages && (
        <ModalDialog
          open={naOpen}
          onOpenChange={setNaOpen}
          title={`工序编辑 · ${work.name}`}
          description="勾选本作不适用的工序后，本作品下空白未开始的对应工序格将自动填为「不适用」，后续新增或移入的任务也会自动继承；单条任务仍可单独改回。"
          maxWidthClass="max-w-sm"
        >
          <div className="space-y-3" data-testid="work-na-stages-dialog">
            {naErr && (
              <div className="rounded bg-red-50 px-2.5 py-1.5 text-xs text-red-700">{naErr}</div>
            )}
            <div className="max-h-56 space-y-1 overflow-y-auto rounded-[4px] border border-black/[0.08] bg-zinc-50/60 p-1.5">
              {stageCols.map((col) => {
                const checked = naSelected.has(col.id);
                return (
                  <label
                    key={col.id}
                    data-testid={`work-na-stage-option-${col.id}`}
                    className="flex cursor-pointer items-center gap-2 rounded-[3px] px-2 py-1.5 text-xs text-zinc-800 hover:bg-white"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        const nextChecked = e.target.checked;
                        setNaSelected((prev) => {
                          const next = new Set(prev);
                          if (nextChecked) next.add(col.id);
                          else next.delete(col.id);
                          return next;
                        });
                      }}
                      className="h-3.5 w-3.5 accent-zinc-900"
                    />
                    <span className="min-w-0 flex-1 truncate font-medium">{col.name}</span>
                    {checked && <span className="text-[11px] text-zinc-400">不适用</span>}
                  </label>
                );
              })}
            </div>
            <div className="space-y-2 border-t border-black/[0.06] pt-2.5">
              <label className="flex cursor-pointer items-start gap-2 text-xs text-zinc-600">
                <input
                  type="checkbox"
                  data-testid="work-na-overwrite-checkbox"
                  checked={naOverwrite}
                  onChange={(e) => setNaOverwrite(e.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 accent-zinc-900"
                />
                <span>强制覆盖已有内容（默认跳过已填负责人、备注或进行中/已完成的工序格）</span>
              </label>
              {removedNaCount > 0 && (
                <label className="flex cursor-pointer items-start gap-2 text-xs text-zinc-600">
                  <input
                    type="checkbox"
                    data-testid="work-na-restore-checkbox"
                    checked={naRestoreRemoved}
                    onChange={(e) => setNaRestoreRemoved(e.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 accent-zinc-900"
                  />
                  <span>将取消勾选工序中的空白「不适用」格恢复为「未开始」</span>
                </label>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" size="sm" variant="secondary" onClick={() => setNaOpen(false)}>
                取消
              </Button>
              <Button
                type="button"
                size="sm"
                data-testid="work-na-stages-save"
                disabled={savingNa}
                onClick={() => void handleSaveNaStages()}
              >
                {savingNa ? '保存中…' : '保存并应用'}
              </Button>
            </div>
          </div>
        </ModalDialog>
      )}
    </>
  );

  if (isMerged) {
    return (
      <div
        data-testid={`work-banner-${work.id}`}
        data-work-banner={work.id}
        style={{ left: left ?? 0, top, width: width ?? 220, height }}
        className={cn(
          'pointer-events-auto absolute border-r border-r-black/[0.08] bg-[#F7F8FA] transition-colors',
          renaming ? 'z-30 overflow-visible' : 'z-10 overflow-hidden',
        )}
      >
        <div
          style={stickyOffset > 0 ? { transform: `translateY(${stickyOffset}px)` } : undefined}
          className={cn(
            isSingleRowMerged
              ? 'flex h-full items-center gap-1 px-2'
              : 'flex flex-col gap-[3px] px-2 py-1',
          )}
        >
          <div
            className={cn(
              'flex min-w-0 gap-1',
              isSingleRowMerged ? 'flex-1 items-center' : 'w-full items-start',
            )}
          >
            {renaming ? (
              renameEditor
            ) : (
              <button
                type="button"
                onDoubleClick={() => setRenaming(true)}
                title={`${work.name}（双击重命名）`}
                className={cn(
                  'min-w-0 flex-1 text-left text-[13px] font-medium leading-[19px] text-zinc-900 hover:text-zinc-600 cursor-text',
                  isSingleRowMerged || maxTitleLines === 1
                    ? 'truncate'
                    : maxTitleLines === 2
                      ? 'line-clamp-2 break-words'
                      : 'line-clamp-3 break-words',
                )}
              >
                {work.name}
              </button>
            )}

            {isSingleRowMerged && (
              <div className="flex shrink-0 items-center gap-0.5">
                <span data-testid={`work-progress-${work.id}`} className="sr-only">
                  {progressText}
                </span>
                {publishDot}
                <WorkAttachmentSlots
                  worksheetId={worksheetId}
                  worksheetName={worksheetName}
                  workId={work.id}
                  workName={work.name}
                  capsules={capsules}
                  compact
                  iconOnly
                />
                {shareWorkBtn}
                {addSegmentBtn}
                {menuTriggerBtn}
              </div>
            )}
          </div>

          {!isSingleRowMerged && (
            <>
              <span data-testid={`work-progress-${work.id}`} className="sr-only">
                {progressText}
              </span>
              <WorkAttachmentSlots
                worksheetId={worksheetId}
                worksheetName={worksheetName}
                workId={work.id}
                workName={work.name}
                capsules={capsules}
                variant="stacked"
                compact
                iconOnly
                maxVisible={maxVisibleCapsules}
                footerLeading={publishDot}
                footerTrailing={
                  <>
                    {shareWorkBtn}
                    {addSegmentBtn}
                    {menuTriggerBtn}
                  </>
                }
              />
            </>
          )}

          {modals}
        </div>
      </div>
    );
  }

  const resolvedRowHeadWidth = rowHeadWidth ?? 64;
  const resolvedWorkLeft = left ?? resolvedRowHeadWidth;
  const resolvedWorkWidth = width ?? 220;

  return (
    <div
      data-testid={`work-banner-${work.id}`}
      data-work-banner={work.id}
      style={{ top, height }}
      className={cn(
        'pointer-events-auto absolute inset-x-0 border-b border-zinc-300/90 bg-white transition-colors',
        renaming ? 'z-30 overflow-visible' : 'z-10 overflow-hidden',
      )}
    >
      {/* 左侧行号列占位槽（与数据行冻结行号列严格对齐） */}
      <div
        aria-hidden="true"
        style={{ width: resolvedRowHeadWidth }}
        className="pointer-events-none absolute inset-y-0 left-0 z-[2] border-r border-black/[0.08] bg-white"
      />

      {/* 与表头列对齐的作品列 + 右侧轻量摘要区 */}
      <div
        style={{ left: resolvedWorkLeft }}
        className="absolute inset-y-0 right-0 flex items-stretch"
      >
        <div
          style={{ width: resolvedWorkWidth }}
          className="flex h-full shrink-0 items-center gap-1.5 border-r border-black/[0.08] bg-[#F7F8FA] px-2"
        >
          {collapseBtn}

          {renaming ? (
            renameEditor
          ) : (
            <button
              type="button"
              onDoubleClick={() => setRenaming(true)}
              title={`${work.name}（双击重命名）`}
              className="min-w-0 flex-1 truncate text-left text-[13px] font-medium leading-[19px] text-zinc-900 hover:text-zinc-600 cursor-text"
            >
              {work.name}
            </button>
          )}

          <div className="flex shrink-0 items-center gap-0.5">
            {publishDot}
            {shareWorkBtn}
            {addSegmentBtn}
            {menuTriggerBtn}
          </div>
        </div>

        <div className="flex min-w-0 flex-1 items-center gap-2.5 bg-white px-2.5 transition-colors hover:bg-[#FAFAFA]">
          {taskCount > 0 ? (
            <button
              type="button"
              onClick={onToggleCollapse}
              title={`点击展开 ${work.name} 的 ${taskCount} 条分段`}
              className="inline-flex min-w-0 items-center gap-2 rounded-[2px] py-0.5 text-left transition-colors hover:text-zinc-900 cursor-pointer"
            >
              <span
                data-testid={`work-progress-${work.id}`}
                className={cn(
                  'truncate text-xs tabular-nums',
                  allDone ? 'font-medium text-emerald-600' : 'text-zinc-500',
                )}
              >
                {progressText}
              </span>
              {hasStages && (
                <span
                  aria-hidden="true"
                  className="hidden h-1.5 w-14 shrink-0 overflow-hidden rounded-full bg-zinc-200/80 sm:inline-block"
                >
                  <span
                    style={{ width: `${donePercent}%` }}
                    className={cn(
                      'block h-full rounded-full transition-[width]',
                      allDone ? 'bg-emerald-500' : 'bg-zinc-500',
                    )}
                  />
                </span>
              )}
            </button>
          ) : (
            <div className="inline-flex min-w-0 items-center gap-2">
              <span
                data-testid={`work-progress-${work.id}`}
                className="truncate text-xs text-zinc-400"
              >
                {progressText}
              </span>
              <button
                type="button"
                onClick={onAddSegment}
                className="inline-flex h-5 shrink-0 items-center gap-0.5 rounded-[2px] px-1.5 text-[11px] font-medium text-zinc-500 transition-colors hover:bg-black/[0.06] hover:text-zinc-900 cursor-pointer"
              >
                <Plus className="h-3 w-3" />
                <span>添加分段</span>
              </button>
            </div>
          )}

          <span aria-hidden="true" className="h-3 w-px shrink-0 bg-black/[0.08]" />

          <WorkAttachmentSlots
            worksheetId={worksheetId}
            worksheetName={worksheetName}
            workId={work.id}
            workName={work.name}
            capsules={capsules}
            compact
            iconOnly
          />

          {modals}
        </div>
      </div>
    </div>
  );
}

// ---- Native EditorContainer-Hosted Text / Date / Link Editor (IME-Safe + Conflict Bar) ----

interface NativeGridTextEditorProps {
  editorProps: IEditorProps<IInnerCell>;
  taskId: string;
  columnKey: string;
  initialValue: string;
  inputType?: 'text' | 'date' | 'link';
  multiline?: boolean;
  required?: boolean;
  standaloneMergeWidth?: number;
  standaloneMergeLeftOffset?: number;
  remoteConflict: ActiveCellConflict | null;
  onClearConflict: () => void;
  onAcceptRemote: (val: string) => void;
  onCommit: (nextValue: string, baseValue: string, force: boolean) => Promise<void>;
  onMoveAfter: (direction: 'down' | 'right' | 'left') => void;
}

const NativeGridTextEditorInner = forwardRef<IEditorRef<IInnerCell>, NativeGridTextEditorProps>(
  function NativeGridTextEditorInner(
    {
      editorProps,
      taskId,
      columnKey,
      initialValue,
      inputType = 'text',
      multiline = false,
      required = false,
      standaloneMergeWidth,
      standaloneMergeLeftOffset = 0,
      remoteConflict,
      onClearConflict,
      onAcceptRemote,
      onCommit,
      onMoveAfter,
    },
    ref,
  ) {
    const { rect, initialSearch, setEditing } = editorProps;
    const useTextarea = multiline && inputType === 'text';
    const hasInitialChar = Boolean(initialSearch) && initialSearch !== '' && inputType !== 'date';
    const [draft, setDraft] = useState(hasInitialChar ? (initialSearch ?? '') : initialValue);
    const [baseValue] = useState(initialValue);
    const [localConflict, setLocalConflict] = useState<ActiveCellConflict | null>(null);
    const [saveError, setSaveError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const draftRef = useRef(draft);
    draftRef.current = draft;
    const savingRef = useRef(false);
    const closedRef = useRef(false);
    const isComposingRef = useRef(false);
    const inputRef = useRef<HTMLInputElement | null>(null);
    const textareaRef = useRef<HTMLTextAreaElement | null>(null);

    const conflict = remoteConflict ?? localConflict;
    const conflictRef = useRef(conflict);
    conflictRef.current = conflict;

    const resizeTextarea = useCallback(
      (el: HTMLTextAreaElement | null) => {
        if (!el) return;
        el.style.height = 'auto';
        const minH = Math.max(rect.height, 64);
        el.style.height = `${Math.max(minH, Math.min(el.scrollHeight + 4, 240))}px`;
      },
      [rect.height],
    );

    useEffect(() => {
      requestAnimationFrame(() => {
        const el = useTextarea ? textareaRef.current : inputRef.current;
        if (!el) return;
        el.focus();
        if (useTextarea && el instanceof HTMLTextAreaElement) {
          resizeTextarea(el);
        }
        if (hasInitialChar) {
          const len = el.value.length;
          el.setSelectionRange(len, len);
        } else {
          el.select();
        }
      });
    }, [hasInitialChar, useTextarea, resizeTextarea]);

    const commitValue = useCallback(
      async (force: boolean, moveAfter?: 'down' | 'right' | 'left') => {
        if (savingRef.current || closedRef.current) return;
        const trimmed = draftRef.current.trim();
        if (required && !trimmed) {
          closedRef.current = true;
          onClearConflict();
          setEditing?.(false);
          return;
        }
        if (!force && trimmed === baseValue && !conflictRef.current) {
          closedRef.current = true;
          onClearConflict();
          setEditing?.(false);
          if (moveAfter) onMoveAfter(moveAfter);
          return;
        }
        savingRef.current = true;
        setSaving(true);
        setSaveError(null);
        try {
          await onCommit(trimmed, baseValue, force);
          closedRef.current = true;
          setLocalConflict(null);
          onClearConflict();
          setEditing?.(false);
          if (moveAfter) onMoveAfter(moveAfter);
        } catch (err) {
          if (err instanceof ApiError && err.code === 'FIELD_CONFLICT') {
            const details = err.details as
              | {
                  conflicts?: Array<{
                    currentValue?: unknown;
                    updatedByDisplayName?: string | null;
                  }>;
                }
              | undefined;
            const first = details?.conflicts?.[0];
            setLocalConflict({
              actorDisplayName: first?.updatedByDisplayName ?? '他人',
              remoteValue: first?.currentValue == null ? '' : String(first.currentValue),
            });
          } else {
            setSaveError(err instanceof ApiError ? err.message : '保存失败');
          }
        } finally {
          savingRef.current = false;
          setSaving(false);
        }
      },
      [required, baseValue, onClearConflict, setEditing, onMoveAfter, onCommit],
    );

    useImperativeHandle(
      ref,
      () => ({
        focus: () => (useTextarea ? textareaRef.current : inputRef.current)?.focus(),
        setValue: (nextVal: unknown) => {
          if (typeof nextVal === 'string') setDraft(nextVal);
        },
        saveValue: () => {
          if (isComposingRef.current || conflictRef.current) return;
          void commitValue(false);
        },
      }),
      [useTextarea, commitValue],
    );

    const handleKeyDown = (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (isComposingRef.current || e.nativeEvent.isComposing) {
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      if (e.key === 'Enter') {
        if (useTextarea && e.shiftKey) {
          e.stopPropagation();
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        if (!conflict) {
          void commitValue(false, 'down');
        }
      } else if (e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        if (!conflict) {
          void commitValue(false, e.shiftKey ? 'left' : 'right');
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closedRef.current = true;
        onClearConflict();
        setEditing?.(false);
      }
    };

    const effectiveWidth = standaloneMergeWidth ?? rect.width;

    return (
      <div
        data-testid={`canvas-editor-${taskId}-${columnKey}`}
        style={{
          width: effectiveWidth,
          minHeight: rect.height,
          height: useTextarea ? 'auto' : rect.height,
          marginLeft: standaloneMergeLeftOffset ? -standaloneMergeLeftOffset : undefined,
        }}
        className="pointer-events-auto relative"
      >
        {useTextarea ? (
          <textarea
            ref={textareaRef}
            rows={2}
            maxLength={2000}
            value={draft}
            disabled={saving}
            onMouseDown={(e) => e.stopPropagation()}
            onChange={(e) => {
              setDraft(e.target.value);
              resizeTextarea(e.target);
            }}
            onCompositionStart={() => {
              isComposingRef.current = true;
            }}
            onCompositionEnd={() => {
              isComposingRef.current = false;
            }}
            onKeyDown={handleKeyDown}
            onBlur={() => {
              if (savingRef.current || isComposingRef.current || conflict || saveError) return;
              void commitValue(false);
            }}
            aria-label={`编辑 ${columnKey}`}
            style={{ fontFamily: gridTheme.fontFamily }}
            className="block w-full resize-none overflow-y-auto rounded-[2px] bg-white px-2 pt-[10px] pb-2 text-[14px] leading-[22px] text-zinc-950 shadow-sm ring-2 ring-inset ring-blue-600 outline-none"
          />
        ) : (
          <input
            ref={inputRef}
            type={inputType === 'date' ? 'date' : 'text'}
            value={draft}
            disabled={saving}
            onMouseDown={(e) => e.stopPropagation()}
            onChange={(e) => setDraft(e.target.value)}
            onCompositionStart={() => {
              isComposingRef.current = true;
            }}
            onCompositionEnd={() => {
              isComposingRef.current = false;
            }}
            onKeyDown={handleKeyDown}
            onBlur={() => {
              if (savingRef.current || isComposingRef.current || conflict || saveError) return;
              void commitValue(false);
            }}
            aria-label={`编辑 ${columnKey}`}
            style={{ fontFamily: gridTheme.fontFamily }}
            className="h-full w-full rounded-[2px] bg-white px-2 text-[14px] text-zinc-950 ring-2 ring-inset ring-blue-600 outline-none"
          />
        )}

        {conflict && (
          <div
            role="alert"
            data-testid="cell-conflict-bar"
            className="absolute top-full left-0 z-40 mt-1.5 flex min-w-[270px] flex-wrap items-center gap-2 rounded-[4px] border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950 shadow-lg"
          >
            <span>
              {conflict.actorDisplayName} 刚把此格改为「{conflict.remoteValue || '（空）'}」
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="primary"
                className="h-6 px-2 text-xs"
                disabled={saving}
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation();
                  void commitValue(true);
                }}
              >
                保留我的
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="h-6 px-2 text-xs"
                disabled={saving}
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation();
                  const remoteVal = conflict.remoteValue;
                  closedRef.current = true;
                  setLocalConflict(null);
                  onClearConflict();
                  onAcceptRemote(remoteVal);
                  setDraft(remoteVal);
                  setEditing?.(false);
                }}
              >
                采用对方的
              </Button>
            </div>
          </div>
        )}

        {saveError && !conflict && (
          <div
            role="alert"
            className="absolute top-full left-0 z-40 mt-1.5 flex items-center gap-2 rounded-[4px] border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs text-red-800 shadow-md"
          >
            <span>保存失败：{saveError}</span>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.stopPropagation();
                void commitValue(false);
              }}
              className="font-semibold underline cursor-pointer"
            >
              点击重试
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.stopPropagation();
                closedRef.current = true;
                onClearConflict();
                setEditing?.(false);
              }}
              className="text-red-500 hover:text-red-700 cursor-pointer"
            >
              取消
            </button>
          </div>
        )}
      </div>
    );
  },
);

const NativeGridTextEditor = forwardRef<IEditorRef<IInnerCell>, NativeGridTextEditorProps>(
  function NativeGridTextEditor(props, ref) {
    if (!props.editorProps.isEditing) {
      return null;
    }
    return (
      <NativeGridTextEditorInner key={`${props.taskId}:${props.columnKey}`} ref={ref} {...props} />
    );
  },
);

// ---- Anchored Stage Cell Popover ----

function AnchoredStagePopover({
  anchorRect,
  columnName,
  cell,
  stageArtifactCount,
  users,
  userMap,
  remoteConflict,
  onClearConflict,
  onOpenStageArtifacts,
  onShare,
  onCommit,
  onClose,
}: {
  anchorRect: IRectangle;
  columnName: string;
  cell: StageCell;
  stageArtifactCount: number;
  users: UserListItem[];
  userMap: Map<string, string>;
  remoteConflict: StageCellConflict | null;
  onClearConflict: () => void;
  onOpenStageArtifacts: () => void;
  onShare?: () => void;
  onCommit: (payload: {
    assignees: Assignee[];
    status: StageStatus;
    note: string;
    baseRevision: number;
    force: boolean;
  }) => Promise<void>;
  onClose: () => void;
}) {
  const [assignees, setAssignees] = useState<Assignee[]>(cell.assignees);
  const [status, setStatus] = useState<StageStatus>(cell.status);
  const [note, setNote] = useState(cell.note);
  const [baseRevision, setBaseRevision] = useState(cell.revision);
  const [localConflict, setLocalConflict] = useState<StageCellConflict | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const conflict = remoteConflict ?? localConflict;

  const toggleAssignee = (target: Assignee) => {
    setAssignees((prev) => {
      const exists =
        target.type === 'user'
          ? prev.some((a) => a.type === 'user' && a.userId === target.userId)
          : prev.some((a) => a.type === 'text' && a.name === target.name);
      if (exists) {
        return target.type === 'user'
          ? prev.filter((a) => !(a.type === 'user' && a.userId === target.userId))
          : prev.filter((a) => !(a.type === 'text' && a.name === target.name));
      }
      return [...prev, target];
    });
  };

  const addAssignee = (target: Assignee) => {
    setAssignees((prev) => {
      const exists =
        target.type === 'user'
          ? prev.some((a) => a.type === 'user' && a.userId === target.userId)
          : prev.some((a) => a.type === 'text' && a.name === target.name);
      return exists ? prev : [...prev, target];
    });
  };

  const handleSave = async (force: boolean) => {
    setSaving(true);
    setErr(null);
    try {
      await onCommit({
        assignees,
        status,
        note: note.trim(),
        baseRevision,
        force,
      });
      setLocalConflict(null);
      onClearConflict();
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'FIELD_CONFLICT') {
        const details = e.details as
          | { currentCell?: StageCell; updatedByDisplayName?: string | null }
          | undefined;
        if (details?.currentCell) {
          setLocalConflict({
            actorDisplayName: details.updatedByDisplayName ?? '他人',
            remoteCell: details.currentCell,
          });
        } else {
          setErr(e.message);
        }
      } else {
        setErr(e instanceof ApiError ? e.message : '保存失败');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Popover
      open
      onOpenChange={(next) => {
        if (!next) {
          onClearConflict();
          onClose();
        }
      }}
    >
      <PopoverAnchor asChild>
        <div
          className="pointer-events-none absolute"
          style={{
            left: anchorRect.x,
            top: anchorRect.y,
            width: anchorRect.width,
            height: anchorRect.height,
          }}
        />
      </PopoverAnchor>
      <PopoverContent className="w-80 space-y-3" data-testid="stage-cell-popover">
        <div className="flex items-center justify-between gap-2">
          <span className="min-w-0 truncate text-xs font-semibold text-zinc-900">{columnName}</span>
          <div className="flex shrink-0 items-center gap-1.5">
            <span className="text-[11px] text-zinc-400">可多选用户或输入纯文本名字</span>
            {onShare && (
              <button
                type="button"
                data-testid="stage-popover-share-btn"
                aria-label={`分享 ${columnName} 工序`}
                title={`复制「${columnName}」工序进度与资源卡片链接`}
                onClick={onShare}
                className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-black/[0.05] hover:text-zinc-900 cursor-pointer"
              >
                <Share2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {conflict && (
          <div
            data-testid="stage-conflict-bar"
            className="space-y-1.5 rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-950"
          >
            <div>
              {conflict.actorDisplayName} 刚修改了此工序格（状态：
              {STAGE_STATUS_LABELS[conflict.remoteCell.status]}）
            </div>
            <div className="flex gap-1.5">
              <Button
                type="button"
                size="sm"
                className="h-6 px-2 text-xs"
                onClick={() => void handleSave(true)}
                disabled={saving}
              >
                保留我的
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="h-6 px-2 text-xs"
                onClick={() => {
                  setAssignees(conflict.remoteCell.assignees);
                  setStatus(conflict.remoteCell.status);
                  setNote(conflict.remoteCell.note);
                  setBaseRevision(conflict.remoteCell.revision);
                  setLocalConflict(null);
                  onClearConflict();
                }}
              >
                采用对方的
              </Button>
            </div>
          </div>
        )}

        {err && <div className="rounded bg-red-50 px-2 py-1 text-xs text-red-700">{err}</div>}

        <div>
          <div className="mb-1 text-xs text-zinc-500">状态</div>
          <div className="grid grid-cols-4 gap-1">
            {STAGE_STATUSES.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setStatus(s)}
                className={cn(
                  'rounded-[3px] border py-1 text-xs font-medium cursor-pointer',
                  status === s
                    ? 'border-zinc-900 bg-zinc-900 text-white'
                    : 'border-black/[0.1] bg-white text-zinc-700 hover:bg-black/[0.04]',
                )}
              >
                {STAGE_STATUS_LABELS[s]}
              </button>
            ))}
          </div>
        </div>

        <div>
          <div className="mb-1 text-xs text-zinc-500">已选负责人</div>
          <div className="flex flex-wrap gap-1">
            {assignees.length === 0 ? (
              <span className="text-xs text-zinc-400">无（将标记为空缺）</span>
            ) : (
              assignees.map((a, i) => {
                const label = a.type === 'user' ? (userMap.get(a.userId) ?? '未知用户') : a.name;
                return (
                  <span
                    key={a.type === 'user' ? `u:${a.userId}` : `t:${a.name}`}
                    className="inline-flex items-center gap-1 rounded-[2px] bg-zinc-100 px-1.5 py-0.5 text-xs text-zinc-800"
                  >
                    {label}
                    <button
                      type="button"
                      onClick={() => setAssignees((prev) => prev.filter((_, idx) => idx !== i))}
                      className="text-zinc-400 hover:text-zinc-800 cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                );
              })
            )}
          </div>
        </div>

        <StageAssigneeInput
          columnName={columnName}
          assignees={assignees}
          users={users}
          onToggleAssignee={toggleAssignee}
          onAddAssignee={addAssignee}
        />

        <div>
          <div className="mb-1 text-xs text-zinc-500">工序备注</div>
          <Input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="例如：初校完成、待终校"
            className="h-8 text-xs"
            maxLength={200}
          />
        </div>

        {/* 阶段 3 本工序资源快捷入口 */}
        <div className="flex items-center justify-between rounded-md border border-black/[0.08] bg-[#fafafa] px-2.5 py-1.5 text-xs">
          <span className="inline-flex items-center gap-1.5 text-zinc-700">
            <Paperclip className="h-3.5 w-3.5 text-zinc-500" />
            {stageArtifactCount > 0 ? `本工序已有 ${stageArtifactCount} 个资源` : '本工序暂无资源'}
          </span>
          <button
            type="button"
            data-testid="stage-popover-manage-artifacts"
            onClick={onOpenStageArtifacts}
            className="rounded-md border border-black/[0.1] bg-white px-2 py-0.5 text-[11px] font-medium text-zinc-800 hover:bg-black/[0.04] cursor-pointer"
          >
            {stageArtifactCount > 0 ? '查看 / 添加' : '+ 添加资源'}
          </button>
        </div>

        <div className="flex justify-end gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => {
              onClearConflict();
              onClose();
            }}
          >
            取消
          </Button>
          <Button type="button" size="sm" disabled={saving} onClick={() => void handleSave(false)}>
            {saving ? '保存中…' : '保存'}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// ---- Anchored Publish Popover ----

function AnchoredPublishPopover({
  anchorRect,
  targetId,
  titleLabel = '发布信息',
  initialStatus,
  initialDate,
  initialUrl,
  onSave,
  onClose,
}: {
  anchorRect: IRectangle;
  targetId: string;
  titleLabel?: string;
  initialStatus: PublishStatus;
  initialDate: string | null;
  initialUrl: string | null;
  onSave: (patch: {
    publishStatus: PublishStatus;
    publishedAt: string | null;
    publishUrl: string | null;
  }) => Promise<void>;
  onClose: () => void;
}) {
  const [status, setStatus] = useState<PublishStatus>(initialStatus);
  const [date, setDate] = useState(initialDate ?? '');
  const [url, setUrl] = useState(initialUrl ?? '');
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    setSaving(true);
    setErr(null);
    try {
      await onSave({
        publishStatus: status,
        publishedAt: date.trim() || null,
        publishUrl: url.trim() || null,
      });
      onClose();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Popover
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <PopoverAnchor asChild>
        <div
          className="pointer-events-none absolute"
          style={{
            left: anchorRect.x,
            top: anchorRect.y,
            width: anchorRect.width,
            height: anchorRect.height,
          }}
        />
      </PopoverAnchor>
      <PopoverContent className="w-72 space-y-3" data-testid="publish-cell-popover">
        <div className="truncate text-xs font-semibold text-zinc-900" title={titleLabel}>
          {titleLabel}
        </div>
        {err && <div className="rounded bg-red-50 px-2 py-1 text-xs text-red-700">{err}</div>}
        <div className="flex gap-1.5">
          {PUBLISH_STATUSES.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setStatus(s)}
              className={cn(
                'flex-1 rounded-[3px] border py-1.5 text-xs font-medium cursor-pointer',
                status === s
                  ? 'border-zinc-900 bg-zinc-900 text-white'
                  : 'border-black/[0.1] bg-white text-zinc-700 hover:bg-black/[0.04]',
              )}
            >
              {PUBLISH_STATUS_LABELS[s]}
            </button>
          ))}
        </div>
        <div>
          <label
            htmlFor={`canvas-pub-date-${targetId}`}
            className="mb-1 block text-xs text-zinc-500"
          >
            发布日期
          </label>
          <Input
            id={`canvas-pub-date-${targetId}`}
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="h-8 text-xs"
          />
        </div>
        <div>
          <label
            htmlFor={`canvas-pub-url-${targetId}`}
            className="mb-1 block text-xs text-zinc-500"
          >
            发布链接
          </label>
          <Input
            id={`canvas-pub-url-${targetId}`}
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://..."
            className="h-8 text-xs"
          />
        </div>
        <div className="flex justify-end gap-1.5">
          <Button type="button" size="sm" variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button type="button" size="sm" disabled={saving} onClick={() => void handleSave()}>
            {saving ? '保存中…' : '保存'}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// ---- Anchored Work Combobox Popover (when redundant Work column is explicitly shown) ----

function AnchoredWorkPopover({
  anchorRect,
  workId,
  works,
  onSelectWork,
  onClose,
}: {
  anchorRect: IRectangle;
  workId: string | null;
  works: Work[];
  onSelectWork: (next: { workId?: string | null; workName?: string | null }) => Promise<void>;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const trimmed = query.trim();
  const filtered = trimmed
    ? works.filter((w) => w.name.toLowerCase().includes(trimmed.toLowerCase()))
    : works;
  const exactExists = works.some((w) => w.name === trimmed);

  return (
    <Popover
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <PopoverAnchor asChild>
        <div
          className="pointer-events-none absolute"
          style={{
            left: anchorRect.x,
            top: anchorRect.y,
            width: anchorRect.width,
            height: anchorRect.height,
          }}
        />
      </PopoverAnchor>
      <PopoverContent className="w-60 p-2">
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && trimmed && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void onSelectWork({ workName: trimmed }).then(() => onClose());
            }
          }}
          placeholder="搜索或输入新作品名回车"
          className="h-7 text-xs"
          autoFocus
        />
        <div className="mt-1.5 max-h-44 space-y-0.5 overflow-y-auto">
          {filtered.map((w) => (
            <button
              key={w.id}
              type="button"
              onClick={() => void onSelectWork({ workId: w.id }).then(() => onClose())}
              className="flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-xs text-zinc-800 hover:bg-black/[0.04] cursor-pointer"
            >
              <span className="truncate">{w.name}</span>
              {w.id === workId && <Check className="h-3.5 w-3.5 text-emerald-600" />}
            </button>
          ))}
          {trimmed && !exactExists && (
            <button
              type="button"
              onClick={() => void onSelectWork({ workName: trimmed }).then(() => onClose())}
              className="flex w-full items-center gap-1 rounded-md bg-zinc-900 px-2 py-1.5 text-left text-xs font-medium text-white hover:bg-zinc-800 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              新建作品「{trimmed}」
            </button>
          )}
        </div>
        {workId && (
          <div className="mt-1.5 border-t border-black/[0.06] pt-1">
            <button
              type="button"
              onClick={() => void onSelectWork({ workId: null }).then(() => onClose())}
              className="w-full rounded-md px-2 py-1 text-left text-xs text-zinc-500 hover:bg-black/[0.04] cursor-pointer"
            >
              清除所属作品
            </button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

// ---- Main Canvas Grid Component ----

export interface WorksheetCanvasGridProps {
  worksheet: Worksheet;
  columns: ColumnConfig[];
  boardColumns: BoardColumn[];
  works: Work[];
  workMap: Map<string, Work>;
  artifactSummary: WorksheetArtifactSummary;
  displayBlocks: GridDisplayBlock[];
  visualActiveTasks: TaskDetail[];
  stageCols: ColumnConfig[];
  users: UserListItem[];
  userMap: Map<string, string>;
  peers: Map<string, PresencePeer>;
  selectedCell: { taskId: string; columnKey: string } | null;
  textConflicts: Map<string, ActiveCellConflict>;
  stageConflicts: Map<string, StageCellConflict>;
  highlightedTaskId: string | null;
  collapsedWorkIds: Set<string>;
  addingSegmentWorkId: string | null;
  dragEnabled: boolean;
  isFilteredOrSorted: boolean;
  createTaskPending: boolean;
  createWorkPending: boolean;
  totalPublishedCount?: number;
  publishedCount?: number;
  publishedExpanded?: boolean;
  onTogglePublished?: () => void;
  totalShelvedCount?: number;
  shelvedCount?: number;
  shelvedExpanded?: boolean;
  onToggleShelved?: () => void;
  onSelectCell: (taskId: string, columnKey: string) => void;
  onSetEditingFocus: (taskId: string | null, columnKey: string | null, editing: boolean) => void;
  onPatchTask: (
    taskId: string,
    changes: Record<string, unknown>,
    baseValues?: Record<string, unknown>,
    force?: boolean,
  ) => Promise<void>;
  onPatchWork: (
    workId: string,
    body: {
      name?: string;
      publishStatus?: PublishStatus;
      publishedAt?: string | null;
      publishUrl?: string | null;
    },
  ) => Promise<void>;
  onUpdateWorkNaStages: (
    workId: string,
    body: UpdateWorkNaStagesBody,
  ) => Promise<UpdateWorkNaStagesResponse | undefined>;
  onPatchStage: (
    taskId: string,
    columnId: string,
    payload: {
      assignees: Assignee[];
      status: StageStatus;
      note: string;
      baseRevision: number;
      force: boolean;
    },
  ) => Promise<void>;
  onCreateTask: (payload: {
    title?: string;
    afterTaskId?: string | null;
    workId?: string | null;
    customValues?: Record<string, string | null>;
  }) => void;
  onCreateWork: (name: string) => Promise<void>;
  onDeleteTask: (task: TaskDetail) => void;
  onReorderRows: (movingTaskId: string, targetRowIndex: number) => void;
  onResizeColumn: (colId: string, width: number, isSystem: boolean) => void;
  onToggleWorkCollapsed: (workId: string) => void;
  onRenameWork: (workId: string, newName: string) => Promise<void>;
  onOpenAddSegment: (workId: string) => void;
  onCloseAddSegment: () => void;
  onUngroupWork: (block: Extract<GridDisplayBlock, { kind: 'work' }>) => void;
  onOpenDetail: (taskId: string, opts?: { focusFiles?: boolean }) => void;
  onOpenCellHistory: (scope: CellChangeLogScope) => void;
  onShareTask?: (task: TaskDetail, stageCol?: ColumnConfig | null) => void;
  onShareWork?: (block: Extract<GridDisplayBlock, { kind: 'work' }>) => void;
  openStageResourcesRequest?: { taskId: string; stageColumnId: string; nonce: number } | null;
  onConsumeStageResourcesRequest?: () => void;
  onClearTextConflict: (key: string) => void;
  onClearStageConflict: (key: string) => void;
  onAcceptRemoteField: (taskId: string, field: string, remoteVal: string) => void;
}

export function WorksheetCanvasGrid(props: WorksheetCanvasGridProps) {
  const {
    worksheet,
    columns,
    boardColumns,
    works,
    workMap,
    artifactSummary,
    displayBlocks,
    visualActiveTasks,
    stageCols,
    users,
    userMap,
    peers,
    selectedCell,
    textConflicts,
    stageConflicts,
    highlightedTaskId,
    collapsedWorkIds,
    addingSegmentWorkId,
    dragEnabled,
    isFilteredOrSorted,
    createTaskPending,
    createWorkPending,
    totalPublishedCount = 0,
    publishedCount = 0,
    publishedExpanded = false,
    onTogglePublished,
    totalShelvedCount = 0,
    shelvedCount = 0,
    shelvedExpanded = false,
    onToggleShelved,
    onSelectCell,
    onSetEditingFocus,
    onPatchTask,
    onPatchWork,
    onUpdateWorkNaStages,
    onPatchStage,
    onCreateTask,
    onCreateWork,
    onDeleteTask,
    onReorderRows,
    onResizeColumn,
    onToggleWorkCollapsed,
    onRenameWork,
    onOpenAddSegment,
    onCloseAddSegment,
    onUngroupWork,
    onOpenDetail,
    onOpenCellHistory,
    onShareTask,
    onShareWork,
    openStageResourcesRequest = null,
    onConsumeStageResourcesRequest,
    onClearTextConflict,
    onClearStageConflict,
    onAcceptRemoteField,
  } = props;

  const gridRef = useRef<IGridRef | null>(null);
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const quickAddInputRef = useRef<HTMLInputElement | null>(null);
  const segInputRef = useRef<HTMLInputElement | null>(null);
  const insertInputRef = useRef<HTMLInputElement | null>(null);
  const resizeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [isNarrow, setIsNarrow] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 : false,
  );
  const [previewWidths, setPreviewWidths] = useState<Record<string, number>>({});
  const [layoutTick, setLayoutTick] = useState(0);
  const [createMode, setCreateMode] = useState<'task' | 'work'>('task');
  const [quickAddTitle, setQuickAddTitle] = useState('');
  const [segmentTitle, setSegmentTitle] = useState('');
  const [insertingAfterId, setInsertingAfterId] = useState<string | null>(null);
  const [insertTitle, setInsertTitle] = useState('');

  // 活动编辑态（锚定 Popover 仅用于工序格 / 发布信息 / 作品列等定制业务格；普通单元格全部由 Grid 原生 EditorContainer 托管）
  const [activePopover, setActivePopover] = useState<{
    kind: 'stage' | 'publish' | 'work';
    taskId: string;
    colIndex: number;
    rowIndex: number;
    columnKey: string;
  } | null>(null);
  const nativeEditingFocusRef = useRef<{ taskId: string; columnKey: string } | null>(null);
  const moveSelectionAfterEditRef = useRef<
    (colIndex: number, rowIndex: number, dir?: 'down' | 'right' | 'left') => void
  >(() => {});
  const [stageQuickPopover, setStageQuickPopover] = useState<{
    taskId: string;
    taskTitle: string;
    workName: string | null;
    stageColumnId: string;
    stageColumnName: string;
    colIndex: number;
    rowIndex: number;
  } | null>(null);
  const [quickCreateReq, setQuickCreateReq] = useState<QuickCreateRequest | null>(null);
  const [quickVersionTarget, setQuickVersionTarget] = useState<ArtifactDetail | null>(null);
  const [quickLocationTarget, setQuickLocationTarget] = useState<ArtifactDetail | null>(null);
  const [quickAttachFileTarget, setQuickAttachFileTarget] = useState<ArtifactDetail | null>(null);
  const [quickPreviewTarget, setQuickPreviewTarget] = useState<FilePreviewTarget | null>(null);
  const lastAttachmentClickTsRef = useRef(0);
  const [headerMenuTarget, setHeaderMenuTarget] = useState<{
    colDef: CanvasColumnDef;
    bounds: IRectangle;
  } | null>(null);
  const [addColOpen, setAddColOpen] = useState(false);
  const [addColAnchor, setAddColAnchor] = useState<IRectangle | null>(null);
  const [rowContextMenu, setRowContextMenu] = useState<{
    task: TaskDetail;
    col: CanvasColumnDef | null;
    x: number;
    y: number;
  } | null>(null);

  useEffect(() => {
    const onResize = () => {
      setIsNarrow(window.innerWidth < 640);
      setLayoutTick((t) => t + 1);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    return () => {
      if (resizeTimerRef.current) clearTimeout(resizeTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (addingSegmentWorkId) {
      setSegmentTitle('');
      requestAnimationFrame(() => segInputRef.current?.focus());
    }
  }, [addingSegmentWorkId]);

  useEffect(() => {
    if (insertingAfterId) {
      setInsertTitle('');
      requestAnimationFrame(() => insertInputRef.current?.focus());
    }
  }, [insertingAfterId]);

  // 点击外部或 Esc 关闭右键菜单
  useEffect(() => {
    if (!rowContextMenu) return;
    const close = () => setRowContextMenu(null);
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setRowContextMenu(null);
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [rowContextMenu]);

  const isFreeTable = worksheet.kind === 'free';
  const hasWorkColumn = useMemo(
    () => !isFreeTable && displayBlocks.some((b) => b.kind === 'work'),
    [isFreeTable, displayBlocks],
  );

  // 列定义列表
  const columnDefs = useMemo<CanvasColumnDef[]>(() => {
    const sys = worksheet.systemColumns ?? {};
    const defs: CanvasColumnDef[] = [];

    if (hasWorkColumn) {
      defs.push({
        id: 'work',
        name: '作品',
        width: previewWidths.work ?? sys.work?.width ?? 220,
        isSystem: true,
        systemKey: 'work',
        kind: 'work',
        isTextCell: false,
      });
    }

    if (!isFreeTable) {
      defs.push({
        id: 'title',
        name: hasWorkColumn ? '分段' : '标题 / 分段',
        width: previewWidths.title ?? sys.title?.width ?? 320,
        isSystem: true,
        systemKey: 'title',
        kind: 'title',
        isTextCell: true,
      });
    }

    for (const col of columns) {
      if (col.hidden) continue;
      defs.push({
        id: col.id,
        name: col.name,
        width: previewWidths[col.id] ?? col.width,
        isSystem: false,
        columnConfig: col,
        kind: col.type === 'stage' ? 'stage' : 'custom',
        isTextCell: col.type !== 'stage',
      });
    }

    if (!isFreeTable && !isSystemColumnHidden(sys, 'priority')) {
      defs.push({
        id: 'priority',
        name: '优先级',
        width: previewWidths.priority ?? sys.priority?.width ?? 92,
        isSystem: true,
        systemKey: 'priority',
        kind: 'priority',
        isTextCell: false,
      });
    }

    if (!isFreeTable && !isSystemColumnHidden(sys, 'publish')) {
      defs.push({
        id: 'publish',
        name: '发布信息',
        width: previewWidths.publish ?? sys.publish?.width ?? 148,
        isSystem: true,
        systemKey: 'publish',
        kind: 'publish',
        isTextCell: false,
      });
    }

    if (!isFreeTable && !isSystemColumnHidden(sys, 'files')) {
      defs.push({
        id: 'files',
        name: '文件',
        width: previewWidths.files ?? sys.files?.width ?? 92,
        isSystem: true,
        systemKey: 'files',
        kind: 'files',
        isTextCell: false,
      });
    }

    if (!isFreeTable && !isSystemColumnHidden(sys, 'divisionNote')) {
      defs.push({
        id: 'divisionNote',
        name: '分工说明',
        width: previewWidths.divisionNote ?? sys.divisionNote?.width ?? 170,
        isSystem: true,
        systemKey: 'divisionNote',
        kind: 'divisionNote',
        isTextCell: true,
      });
    }

    return defs;
  }, [isFreeTable, hasWorkColumn, worksheet.systemColumns, columns, previewWidths]);

  const gridColumns = useMemo<IGridColumn[]>(
    () =>
      columnDefs.map((c) => ({
        id: c.id,
        name: c.name,
        width: c.width,
        hasMenu: isFreeTable ? true : c.id !== 'title' && c.id !== 'work',
        readonly: true,
      })),
    [columnDefs, isFreeTable],
  );

  const showPublishedRow = !isFreeTable && totalPublishedCount > 0;
  const showShelvedRow = !isFreeTable && totalShelvedCount > 0;

  const normalTaskCount = useMemo(() => {
    let count = 0;
    for (const b of displayBlocks) {
      if ((b.section ?? 'normal') === 'normal') {
        count += b.tasks.length;
      }
    }
    return count;
  }, [displayBlocks]);

  // 原生 LinearRowType.Group 行序列：
  // 按「已发布 -> 已搁置 -> 未发布（正常）」分块组织，每块内展开且有任务的作品直接以左侧「作品」列纵向合并呈现，
  // 块与块之间由对应的折叠/分组横幅分隔，使各分区的行号独立从 1 开始计算。
  const groupPoints = useMemo<IGroupPoint[]>(() => {
    const pts: IGroupPoint[] = [];
    const publishedBlocks = displayBlocks.filter((b) => b.section === 'published');
    const shelvedBlocks = displayBlocks.filter((b) => b.section === 'shelved');
    const normalBlocks = displayBlocks.filter((b) => (b.section ?? 'normal') === 'normal');

    let pendingRowCount = 0;
    const flushRows = () => {
      if (pendingRowCount > 0) {
        pts.push({ type: LinearRowType.Row, count: pendingRowCount });
        pendingRowCount = 0;
      }
    };
    const emitBlocks = (blocks: GridDisplayBlock[]) => {
      for (const block of blocks) {
        if (block.kind === 'standalone') {
          pendingRowCount += block.tasks.length;
        } else {
          const isCollapsed = collapsedWorkIds.has(block.work.id);
          if (!isCollapsed && block.tasks.length > 0) {
            pendingRowCount += block.tasks.length;
          } else {
            flushRows();
            pts.push({
              type: LinearRowType.Group,
              id: block.work.id,
              depth: 0,
              value: block.work,
              isCollapsed,
            });
          }
        }
      }
      flushRows();
    };

    if (showPublishedRow) {
      pts.push({
        type: LinearRowType.Group,
        id: '__published_toggle_row__',
        depth: 0,
        value: null,
        isCollapsed: false,
      });
      if (publishedExpanded && publishedBlocks.length > 0) {
        emitBlocks(publishedBlocks);
      }
    }

    if (showShelvedRow) {
      pts.push({
        type: LinearRowType.Group,
        id: '__shelved_toggle_row__',
        depth: 0,
        value: null,
        isCollapsed: false,
      });
      if (shelvedExpanded && shelvedBlocks.length > 0) {
        emitBlocks(shelvedBlocks);
      }
    }

    const hasExpandedArchive =
      (showPublishedRow && publishedExpanded && publishedBlocks.length > 0) ||
      (showShelvedRow && shelvedExpanded && shelvedBlocks.length > 0);
    if (hasExpandedArchive && normalBlocks.length > 0) {
      pts.push({
        type: LinearRowType.Group,
        id: '__normal_section_row__',
        depth: 0,
        value: null,
        isCollapsed: false,
      });
    }

    emitBlocks(normalBlocks);
    pts.push({
      type: LinearRowType.Group,
      id: '__quick_add_row__',
      depth: 0,
      value: null,
      isCollapsed: false,
    });
    return pts;
  }, [
    displayBlocks,
    collapsedWorkIds,
    showPublishedRow,
    showShelvedRow,
    publishedExpanded,
    shelvedExpanded,
  ]);

  const groupCollection = useMemo(
    () =>
      groupPoints
        ? {
            groupColumns: [{ id: 'work', name: '' }],
            getGroupCell: () => ({ type: CellType.Text, data: '', displayData: '' }) as ICell,
          }
        : null,
    [groupPoints],
  );

  // WebSocket Presence -> teable-grid collaborators（直接绘制彩色在线焦点框）
  const collaborators = useMemo<ICollaborator>(() => {
    const list: ICollaborator = [];
    for (const peer of peers.values()) {
      if (!peer.focus) continue;
      const color = peerColorForUser(peer.userId);
      list.push({
        activeCellId: [peer.focus.taskId, peer.focus.columnKey],
        user: { id: peer.userId, name: peer.displayName },
        borderColor: color.hex,
        timeStamp: Date.now(),
      });
    }
    return list;
  }, [peers]);

  // 计算展开作品与独立任务在 visualActiveTasks 中的行索引（用于左侧「作品」列统一渲染）
  const { mergedWorkRanges, standaloneRowItems } = useMemo(() => {
    const works: Array<{
      block: Extract<GridDisplayBlock, { kind: 'work' }>;
      startRowIndex: number;
      endRowIndex: number;
      workOrderIndex: number;
    }> = [];
    const standalones: Array<{ task: TaskDetail; rowIndex: number }> = [];
    let cursor = 0;
    let workOrderIndex = 0;
    for (const block of displayBlocks) {
      if (block.kind === 'standalone') {
        for (const t of block.tasks) {
          standalones.push({ task: t, rowIndex: cursor });
          cursor += 1;
        }
      } else if (!collapsedWorkIds.has(block.work.id) && block.tasks.length > 0) {
        works.push({
          block,
          startRowIndex: cursor,
          endRowIndex: cursor + block.tasks.length - 1,
          workOrderIndex,
        });
        workOrderIndex += 1;
        cursor += block.tasks.length;
      }
    }
    return { mergedWorkRanges: works, standaloneRowItems: standalones };
  }, [displayBlocks, collapsedWorkIds]);
  const highlightedRowIndex = useMemo(() => {
    if (!highlightedTaskId) return null;
    const idx = visualActiveTasks.findIndex((t) => t.id === highlightedTaskId);
    return idx >= 0 ? idx : null;
  }, [highlightedTaskId, visualActiveTasks]);

  const priorityChoiceSorted = useMemo(() => PRIORITIES.map((p) => PRIORITY_CANVAS_CHOICES[p]), []);

  const getCellContent = useCallback(
    ([colIndex, rowIndex]: ICellItem): ICell => {
      const col = columnDefs[colIndex];
      const task = visualActiveTasks[rowIndex];
      if (!col || !task) {
        return { type: CellType.Text, data: '', displayData: '', readonly: true };
      }

      // 与 layoutRenderer.ts 中 groupBy(collaborators, 'activeCellId') 精确匹配
      const cellId = `${task.id},${col.id}`;
      const conflictKey = `${task.id}:${col.id}`;

      if (col.kind === 'title') {
        const isStandaloneMerged = hasWorkColumn && !task.workId;
        const col0Width = isStandaloneMerged ? (columnDefs[0]?.width ?? 0) : 0;
        const mergedWidth = isStandaloneMerged ? col0Width + col.width : undefined;
        return {
          id: cellId,
          type: CellType.Text,
          // 单行独立作品由横向合并「作品 + 分段」浮层统一展示完整标题，Canvas 底层留白，但仍通过原生 EditorContainer 编辑
          data: task.title,
          displayData: isStandaloneMerged ? '' : task.title,
          isWrap: task.title.includes('\n'),
          readonly: false,
          customEditor: (editorProps, editorRef) => (
            <NativeGridTextEditor
              ref={editorRef}
              editorProps={editorProps}
              taskId={task.id}
              columnKey="title"
              initialValue={task.title}
              multiline={task.title.includes('\n') || editorProps.rect.height > 44}
              required
              standaloneMergeWidth={mergedWidth}
              standaloneMergeLeftOffset={col0Width}
              remoteConflict={textConflicts.get(conflictKey) ?? null}
              onClearConflict={() => onClearTextConflict(conflictKey)}
              onAcceptRemote={(val) => onAcceptRemoteField(task.id, 'title', val)}
              onCommit={(nextVal, baseVal, force) =>
                onPatchTask(task.id, { title: nextVal }, { title: baseVal }, force)
              }
              onMoveAfter={(dir) => moveSelectionAfterEditRef.current(colIndex, rowIndex, dir)}
            />
          ),
        };
      }

      if (col.kind === 'divisionNote') {
        return {
          id: cellId,
          type: CellType.Text,
          data: task.divisionNote,
          displayData: task.divisionNote,
          isWrap: true,
          readonly: false,
          customEditor: (editorProps, editorRef) => (
            <NativeGridTextEditor
              ref={editorRef}
              editorProps={editorProps}
              taskId={task.id}
              columnKey="divisionNote"
              initialValue={task.divisionNote}
              multiline={task.divisionNote.includes('\n') || editorProps.rect.height > 44}
              remoteConflict={textConflicts.get(conflictKey) ?? null}
              onClearConflict={() => onClearTextConflict(conflictKey)}
              onAcceptRemote={(val) => onAcceptRemoteField(task.id, 'divisionNote', val)}
              onCommit={(nextVal, baseVal, force) =>
                onPatchTask(task.id, { divisionNote: nextVal }, { divisionNote: baseVal }, force)
              }
              onMoveAfter={(dir) => moveSelectionAfterEditRef.current(colIndex, rowIndex, dir)}
            />
          ),
        };
      }

      if (col.kind === 'files') {
        const count = artifactSummary.taskCounts[task.id] ?? 0;
        const text = count > 0 ? `${count} 个资源` : '+';
        return {
          id: cellId,
          type: CellType.Text,
          data: text,
          displayData: text,
          readonly: true,
          customTheme: { cellTextColor: count > 0 ? '#18181B' : '#A1A1AA' },
        };
      }

      if (col.kind === 'work') {
        // 左侧「作品」列由合并浮层与独立任务左格浮层统一渲染，Canvas 底层保持留白
        return {
          id: cellId,
          type: CellType.Text,
          data: '',
          displayData: '',
          readonly: true,
        };
      }

      if (col.kind === 'priority') {
        const choice = PRIORITY_CANVAS_CHOICES[task.priority];
        return {
          id: cellId,
          type: CellType.Select,
          data: [choice.name],
          displayData: [choice.name],
          isMultiple: false,
          plain: true,
          choiceMap: {
            [choice.id]: choice,
            [choice.name]: choice,
          },
          choiceSorted: priorityChoiceSorted,
          readonly: false,
        };
      }

      if (col.kind === 'publish') {
        if (task.workId) {
          const w = workMap.get(task.workId);
          const effStatus = w?.publishStatus ?? 'unpublished';
          const label = effStatus === 'unpublished' ? '—' : PUBLISH_STATUS_LABELS[effStatus];
          return {
            id: cellId,
            type: CellType.Select,
            data: [label],
            displayData: [label],
            plain: true,
            choiceMap: {
              [label]:
                effStatus === 'published'
                  ? { id: label, name: label, color: '#047857', dotColor: '#10B981' }
                  : effStatus === 'shelved'
                    ? { id: label, name: label, color: '#71717A', dotColor: '#A1A1AA' }
                    : { id: label, name: label, color: '#D4D4D8' },
            },
            readonly: true,
          };
        }
        const label =
          task.publishStatus === 'published' && task.publishedAt
            ? `${PUBLISH_STATUS_LABELS.published} · ${task.publishedAt}`
            : PUBLISH_STATUS_LABELS[task.publishStatus];
        return {
          id: cellId,
          type: CellType.Select,
          data: [label],
          displayData: [label],
          plain: true,
          choiceMap: {
            [label]:
              task.publishStatus === 'published'
                ? { id: label, name: label, color: '#047857', dotColor: '#10B981' }
                : task.publishStatus === 'shelved'
                  ? { id: label, name: label, color: '#52525B', dotColor: '#A1A1AA' }
                  : { id: label, name: label, color: '#71717A' },
          },
          readonly: true,
        };
      }

      if (col.kind === 'stage' && col.columnConfig) {
        const stageColCfg = col.columnConfig;
        const stageCell = getEffectiveStageCell(task, stageColCfg.id);
        const names = stageCell.assignees.map((a) =>
          a.type === 'user' ? (userMap.get(a.userId) ?? '未知用户') : a.name,
        );
        const assigneesText =
          names.length <= 2 ? names.join('、') : `${names[0]}、${names[1]} +${names.length - 2}`;
        const badge = artifactSummary.stageBadges[`${task.id}:${stageColCfg.id}`] ?? null;
        const stageAttachment: StageAttachmentSummary | null = badge
          ? {
              kind: badge.kind,
              label: badge.label,
              onClick: () => {
                lastAttachmentClickTsRef.current = performance.now();
                setActivePopover(null);
                setStageQuickPopover({
                  taskId: task.id,
                  taskTitle: task.title,
                  workName: task.workId ? (workMap.get(task.workId)?.name ?? null) : null,
                  stageColumnId: stageColCfg.id,
                  stageColumnName: stageColCfg.name,
                  colIndex,
                  rowIndex,
                });
              },
            }
          : null;
        return {
          id: cellId,
          type: CellType.Stage,
          data: {
            status: stageCell.status,
            assigneesText,
            note: stageCell.note,
            attachment: stageAttachment,
          },
          readonly: true,
          onAttachmentClick: (att) => {
            att.onClick?.();
          },
        };
      }

      // 自定义列（text / date / link）
      const val = task.customValues[col.id] ?? '';
      const inputType: 'text' | 'date' | 'link' =
        col.columnConfig?.type === 'date'
          ? 'date'
          : col.columnConfig?.type === 'link'
            ? 'link'
            : 'text';
      const customTextEditor = (
        editorProps: IEditorProps<IInnerCell>,
        editorRef: React.Ref<IEditorRef<IInnerCell>>,
      ) => (
        <NativeGridTextEditor
          ref={editorRef}
          editorProps={editorProps}
          taskId={task.id}
          columnKey={col.id}
          initialValue={val}
          inputType={inputType}
          multiline={
            inputType === 'text' &&
            (isFreeTable || val.includes('\n') || editorProps.rect.height > 44)
          }
          remoteConflict={textConflicts.get(conflictKey) ?? null}
          onClearConflict={() => onClearTextConflict(conflictKey)}
          onAcceptRemote={(nextVal) => onAcceptRemoteField(task.id, col.id, nextVal)}
          onCommit={(nextVal, baseVal, force) =>
            onPatchTask(
              task.id,
              { customValues: { [col.id]: nextVal || null } },
              { customValues: { [col.id]: baseVal || null } },
              force,
            )
          }
          onMoveAfter={(dir) => moveSelectionAfterEditRef.current(colIndex, rowIndex, dir)}
        />
      );

      if (col.columnConfig?.type === 'link' && val && /^https?:\/\//i.test(val)) {
        return {
          id: cellId,
          type: CellType.Link,
          data: [val],
          displayData: val,
          readonly: false,
          onClick: (url) => {
            if (/^https?:\/\//i.test(url)) {
              window.open(url, '_blank', 'noopener,noreferrer');
            }
          },
          customEditor: customTextEditor,
        };
      }

      return {
        id: cellId,
        type: CellType.Text,
        data: val,
        displayData: val,
        isWrap: inputType === 'text' && (isFreeTable || val.includes('\n')),
        readonly: false,
        customEditor: customTextEditor,
      };
    },
    [
      columnDefs,
      visualActiveTasks,
      workMap,
      userMap,
      artifactSummary,
      hasWorkColumn,
      priorityChoiceSorted,
      isFreeTable,
      textConflicts,
      onClearTextConflict,
      onAcceptRemoteField,
      onPatchTask,
    ],
  );

  // 原生 EditorContainer 编辑态变化 -> 同步在线协作者“正在编辑”焦点
  const handleEditingChanged = useCallback(
    (editing: boolean, activeCell: ICellItem | null) => {
      const prev = nativeEditingFocusRef.current;
      if (editing && activeCell) {
        const [colIndex, rowIndex] = activeCell;
        const col = columnDefs[colIndex];
        const task = visualActiveTasks[rowIndex];
        if (col && task && (col.isTextCell || col.kind === 'priority')) {
          if (prev && (prev.taskId !== task.id || prev.columnKey !== col.id)) {
            onSetEditingFocus(prev.taskId, prev.columnKey, false);
          }
          nativeEditingFocusRef.current = { taskId: task.id, columnKey: col.id };
          setActivePopover(null);
          onSetEditingFocus(task.id, col.id, true);
          return;
        }
      }
      if (prev) {
        nativeEditingFocusRef.current = null;
        onSetEditingFocus(prev.taskId, prev.columnKey, false);
      }
    },
    [columnDefs, visualActiveTasks, onSetEditingFocus],
  );

  // 原生单元格提交（目前由 SelectEditor 处理优先级列；文本/日期/链接列由 NativeGridTextEditor 直接走乐观并发提交）
  const handleCellEdited = useCallback(
    ([colIndex, rowIndex]: ICellItem, newCell: IInnerCell) => {
      const col = columnDefs[colIndex];
      const task = visualActiveTasks[rowIndex];
      if (!col || !task) return;
      if (col.kind === 'priority') {
        const raw = newCell.data as unknown;
        const candidateId =
          typeof raw === 'string'
            ? PRIORITIES.find((p) => p === raw || PRIORITY_LABELS[p] === raw)
            : raw && typeof raw === 'object' && 'id' in raw
              ? PRIORITIES.find((p) => p === (raw as { id?: string }).id)
              : undefined;
        const nextPriority: Priority = candidateId ?? 'normal';
        if (nextPriority !== task.priority) {
          void onPatchTask(task.id, { priority: nextPriority }, { priority: task.priority }, true);
        }
      }
    },
    [columnDefs, visualActiveTasks, onPatchTask],
  );

  // 打开指定单元格编辑器（普通单元格直接切入 Grid 原生编辑态，定制业务格打开锚定 Popover）
  const openEditorForCell = useCallback(
    (colIndex: number, rowIndex: number) => {
      const col = columnDefs[colIndex];
      const task = visualActiveTasks[rowIndex];
      if (!col || !task) return;

      gridRef.current?.scrollToItem([colIndex, rowIndex]);
      gridRef.current?.setSelection(
        new CombinedSelection(SelectionRegionType.Cells, [
          [colIndex, rowIndex],
          [colIndex, rowIndex],
        ]),
      );
      gridRef.current?.setActiveCell([colIndex, rowIndex]);
      onSelectCell(task.id, col.id);

      if (col.kind === 'files') {
        onOpenDetail(task.id, { focusFiles: true });
        return;
      }

      if (col.isTextCell || col.kind === 'priority') {
        setActivePopover(null);
        setStageQuickPopover(null);
        gridRef.current?.setEditing(true);
        return;
      }

      if (col.kind === 'stage' && performance.now() - lastAttachmentClickTsRef.current < 150) {
        return;
      }

      if (col.kind === 'stage' || col.kind === 'publish' || col.kind === 'work') {
        setStageQuickPopover(null);
        setActivePopover({
          kind: col.kind,
          taskId: task.id,
          colIndex,
          rowIndex,
          columnKey: col.id,
        });
        onSetEditingFocus(task.id, col.id, true);
      }
    },
    [columnDefs, visualActiveTasks, onSelectCell, onOpenDetail, onSetEditingFocus],
  );

  const handleItemClick = useCallback(
    (regionType: RegionType, _bounds: IRectangle, [colIndex, rowIndex]: ICellItem) => {
      if (regionType !== RegionType.Cell && regionType !== RegionType.ActiveCell) return;
      const col = columnDefs[colIndex];
      const task = visualActiveTasks[rowIndex];
      if (!col || !task) return;

      onSelectCell(task.id, col.id);

      if (col.kind === 'files') {
        onOpenDetail(task.id, { focusFiles: true });
        return;
      }

      if (col.kind === 'stage' && performance.now() - lastAttachmentClickTsRef.current < 150) {
        return;
      }

      if (col.kind === 'stage' || col.kind === 'publish' || col.kind === 'work') {
        setStageQuickPopover(null);
        setActivePopover({
          kind: col.kind,
          taskId: task.id,
          colIndex,
          rowIndex,
          columnKey: col.id,
        });
        onSetEditingFocus(task.id, col.id, true);
      }
    },
    [columnDefs, visualActiveTasks, onSelectCell, onOpenDetail, onSetEditingFocus],
  );

  const handleCellDblClick = useCallback(
    ([colIndex, rowIndex]: ICellItem) => {
      openEditorForCell(colIndex, rowIndex);
    },
    [openEditorForCell],
  );

  const handleSelectionChanged = useCallback(
    (selection: CombinedSelection) => {
      if (selection.type === SelectionRegionType.Cells && selection.ranges[0]) {
        const [colIdx, rowIdx] = selection.ranges[0];
        const col = columnDefs[colIdx];
        const task = visualActiveTasks[rowIdx];
        if (col && task) {
          onSelectCell(task.id, col.id);
        }
      }
    },
    [columnDefs, visualActiveTasks, onSelectCell],
  );

  const handleColumnHeaderOpen = useCallback(
    (colIndex: number, bounds: IRectangle) => {
      const colDef = columnDefs[colIndex];
      if (!colDef || (!isFreeTable && colDef.id === 'title')) return;
      setHeaderMenuTarget({ colDef, bounds });
    },
    [columnDefs, isFreeTable],
  );

  const handleColumnAppend = useCallback(() => {
    const lastIdx = columnDefs.length - 1;
    const lastBounds = lastIdx >= 0 ? gridRef.current?.getColumnHeaderBounds(lastIdx) : null;
    setAddColAnchor(
      lastBounds
        ? {
            x: lastBounds.x + lastBounds.width,
            y: 0,
            width: 44,
            height: 34,
          }
        : { x: 240, y: 0, width: 44, height: 34 },
    );
    setAddColOpen(true);
  }, [columnDefs.length]);

  const handleColumnResize = useCallback(
    (_col: IGridColumn, newSize: number, colIndex: number) => {
      const colDef = columnDefs[colIndex];
      if (!colDef) return;
      const clamped = Math.max(80, Math.min(600, Math.round(newSize)));
      setPreviewWidths((prev) => ({ ...prev, [colDef.id]: clamped }));
      setLayoutTick((t) => t + 1);
      if (resizeTimerRef.current) clearTimeout(resizeTimerRef.current);
      resizeTimerRef.current = setTimeout(() => {
        onResizeColumn(colDef.id, clamped, colDef.isSystem);
      }, 280);
    },
    [columnDefs, onResizeColumn],
  );

  const handleContextMenu = useCallback(
    (selection: CombinedSelection, position: { x: number; y: number }) => {
      let colIdx: number | undefined;
      let rowIdx: number | undefined;
      const hit = gridRef.current?.getCellIndicesAtPosition(position.x, position.y);
      if (hit) {
        colIdx = hit[0];
        rowIdx = hit[1];
      } else if (selection.type === SelectionRegionType.Cells && selection.ranges[0]) {
        colIdx = selection.ranges[0][0];
        rowIdx = selection.ranges[0][1];
      } else if (selection.type === SelectionRegionType.Rows && selection.ranges[0]) {
        rowIdx = selection.ranges[0][0];
      }
      if (rowIdx == null) return;
      const task = visualActiveTasks[rowIdx];
      const col = colIdx != null ? (columnDefs[colIdx] ?? null) : null;
      if (task) {
        const rect = gridRef.current?.getContainer()?.getBoundingClientRect();
        const absX = (rect?.left ?? 0) + position.x;
        const absY = (rect?.top ?? 0) + position.y;
        setRowContextMenu({
          task,
          col,
          x: Math.min(absX, window.innerWidth - 180),
          y: Math.min(absY, window.innerHeight - 170),
        });
      }
    },
    [visualActiveTasks, columnDefs],
  );

  // 仅对只读定制业务格（工序 / 发布 / 作品 / 资源）响应 Enter / F2 打开业务 Popover；
  // 所有普通单元格（文本 / 多行 / 日期 / 链接 / 优先级）的 Enter / F2 / 直接键入 / Tab / Esc 全部交由 Grid 原生 EditorContainer 与 useKeyboardSelection 统一处理
  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented) return;
      if (
        gridRef.current?.isEditing() ||
        activePopover ||
        headerMenuTarget ||
        addColOpen ||
        rowContextMenu
      ) {
        return;
      }
      if (!selectedCell) return;
      if (e.key !== 'Enter' && e.key !== 'F2') return;

      const target = e.target as HTMLElement | null;
      if (target) {
        const insideGrid = Boolean(target.closest('[data-t-grid-container]'));
        if (
          target.closest('[role="dialog"]') ||
          target.closest('[data-radix-popper-content-wrapper]') ||
          target.closest('[role="menu"]')
        ) {
          return;
        }
        if (
          !insideGrid &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable)
        ) {
          return;
        }
      }

      const colIndex = columnDefs.findIndex((c) => c.id === selectedCell.columnKey);
      const rowIndex = visualActiveTasks.findIndex((t) => t.id === selectedCell.taskId);
      if (colIndex === -1 || rowIndex === -1) return;

      const col = columnDefs[colIndex];
      if (
        col &&
        (col.kind === 'stage' ||
          col.kind === 'publish' ||
          col.kind === 'work' ||
          col.kind === 'files')
      ) {
        e.preventDefault();
        openEditorForCell(colIndex, rowIndex);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    selectedCell,
    activePopover,
    headerMenuTarget,
    addColOpen,
    rowContextMenu,
    columnDefs,
    visualActiveTasks,
    openEditorForCell,
  ]);

  // 原生剪贴板复制（支持多格选区导出为标准 TSV，与 Excel / 飞书多维表格互通）
  const handleCopy = useCallback(
    (selection: CombinedSelection, e: React.ClipboardEvent) => {
      if (selection.type !== SelectionRegionType.Cells) return;
      const [start, end] = selection.serialize();
      if (!start || !end) return;
      const minCol = Math.min(start[0], end[0]);
      const maxCol = Math.max(start[0], end[0]);
      const minRow = Math.min(start[1], end[1]);
      const maxRow = Math.max(start[1], end[1]);

      const escapeTsv = (val: string) =>
        /[\t\r\n"]/.test(val) ? `"${val.replace(/"/g, '""')}"` : val;

      const lines: string[] = [];
      for (let r = minRow; r <= maxRow; r++) {
        const task = visualActiveTasks[r];
        if (!task) continue;
        const rowCells: string[] = [];
        for (let c = minCol; c <= maxCol; c++) {
          const col = columnDefs[c];
          if (!col) {
            rowCells.push('');
            continue;
          }
          let text = '';
          if (col.kind === 'title') text = task.title;
          else if (col.kind === 'divisionNote') text = task.divisionNote;
          else if (col.kind === 'priority') text = PRIORITY_LABELS[task.priority];
          else if (col.kind === 'work') {
            text = task.workId ? (workMap.get(task.workId)?.name ?? '') : '';
          } else if (col.kind === 'publish') {
            const eff = getEffectivePublishInfo(
              task,
              task.workId ? (workMap.get(task.workId) ?? null) : null,
            );
            text = PUBLISH_STATUS_LABELS[eff.publishStatus];
          } else if (col.kind === 'stage' && col.columnConfig) {
            const sc = getEffectiveStageCell(task, col.columnConfig.id);
            const names = sc.assignees.map((a) =>
              a.type === 'user' ? (userMap.get(a.userId) ?? '未知用户') : a.name,
            );
            text = names.length > 0 ? names.join('、') : STAGE_STATUS_LABELS[sc.status];
          } else if (col.kind === 'custom') {
            text = task.customValues[col.id] ?? '';
          }
          rowCells.push(escapeTsv(text));
        }
        lines.push(rowCells.join('\t'));
      }

      e.preventDefault();
      e.clipboardData.setData('text/plain', lines.join('\n'));
    },
    [visualActiveTasks, columnDefs, workMap, userMap],
  );

  // 原生剪贴板粘贴（支持多格 TSV 批量写入普通单元格）
  const handlePaste = useCallback(
    (selection: CombinedSelection, e: React.ClipboardEvent) => {
      if (selection.type !== SelectionRegionType.Cells) return;
      const [start, end] = selection.serialize();
      if (!start || !end) return;
      const raw = e.clipboardData.getData('text/plain');
      if (!raw) return;
      e.preventDefault();

      // RFC-4180 风格 TSV 解析（支持单元格内带引号换行）
      const rows: string[][] = [];
      let curRow: string[] = [];
      let curCell = '';
      let inQuotes = false;
      for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (inQuotes) {
          if (ch === '"' && raw[i + 1] === '"') {
            curCell += '"';
            i++;
          } else if (ch === '"') {
            inQuotes = false;
          } else {
            curCell += ch;
          }
        } else if (ch === '"' && curCell.length === 0) {
          inQuotes = true;
        } else if (ch === '\t') {
          curRow.push(curCell);
          curCell = '';
        } else if (ch === '\r' && raw[i + 1] === '\n') {
          curRow.push(curCell);
          rows.push(curRow);
          curRow = [];
          curCell = '';
          i++;
        } else if (ch === '\n' || ch === '\r') {
          curRow.push(curCell);
          rows.push(curRow);
          curRow = [];
          curCell = '';
        } else {
          curCell += ch;
        }
      }
      curRow.push(curCell);
      if (curRow.length > 1 || curRow[0] !== '') {
        rows.push(curRow);
      }
      if (rows.length === 0) return;

      const startCol = Math.min(start[0], end[0]);
      const startRow = Math.min(start[1], end[1]);
      const patches = new Map<string, Record<string, unknown>>();

      for (let dr = 0; dr < rows.length; dr++) {
        const task = visualActiveTasks[startRow + dr];
        if (!task) break;
        const pastedCols = rows[dr] ?? [];
        for (let dc = 0; dc < pastedCols.length; dc++) {
          const col = columnDefs[startCol + dc];
          if (!col) break;
          const val = (pastedCols[dc] ?? '').trim();
          const patch = patches.get(task.id) ?? {};

          if (col.kind === 'title') {
            if (val && val !== task.title) {
              patch.title = val;
              patches.set(task.id, patch);
            }
          } else if (col.kind === 'divisionNote') {
            if (val !== task.divisionNote) {
              patch.divisionNote = val;
              patches.set(task.id, patch);
            }
          } else if (col.kind === 'priority') {
            const matched = PRIORITIES.find((p) => p === val || PRIORITY_LABELS[p] === val);
            if (matched && matched !== task.priority) {
              patch.priority = matched;
              patches.set(task.id, patch);
            }
          } else if (col.kind === 'custom') {
            const nextCustom = val || null;
            if ((task.customValues[col.id] ?? null) !== nextCustom) {
              const prevCv =
                (patch.customValues as Record<string, string | null> | undefined) ?? {};
              patch.customValues = { ...prevCv, [col.id]: nextCustom };
              patches.set(task.id, patch);
            }
          }
        }
      }

      for (const [taskId, patch] of patches.entries()) {
        void onPatchTask(taskId, patch, undefined, true);
      }
    },
    [visualActiveTasks, columnDefs, onPatchTask],
  );

  // 原生 Delete / Backspace 批量清空选中的普通单元格（跳过必填标题与定制业务格）
  const handleDelete = useCallback(
    (selection: CombinedSelection) => {
      if (selection.type !== SelectionRegionType.Cells) return;
      const [start, end] = selection.serialize();
      if (!start || !end) return;
      const minCol = Math.min(start[0], end[0]);
      const maxCol = Math.max(start[0], end[0]);
      const minRow = Math.min(start[1], end[1]);
      const maxRow = Math.max(start[1], end[1]);

      const patches = new Map<string, Record<string, unknown>>();
      for (let r = minRow; r <= maxRow; r++) {
        const task = visualActiveTasks[r];
        if (!task) continue;
        for (let c = minCol; c <= maxCol; c++) {
          const col = columnDefs[c];
          if (!col) continue;
          const patch = patches.get(task.id) ?? {};
          if (col.kind === 'divisionNote' && task.divisionNote !== '') {
            patch.divisionNote = '';
            patches.set(task.id, patch);
          } else if (col.kind === 'custom' && task.customValues[col.id]) {
            const prevCv = (patch.customValues as Record<string, string | null> | undefined) ?? {};
            patch.customValues = { ...prevCv, [col.id]: null };
            patches.set(task.id, patch);
          }
        }
      }

      for (const [taskId, patch] of patches.entries()) {
        void onPatchTask(taskId, patch, undefined, true);
      }
    },
    [visualActiveTasks, columnDefs, onPatchTask],
  );

  // 根据文本列（含横向合并的单行独立作品标题）内容长度及单任务作品资源自动计算动态行高（1行=36px，2行=58px，3行=80px）
  const { customRowHeights, customRowHeightsKey } = useMemo(() => {
    const heights: Record<number, number> = {};
    const parts: string[] = [];
    const col0Width = columnDefs[0]?.width ?? 220;
    const col1Width = columnDefs[1]?.width ?? 320;
    const workTaskCounts = new Map<string, number>();
    if (hasWorkColumn) {
      for (const t of visualActiveTasks) {
        if (t?.workId) {
          workTaskCounts.set(t.workId, (workTaskCounts.get(t.workId) ?? 0) + 1);
        }
      }
    }
    for (let r = 0; r < visualActiveTasks.length; r++) {
      const task = visualActiveTasks[r];
      if (!task) continue;
      let maxLines = 1;
      if (
        hasWorkColumn &&
        task.workId &&
        workTaskCounts.get(task.workId) === 1 &&
        (artifactSummary.workCapsules[task.workId]?.length ?? 0) > 0
      ) {
        maxLines = 3;
      }
      for (const col of columnDefs) {
        if (!col.isTextCell) continue;
        let text = '';
        let availWidth = col.width - 16;
        let isHtmlStandalone = false;
        if (col.kind === 'title') {
          text = task.title;
          if (hasWorkColumn && !task.workId) {
            // 单行独立作品横跨「作品 + 分段」两列，右侧预留 📎 + 分享 + + + ··· 图标空间
            availWidth = col0Width + col1Width - 118;
            isHtmlStandalone = true;
          }
        } else if (col.kind === 'divisionNote') {
          text = task.divisionNote;
        } else if (col.kind === 'custom') {
          text = task.customValues[col.id] ?? '';
        }
        if (text) {
          const lines = estimateWrappedLines(text, availWidth, 3, isHtmlStandalone);
          if (lines > maxLines) maxLines = lines;
        }
      }
      if (maxLines > 1) {
        // 与 teable-grid 的 cellVerticalPaddingMD(10) + lines * cellTextLineHeight(22) 对齐
        const h = 14 + maxLines * 22;
        heights[r] = h;
        parts.push(`${r}:${h}`);
      }
    }
    return { customRowHeights: heights, customRowHeightsKey: parts.join(',') };
  }, [visualActiveTasks, columnDefs, hasWorkColumn, artifactSummary.workCapsules]);

  // 同步 groupPoints / scroll / 列宽 / 动态行高变化时重绘浮层坐标（useLayoutEffect 确保与子组件 Grid 同帧对齐）
  const columnWidthsKey = columnDefs.map((c) => `${c.id}:${c.width}`).join(',');
  const layoutKey = `${groupPoints.length}:${visualActiveTasks.length}:${columnWidthsKey}:${customRowHeightsKey}:${collapsedWorkIds.size}:${showPublishedRow ? 1 : 0}:${showShelvedRow ? 1 : 0}`;
  useLayoutEffect(() => {
    void layoutKey;
    setLayoutTick((t) => t + 1);
  }, [layoutKey]);

  // 转发作品横幅 / 底部新增行等浮层上的滚轮事件到 Grid，避免光标停在浮层上时无法继续上下滚动
  useEffect(() => {
    const host = canvasHostRef.current;
    if (!host) return;
    const onOverlayWheel = (e: WheelEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (target.closest('[data-t-grid-scrollbar]')) return;
      if (target.closest('textarea, [role="dialog"], [data-radix-popper-content-wrapper]')) return;

      let [dx, dy] = [e.deltaX, e.deltaY];
      if (dx === 0 && e.shiftKey) {
        [dy, dx] = [0, dy];
      }
      if (e.deltaMode === WheelEvent.DOM_DELTA_LINE) {
        dy *= 36;
      } else if (e.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
        dy *= Math.max(100, host.clientHeight - 34);
      }
      if (dx === 0 && dy === 0) return;
      e.preventDefault();
      gridRef.current?.scrollBy(dx, dy);
    };
    host.addEventListener('wheel', onOverlayWheel, { passive: false });
    return () => {
      host.removeEventListener('wheel', onOverlayWheel);
    };
  }, []);

  const moveSelectionAfterEdit = useCallback(
    (colIndex: number, rowIndex: number, dir?: 'down' | 'right' | 'left') => {
      if (!dir) return;
      let nextC = colIndex;
      let nextR = rowIndex;
      if (dir === 'down') {
        nextR = Math.min(visualActiveTasks.length - 1, rowIndex + 1);
      } else if (dir === 'right') {
        if (colIndex + 1 < columnDefs.length) nextC = colIndex + 1;
        else if (rowIndex + 1 < visualActiveTasks.length) {
          nextR = rowIndex + 1;
          nextC = 0;
        }
      } else if (dir === 'left') {
        if (colIndex - 1 >= 0) nextC = colIndex - 1;
        else if (rowIndex - 1 >= 0) {
          nextR = rowIndex - 1;
          nextC = columnDefs.length - 1;
        }
      }
      const nextTask = visualActiveTasks[nextR];
      const nextCol = columnDefs[nextC];
      if (!nextTask || !nextCol) return;
      gridRef.current?.setSelection(
        new CombinedSelection(SelectionRegionType.Cells, [
          [nextC, nextR],
          [nextC, nextR],
        ]),
      );
      gridRef.current?.setActiveCell([nextC, nextR]);
      gridRef.current?.scrollToItem([nextC, nextR]);
      onSelectCell(nextTask.id, nextCol.id);
    },
    [visualActiveTasks, columnDefs, onSelectCell],
  );
  moveSelectionAfterEditRef.current = moveSelectionAfterEdit;

  // 计算可见作品大标题横幅坐标
  const workBlockById = useMemo(() => {
    const map = new Map<string, Extract<GridDisplayBlock, { kind: 'work' }>>();
    for (const b of displayBlocks) {
      if (b.kind === 'work') map.set(b.work.id, b);
    }
    return map;
  }, [displayBlocks]);

  // 读取当前帧的原生横幅与新增行坐标（随滚动实时更新）
  const groupHeadersLayout = useMemo(() => {
    void layoutTick;
    return gridRef.current?.getGroupHeadersLayout() ?? [];
  }, [layoutTick]);

  // 读取当前帧的左侧「作品」列几何坐标（用于折叠态与展开态对齐表头列与行号列）
  const workColumnMetrics = useMemo(() => {
    void layoutTick;
    const rowHeadWidth = gridRef.current?.getRowHeadWidth() ?? 64;
    if (!hasWorkColumn) {
      return { rowHeadWidth, left: rowHeadWidth, width: columnDefs[0]?.width ?? 220 };
    }
    const col0 = gridRef.current?.getColumnHeaderBounds(0);
    return {
      rowHeadWidth,
      left: col0?.x ?? rowHeadWidth,
      width: col0?.width ?? columnDefs[0]?.width ?? 220,
    };
  }, [layoutTick, hasWorkColumn, columnDefs]);

  // 读取当前帧的左侧「作品」列纵向合并单元格与独立任务左格坐标
  const { mergedWorkLayouts, standaloneCellLayouts } = useMemo(() => {
    void layoutTick;
    if (!hasWorkColumn) {
      return { mergedWorkLayouts: [], standaloneCellLayouts: [] };
    }
    const works: Array<{
      block: Extract<GridDisplayBlock, { kind: 'work' }>;
      workOrderIndex: number;
      left: number;
      top: number;
      width: number;
      height: number;
    }> = [];
    for (const item of mergedWorkRanges) {
      const first = gridRef.current?.getCellBounds([0, item.startRowIndex]);
      const last = gridRef.current?.getCellBounds([0, item.endRowIndex]);
      if (!first || !last) continue;
      works.push({
        block: item.block,
        workOrderIndex: item.workOrderIndex,
        left: first.x,
        top: first.y - 34,
        width: first.width,
        height: last.y + last.height - first.y,
      });
    }
    const standalones: Array<{
      task: TaskDetail;
      rowIndex: number;
      left: number;
      top: number;
      width: number;
      height: number;
    }> = [];
    for (const item of standaloneRowItems) {
      const col0 = gridRef.current?.getCellBounds([0, item.rowIndex]);
      if (!col0) continue;
      const col1 = gridRef.current?.getCellBounds([1, item.rowIndex]);
      standalones.push({
        task: item.task,
        rowIndex: item.rowIndex,
        left: col0.x,
        top: col0.y - 34,
        width: col1 ? col1.x + col1.width - col0.x : col0.width,
        height: col0.height,
      });
    }
    return { mergedWorkLayouts: works, standaloneCellLayouts: standalones };
  }, [layoutTick, hasWorkColumn, mergedWorkRanges, standaloneRowItems]);

  // 计算可见远端协作者浮标坐标
  const visiblePeerBadges = useMemo(() => {
    void layoutTick;
    const result: Array<{ peer: PresencePeer; bounds: IRectangle }> = [];
    for (const peer of peers.values()) {
      if (!peer.focus) continue;
      const colIdx = columnDefs.findIndex((c) => c.id === peer.focus?.columnKey);
      const rowIdx = visualActiveTasks.findIndex((t) => t.id === peer.focus?.taskId);
      if (colIdx === -1 || rowIdx === -1) continue;
      const bounds = gridRef.current?.getCellBounds([colIdx, rowIdx]);
      if (bounds && bounds.y >= 20) {
        result.push({ peer, bounds });
      }
    }
    return result;
  }, [layoutTick, peers, columnDefs, visualActiveTasks]);

  const activePopoverTask = activePopover
    ? (visualActiveTasks.find((t) => t.id === activePopover.taskId) ?? null)
    : null;
  const activePopoverCol = activePopover ? (columnDefs[activePopover.colIndex] ?? null) : null;
  const activePopoverBounds = useMemo(() => {
    void layoutTick;
    if (!activePopover) return null;
    return gridRef.current?.getCellBounds([activePopover.colIndex, activePopover.rowIndex]) ?? null;
  }, [layoutTick, activePopover]);

  const stageQuickPopoverBounds = useMemo(() => {
    void layoutTick;
    if (!stageQuickPopover) return null;
    return (
      gridRef.current?.getCellBounds([stageQuickPopover.colIndex, stageQuickPopover.rowIndex]) ??
      null
    );
  }, [layoutTick, stageQuickPopover]);

  // 响应深链定位打开指定工序资源浮层（自动滚动该单元格入视口并锚定弹出）
  const lastHandledStageReqNonceRef = useRef(0);
  const onSelectCellRef = useRef(onSelectCell);
  onSelectCellRef.current = onSelectCell;
  const onConsumeStageReqRef = useRef(onConsumeStageResourcesRequest);
  onConsumeStageReqRef.current = onConsumeStageResourcesRequest;

  useEffect(() => {
    if (!openStageResourcesRequest) return;
    if (openStageResourcesRequest.nonce === lastHandledStageReqNonceRef.current) return;
    const colIndex = columnDefs.findIndex((c) => c.id === openStageResourcesRequest.stageColumnId);
    const rowIndex = visualActiveTasks.findIndex((t) => t.id === openStageResourcesRequest.taskId);
    if (colIndex === -1 || rowIndex === -1) return;

    const col = columnDefs[colIndex];
    const task = visualActiveTasks[rowIndex];
    if (!col || !task) return;

    lastHandledStageReqNonceRef.current = openStageResourcesRequest.nonce;
    setActivePopover(null);
    gridRef.current?.setEditing(false);
    gridRef.current?.scrollToItem([colIndex, rowIndex]);
    gridRef.current?.setActiveCell([colIndex, rowIndex]);
    setStageQuickPopover({
      taskId: task.id,
      taskTitle: task.title,
      workName: task.workId ? (workMap.get(task.workId)?.name ?? null) : null,
      stageColumnId: col.id,
      stageColumnName: col.name,
      colIndex,
      rowIndex,
    });
    setLayoutTick((t) => t + 1);
    onSelectCellRef.current(task.id, col.id);
    onConsumeStageReqRef.current?.();
  }, [openStageResourcesRequest, columnDefs, visualActiveTasks, workMap]);

  // 弹出工序资源浮层后下一帧同步最新单元格锚点坐标（兼容刚滚动或初次挂载度量）
  useEffect(() => {
    if (!stageQuickPopover) return;
    const raf = requestAnimationFrame(() => setLayoutTick((t) => t + 1));
    return () => cancelAnimationFrame(raf);
  }, [stageQuickPopover]);

  useEffect(() => {
    if (!stageQuickPopover || stageQuickPopoverBounds) return;
    const raf = requestAnimationFrame(() => setLayoutTick((t) => t + 1));
    return () => cancelAnimationFrame(raf);
  }, [stageQuickPopover, stageQuickPopoverBounds]);

  const buildCreateRowPayload = (
    text: string,
    extra?: { afterTaskId?: string | null; workId?: string | null },
  ) => {
    if (!isFreeTable) {
      return { title: text, ...extra };
    }
    const firstColId = columnDefs[0]?.id ?? columns[0]?.id ?? null;
    return {
      title: text,
      ...(firstColId ? { customValues: { [firstColId]: text } } : {}),
      ...extra,
    };
  };

  const handleQuickAdd = async (e: FormEvent) => {
    e.preventDefault();
    const title = quickAddTitle.trim();
    if (!title) return;
    if (createMode === 'work') {
      try {
        await onCreateWork(title);
        setQuickAddTitle('');
        setCreateMode('task');
      } catch {
        // 错误提示已在父层 toast 弹出，保留输入内容方便修改
      }
      return;
    }
    onCreateTask(buildCreateRowPayload(title));
    setQuickAddTitle('');
    requestAnimationFrame(() => quickAddInputRef.current?.focus());
  };

  const addingSegmentBlock = addingSegmentWorkId
    ? (workBlockById.get(addingSegmentWorkId) ?? null)
    : null;
  const addingSegmentBannerLayout = useMemo(() => {
    if (!addingSegmentWorkId) return null;
    const hdr = groupHeadersLayout.find((g) => g.id === addingSegmentWorkId);
    if (hdr) return hdr;
    const merged = mergedWorkLayouts.find((m) => m.block.work.id === addingSegmentWorkId);
    if (merged) {
      return { id: addingSegmentWorkId, y: merged.top + merged.height - 6, height: merged.height };
    }
    return null;
  }, [addingSegmentWorkId, groupHeadersLayout, mergedWorkLayouts]);

  const handleSegmentSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!addingSegmentBlock) return;
    const trimmed = segmentTitle.trim();
    if (!trimmed) return;
    const lastTask = addingSegmentBlock.tasks[addingSegmentBlock.tasks.length - 1] ?? null;
    onCreateTask(
      buildCreateRowPayload(trimmed, {
        workId: addingSegmentBlock.work.id,
        afterTaskId: lastTask?.id ?? null,
      }),
    );
    setSegmentTitle('');
    requestAnimationFrame(() => segInputRef.current?.focus());
  };

  const handleInsertSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = insertTitle.trim();
    if (!trimmed || !insertingAfterId) return;
    const anchor = visualActiveTasks.find((t) => t.id === insertingAfterId);
    onCreateTask(
      buildCreateRowPayload(trimmed, {
        afterTaskId: insertingAfterId,
        workId: anchor?.workId ?? null,
      }),
    );
    setInsertingAfterId(null);
    setInsertTitle('');
  };

  // 为当前选中格和每列/每行导出轻量交互辅助，便于桌面键盘操作、屏幕阅读器与 E2E 真实画布点击定位
  const openCellById = useCallback(
    (taskId: string, columnKey: string, mode: 'select' | 'edit') => {
      const colIndex = columnDefs.findIndex((c) => c.id === columnKey);
      const rowIndex = visualActiveTasks.findIndex((t) => t.id === taskId);
      if (colIndex === -1 || rowIndex === -1) return;
      gridRef.current?.scrollToItem([colIndex, rowIndex]);
      gridRef.current?.setActiveCell([colIndex, rowIndex]);
      if (mode === 'edit') {
        openEditorForCell(colIndex, rowIndex);
      } else {
        onSelectCell(taskId, columnKey);
      }
    },
    [columnDefs, visualActiveTasks, openEditorForCell, onSelectCell],
  );

  // 暴露只读视口坐标查询（供 E2E 用真实鼠标点击 Canvas 单元格与列头，严禁绕过画布交互）
  useEffect(() => {
    const host = canvasHostRef.current as
      | (HTMLDivElement & {
          __nwGridGeometry?: {
            getCellPoint: (taskId: string, columnKey: string) => { x: number; y: number } | null;
            getStageBadgePoint: (
              taskId: string,
              columnKey: string,
            ) => { x: number; y: number } | null;
            getHeaderPoint: (columnKey: string) => { x: number; y: number } | null;
            getRowExpandPoint: (taskId: string) => { x: number; y: number } | null;
          };
        })
      | null;
    if (!host) return;
    host.__nwGridGeometry = {
      getCellPoint: (taskId: string, columnKey: string) => {
        const colIdx = columnDefs.findIndex((c) => c.id === columnKey);
        const rowIdx = visualActiveTasks.findIndex((t) => t.id === taskId);
        if (colIdx === -1 || rowIdx === -1) return null;
        const b = gridRef.current?.getCellBounds([colIdx, rowIdx]);
        const hostRect = host.getBoundingClientRect();
        if (!b || hostRect.width === 0 || hostRect.height === 0) return null;
        const frozenRight =
          colIdx > 0
            ? (gridRef.current?.getColumnHeaderBounds(0)?.x ?? 0) +
              (gridRef.current?.getColumnHeaderBounds(0)?.width ?? 0)
            : 0;
        const cx = b.x + b.width / 2;
        const cy = b.y + b.height / 2;
        if (
          cx < frozenRight + 4 ||
          cx > hostRect.width - 4 ||
          cy < 36 ||
          cy > hostRect.height - 4
        ) {
          gridRef.current?.scrollToItem([colIdx, rowIdx]);
          return null;
        }
        return { x: hostRect.left + cx, y: hostRect.top + cy };
      },
      getStageBadgePoint: (taskId: string, columnKey: string) => {
        const colIdx = columnDefs.findIndex((c) => c.id === columnKey);
        const rowIdx = visualActiveTasks.findIndex((t) => t.id === taskId);
        if (colIdx === -1 || rowIdx === -1) return null;
        const b = gridRef.current?.getCellBounds([colIdx, rowIdx]);
        const hostRect = host.getBoundingClientRect();
        if (!b || hostRect.width === 0 || hostRect.height === 0) return null;
        const cx = b.x + b.width - 22;
        const cy = b.y + b.height / 2;
        if (cx < 4 || cx > hostRect.width - 4 || cy < 36 || cy > hostRect.height - 4) {
          gridRef.current?.scrollToItem([colIdx, rowIdx]);
          return null;
        }
        return { x: hostRect.left + cx, y: hostRect.top + cy };
      },
      getHeaderPoint: (columnKey: string) => {
        const colIdx = columnDefs.findIndex((c) => c.id === columnKey);
        if (colIdx === -1) return null;
        const b = gridRef.current?.getColumnHeaderBounds(colIdx);
        const hostRect = host.getBoundingClientRect();
        if (!b || hostRect.width === 0) return null;
        const frozenRight =
          colIdx > 0
            ? (gridRef.current?.getColumnHeaderBounds(0)?.x ?? 0) +
              (gridRef.current?.getColumnHeaderBounds(0)?.width ?? 0)
            : 0;
        const cx = b.x + b.width / 2;
        const cy = b.y + b.height / 2;
        if (cx < frozenRight + 4 || cx > hostRect.width - 4) {
          gridRef.current?.scrollToItem([colIdx, 0]);
          return null;
        }
        return { x: hostRect.left + cx, y: hostRect.top + cy };
      },
      getRowExpandPoint: (taskId: string) => {
        const rowIdx = visualActiveTasks.findIndex((t) => t.id === taskId);
        if (rowIdx === -1) return null;
        const b = gridRef.current?.getCellBounds([0, rowIdx]);
        const hostRect = host.getBoundingClientRect();
        if (!b || hostRect.height === 0) return null;
        const cy = b.y + b.height / 2;
        if (cy < 36 || cy > hostRect.height - 4) {
          gridRef.current?.scrollToItem([0, rowIdx]);
          return null;
        }
        return { x: hostRect.left + 40, y: hostRect.top + cy };
      },
    };
    return () => {
      delete host.__nwGridGeometry;
    };
  }, [columnDefs, visualActiveTasks]);

  const renderPublishedToggleButton = () => (
    <button
      type="button"
      aria-expanded={publishedExpanded}
      onClick={() => onTogglePublished?.()}
      className="flex h-full w-full items-center justify-between gap-2 pl-3 pr-5 text-left text-xs font-medium text-emerald-900 transition-colors hover:bg-[#ECFDF5] cursor-pointer"
    >
      <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
        {publishedExpanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0" />
        )}
        <span className="truncate">已发布（{publishedCount} 条）</span>
      </span>
      <span className="shrink-0 text-[11px] font-normal text-emerald-700/80">
        {publishedExpanded ? '收起隐藏' : '展开显示'}
      </span>
    </button>
  );

  const renderShelvedToggleButton = () => (
    <button
      type="button"
      aria-expanded={shelvedExpanded}
      onClick={() => onToggleShelved?.()}
      className="flex h-full w-full items-center justify-between gap-2 pl-3 pr-5 text-left text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-200/60 cursor-pointer"
    >
      <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
        {shelvedExpanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0" />
        )}
        <span className="truncate">已搁置（{shelvedCount} 条）</span>
      </span>
      <span className="shrink-0 text-[11px] font-normal text-zinc-500">
        {shelvedExpanded ? '收起隐藏' : '展开显示'}
      </span>
    </button>
  );

  const renderQuickAddInner = () => (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-testid="quick-add-mode-trigger"
            aria-label="切换新增类型"
            className={cn(
              'mr-2 inline-flex h-7 shrink-0 items-center gap-1 rounded-[2px] border-r border-black/[0.08] pr-2.5 pl-1 text-xs font-medium transition-colors cursor-pointer',
              createMode === 'work'
                ? 'text-indigo-700 hover:bg-indigo-50/70'
                : 'text-zinc-600 hover:bg-black/[0.04] hover:text-zinc-950',
            )}
          >
            {createMode === 'work' ? (
              <FolderPlus className="h-3.5 w-3.5 text-indigo-600" strokeWidth={1.75} />
            ) : (
              <ListPlus className="h-3.5 w-3.5 text-zinc-500" strokeWidth={1.75} />
            )}
            <span>{createMode === 'work' ? '作品' : isFreeTable ? '行' : '任务'}</span>
            <ChevronDown className="h-3 w-3 opacity-60" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-[144px]">
          <DropdownMenuItem
            onSelect={() => {
              setCreateMode('task');
              requestAnimationFrame(() => quickAddInputRef.current?.focus());
            }}
          >
            <ListPlus className="h-3.5 w-3.5 text-zinc-500" />
            <span>{isFreeTable ? '新增行' : '新增任务'}</span>
            {createMode === 'task' && <Check className="ml-auto h-3.5 w-3.5 text-zinc-900" />}
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              setCreateMode('work');
              requestAnimationFrame(() => quickAddInputRef.current?.focus());
            }}
          >
            <FolderPlus className="h-3.5 w-3.5 text-indigo-600" />
            <span>新增作品</span>
            {createMode === 'work' && <Check className="ml-auto h-3.5 w-3.5 text-indigo-600" />}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <form
        onSubmit={(e) => void handleQuickAdd(e)}
        className="flex h-full min-w-0 flex-1 items-center gap-2"
      >
        <input
          ref={quickAddInputRef}
          id="worksheet-quick-add-input"
          value={quickAddTitle}
          onChange={(e) => setQuickAddTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && e.nativeEvent.isComposing) {
              e.preventDefault();
            }
          }}
          placeholder={
            createMode === 'work'
              ? '新增作品大标题（输入作品名，回车创建并添加分段）'
              : isFreeTable
                ? '新增一行（输入首列内容，回车连续添加）'
                : '新增任务（输入标题，回车连续添加）'
          }
          aria-label={
            createMode === 'work' ? '新作品名称' : isFreeTable ? '新建行首列内容' : '新建任务标题'
          }
          maxLength={createMode === 'work' ? 80 : 200}
          className="h-full min-w-0 flex-1 bg-transparent text-[13px] text-zinc-950 placeholder:text-zinc-400 focus:outline-none"
        />
        {quickAddTitle.trim() && (
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            className="h-6 shrink-0 whitespace-nowrap px-2 text-xs"
            disabled={createMode === 'work' ? createWorkPending : createTaskPending}
          >
            {createMode === 'work' ? '创建作品' : '添加'}
          </Button>
        )}
      </form>
    </>
  );

  return (
    <div
      data-testid="worksheet-main-table"
      data-selected-cell={selectedCell ? `${selectedCell.taskId}:${selectedCell.columnKey}` : ''}
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-white"
    >
      {/* 主 Canvas 画布容器 */}
      <div
        ref={canvasHostRef}
        className="relative min-h-0 flex-1 overflow-hidden"
        data-testid="worksheet-canvas-grid"
      >
        {displayBlocks.length === 0 ? (
          <div className="flex flex-col">
            {/* 空表表头栏，确保折叠开关行位于表头正下方 */}
            <div className="flex h-[34px] items-center overflow-x-auto border-b border-black/[0.08] bg-[#fafafa] text-xs font-medium text-zinc-500">
              {columnDefs.map((col) => (
                <div
                  key={col.id}
                  style={{ width: col.width, minWidth: Math.min(col.width, 120) }}
                  className="shrink-0 truncate border-r border-black/[0.06] px-2.5 leading-[34px]"
                >
                  {col.name}
                </div>
              ))}
            </div>
            {showPublishedRow && (
              <div
                data-testid="published-section"
                className={cn(
                  'h-[34px] border-b border-black/[0.08] transition-colors',
                  publishedExpanded ? 'bg-[#ECFDF5]' : 'bg-[#ECFDF5]/60',
                )}
              >
                {renderPublishedToggleButton()}
              </div>
            )}
            {showShelvedRow && (
              <div
                data-testid="shelved-section"
                className={cn(
                  'h-[34px] border-b border-black/[0.08] transition-colors',
                  shelvedExpanded ? 'bg-zinc-200/70' : 'bg-zinc-100/80',
                )}
              >
                {renderShelvedToggleButton()}
              </div>
            )}
            <div
              data-testid="inline-quick-add-row"
              className="flex h-[38px] items-center border-b border-black/[0.08] bg-[#fafafa]/90 pl-2.5 pr-5 transition-colors focus-within:bg-white"
            >
              {renderQuickAddInner()}
            </div>
            <div className="px-4 py-10 text-center text-xs text-zinc-400">
              {isFilteredOrSorted
                ? isFreeTable
                  ? '没有符合筛选条件的数据行'
                  : '没有符合筛选条件的任务'
                : isFreeTable
                  ? '当前自由表格暂无数据行，可在上方输入首列内容回车添加，或点击工具栏「添加列」配置表头'
                  : '暂无未发布任务，可直接在上方新增行录入任务或切换为「作品」创建作品大标题'}
            </div>
          </div>
        ) : columnDefs.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 py-16 text-center text-xs text-zinc-500">
            <p>当前自由表格暂无可见列，请先添加列或在「字段」中取消隐藏。</p>
            <Button type="button" size="sm" variant="secondary" onClick={handleColumnAppend}>
              <Plus className="mr-1 h-3.5 w-3.5" />
              添加列
            </Button>
          </div>
        ) : (
          <Grid
            ref={gridRef}
            columns={gridColumns}
            rowCount={visualActiveTasks.length}
            rowHeight={36}
            customRowHeights={customRowHeights}
            columnHeaderHeight={34}
            scrollBufferY={48}
            freezeColumnCount={isNarrow || columnDefs.length === 0 ? 0 : hasWorkColumn ? 2 : 1}
            isTouchDevice={isNarrow}
            isMultiSelectionEnable
            rowIndexVisible
            rowControls={
              dragEnabled
                ? [{ type: RowControlType.Drag }, { type: RowControlType.Expand }]
                : [{ type: RowControlType.Expand }]
            }
            draggable={dragEnabled ? DraggableType.Row : DraggableType.None}
            groupPoints={groupPoints}
            groupCollection={groupCollection}
            collapsedGroupIds={collapsedWorkIds}
            collaborators={collaborators}
            highlightedRowIndex={highlightedRowIndex}
            getCellContent={getCellContent}
            onCellEdited={handleCellEdited}
            onEditingChanged={handleEditingChanged}
            onCopy={handleCopy}
            onPaste={handlePaste}
            onDelete={handleDelete}
            onItemClick={handleItemClick}
            onCellDblClick={handleCellDblClick}
            onSelectionChanged={handleSelectionChanged}
            onColumnHeaderClick={handleColumnHeaderOpen}
            onColumnHeaderMenuClick={handleColumnHeaderOpen}
            onColumnAppend={handleColumnAppend}
            onColumnResize={handleColumnResize}
            onRowExpand={(rowIndex) => {
              const t = visualActiveTasks[rowIndex];
              if (t) onOpenDetail(t.id);
            }}
            onRowOrdered={(dragRowIndices, dropRowIndex) => {
              const firstIdx = dragRowIndices[0];
              if (firstIdx == null) return;
              const movingTask = visualActiveTasks[firstIdx];
              if (movingTask) onReorderRows(movingTask.id, dropRowIndex);
            }}
            onCollapsedGroupChanged={(nextSet) => {
              for (const b of displayBlocks) {
                if (b.kind !== 'work') continue;
                const was = collapsedWorkIds.has(b.work.id);
                const now = nextSet.has(b.work.id);
                if (was !== now) onToggleWorkCollapsed(b.work.id);
              }
            }}
            onContextMenu={handleContextMenu}
            onScrollChanged={() => {
              setLayoutTick((t) => t + 1);
            }}
          />
        )}

        {/* 表格原生行浮层（z-10 严格位于 InfiniteScroller z-20 滚动条之下，已发布/已搁置/作品横幅/末尾新增行与网格一体滚动） */}
        {displayBlocks.length > 0 && columnDefs.length > 0 && (
          <div className="pointer-events-none absolute inset-x-0 top-[34px] bottom-0 z-10 overflow-hidden">
            {groupHeadersLayout.map((hdr) => {
              const relativeTop = hdr.y - 34;
              const isOffscreen = relativeTop < -hdr.height || relativeTop > 2400;

              if (hdr.id === '__published_toggle_row__' && showPublishedRow) {
                return (
                  <div
                    key="__published_toggle_row__"
                    data-testid="published-section"
                    style={{
                      top: relativeTop,
                      height: hdr.height,
                      visibility: isOffscreen ? 'hidden' : 'visible',
                      pointerEvents: isOffscreen ? 'none' : undefined,
                    }}
                    className={cn(
                      'pointer-events-auto absolute inset-x-0 z-10 border-b border-black/[0.08] transition-colors',
                      publishedExpanded ? 'bg-[#ECFDF5]' : 'bg-[#ECFDF5]/60',
                    )}
                  >
                    {renderPublishedToggleButton()}
                  </div>
                );
              }

              if (hdr.id === '__shelved_toggle_row__' && showShelvedRow) {
                return (
                  <div
                    key="__shelved_toggle_row__"
                    data-testid="shelved-section"
                    style={{
                      top: relativeTop,
                      height: hdr.height,
                      visibility: isOffscreen ? 'hidden' : 'visible',
                      pointerEvents: isOffscreen ? 'none' : undefined,
                    }}
                    className={cn(
                      'pointer-events-auto absolute inset-x-0 z-10 border-b border-black/[0.08] transition-colors',
                      shelvedExpanded ? 'bg-zinc-200/70' : 'bg-zinc-100/80',
                    )}
                  >
                    {renderShelvedToggleButton()}
                  </div>
                );
              }

              if (hdr.id === '__normal_section_row__') {
                return (
                  <div
                    key="__normal_section_row__"
                    data-testid="normal-section"
                    style={{
                      top: relativeTop,
                      height: hdr.height,
                      visibility: isOffscreen ? 'hidden' : 'visible',
                      pointerEvents: isOffscreen ? 'none' : undefined,
                    }}
                    className="pointer-events-auto absolute inset-x-0 z-10 flex items-center justify-between gap-2 border-b border-black/[0.08] bg-zinc-50/90 pl-3 pr-5 text-xs font-medium text-zinc-700"
                  >
                    <span className="truncate">未发布（{normalTaskCount} 条）</span>
                  </div>
                );
              }

              if (hdr.id === '__quick_add_row__') {
                return (
                  <div
                    key="__quick_add_row__"
                    data-testid="inline-quick-add-row"
                    style={{
                      top: relativeTop,
                      height: hdr.height,
                      visibility: isOffscreen ? 'hidden' : 'visible',
                      pointerEvents: isOffscreen ? 'none' : undefined,
                    }}
                    className="pointer-events-auto absolute inset-x-0 z-10 flex items-center border-b border-black/[0.08] bg-[#fafafa]/90 pl-2.5 pr-5 transition-colors focus-within:bg-white"
                  >
                    {renderQuickAddInner()}
                  </div>
                );
              }

              const block = workBlockById.get(hdr.id);
              if (!block) return null;
              const doneCount = block.tasks.filter((t) => isTaskAllStagesDone(t, stageCols)).length;
              return (
                <div
                  key={block.work.id}
                  style={{
                    visibility: isOffscreen ? 'hidden' : 'visible',
                    pointerEvents: isOffscreen ? 'none' : undefined,
                  }}
                >
                  <div
                    aria-hidden="true"
                    style={{ top: Math.max(0, relativeTop - 1) }}
                    className="pointer-events-none absolute inset-x-0 z-[12] h-px bg-zinc-300/90"
                  />
                  <CanvasWorkBannerOverlay
                    worksheetId={worksheet.id}
                    worksheetName={worksheet.name}
                    work={block.work}
                    capsules={artifactSummary.workCapsules[block.work.id] ?? []}
                    left={workColumnMetrics.left}
                    width={workColumnMetrics.width}
                    rowHeadWidth={workColumnMetrics.rowHeadWidth}
                    top={relativeTop}
                    height={hdr.height}
                    taskCount={block.tasks.length}
                    doneCount={doneCount}
                    stageCols={stageCols}
                    isFreeTable={isFreeTable}
                    collapsed={collapsedWorkIds.has(block.work.id)}
                    isEmptyPending={block.isEmptyPending}
                    onToggleCollapse={() => onToggleWorkCollapsed(block.work.id)}
                    onRename={(nextName) => onRenameWork(block.work.id, nextName)}
                    onPatchPublish={(patch) => onPatchWork(block.work.id, patch)}
                    onUpdateNaStages={(body) => onUpdateWorkNaStages(block.work.id, body)}
                    onAddSegment={() => onOpenAddSegment(block.work.id)}
                    onUngroup={() => onUngroupWork(block)}
                    onShare={onShareWork ? () => onShareWork(block) : undefined}
                  />
                </div>
              );
            })}

            {/* 单行独立作品：横向合并「作品 + 分段」两列，标题直接展示并常驻 📎 / + / ··· */}
            {standaloneCellLayouts.map(({ task, rowIndex, left, top, width, height }) => {
              const isOffscreen = top + height < 0 || top > 2400 || left + width < 0;
              const fileCount = artifactSummary.taskCounts[task.id] ?? 0;
              return (
                <div
                  key={`standalone-${task.id}`}
                  data-testid={`standalone-work-cell-${task.id}`}
                  style={{
                    left,
                    top,
                    width,
                    height,
                    visibility: isOffscreen ? 'hidden' : 'visible',
                    pointerEvents: isOffscreen ? 'none' : undefined,
                  }}
                  className="pointer-events-auto absolute z-[6] flex items-center gap-1.5 border-b border-r border-black/[0.08] bg-white px-2.5 hover:bg-[#FAFAFA]"
                >
                  <button
                    type="button"
                    onClick={(e) => {
                      e.currentTarget.blur();
                      gridRef.current?.setSelection(
                        new CombinedSelection(SelectionRegionType.Cells, [
                          [1, rowIndex],
                          [1, rowIndex],
                        ]),
                      );
                      gridRef.current?.setActiveCell([1, rowIndex]);
                      gridRef.current?.getContainer()?.focus();
                      onSelectCell(task.id, 'title');
                    }}
                    onDoubleClick={() => openEditorForCell(1, rowIndex)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setRowContextMenu({
                        task,
                        col: columnDefs[1] ?? null,
                        x: e.clientX,
                        y: e.clientY,
                      });
                    }}
                    title={`${task.title}（双击编辑标题）`}
                    className="min-w-0 flex-1 line-clamp-3 break-words py-1.5 text-left text-[13px] font-medium leading-[19px] text-zinc-900 cursor-text"
                  >
                    {task.title}
                  </button>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      data-testid={`standalone-attachment-${task.id}`}
                      onClick={() => onOpenDetail(task.id, { focusFiles: true })}
                      aria-label={`任务 ${task.title} 附件`}
                      title="查看或添加共用资源"
                      className={cn(
                        'inline-flex h-5 items-center justify-center gap-0.5 rounded-[2px] text-[11px] transition-colors hover:bg-black/[0.06] cursor-pointer',
                        fileCount > 0
                          ? 'px-1 font-medium text-zinc-700 hover:text-zinc-950'
                          : 'w-5 text-zinc-400 hover:text-zinc-900',
                      )}
                    >
                      <Paperclip className="h-3 w-3" />
                      {fileCount > 0 && <span className="tabular-nums">{fileCount}</span>}
                    </button>
                    {onShareTask && (
                      <button
                        type="button"
                        data-testid={`standalone-share-btn-${task.id}`}
                        onClick={() => onShareTask(task)}
                        aria-label={`分享 ${task.title}`}
                        title="复制任务进度与链接"
                        className="inline-flex h-5 w-5 items-center justify-center rounded-[2px] text-zinc-400 transition-colors hover:bg-black/[0.06] hover:text-zinc-900 cursor-pointer"
                      >
                        <Share2 className="h-3 w-3" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => openEditorForCell(0, rowIndex)}
                      aria-label={`将 ${task.title} 归入或拆分为作品`}
                      title="归入作品 / 拆分分段"
                      className="inline-flex h-5 w-5 items-center justify-center rounded-[2px] text-zinc-400 transition-colors hover:bg-black/[0.06] hover:text-zinc-900 cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenDetail(task.id)}
                      aria-label={`查看 ${task.title} 详情`}
                      title="任务详情"
                      className="inline-flex h-5 w-5 items-center justify-center rounded-[2px] text-zinc-400 transition-colors hover:bg-black/[0.06] hover:text-zinc-900 cursor-pointer"
                    >
                      <MoreHorizontal className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}

            {/* 左侧「作品」列纵向合并单元格 + 双层级区块边界实线（零上下留白） */}
            {mergedWorkLayouts.map(({ block, left, top, width, height }) => {
              const isOffscreen = top + height < 0 || top > 2400 || left + width < 0;
              const doneCount = block.tasks.filter((t) => isTaskAllStagesDone(t, stageCols)).length;
              return (
                <div
                  key={`merged-${block.work.id}`}
                  style={{
                    visibility: isOffscreen ? 'hidden' : 'visible',
                    pointerEvents: isOffscreen ? 'none' : undefined,
                  }}
                >
                  <div
                    aria-hidden="true"
                    style={{ top: Math.max(0, top - 1) }}
                    className="pointer-events-none absolute inset-x-0 z-[12] h-px bg-zinc-300/90"
                  />
                  <div
                    aria-hidden="true"
                    style={{ top: top + height - 1 }}
                    className="pointer-events-none absolute inset-x-0 z-[12] h-px bg-zinc-300/90"
                  />
                  <CanvasWorkBannerOverlay
                    layout="merged"
                    worksheetId={worksheet.id}
                    worksheetName={worksheet.name}
                    work={block.work}
                    capsules={artifactSummary.workCapsules[block.work.id] ?? []}
                    left={left}
                    width={width}
                    top={top}
                    height={height}
                    taskCount={block.tasks.length}
                    doneCount={doneCount}
                    stageCols={stageCols}
                    isFreeTable={isFreeTable}
                    collapsed={collapsedWorkIds.has(block.work.id)}
                    isEmptyPending={block.isEmptyPending}
                    onToggleCollapse={() => onToggleWorkCollapsed(block.work.id)}
                    onRename={(nextName) => onRenameWork(block.work.id, nextName)}
                    onPatchPublish={(patch) => onPatchWork(block.work.id, patch)}
                    onUpdateNaStages={(body) => onUpdateWorkNaStages(block.work.id, body)}
                    onAddSegment={() => onOpenAddSegment(block.work.id)}
                    onUngroup={() => onUngroupWork(block)}
                    onShare={onShareWork ? () => onShareWork(block) : undefined}
                  />
                </div>
              );
            })}
          </div>
        )}

        {/* 在线状态远端聚焦浮标（叠加在 Canvas collaborators 边框上方） */}
        <div className="pointer-events-none absolute inset-0 overflow-hidden">
          {visiblePeerBadges.map(({ peer, bounds }) => {
            const color = peerColorForUser(peer.userId);
            return (
              <div
                key={peer.connId}
                data-testid="peer-focus-badge"
                style={{
                  left: Math.max(4, bounds.x + bounds.width - 96),
                  top: Math.max(2, bounds.y - 20),
                }}
                className={cn(
                  'pointer-events-none absolute z-20 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium shadow-xs',
                  color.bg,
                  color.text,
                )}
              >
                {peer.displayName}
                {peer.focus?.editing ? ' 正在编辑' : ''}
              </div>
            );
          })}
        </div>

        {/* 锚定工序格 Popover */}
        {activePopover?.kind === 'stage' &&
          activePopoverTask &&
          activePopoverCol?.columnConfig &&
          activePopoverBounds &&
          (() => {
            const stageColCfg = activePopoverCol.columnConfig;
            const stageBadge =
              artifactSummary.stageBadges[`${activePopover.taskId}:${stageColCfg.id}`];
            return (
              <AnchoredStagePopover
                key={`${activePopover.taskId}:${activePopover.columnKey}`}
                anchorRect={activePopoverBounds}
                columnName={stageColCfg.name}
                cell={getEffectiveStageCell(activePopoverTask, stageColCfg.id)}
                stageArtifactCount={stageBadge?.artifactCount ?? 0}
                users={users}
                userMap={userMap}
                remoteConflict={
                  stageConflicts.get(`${activePopover.taskId}:${activePopover.columnKey}`) ?? null
                }
                onClearConflict={() =>
                  onClearStageConflict(`${activePopover.taskId}:${activePopover.columnKey}`)
                }
                onOpenStageArtifacts={() => {
                  const snap = activePopover;
                  const taskSnap = activePopoverTask;
                  onSetEditingFocus(snap.taskId, snap.columnKey, false);
                  setActivePopover(null);
                  setStageQuickPopover({
                    taskId: taskSnap.id,
                    taskTitle: taskSnap.title,
                    workName: taskSnap.workId ? (workMap.get(taskSnap.workId)?.name ?? null) : null,
                    stageColumnId: stageColCfg.id,
                    stageColumnName: stageColCfg.name,
                    colIndex: snap.colIndex,
                    rowIndex: snap.rowIndex,
                  });
                }}
                onShare={
                  onShareTask ? () => onShareTask(activePopoverTask, stageColCfg) : undefined
                }
                onCommit={(payload) => onPatchStage(activePopover.taskId, stageColCfg.id, payload)}
                onClose={() => {
                  onSetEditingFocus(activePopover.taskId, activePopover.columnKey, false);
                  setActivePopover(null);
                }}
              />
            );
          })()}

        {/* 锚定工序格资源快速取用浮层（点击工序格右侧角标或从工序格编辑浮层切入） */}
        {stageQuickPopover && stageQuickPopoverBounds && (
          <AnchoredArtifactQuickPopover
            anchorRect={stageQuickPopoverBounds}
            target={{
              kind: 'stage',
              worksheetId: worksheet.id,
              worksheetName: worksheet.name,
              workName: stageQuickPopover.workName,
              taskId: stageQuickPopover.taskId,
              taskTitle: stageQuickPopover.taskTitle,
              stageColumnId: stageQuickPopover.stageColumnId,
              stageColumnName: stageQuickPopover.stageColumnName,
            }}
            onClose={() => setStageQuickPopover(null)}
            onRequestCreate={(req) => setQuickCreateReq(req)}
            onRequestCreateVersion={(art) => setQuickVersionTarget(art)}
            onRequestAddLocation={(art) => setQuickLocationTarget(art)}
            onRequestAttachFile={(art) => setQuickAttachFileTarget(art)}
            onRequestPreview={(p) => setQuickPreviewTarget(p)}
            onOpenTaskDetail={(tid) => onOpenDetail(tid, { focusFiles: true })}
            onShare={
              onShareTask
                ? () => {
                    const task = visualActiveTasks.find((t) => t.id === stageQuickPopover.taskId);
                    const col = columns.find((c) => c.id === stageQuickPopover.stageColumnId);
                    if (task) onShareTask(task, col ?? null);
                  }
                : undefined
            }
          />
        )}

        {/* 从工序格资源浮层发起的独立弹窗（弹出前已关闭背后浮层，确保单窗口聚焦） */}
        {quickCreateReq && (
          <CreateArtifactModal
            open
            onOpenChange={(o) => {
              if (!o) setQuickCreateReq(null);
            }}
            scope={quickCreateReq.scope}
            scopeLabel={quickCreateReq.scopeLabel}
            scopeTags={quickCreateReq.scopeTags}
            defaultName={quickCreateReq.defaultName}
            worksheetId={quickCreateReq.worksheetId}
          />
        )}

        {quickVersionTarget && (
          <CreateVersionModal
            open
            onOpenChange={(o) => {
              if (!o) setQuickVersionTarget(null);
            }}
            artifact={quickVersionTarget}
          />
        )}

        {quickLocationTarget?.latestVersion && (
          <LocationFormModal
            open
            onOpenChange={(o) => {
              if (!o) setQuickLocationTarget(null);
            }}
            target={{
              mode: 'create',
              artifact: quickLocationTarget,
              versionId: quickLocationTarget.latestVersion.id,
              versionNumber: quickLocationTarget.latestVersion.versionNumber,
            }}
          />
        )}

        {quickAttachFileTarget?.latestVersion && (
          <AttachFileToVersionModal
            open
            onOpenChange={(o) => {
              if (!o) setQuickAttachFileTarget(null);
            }}
            target={{
              artifact: quickAttachFileTarget,
              versionId: quickAttachFileTarget.latestVersion.id,
              versionNumber: quickAttachFileTarget.latestVersion.versionNumber,
            }}
          />
        )}

        <FilePreviewModal
          open={Boolean(quickPreviewTarget)}
          onOpenChange={(o) => {
            if (!o) setQuickPreviewTarget(null);
          }}
          target={quickPreviewTarget}
        />

        {/* 锚定发布信息 Popover（有作品任务直接编辑所属作品发布状态） */}
        {activePopover?.kind === 'publish' &&
          activePopoverTask &&
          activePopoverBounds &&
          (() => {
            const targetWork = activePopoverTask.workId
              ? (workMap.get(activePopoverTask.workId) ?? null)
              : null;
            return (
              <AnchoredPublishPopover
                key={`${activePopover.taskId}:publish:${targetWork?.id ?? 'standalone'}`}
                anchorRect={activePopoverBounds}
                targetId={targetWork ? targetWork.id : activePopoverTask.id}
                titleLabel={targetWork ? `作品发布信息 · ${targetWork.name}` : '发布信息'}
                initialStatus={
                  targetWork ? targetWork.publishStatus : activePopoverTask.publishStatus
                }
                initialDate={
                  activePopoverTask.publishedAt ?? (targetWork ? targetWork.publishedAt : null)
                }
                initialUrl={
                  activePopoverTask.publishUrl ?? (targetWork ? targetWork.publishUrl : null)
                }
                onSave={async (patch) => {
                  if (targetWork) {
                    if (
                      patch.publishStatus !== undefined &&
                      patch.publishStatus !== targetWork.publishStatus
                    ) {
                      await onPatchWork(targetWork.id, { publishStatus: patch.publishStatus });
                    }
                    const taskChanges: Record<string, unknown> = {};
                    if (patch.publishedAt !== undefined) {
                      taskChanges.publishedAt = patch.publishedAt;
                    }
                    if (patch.publishUrl !== undefined) {
                      taskChanges.publishUrl = patch.publishUrl;
                    }
                    if (Object.keys(taskChanges).length > 0) {
                      await onPatchTask(activePopoverTask.id, taskChanges, undefined, true);
                    }
                  } else {
                    await onPatchTask(activePopoverTask.id, patch, undefined, true);
                  }
                }}
                onClose={() => {
                  onSetEditingFocus(activePopoverTask.id, 'publish', false);
                  setActivePopover(null);
                }}
              />
            );
          })()}

        {/* 锚定作品列 Popover（当用户在字段显隐中开启作品列时） */}
        {activePopover?.kind === 'work' && activePopoverTask && activePopoverBounds && (
          <AnchoredWorkPopover
            key={`${activePopover.taskId}:work`}
            anchorRect={activePopoverBounds}
            workId={activePopoverTask.workId}
            works={works}
            onSelectWork={(next) =>
              onPatchTask(activePopoverTask.id, next, { workId: activePopoverTask.workId }, true)
            }
            onClose={() => {
              onSetEditingFocus(activePopoverTask.id, 'work', false);
              setActivePopover(null);
            }}
          />
        )}

        {/* 锚定列头菜单 Popover */}
        {headerMenuTarget && (
          <ColumnHeaderMenu
            worksheetId={worksheet.id}
            label={headerMenuTarget.colDef.name}
            systemKey={headerMenuTarget.colDef.systemKey}
            columnConfig={headerMenuTarget.colDef.columnConfig}
            allColumns={columns}
            boardColumns={boardColumns}
            controlledOpen
            onControlledOpenChange={(next) => {
              if (!next) setHeaderMenuTarget(null);
            }}
            anchorRect={headerMenuTarget.bounds}
          />
        )}

        {/* 锚定 `+` 新增列 Popover */}
        <AddColumnPopover
          worksheetId={worksheet.id}
          worksheetKind={worksheet.kind}
          columns={columns}
          boardColumns={boardColumns}
          controlledOpen={addColOpen}
          onControlledOpenChange={setAddColOpen}
          anchorRect={addColAnchor}
        />

        {/* 原地添加作品分段浮条 */}
        {addingSegmentBlock && (
          <div
            data-testid="inline-add-segment-row"
            style={{
              top: addingSegmentBannerLayout
                ? Math.max(38, Math.min(addingSegmentBannerLayout.y + 42, 420))
                : 76,
            }}
            className="absolute right-4 left-4 z-30 flex max-w-xl items-center gap-1.5 rounded-[4px] border border-black/[0.12] bg-white px-2.5 py-1.5 shadow-lg"
          >
            <Plus className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
            <form
              onSubmit={handleSegmentSubmit}
              className="flex min-w-0 flex-1 items-center gap-1.5"
            >
              <input
                ref={segInputRef}
                value={segmentTitle}
                onChange={(e) => setSegmentTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    onCloseAddSegment();
                  }
                }}
                placeholder={`在「${addingSegmentBlock.work.name}」下添加分段（如 0-36:37，回车连续添加）`}
                aria-label={`为 ${addingSegmentBlock.work.name} 添加分段`}
                className="h-7 min-w-0 flex-1 rounded border border-black/[0.12] bg-white px-2 text-[13px] text-zinc-950 placeholder:text-zinc-400 outline-none focus:border-zinc-900"
                maxLength={200}
              />
              <Button
                type="submit"
                size="sm"
                className="h-7 px-2.5 text-xs"
                disabled={createTaskPending || !segmentTitle.trim()}
              >
                添加
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-xs"
                onClick={onCloseAddSegment}
              >
                完成
              </Button>
            </form>
          </div>
        )}

        {/* 在指定行下方插入新行浮条 */}
        {insertingAfterId && (
          <div
            data-testid="inline-insert-row"
            className="absolute right-4 bottom-6 left-4 z-30 flex max-w-xl items-center gap-1.5 rounded-[4px] border border-black/[0.12] bg-white px-2.5 py-1.5 shadow-lg"
          >
            <Plus className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
            <form
              onSubmit={handleInsertSubmit}
              className="flex min-w-0 flex-1 items-center gap-1.5"
            >
              <input
                ref={insertInputRef}
                value={insertTitle}
                onChange={(e) => setInsertTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    setInsertingAfterId(null);
                  }
                }}
                placeholder="输入新任务标题回车确认"
                className="h-7 min-w-0 flex-1 rounded border border-black/[0.12] bg-white px-2 text-[13px] text-zinc-950 outline-none focus:border-zinc-900"
                maxLength={200}
              />
              <Button
                type="submit"
                size="sm"
                className="h-7 px-2.5 text-xs"
                disabled={createTaskPending || !insertTitle.trim()}
              >
                插入
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-xs"
                onClick={() => setInsertingAfterId(null)}
              >
                取消
              </Button>
            </form>
          </div>
        )}
      </div>

      {/* 右键单元格 / 整行上下文菜单 */}
      {rowContextMenu && (
        <div
          role="menu"
          style={{ top: rowContextMenu.y, left: rowContextMenu.x }}
          className="fixed z-[80] min-w-[168px] rounded-[4px] border border-black/[0.08] bg-white p-1 shadow-[0_10px_30px_-8px_rgba(0,0,0,0.16)]"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const t = rowContextMenu.task;
              setRowContextMenu(null);
              onOpenDetail(t.id);
            }}
            className="flex w-full items-center gap-2 rounded-[2px] px-2.5 py-1.5 text-xs text-zinc-700 hover:bg-black/[0.04] cursor-pointer"
          >
            <PanelRightOpen className="h-3.5 w-3.5 text-zinc-400" />
            展开任务详情
          </button>
          {onShareTask && (
            <>
              <button
                type="button"
                role="menuitem"
                data-testid="context-menu-share-task"
                onClick={() => {
                  const t = rowContextMenu.task;
                  setRowContextMenu(null);
                  onShareTask(t, null);
                }}
                className="flex w-full items-center gap-2 rounded-[2px] px-2.5 py-1.5 text-xs text-zinc-700 hover:bg-black/[0.04] cursor-pointer"
              >
                <Share2 className="h-3.5 w-3.5 text-zinc-400" />
                {isFreeTable ? '复制行分享链接' : '分享任务进度'}
              </button>
              {rowContextMenu.col?.kind === 'stage' && rowContextMenu.col.columnConfig && (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="context-menu-share-stage"
                  onClick={() => {
                    const { task: t, col } = rowContextMenu;
                    setRowContextMenu(null);
                    onShareTask(t, col?.columnConfig ?? null);
                  }}
                  className="flex w-full items-center gap-2 rounded-[2px] px-2.5 py-1.5 text-xs text-zinc-700 hover:bg-black/[0.04] cursor-pointer"
                >
                  <Share2 className="h-3.5 w-3.5 text-zinc-400" />
                  分享「{rowContextMenu.col.name}」工序
                </button>
              )}
            </>
          )}
          <button
            type="button"
            role="menuitem"
            data-testid="context-menu-cell-history"
            onClick={() => {
              const { task: t, col } = rowContextMenu;
              setRowContextMenu(null);
              onOpenCellHistory({
                taskId: t.id,
                taskTitle: t.title,
                columnKey: col?.id ?? null,
                columnKind: col?.kind ?? null,
                columnName: col?.name ?? null,
              });
            }}
            className="flex w-full items-center gap-2 rounded-[2px] px-2.5 py-1.5 text-xs text-zinc-700 hover:bg-black/[0.04] cursor-pointer"
          >
            <History className="h-3.5 w-3.5 text-zinc-400" />
            {rowContextMenu.col ? '查看单元格修改记录' : '查看本行修改记录'}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const t = rowContextMenu.task;
              setRowContextMenu(null);
              onCloseAddSegment();
              setInsertingAfterId(t.id);
            }}
            className="flex w-full items-center gap-2 rounded-[2px] px-2.5 py-1.5 text-xs text-zinc-700 hover:bg-black/[0.04] cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5 text-zinc-400" />
            在下方插入一行
          </button>
          {!isFreeTable &&
            (() => {
              const t = rowContextMenu.task;
              const w = t.workId ? (workMap.get(t.workId) ?? null) : null;
              const effStatus = getEffectivePublishInfo(t, w).publishStatus;
              if (effStatus === 'unpublished') return null;
              return (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="context-menu-unpublish"
                  onClick={() => {
                    setRowContextMenu(null);
                    if (w) {
                      void onPatchWork(w.id, { publishStatus: 'unpublished' });
                    } else {
                      void onPatchTask(t.id, { publishStatus: 'unpublished' }, undefined, true);
                    }
                  }}
                  className="flex w-full items-center gap-2 rounded-[2px] px-2.5 py-1.5 text-xs text-zinc-700 hover:bg-black/[0.04] cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5 text-zinc-400" />
                  {w ? '将所属作品改为未发布' : '改为未发布'}
                </button>
              );
            })()}
          <div className="my-1 h-px bg-black/[0.06]" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const t = rowContextMenu.task;
              setRowContextMenu(null);
              onDeleteTask(t);
            }}
            className="flex w-full items-center gap-2 rounded-[2px] px-2.5 py-1.5 text-xs text-red-600 hover:bg-red-50 cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5" />
            删除任务
          </button>
        </div>
      )}

      {/* WAI-ARIA Canvas 语义表格镜像（供屏幕阅读器与无障碍同步读取网格结构与行操作） */}
      <table className="sr-only" aria-label={`${worksheet.name} 表格内容`}>
        <thead>
          <tr>
            <th>操作</th>
            {columnDefs.map((col, colIdx) => (
              <th key={col.id} data-testid={`col-header-${col.id}`}>
                {isFreeTable || col.id !== 'title' ? (
                  <button
                    type="button"
                    onClick={() => {
                      const b = gridRef.current?.getColumnHeaderBounds(colIdx) ?? {
                        x: 120 + colIdx * 120,
                        y: 0,
                        width: col.width,
                        height: 34,
                      };
                      handleColumnHeaderOpen(colIdx, b);
                    }}
                  >
                    {col.name}
                  </button>
                ) : (
                  <span>{col.name}</span>
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {visualActiveTasks.map((task) => (
            <tr key={task.id} data-task-row={task.id}>
              <td>
                <button
                  type="button"
                  aria-label={`打开 ${task.title} 详情`}
                  onClick={() => onOpenDetail(task.id)}
                >
                  详情
                </button>
                <button
                  type="button"
                  aria-label={`在 ${task.title} 下方插入`}
                  onClick={() => {
                    onCloseAddSegment();
                    setInsertingAfterId(task.id);
                  }}
                >
                  插入
                </button>
                <button
                  type="button"
                  aria-label={`删除任务 ${task.title}`}
                  onClick={() => onDeleteTask(task)}
                >
                  删除
                </button>
              </td>
              {columnDefs.map((col) => {
                let textVal = '';
                let stageStatusAttr: StageStatus | undefined;
                if (col.kind === 'title') textVal = task.title;
                else if (col.kind === 'divisionNote') textVal = task.divisionNote;
                else if (col.kind === 'priority') textVal = PRIORITY_LABELS[task.priority];
                else if (col.kind === 'publish')
                  textVal = PUBLISH_STATUS_LABELS[task.publishStatus];
                else if (col.kind === 'work') {
                  textVal = task.workId ? (workMap.get(task.workId)?.name ?? '') : '';
                } else if (col.kind === 'stage' && col.columnConfig) {
                  const sc = getEffectiveStageCell(task, col.columnConfig.id);
                  stageStatusAttr = sc.status;
                  textVal = sc.assignees
                    .map((a) =>
                      a.type === 'user' ? (userMap.get(a.userId) ?? '未知用户') : a.name,
                    )
                    .join('、');
                } else if (col.kind === 'custom') {
                  textVal = task.customValues[col.id] ?? '';
                }

                return (
                  <td
                    key={col.id}
                    data-testid={`cell-${task.id}-${col.id}`}
                    data-stage-status={stageStatusAttr}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        openCellById(task.id, col.id, col.isTextCell ? 'select' : 'edit')
                      }
                      onDoubleClick={() => openCellById(task.id, col.id, 'edit')}
                    >
                      {textVal}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
