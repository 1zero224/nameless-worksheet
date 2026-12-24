import { useDroppable } from '@dnd-kit/core';
import type { ArtifactDetail, Work, WorkCapsuleSummary } from '@nw/shared';
import {
  ChevronDown,
  ChevronRight,
  FileDown,
  Folder,
  KeyRound,
  Link2,
  MoreHorizontal,
  Paperclip,
  Pencil,
  Plus,
  Unlink,
} from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { CreateArtifactModal } from '@/components/artifact/ArtifactFormModal.js';
import {
  ArtifactQuickPopoverContent,
  type QuickCreateRequest,
} from '@/components/artifact/ArtifactQuickPopover.js';
import { isSafeExternalUrl } from '@/components/artifact/utils.js';
import {
  AttachFileToVersionModal,
  CreateVersionModal,
  LocationFormModal,
} from '@/components/artifact/VersionAndLocationModals.js';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Popover,
  PopoverAnchor,
  PopoverContent,
} from '@/components/ui/overlays.js';
import { Button, cn } from '@/components/ui/primitives.js';
import { FilePreviewModal, type FilePreviewTarget } from '@/components/upload/FilePreviewModal.js';

interface WorkSlotPopoverState {
  key: string;
  focusArtifactId?: string;
  rect: { left: number; top: number; width: number; height: number };
}

