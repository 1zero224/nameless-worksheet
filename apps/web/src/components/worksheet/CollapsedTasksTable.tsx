import {
  type ColumnConfig,
  getEffectiveStageCell,
  PRIORITY_LABELS,
  PUBLISH_STATUS_LABELS,
  STAGE_STATUS_LABELS,
  type TaskDetail,
  type Work,
  type Worksheet,
  type WorksheetArtifactSummary,
} from '@nw/shared';
import { ChevronDown, ChevronRight, ExternalLink, FileDown, Paperclip } from 'lucide-react';
import { Fragment, useMemo, useState } from 'react';
import { isSafeExternalUrl } from '@/components/artifact/utils.js';
import { STAGE_MISSING_STYLE, STAGE_STATUS_STYLES } from '@/components/ui/colors.js';
import { Button, cn } from '@/components/ui/primitives.js';
import { isSystemColumnHidden } from '@/components/worksheet/FieldVisibilityPopover.js';
import { WorkAttachmentSlots } from '@/components/worksheet/WorkBannerRow.js';

interface TableColumnDef {
  id: string;
  name: string;
  width: number;
  kind: 'title' | 'stage' | 'priority' | 'publish' | 'files' | 'divisionNote' | 'custom';
  columnConfig?: ColumnConfig;
}

type CollapsedDisplayBlock =
  | { kind: 'standalone'; key: string; tasks: TaskDetail[] }
  | { kind: 'work'; key: string; work: Work; tasks: TaskDetail[] };