/** 阶段 3 作品大标题横幅共用资源快捷槽位 */
export function WorkAttachmentSlots({
  worksheetId,
  worksheetName = '',
  workId,
  workName,
  capsules = [],
  compact = false,
  iconOnly = false,
  variant = 'inline',
  maxVisible = 3,
  footerLeading,
  footerTrailing,
}: {
  worksheetId: string;
  worksheetName?: string;
  workId: string;
  workName: string;
  capsules?: WorkCapsuleSummary[];
  compact?: boolean;
  iconOnly?: boolean;
  variant?: 'inline' | 'stacked';
  maxVisible?: number;
  footerLeading?: ReactNode;
  footerTrailing?: ReactNode;
}) {
  // 整个作品槽位共用唯一一个 Popover，切换不同资源胶囊时直接切换锚点与焦点资源，杜绝双 Popover 互相关闭闪退
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [openTarget, setOpenTarget] = useState<WorkSlotPopoverState | null>(null);
  const [createReq, setCreateReq] = useState<QuickCreateRequest | null>(null);
  const [versionTarget, setVersionTarget] = useState<ArtifactDetail | null>(null);
  const [locationTarget, setLocationTarget] = useState<ArtifactDetail | null>(null);
  const [attachFileTarget, setAttachFileTarget] = useState<ArtifactDetail | null>(null);
  const [previewTarget, setPreviewTarget] = useState<FilePreviewTarget | null>(null);

  const isStacked = variant === 'stacked';
  const visibleCapsules = capsules.slice(0, Math.max(1, maxVisible));
  const overflowCount = Math.max(0, capsules.length - visibleCapsules.length);

  const handleToggleSlot = (key: string, el: HTMLButtonElement, focusArtifactId?: string) => {
    const r = el.getBoundingClientRect();
    setOpenTarget((prev) =>
      prev?.key === key
        ? null
        : {
            key,
            focusArtifactId,
            rect: { left: r.left, top: r.top, width: r.width, height: r.height },
          },
    );
  };

  const renderCapsule = (cap: WorkCapsuleSummary) => {
    // 含 R2 文件的作品胶囊一律弹浮层防大文件误触下载；仅无 R2 且无提取码的单网盘胶囊直跳
    const directUrl = !cap.hasR2File && isSafeExternalUrl(cap.directUrl) ? cap.directUrl : null;
    if (directUrl) {
      return (
        <a
          href={directUrl}
          target="_blank"
          rel="noopener noreferrer"
          data-testid={`work-capsule-direct-${cap.artifactId}`}
          onClick={(e) => e.stopPropagation()}
          title={`${cap.name}${cap.latestVersionNumber ? ` (v${cap.latestVersionNumber})` : ''} — 点击直接打开链接`}
          className={cn(
            'items-center gap-1 rounded-[2px] text-[11px] font-medium text-zinc-700 transition-colors',
            isStacked
              ? 'flex h-[19px] min-w-0 flex-1 px-1 hover:bg-black/[0.06] hover:text-zinc-950'
              : compact
                ? 'inline-flex h-5 px-1 hover:bg-black/[0.06] hover:text-zinc-950'
                : 'inline-flex h-6 px-1.5 hover:bg-indigo-950/[0.06] hover:text-indigo-800',
          )}
        >
          {cap.directIsFolder ? (
            <Folder className="h-3 w-3 shrink-0 text-amber-600" />
          ) : (
            <Link2 className="h-3 w-3 shrink-0 text-zinc-500" />
          )}
          <span
            className={cn(
              'truncate',
              isStacked ? 'min-w-0 flex-1 text-left' : compact ? 'max-w-[180px]' : 'max-w-[200px]',
            )}
          >
            {cap.name}
          </span>
        </a>
      );
    }

    const isActive = openTarget?.key === cap.artifactId;
    return (
      <button
        type="button"
        data-work-slot-trigger={cap.artifactId}
        data-testid={`work-capsule-popover-${cap.artifactId}`}
        aria-expanded={isActive}
        onClick={(e) => {
          e.stopPropagation();
          handleToggleSlot(cap.artifactId, e.currentTarget, cap.artifactId);
        }}
        title={`${cap.name}${cap.latestVersionNumber ? ` (v${cap.latestVersionNumber})` : ''} — 点击查看文件与多网盘`}
        className={cn(
          'items-center gap-1 rounded-[2px] text-[11px] font-medium transition-colors cursor-pointer',
          isStacked
            ? 'flex h-[19px] min-w-0 flex-1 px-1'
            : compact
              ? 'inline-flex h-5 px-1'
              : 'inline-flex h-6 px-1.5',
          isActive
            ? compact || isStacked
              ? 'bg-black/[0.08] text-zinc-950'
              : 'bg-indigo-950/[0.08] text-indigo-900'
            : compact || isStacked
              ? 'text-zinc-700 hover:bg-black/[0.06] hover:text-zinc-950'
              : 'text-zinc-700 hover:bg-indigo-950/[0.06] hover:text-indigo-800',
        )}
      >
        {cap.hasR2File ? (
          <FileDown className="h-3 w-3 shrink-0 text-emerald-600" />
        ) : cap.hasExtractCode ? (
          <KeyRound className="h-3 w-3 shrink-0 text-amber-600" />
        ) : (
          <Link2 className="h-3 w-3 shrink-0 text-zinc-500" />
        )}
        <span
          className={cn(
            'truncate',
            isStacked ? 'min-w-0 flex-1 text-left' : compact ? 'max-w-[180px]' : 'max-w-[200px]',
          )}
        >
          {cap.name}
        </span>
        {cap.locationCount > 1 && (
          <span className="shrink-0 text-[10px] text-zinc-400 tabular-nums">
            {cap.locationCount}
          </span>
        )}
      </button>
    );
  };

  const showOverflowBadge = overflowCount > 0;
  const isCompactIconOnly = (compact || isStacked) && iconOnly && !showOverflowBadge;

  const manageButton = (
    <button
      type="button"
      data-work-slot-trigger="manage"
      data-testid={`work-add-attachment-${workId}`}
      aria-label={`作品 ${workName} 共用资源`}
      aria-expanded={openTarget?.key === 'manage'}
      title={
        showOverflowBadge
          ? `还有 ${overflowCount} 个资源，点击查看全部或管理`
          : '管理或添加作品共用资源'
      }
      onClick={(e) => {
        e.stopPropagation();
        handleToggleSlot('manage', e.currentTarget);
      }}
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-[2px] text-[11px] font-medium transition-colors cursor-pointer',
        compact || isStacked
          ? cn(
              isStacked ? 'h-[19px]' : 'h-5',
              isCompactIconOnly ? 'w-5 justify-center px-0' : 'px-1',
              openTarget?.key === 'manage'
                ? 'bg-black/[0.08] text-zinc-950'
                : showOverflowBadge
                  ? 'text-zinc-600 hover:bg-black/[0.06] hover:text-zinc-950'
                  : 'text-zinc-500 hover:bg-black/[0.06] hover:text-zinc-900',
            )
          : cn(
              'h-6 px-1.5 hover:bg-indigo-950/[0.06] hover:text-indigo-950',
              openTarget?.key === 'manage'
                ? 'bg-indigo-950/[0.08] text-indigo-950'
                : 'text-indigo-700/80',
            ),
      )}
    >
      <Paperclip className="h-3 w-3 shrink-0" />
      {showOverflowBadge ? (
        <span className="tabular-nums">+{overflowCount}</span>
      ) : (
        !iconOnly && <span className="hidden sm:inline">附件</span>
      )}
    </button>
  );

  return (
    <div
      ref={containerRef}
      className={cn(
        isStacked
          ? 'flex w-full min-w-0 flex-col gap-[1px]'
          : cn('flex items-center gap-0.5', compact ? 'flex-wrap' : 'shrink-0'),
      )}
      data-testid="work-attachment-slots"
      data-work-attachment-slots={workId}
    >
      {isStacked ? (
        <>
          <div
            className={cn(
              'flex w-full min-w-0 items-center gap-0.5',
              !footerLeading && '-ml-1',
              visibleCapsules.length > 0 && 'pb-[2px]',
            )}
          >
            {footerLeading}
            {manageButton}
            {footerTrailing}
          </div>
          {visibleCapsules.map((cap) => (
            <div key={cap.artifactId} className="-mx-1 flex min-w-0 items-center">
              {renderCapsule(cap)}
            </div>
          ))}
        </>
      ) : (
        <>
          {visibleCapsules.map((cap, idx) => (
            <span key={cap.artifactId} className="inline-flex items-center">
              {idx > 0 && (
                <span
                  aria-hidden="true"
                  className={cn('mx-1', compact ? 'text-zinc-300' : 'text-indigo-300/80')}
                >
                  ·
                </span>
              )}
              {renderCapsule(cap)}
            </span>
          ))}
          {manageButton}
        </>
      )}

      {openTarget && (
        <Popover
          open
          onOpenChange={(next) => {
            if (!next) setOpenTarget(null);
          }}
        >
          <PopoverAnchor asChild>
            <span
              aria-hidden="true"
              className="pointer-events-none fixed"
              style={{
                left: openTarget.rect.left,
                top: openTarget.rect.top,
                width: openTarget.rect.width,
                height: openTarget.rect.height,
              }}
            />
          </PopoverAnchor>
          <PopoverContent
            key={openTarget.key}
            align="start"
            sideOffset={6}
            onClick={(e) => e.stopPropagation()}
            onCloseAutoFocus={(e) => e.preventDefault()}
            onPointerDownOutside={(e) => {
              const targetEl = e.target as HTMLElement | null;
              if (
                targetEl &&
                containerRef.current?.contains(targetEl) &&
                targetEl.closest('[data-work-slot-trigger]')
              ) {
                e.preventDefault();
              }
            }}
            className="w-[min(360px,calc(100vw-1.5rem))] p-3"
          >
            <ArtifactQuickPopoverContent
              target={{
                kind: 'work',
                worksheetId,
                worksheetName,
                workId,
                workName,
                focusArtifactId: openTarget.focusArtifactId,
              }}
              onClose={() => setOpenTarget(null)}
              onRequestCreate={(req) => setCreateReq(req)}
              onRequestCreateVersion={(art) => setVersionTarget(art)}
              onRequestAddLocation={(art) => setLocationTarget(art)}
              onRequestAttachFile={(art) => setAttachFileTarget(art)}
              onRequestPreview={(p) => setPreviewTarget(p)}
            />
          </PopoverContent>
        </Popover>
      )}

      {createReq && (
        <CreateArtifactModal
          open
          onOpenChange={(o) => {
            if (!o) setCreateReq(null);
          }}
          scope={createReq.scope}
          scopeLabel={createReq.scopeLabel}
          scopeTags={createReq.scopeTags}
          defaultName={createReq.defaultName}
          worksheetId={createReq.worksheetId}
        />
      )}

      {versionTarget && (
        <CreateVersionModal
          open
          onOpenChange={(o) => {
            if (!o) setVersionTarget(null);
          }}
          artifact={versionTarget}
        />
      )}

      {locationTarget?.latestVersion && (
        <LocationFormModal
          open
          onOpenChange={(o) => {
            if (!o) setLocationTarget(null);
          }}
          target={{
            mode: 'create',
            artifact: locationTarget,
            versionId: locationTarget.latestVersion.id,
            versionNumber: locationTarget.latestVersion.versionNumber,
          }}
        />
      )}

      {attachFileTarget?.latestVersion && (
        <AttachFileToVersionModal
          open
          onOpenChange={(o) => {
            if (!o) setAttachFileTarget(null);
          }}
          target={{
            artifact: attachFileTarget,
            versionId: attachFileTarget.latestVersion.id,
            versionNumber: attachFileTarget.latestVersion.versionNumber,
          }}
        />
      )}

      <FilePreviewModal
        open={Boolean(previewTarget)}
        onOpenChange={(o) => {
          if (!o) setPreviewTarget(null);
        }}
        target={previewTarget}
      />
    </div>
  );
}

export function WorkBannerRow({
  work,
  colSpan,
  taskCount,
  doneCount,
  hasStages,
  collapsed,
  dragEnabled,
  isEmptyPending,
  onToggleCollapse,
  onRename,
  onAddSegment,
  onUngroup,
}: {
  work: Work;
  colSpan: number;
  taskCount: number;
  doneCount: number;
  hasStages: boolean;
  collapsed: boolean;
  dragEnabled: boolean;
  isEmptyPending: boolean;
  onToggleCollapse: () => void;
  onRename: (newName: string) => Promise<void>;
  onAddSegment: () => void;
  onUngroup: () => void;
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: `work-drop:${work.id}`,
    disabled: !dragEnabled,
  });

  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState(work.name);
  const [savingName, setSavingName] = useState(false);
  const isComposingRef = useRef(false);
  const renameInputRef = useRef<HTMLTextAreaElement | null>(null);
  const skipMenuCloseFocusRef = useRef(false);

  useEffect(() => {
    if (!renaming) {
      setNameDraft(work.name);
    }
  }, [work.name, renaming]);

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
        ? `已完成 ${doneCount}/${taskCount}`
        : `共 ${taskCount} 条`;

  const progressPct = taskCount > 0 && hasStages ? Math.round((doneCount / taskCount) * 100) : 0;

  return (
    <tr
      ref={setNodeRef}
      data-testid={`work-banner-${work.id}`}
      data-work-banner={work.id}
      className={cn(
        'h-[38px] border-b border-indigo-200/70 bg-indigo-50/40 transition-colors',
        isOver && 'bg-sky-100/70 ring-2 ring-inset ring-sky-400',
      )}
    >
      <td colSpan={colSpan} className="p-0 align-middle">
        <div
          className="sticky left-0 flex min-h-[38px] items-center justify-start gap-2 px-2.5 py-1"
          style={{ width: 'min(100%, var(--ws-scroll-w, 100%))' }}
        >
          {/* 左侧：色条 + 折叠箭头 + 作品名 + 紧凑进度统计 */}
          <div className="flex min-w-0 shrink items-center gap-1.5">
            <span aria-hidden="true" className="h-4 w-1 shrink-0 rounded-full bg-indigo-500/85" />

            <button
              type="button"
              onClick={onToggleCollapse}
              aria-label={collapsed ? `展开作品 ${work.name}` : `折叠作品 ${work.name}`}
              aria-expanded={!collapsed}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-800 cursor-pointer"
            >
              {collapsed ? (
                <ChevronRight className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>

            {renaming ? (
              <textarea
                ref={renameInputRef}
                rows={2}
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
                className="min-h-[30px] w-[min(480px,55vw)] resize-none rounded border border-sky-500 bg-white px-2 py-1 text-[13px] font-semibold leading-snug text-slate-900 shadow-sm outline-none"
              />
            ) : (
              <button
                type="button"
                onDoubleClick={() => setRenaming(true)}
                title={`${work.name}（双击重命名）`}
                className="min-w-0 truncate text-left text-[13px] font-semibold text-slate-800 hover:text-indigo-700 cursor-text"
              >
                {work.name}
              </button>
            )}

            {/* 进度统计（无框纯文本 + 极简细线进度条） */}
            <span
              data-testid={`work-progress-${work.id}`}
              className="inline-flex shrink-0 items-center gap-1.5 pl-1 text-[11px] font-medium text-slate-500"
            >
              {hasStages && taskCount > 0 && (
                <span className="hidden h-[3px] w-10 overflow-hidden bg-slate-200/80 sm:inline-block">
                  <span
                    className={cn(
                      'block h-full transition-all',
                      progressPct === 100 ? 'bg-emerald-500' : 'bg-sky-500',
                    )}
                    style={{ width: `${progressPct}%` }}
                  />
                </span>
              )}
              <span className="tabular-nums">{progressText}</span>
            </span>

            {isOver && (
              <span className="hidden text-[11px] font-medium text-sky-700 sm:inline">
                松开移入此作品
              </span>
            )}
          </div>

          {/* 右侧：作品共用附件槽位 + 添加分段 + 菜单 */}
          <div className="flex shrink-0 items-center gap-1">
            <WorkAttachmentSlots
              worksheetId={work.worksheetId}
              workId={work.id}
              workName={work.name}
            />

            <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-slate-200" />

            <button
              type="button"
              onClick={onAddSegment}
              aria-label={`在 ${work.name} 下添加分段`}
              className="inline-flex h-6 items-center gap-1 rounded-[2px] px-1.5 text-[11px] font-medium text-slate-600 transition-colors hover:bg-slate-200/60 hover:text-slate-950 cursor-pointer"
            >
              <Plus className="h-3 w-3" />
              <span>添加分段</span>
            </button>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={`作品操作 ${work.name}`}
                  className="flex h-6 w-6 items-center justify-center rounded text-slate-400 transition-colors hover:bg-slate-200/70 hover:text-slate-800 cursor-pointer"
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
                  <Pencil className="h-3.5 w-3.5 text-slate-400" />
                  重命名作品
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={onToggleCollapse}>
                  {collapsed ? (
                    <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                  )}
                  {collapsed ? '展开分段' : '折叠分段'}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={onUngroup}>
                  <Unlink className="h-3.5 w-3.5 text-slate-400" />
                  {isEmptyPending ? '关闭空作品横幅' : '解散分组（移出任务）'}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </td>
    </tr>
  );
}

/** 作品末尾原地添加分段行（回车连续录入） */
export function InlineAddSegmentRow({
  workName,
  colSpan,
  pending,
  onSubmit,
  onCancel,
}: {
  workName: string;
  colSpan: number;
  pending: boolean;
  onSubmit: (title: string) => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);
  const isComposingRef = useRef(false);

  useEffect(() => {
    requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
  }, []);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) return;
    onSubmit(trimmed);
    setTitle('');
    requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
  };

  return (
    <tr
      data-testid="inline-add-segment-row"
      className="h-9 border-b border-indigo-200/80 bg-indigo-50/40"
    >
      <td className="sticky left-0 z-20 h-9 w-10 min-w-10 border-r border-slate-200/80 bg-indigo-50/80 text-center text-indigo-500">
        <Plus className="mx-auto h-3.5 w-3.5" />
      </td>
      <td colSpan={colSpan - 1} className="h-9 p-0 align-middle">
        <form
          onSubmit={handleSubmit}
          className="sticky left-[40px] flex h-9 w-full max-w-lg items-center gap-1.5 px-2"
        >
          <input
            ref={inputRef}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onCompositionStart={() => {
              isComposingRef.current = true;
            }}
            onCompositionEnd={() => {
              isComposingRef.current = false;
            }}
            onKeyDown={(e) => {
              if (isComposingRef.current || e.nativeEvent.isComposing) return;
              if (e.key === 'Escape') {
                e.preventDefault();
                onCancel();
              }
            }}
            placeholder={`在「${workName}」下添加分段（如 0-36:37，回车连续添加）`}
            aria-label={`为 ${workName} 添加分段`}
            className="h-7 min-w-0 flex-1 rounded border border-indigo-300 bg-white px-2 text-[13px] text-slate-900 placeholder:text-slate-400 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
            maxLength={200}
          />
          <Button
            type="submit"
            size="sm"
            className="h-7 px-2.5 text-xs"
            disabled={pending || !title.trim()}
          >
            添加
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-xs"
            onClick={onCancel}
          >
            完成
          </Button>
        </form>
      </td>
    </tr>
  );
}