export function CollapsedTasksTable({
  worksheet,
  columns,
  tasks,
  workMap,
  userMap,
  artifactSummary,
  onUnpublish,
  onOpenDetail,
  maxHeightClass = 'max-h-[42vh]',
  emptyText = '暂无符合当前筛选条件的任务',
}: {
  worksheet: Worksheet;
  columns: ColumnConfig[];
  tasks: TaskDetail[];
  workMap: Map<string, Work>;
  userMap: Map<string, string>;
  artifactSummary: WorksheetArtifactSummary;
  onUnpublish: (taskId: string) => void;
  onOpenDetail: (taskId: string) => void;
  maxHeightClass?: string;
  emptyText?: string;
}) {
  const [collapsedWorkIds, setCollapsedWorkIds] = useState<Set<string>>(() => new Set());

  const columnDefs = useMemo<TableColumnDef[]>(() => {
    const sys = worksheet.systemColumns ?? {};
    const defs: TableColumnDef[] = [
      {
        id: 'title',
        name: '标题 / 分段',
        width: sys.title?.width ?? 220,
        kind: 'title',
      },
    ];

    for (const col of columns) {
      if (col.hidden) continue;
      defs.push({
        id: col.id,
        name: col.name,
        width: col.width,
        kind: col.type === 'stage' ? 'stage' : 'custom',
        columnConfig: col,
      });
    }

    if (!isSystemColumnHidden(sys, 'priority')) {
      defs.push({
        id: 'priority',
        name: '优先级',
        width: sys.priority?.width ?? 92,
        kind: 'priority',
      });
    }

    if (!isSystemColumnHidden(sys, 'publish')) {
      defs.push({
        id: 'publish',
        name: '发布信息',
        width: sys.publish?.width ?? 148,
        kind: 'publish',
      });
    }

    if (!isSystemColumnHidden(sys, 'files')) {
      defs.push({
        id: 'files',
        name: '文件',
        width: sys.files?.width ?? 92,
        kind: 'files',
      });
    }

    if (!isSystemColumnHidden(sys, 'divisionNote')) {
      defs.push({
        id: 'divisionNote',
        name: '分工说明',
        width: sys.divisionNote?.width ?? 170,
        kind: 'divisionNote',
      });
    }

    return defs;
  }, [worksheet.systemColumns, columns]);

  const blocks = useMemo<CollapsedDisplayBlock[]>(() => {
    const result: CollapsedDisplayBlock[] = [];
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
        const last = result[result.length - 1];
        if (last && last.kind === 'standalone') {
          last.tasks.push(task);
        } else {
          result.push({
            kind: 'standalone',
            key: `standalone-${result.length}`,
            tasks: [task],
          });
        }
      } else if (!emittedWorkIds.has(task.workId)) {
        emittedWorkIds.add(task.workId);
        const work = workMap.get(task.workId) ?? {
          id: task.workId,
          worksheetId: worksheet.id,
          name: '未命名作品',
          createdAt: '',
          updatedAt: '',
        };
        result.push({
          kind: 'work',
          key: `work-${work.id}`,
          work,
          tasks: tasksByWorkId.get(task.workId) ?? [],
        });
      }
    }
    return result;
  }, [tasks, workMap, worksheet.id]);

  const toggleWork = (workId: string) => {
    setCollapsedWorkIds((prev) => {
      const next = new Set(prev);
      if (next.has(workId)) next.delete(workId);
      else next.add(workId);
      return next;
    });
  };

  if (tasks.length === 0) {
    return (
      <div className="border-t border-black/[0.06] bg-white px-3 py-3 text-center text-xs text-zinc-400">
        {emptyText}
      </div>
    );
  }

  const totalColCount = columnDefs.length + 1;

  const renderTaskRow = (task: TaskDetail) => (
    <tr
      key={task.id}
      className="group border-b border-black/[0.06] bg-white text-xs text-zinc-800 transition-colors hover:bg-black/[0.015]"
    >
      {columnDefs.map((col) => {
        if (col.kind === 'title') {
          return (
            <td
              key={col.id}
              style={{ width: col.width, minWidth: Math.min(col.width, 160), maxWidth: col.width }}
              className="border-r border-black/[0.06] bg-white px-2.5 py-1.5 align-middle group-hover:bg-[#fafafa] sm:sticky sm:left-0 sm:z-[1]"
            >
              <button
                type="button"
                onClick={() => onOpenDetail(task.id)}
                title={task.title}
                className="block w-full truncate text-left font-medium text-zinc-900 hover:text-blue-600 cursor-pointer"
              >
                {task.title}
              </button>
            </td>
          );
        }

        if (col.kind === 'stage' && col.columnConfig) {
          const stageCell = getEffectiveStageCell(task, col.columnConfig.id);
          const isMissing = stageCell.status === 'not_started' && stageCell.assignees.length === 0;
          const style = isMissing ? STAGE_MISSING_STYLE : STAGE_STATUS_STYLES[stageCell.status];
          const names = stageCell.assignees.map((a) =>
            a.type === 'user' ? (userMap.get(a.userId) ?? '未知用户') : a.name,
          );
          const assigneesText =
            names.length <= 2 ? names.join('、') : `${names[0]}、${names[1]} +${names.length - 2}`;
          const badge = artifactSummary.stageBadges[`${task.id}:${col.columnConfig.id}`] ?? null;

          let primaryText = assigneesText;
          if (!primaryText) {
            primaryText =
              stageCell.status === 'na'
                ? STAGE_STATUS_LABELS.na
                : stageCell.status === 'not_started'
                  ? '空缺'
                  : STAGE_STATUS_LABELS[stageCell.status];
          }

          return (
            <td
              key={col.id}
              style={{ width: col.width, minWidth: Math.min(col.width, 110), maxWidth: col.width }}
              className={cn(
                'border-r border-black/[0.06] px-2 py-1.5 align-middle transition-colors',
                style.fill,
              )}
            >
              <div className="flex min-w-0 items-center justify-between gap-1">
                <div className="flex min-w-0 items-center gap-1.5 truncate">
                  <span
                    className={cn('truncate', style.text)}
                    title={
                      [assigneesText || primaryText, stageCell.note].filter(Boolean).join(' · ') ||
                      undefined
                    }
                  >
                    {primaryText}
                  </span>
                  {stageCell.note && (
                    <span className="truncate text-[11px] text-zinc-500" title={stageCell.note}>
                      {stageCell.note}
                    </span>
                  )}
                </div>
                {badge && (
                  <button
                    type="button"
                    onClick={() => onOpenDetail(task.id)}
                    title={`${col.name}：${badge.label}（点击查看详情）`}
                    className="inline-flex shrink-0 items-center gap-0.5 rounded-[2px] bg-black/[0.05] px-1 py-0.5 text-[10px] font-medium text-zinc-600 hover:bg-black/[0.1] hover:text-zinc-900 cursor-pointer"
                  >
                    {badge.kind === 'r2' ? (
                      <FileDown className="h-2.5 w-2.5" />
                    ) : (
                      <Paperclip className="h-2.5 w-2.5" />
                    )}
                    <span className="tabular-nums">{badge.label}</span>
                  </button>
                )}
              </div>
            </td>
          );
        }

        if (col.kind === 'priority') {
          const pColor =
            task.priority === 'urgent'
              ? 'text-red-700'
              : task.priority === 'high'
                ? 'text-amber-700'
                : 'text-zinc-500';
          const dotColor =
            task.priority === 'urgent'
              ? 'bg-red-600'
              : task.priority === 'high'
                ? 'bg-amber-500'
                : null;
          return (
            <td
              key={col.id}
              style={{ width: col.width, minWidth: 72, maxWidth: col.width }}
              className="border-r border-black/[0.06] px-2.5 py-1.5 align-middle"
            >
              <span className={cn('inline-flex items-center gap-1.5 truncate', pColor)}>
                {dotColor && <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', dotColor)} />}
                <span>{PRIORITY_LABELS[task.priority]}</span>
              </span>
            </td>
          );
        }

        if (col.kind === 'publish') {
          const isPublished = task.publishStatus === 'published';
          const hasSafeUrl = Boolean(task.publishUrl && isSafeExternalUrl(task.publishUrl));
          return (
            <td
              key={col.id}
              style={{ width: col.width, minWidth: 120, maxWidth: col.width }}
              className="border-r border-black/[0.06] px-2.5 py-1.5 align-middle"
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <span
                  className={cn(
                    'h-1.5 w-1.5 shrink-0 rounded-full',
                    isPublished ? 'bg-emerald-500' : 'bg-zinc-400',
                  )}
                />
                <span
                  className={cn(
                    'truncate tabular-nums',
                    isPublished ? 'text-emerald-700' : 'text-zinc-600',
                  )}
                >
                  {isPublished && task.publishedAt
                    ? `${PUBLISH_STATUS_LABELS.published} · ${task.publishedAt}`
                    : PUBLISH_STATUS_LABELS[task.publishStatus]}
                </span>
                {hasSafeUrl && task.publishUrl && (
                  <a
                    href={task.publishUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label="打开发布链接"
                    className="shrink-0 text-blue-600 hover:underline"
                  >
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            </td>
          );
        }

        if (col.kind === 'files') {
          const count = artifactSummary.taskCounts[task.id] ?? 0;
          return (
            <td
              key={col.id}
              style={{ width: col.width, minWidth: 72, maxWidth: col.width }}
              className="border-r border-black/[0.06] px-2.5 py-1.5 align-middle"
            >
              {count > 0 ? (
                <button
                  type="button"
                  onClick={() => onOpenDetail(task.id)}
                  className="truncate text-zinc-900 hover:text-blue-600 cursor-pointer tabular-nums"
                >
                  {count} 个资源
                </button>
              ) : (
                <span className="text-zinc-300">-</span>
              )}
            </td>
          );
        }

        if (col.kind === 'divisionNote') {
          return (
            <td
              key={col.id}
              style={{ width: col.width, minWidth: 120, maxWidth: col.width }}
              className="border-r border-black/[0.06] px-2.5 py-1.5 align-middle"
            >
              <span className="block truncate text-zinc-600" title={task.divisionNote || undefined}>
                {task.divisionNote}
              </span>
            </td>
          );
        }

        // 自定义列（text / date / link）
        const raw = task.customValues[col.id] ?? '';
        const isLinkCol = col.columnConfig?.type === 'link';
        const isSafeLink = isLinkCol && raw && isSafeExternalUrl(raw);
        return (
          <td
            key={col.id}
            style={{ width: col.width, minWidth: Math.min(col.width, 100), maxWidth: col.width }}
            className="border-r border-black/[0.06] px-2.5 py-1.5 align-middle"
          >
            {isSafeLink ? (
              <a
                href={raw}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex max-w-full items-center gap-1 truncate text-blue-600 hover:underline"
                title={raw}
              >
                <span className="truncate">{raw}</span>
                <ExternalLink className="h-3 w-3 shrink-0" />
              </a>
            ) : (
              <span className="block truncate text-zinc-700" title={raw || undefined}>
                {raw}
              </span>
            )}
          </td>
        );
      })}

      <td className="w-[136px] min-w-[136px] bg-white px-2 py-1 align-middle group-hover:bg-[#fafafa] sm:sticky sm:right-0 sm:z-[1] sm:border-l sm:border-black/[0.06]">
        <div className="flex items-center justify-end gap-1">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 px-2 text-[11px]"
            onClick={() => onUnpublish(task.id)}
          >
            改为未发布
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 px-2 text-[11px]"
            onClick={() => onOpenDetail(task.id)}
          >
            详情
          </Button>
        </div>
      </td>
    </tr>
  );

  return (
    <div
      className={cn('w-full overflow-auto border-t border-black/[0.06] bg-white', maxHeightClass)}
    >
      <table className="w-full min-w-max border-collapse text-left text-xs">
        <thead className="sticky top-0 z-10 bg-[#fafafa] text-[11px] font-medium text-zinc-500 shadow-[inset_0_-1px_0_rgba(0,0,0,0.08)]">
          <tr>
            {columnDefs.map((col, idx) => (
              <th
                key={col.id}
                scope="col"
                style={{
                  width: col.width,
                  minWidth: idx === 0 ? Math.min(col.width, 160) : Math.min(col.width, 72),
                  maxWidth: col.width,
                }}
                className={cn(
                  'h-8 border-r border-black/[0.06] bg-[#fafafa] px-2.5 font-medium whitespace-nowrap',
                  idx === 0 && 'sm:sticky sm:left-0 sm:z-20',
                )}
              >
                <span className="block truncate">{col.name}</span>
              </th>
            ))}
            <th
              scope="col"
              className="h-8 w-[136px] min-w-[136px] bg-[#fafafa] px-2.5 text-right font-medium whitespace-nowrap sm:sticky sm:right-0 sm:z-20 sm:border-l sm:border-black/[0.06]"
            >
              操作
            </th>
          </tr>
        </thead>
        <tbody>
          {blocks.map((block) => {
            if (block.kind === 'standalone') {
              return (
                <Fragment key={block.key}>
                  {block.tasks.map((task) => renderTaskRow(task))}
                </Fragment>
              );
            }

            const isCollapsed = collapsedWorkIds.has(block.work.id);
            const capsules = artifactSummary.workCapsules[block.work.id] ?? [];

            return (
              <Fragment key={block.key}>
                <tr className="border-y border-indigo-200/70 bg-[#F4F6FF]">
                  <td colSpan={totalColCount} className="p-0">
                    <div className="sticky left-0 flex w-fit max-w-full items-center gap-1.5 px-2.5 py-1.5">
                      <span aria-hidden="true" className="h-3.5 w-[3px] shrink-0 bg-indigo-500" />
                      <button
                        type="button"
                        onClick={() => toggleWork(block.work.id)}
                        aria-label={
                          isCollapsed
                            ? `展开作品 ${block.work.name}`
                            : `折叠作品 ${block.work.name}`
                        }
                        aria-expanded={!isCollapsed}
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] text-indigo-600/80 transition-colors hover:bg-indigo-200/50 hover:text-indigo-950 cursor-pointer"
                      >
                        {isCollapsed ? (
                          <ChevronRight className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <span
                        className="truncate text-xs font-semibold text-indigo-950"
                        title={block.work.name}
                      >
                        {block.work.name}
                      </span>
                      <span className="shrink-0 text-[11px] font-medium text-indigo-700/80 tabular-nums">
                        共 {block.tasks.length} 条
                      </span>
                      {capsules.length > 0 && (
                        <WorkAttachmentSlots
                          worksheetId={worksheet.id}
                          worksheetName={worksheet.name}
                          workId={block.work.id}
                          workName={block.work.name}
                          capsules={capsules}
                        />
                      )}
                    </div>
                  </td>
                </tr>
                {!isCollapsed && block.tasks.map((task) => renderTaskRow(task))}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
