import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {
  arrayMove,
  horizontalListSortingStrategy,
  SortableContext,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { type Permission, ROLE_LABELS, type WorksheetSummary } from '@nw/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  BarChart3,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileText,
  FolderKanban,
  HardDrive,
  Kanban,
  LogOut,
  MoreHorizontal,
  Pencil,
  Plus,
  Settings,
  Table2,
  Trash2,
  Users,
} from 'lucide-react';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { apiFetch } from '@/api/client.js';
import { queryKeys } from '@/api/keys.js';
import { useMe } from '@/app/AuthContext.js';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/overlays.js';
import { cn } from '@/components/ui/primitives.js';
import {
  CreateWorksheetModal,
  DeleteWorksheetDialog,
  EditWorksheetModal,
} from '@/components/worksheet/WorksheetFormModal.js';
import { useRealtimeScope, useRealtimeStatus } from '@/realtime/context.js';

interface AdminMenuItem {
  to: string;
  label: string;
  icon: ReactNode;
  permission?: Permission;
}

const ADMIN_MENU_ITEMS: AdminMenuItem[] = [
  {
    to: '/admin/users',
    label: '用户与邀请',
    icon: <Users className="h-3.5 w-3.5 shrink-0 text-zinc-400" strokeWidth={1.75} />,
    permission: 'users.manage',
  },
  {
    to: '/admin/storage',
    label: '存储',
    icon: <HardDrive className="h-3.5 w-3.5 shrink-0 text-zinc-400" strokeWidth={1.75} />,
    permission: 'storage.manage',
  },
  {
    to: '/admin/realtime',
    label: '实时通道诊断',
    icon: <Activity className="h-3.5 w-3.5 shrink-0 text-zinc-400" strokeWidth={1.75} />,
    permission: 'diag.realtime',
  },
];

interface TopBarSlotsContextValue {
  rightEl: HTMLDivElement | null;
}

const TopBarSlotsContext = createContext<TopBarSlotsContextValue>({
  rightEl: null,
});

export function TopBarRightSlot({ children }: { children: ReactNode }) {
  const { rightEl } = useContext(TopBarSlotsContext);
  if (!rightEl) return null;
  return createPortal(children, rightEl);
}

function avatarInitial(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return 'U';
  const chars = [...trimmed];
  return (chars[0] ?? 'U').toUpperCase();
}

function SortableTopWorksheetTab({
  ws,
  isActive,
  onEdit,
  onDelete,
}: {
  ws: WorksheetSummary;
  isActive: boolean;
  onEdit: (ws: WorksheetSummary) => void;
  onDelete: (ws: WorksheetSummary) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: ws.id,
  });
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition: transition ?? 'transform 200ms cubic-bezier(0.2, 0, 0, 1)',
      }}
      {...attributes}
      {...listeners}
      data-active-tab={isActive && !isDragging ? 'true' : undefined}
      className={cn(
        'group relative flex h-full shrink-0 items-center select-none transition-colors duration-150',
        !isActive && 'text-zinc-500 hover:text-zinc-950',
        isActive && 'text-zinc-950',
        isDragging && 'z-30 opacity-90 shadow-md ring-1 ring-black/15 bg-white',
      )}
    >
      <NavLink
        to={`/worksheets/${ws.id}`}
        className={cn(
          'relative z-10 flex h-full items-center pl-2.5 pr-6 text-sm transition-colors duration-150',
          isActive ? 'font-semibold text-zinc-950' : 'text-zinc-500 group-hover:text-zinc-950',
        )}
      >
        <span data-tab-label className="max-w-[132px] truncate">
          {ws.name}
        </span>
      </NavLink>

      {/* 固定占位渐显操作按钮，悬停不挤压相邻标签 */}
      <div
        className={cn(
          'absolute right-1 z-20 flex items-center transition-opacity duration-150',
          isActive || menuOpen
            ? 'opacity-100'
            : 'pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100',
        )}
      >
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`工作表操作 ${ws.name}`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              className="flex h-5 w-5 items-center justify-center rounded-[2px] text-zinc-400 transition-colors hover:bg-black/[0.06] hover:text-zinc-800 cursor-pointer"
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-[144px]">
            <DropdownMenuItem
              onSelect={() => {
                onEdit(ws);
              }}
            >
              <Pencil className="h-3.5 w-3.5 text-zinc-400" />
              重命名
            </DropdownMenuItem>
            <DropdownMenuItem
              variant="destructive"
              onSelect={() => {
                onDelete(ws);
              }}
            >
              <Trash2 className="h-3.5 w-3.5" />
              删除工作表
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

export function AppShell() {
  const { data: me } = useMe();
  const { status } = useRealtimeStatus();
  const [createOpen, setCreateOpen] = useState(false);
  const [editingWs, setEditingWs] = useState<WorksheetSummary | null>(null);
  const [deletingWs, setDeletingWs] = useState<WorksheetSummary | null>(null);
  const [rightSlotEl, setRightSlotEl] = useState<HTMLDivElement | null>(null);
  const navRef = useRef<HTMLElement | null>(null);
  const [tabScroll, setTabScroll] = useState({ left: false, right: false });
  const [indicator, setIndicator] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false,
  });

  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const { data: worksheets = [] } = useQuery<WorksheetSummary[]>({
    queryKey: queryKeys.worksheets,
    queryFn: () => apiFetch<WorksheetSummary[]>('/api/worksheets'),
    enabled: Boolean(me),
  });

  const hasMe = Boolean(me);
  const topbarTabsSignature = worksheets
    .filter((w) => w.placement !== 'docs')
    .map((w) => `${w.id}:${w.name}`)
    .join('|');

  const syncIndicator = useCallback(() => {
    const nav = navRef.current;
    if (!nav) return;
    const activeEl = nav.querySelector<HTMLElement>('[data-active-tab="true"]');
    if (!activeEl) {
      setIndicator((prev) => (prev.ready ? { ...prev, ready: false } : prev));
      return;
    }
    const labelEl = activeEl.querySelector<HTMLElement>('[data-tab-label]');
    const targetEl = labelEl ?? activeEl;
    const navRect = nav.getBoundingClientRect();
    const targetRect = targetEl.getBoundingClientRect();
    const inset = labelEl ? 0 : 8;
    const nextLeft = targetRect.left - navRect.left + nav.scrollLeft + inset;
    const nextWidth = Math.max(0, targetRect.width - inset * 2);
    setIndicator((prev) =>
      prev.ready && Math.abs(prev.left - nextLeft) < 0.5 && Math.abs(prev.width - nextWidth) < 0.5
        ? prev
        : { left: nextLeft, width: nextWidth, ready: true },
    );
  }, []);

  useLayoutEffect(() => {
    syncIndicator();
  });

  const updateTabScroll = useCallback(() => {
    const el = navRef.current;
    if (!el) return;
    const left = el.scrollLeft > 2;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setTabScroll((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);

  const scrollTabsBy = useCallback((direction: -1 | 1) => {
    const el = navRef.current;
    if (!el) return;
    const step = Math.max(180, Math.round(el.clientWidth * 0.6));
    el.scrollBy({ left: direction * step, behavior: 'smooth' });
  }, []);

  useEffect(() => {
    if (!hasMe) return;
    const el = navRef.current;
    if (!el) return;
    const handleWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return;
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || e.deltaY === 0) return;
      e.preventDefault();
      const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      el.scrollLeft += delta;
    };
    const handleScroll = () => updateTabScroll();
    const ro = new ResizeObserver(() => {
      updateTabScroll();
      syncIndicator();
    });
    ro.observe(el);
    el.addEventListener('wheel', handleWheel, { passive: false });
    el.addEventListener('scroll', handleScroll, { passive: true });
    updateTabScroll();
    syncIndicator();
    return () => {
      ro.disconnect();
      el.removeEventListener('wheel', handleWheel);
      el.removeEventListener('scroll', handleScroll);
    };
  }, [hasMe, updateTabScroll, syncIndicator]);

  // 工作表增删改名后同步边缘渐隐与翻页箭头状态
  useEffect(() => {
    if (!hasMe) return;
    void topbarTabsSignature;
    const rafId = requestAnimationFrame(() => updateTabScroll());
    return () => cancelAnimationFrame(rafId);
  }, [hasMe, topbarTabsSignature, updateTabScroll]);

  const reorderWsMutation = useMutation({
    mutationFn: (orderedIds: string[]) =>
      apiFetch<WorksheetSummary[]>('/api/worksheets/reorder', {
        method: 'PUT',
        body: { orderedIds },
      }),
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKeys.worksheets, updated);
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.worksheets });
    },
  });

  const logoutMutation = useMutation({
    mutationFn: () => apiFetch('/api/auth/logout', { method: 'POST' }),
    onSuccess: () => {
      queryClient.clear();
      navigate('/login', { replace: true });
    },
  });

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  useRealtimeScope(me ? { type: 'project', id: me.project.id } : null, {
    onEvent: (ev) => {
      if (ev.type === 'worksheet.changed') {
        void queryClient.invalidateQueries({ queryKey: queryKeys.worksheets });
        void queryClient.invalidateQueries({ queryKey: queryKeys.board });
      } else if (ev.type === 'board_columns.changed') {
        void queryClient.invalidateQueries({ queryKey: queryKeys.boardColumns });
        void queryClient.invalidateQueries({ queryKey: queryKeys.board });
      } else if (ev.type === 'user.updated') {
        void queryClient.invalidateQueries({ queryKey: queryKeys.users });
        void queryClient.invalidateQueries({ queryKey: queryKeys.me });
      } else if (ev.type === 'artifact.changed') {
        void queryClient.invalidateQueries({ queryKey: queryKeys.docsAll });
        void queryClient.invalidateQueries({ queryKey: queryKeys.docsChangeLogs });
      } else if (ev.type === 'board.task_changed') {
        void queryClient.invalidateQueries({ queryKey: queryKeys.stageAssigneeStats });
      }
    },
    onResync: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.worksheets });
      void queryClient.invalidateQueries({ queryKey: queryKeys.boardColumns });
      void queryClient.invalidateQueries({ queryKey: queryKeys.users });
      void queryClient.invalidateQueries({ queryKey: queryKeys.stageAssigneeStats });
    },
  });

  if (!me) return null;

  const visibleAdminItems = ADMIN_MENU_ITEMS.filter(
    (item) => !item.permission || me.permissions.includes(item.permission),
  );

  const topbarWorksheets = worksheets.filter((w) => w.placement !== 'docs');
  const docsWorksheets = worksheets.filter((w) => w.placement === 'docs');

  const isBoardActive = location.pathname === '/';
  const isDocsActive = location.pathname === '/docs';
  const isWorkloadActive = location.pathname === '/workload';
  const isCanvasPage =
    isBoardActive || isDocsActive || /^\/worksheets\/[^/]+/.test(location.pathname);

  const handleTabsDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = topbarWorksheets.findIndex((w) => w.id === active.id);
    const newIndex = topbarWorksheets.findIndex((w) => w.id === over.id);
    if (oldIndex === -1 || newIndex === -1) return;
    const reorderedTopbar = arrayMove(topbarWorksheets, oldIndex, newIndex);
    queryClient.setQueryData(queryKeys.worksheets, [...reorderedTopbar, ...docsWorksheets]);
    reorderWsMutation.mutate(reorderedTopbar.map((w) => w.id));
  };

  const showDisconnectBanner = status === 'disconnected';

  return (
    <TopBarSlotsContext.Provider value={{ rightEl: rightSlotEl }}>
      <div
        className={cn(
          'flex h-dvh w-full flex-col overflow-hidden',
          isCanvasPage ? 'bg-white' : 'bg-[#fafafa]',
        )}
      >
        {/* 极简纯白单行顶栏（44px）：底部细线指示激活页签，去卡片浮块 */}
        <header className="flex h-11 shrink-0 items-center gap-2 border-b border-black/[0.08] bg-white px-2.5 sm:px-3">
          <NavLink
            to="/"
            className="hidden shrink-0 items-center gap-1.5 pr-0.5 text-sm font-semibold tracking-tight text-zinc-950 lg:flex"
          >
            <span className="max-w-[128px] truncate">{me.project.name}</span>
          </NavLink>

          <span className="hidden h-4 w-px shrink-0 bg-black/[0.08] lg:inline-block" />

          {/* 左侧主区：任务看板 + 多工作表标签页（GPU translate3d 底部指示条）+ 新建表 + 展开全部标签 */}
          <div className="group/tabs relative flex h-full min-w-0 flex-1 items-center">
            <nav
              ref={navRef}
              aria-label="主导航"
              data-testid="top-nav-tabs"
              className="no-scrollbar relative flex h-full min-w-0 flex-1 items-center gap-0.5 overflow-x-auto overflow-y-hidden"
            >
              <span
                aria-hidden="true"
                style={{
                  transform: `translate3d(${indicator.left}px, 0, 0)`,
                  width: `${indicator.width}px`,
                }}
                className={cn(
                  'pointer-events-none absolute bottom-0 left-0 h-[2px] bg-zinc-900 transition-[transform,width,opacity] duration-150 ease-out will-change-transform',
                  indicator.ready ? 'opacity-100' : 'opacity-0',
                )}
              />
              <NavLink
                to="/"
                end
                data-active-tab={isBoardActive ? 'true' : undefined}
                className={cn(
                  'relative flex h-full shrink-0 items-center gap-1.5 px-2.5 text-sm transition-colors duration-150 select-none',
                  isBoardActive
                    ? 'font-semibold text-zinc-950'
                    : 'text-zinc-500 hover:text-zinc-950',
                )}
              >
                <Kanban
                  className={cn(
                    'relative z-10 h-3.5 w-3.5 shrink-0 transition-colors duration-150',
                    isBoardActive ? 'text-zinc-900' : 'text-zinc-400',
                  )}
                  strokeWidth={1.75}
                />
                <span className="relative z-10">任务看板</span>
              </NavLink>

              <NavLink
                to="/docs"
                data-testid="topbar-docs-tab"
                data-active-tab={isDocsActive ? 'true' : undefined}
                className={cn(
                  'relative flex h-full shrink-0 items-center gap-1.5 px-2.5 text-sm transition-colors duration-150 select-none',
                  isDocsActive
                    ? 'font-semibold text-zinc-950'
                    : 'text-zinc-500 hover:text-zinc-950',
                )}
              >
                <FileText
                  className={cn(
                    'relative z-10 h-3.5 w-3.5 shrink-0 transition-colors duration-150',
                    isDocsActive ? 'text-zinc-900' : 'text-zinc-400',
                  )}
                  strokeWidth={1.75}
                />
                <span className="relative z-10">通用文档</span>
              </NavLink>

              <NavLink
                to="/workload"
                data-testid="topbar-workload-tab"
                data-active-tab={isWorkloadActive ? 'true' : undefined}
                className={cn(
                  'relative flex h-full shrink-0 items-center gap-1.5 px-2.5 text-sm transition-colors duration-150 select-none',
                  isWorkloadActive
                    ? 'font-semibold text-zinc-950'
                    : 'text-zinc-500 hover:text-zinc-950',
                )}
              >
                <BarChart3
                  className={cn(
                    'relative z-10 h-3.5 w-3.5 shrink-0 transition-colors duration-150',
                    isWorkloadActive ? 'text-zinc-900' : 'text-zinc-400',
                  )}
                  strokeWidth={1.75}
                />
                <span className="relative z-10">工作量统计</span>
              </NavLink>

              <span className="mx-1 h-4 w-px shrink-0 bg-black/[0.08]" />

              <div
                className="flex h-full shrink-0 items-center gap-0.5"
                data-testid="topbar-worksheets"
              >
                <DndContext
                  sensors={sensors}
                  collisionDetection={closestCenter}
                  onDragEnd={handleTabsDragEnd}
                >
                  <SortableContext
                    items={topbarWorksheets.map((w) => w.id)}
                    strategy={horizontalListSortingStrategy}
                  >
                    {topbarWorksheets.map((ws) => (
                      <SortableTopWorksheetTab
                        key={ws.id}
                        ws={ws}
                        isActive={location.pathname === `/worksheets/${ws.id}`}
                        onEdit={(target) => setEditingWs(target)}
                        onDelete={(target) => setDeletingWs(target)}
                      />
                    ))}
                  </SortableContext>
                </DndContext>
              </div>

              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                title="新建工作表"
                aria-label="快速建表"
                data-testid="topbar-create-worksheet"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[2px] text-zinc-400 transition-all duration-150 hover:bg-black/[0.04] hover:text-zinc-950 active:scale-95 cursor-pointer"
              >
                <Plus className="h-4 w-4" strokeWidth={1.75} />
              </button>
            </nav>

            {/* 左侧边缘淡出遮罩 + 悬浮向左翻页箭头（零布局位移） */}
            <div
              className={cn(
                'pointer-events-none absolute inset-y-0 left-0 z-30 flex items-center bg-gradient-to-r from-white from-55% via-white/90 to-transparent pr-5 pl-0.5 transition-opacity duration-150',
                tabScroll.left ? 'opacity-100' : 'opacity-0',
              )}
            >
              <button
                type="button"
                tabIndex={tabScroll.left ? 0 : -1}
                aria-label="向左滚动标签"
                title="向左滚动"
                data-testid="topbar-tabs-scroll-left"
                onClick={() => scrollTabsBy(-1)}
                className={cn(
                  'flex h-6 w-6 items-center justify-center rounded-[2px] text-zinc-400 opacity-75 transition-all duration-150 group-hover/tabs:opacity-100 hover:bg-black/[0.05] hover:text-zinc-950 active:scale-95 cursor-pointer',
                  tabScroll.left ? 'pointer-events-auto' : 'pointer-events-none',
                )}
              >
                <ChevronLeft className="h-3.5 w-3.5" strokeWidth={1.9} />
              </button>
            </div>

            {/* 右侧边缘淡出遮罩 + 悬浮向右翻页箭头（零布局位移） */}
            <div
              className={cn(
                'pointer-events-none absolute inset-y-0 right-0 z-30 flex items-center bg-gradient-to-l from-white from-55% via-white/90 to-transparent pl-5 pr-0.5 transition-opacity duration-150',
                tabScroll.right ? 'opacity-100' : 'opacity-0',
              )}
            >
              <button
                type="button"
                tabIndex={tabScroll.right ? 0 : -1}
                aria-label="向右滚动标签"
                title="向右滚动"
                data-testid="topbar-tabs-scroll-right"
                onClick={() => scrollTabsBy(1)}
                className={cn(
                  'flex h-6 w-6 items-center justify-center rounded-[2px] text-zinc-400 opacity-75 transition-all duration-150 group-hover/tabs:opacity-100 hover:bg-black/[0.05] hover:text-zinc-950 active:scale-95 cursor-pointer',
                  tabScroll.right ? 'pointer-events-auto' : 'pointer-events-none',
                )}
              >
                <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.9} />
              </button>
            </div>
          </div>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                title="展开所有标签"
                aria-label="展开所有标签列表"
                data-testid="topbar-all-tabs-trigger"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[2px] text-zinc-400 transition-all duration-150 hover:bg-black/[0.04] hover:text-zinc-950 active:scale-95 cursor-pointer"
              >
                <ChevronDown className="h-4 w-4" strokeWidth={1.75} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              data-testid="topbar-all-tabs-menu"
              className="max-h-[min(70vh,420px)] min-w-[200px] max-w-[280px] overflow-y-auto"
            >
              <DropdownMenuItem
                onSelect={() => navigate('/')}
                className={cn(isBoardActive && 'bg-black/[0.03] font-semibold text-zinc-950')}
              >
                <Kanban className="h-3.5 w-3.5 shrink-0 text-zinc-400" strokeWidth={1.75} />
                <span className="flex-1 truncate">任务看板</span>
                {isBoardActive && <Check className="h-3.5 w-3.5 shrink-0 text-zinc-900" />}
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => navigate('/docs')}
                className={cn(isDocsActive && 'bg-black/[0.03] font-semibold text-zinc-950')}
              >
                <FileText className="h-3.5 w-3.5 shrink-0 text-zinc-400" strokeWidth={1.75} />
                <span className="flex-1 truncate">通用文档</span>
                {isDocsActive && <Check className="h-3.5 w-3.5 shrink-0 text-zinc-900" />}
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => navigate('/workload')}
                className={cn(isWorkloadActive && 'bg-black/[0.03] font-semibold text-zinc-950')}
              >
                <BarChart3 className="h-3.5 w-3.5 shrink-0 text-zinc-400" strokeWidth={1.75} />
                <span className="flex-1 truncate">工作量统计</span>
                {isWorkloadActive && <Check className="h-3.5 w-3.5 shrink-0 text-zinc-900" />}
              </DropdownMenuItem>
              {topbarWorksheets.length > 0 && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="px-2.5 py-1 text-[11px] font-medium text-zinc-400">
                    工作表 ({topbarWorksheets.length})
                  </DropdownMenuLabel>
                  {topbarWorksheets.map((ws) => {
                    const active = location.pathname === `/worksheets/${ws.id}`;
                    return (
                      <DropdownMenuItem
                        key={ws.id}
                        onSelect={() => navigate(`/worksheets/${ws.id}`)}
                        className={cn(active && 'bg-black/[0.03] font-semibold text-zinc-950')}
                      >
                        <Table2 className="h-3.5 w-3.5 shrink-0 text-zinc-400" strokeWidth={1.75} />
                        <span className="flex-1 truncate">{ws.name}</span>
                        {active && <Check className="h-3.5 w-3.5 shrink-0 text-zinc-900" />}
                      </DropdownMenuItem>
                    );
                  })}
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* 右侧固定操作区：页面扩展操作（在线状态 / 修改记录等） + 用户头像下拉菜单 */}
          <div className="flex shrink-0 items-center gap-1.5">
            <div ref={setRightSlotEl} className="flex shrink-0 items-center gap-1.5" />

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  data-testid="user-avatar-trigger"
                  aria-label="用户与管理菜单"
                  title={`${me.user.displayName} · ${ROLE_LABELS[me.role]}`}
                  className="flex h-7 w-7 items-center justify-center rounded-full bg-zinc-900 text-xs font-semibold text-white ring-2 ring-transparent transition-all duration-150 hover:ring-black/[0.12] active:scale-95 focus-visible:outline-none focus-visible:ring-blue-500/40 cursor-pointer"
                >
                  {avatarInitial(me.user.displayName)}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-[208px]">
                <div className="px-2.5 py-2">
                  <div className="truncate text-[13px] font-semibold text-zinc-950">
                    {me.user.displayName}
                  </div>
                  <div className="mt-0.5 text-[11px] text-zinc-400">
                    {me.project.name} · {ROLE_LABELS[me.role]}
                  </div>
                </div>

                <DropdownMenuSeparator />

                <DropdownMenuItem onSelect={() => navigate('/worksheets')}>
                  <FolderKanban className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
                  工作表总览
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => navigate('/workload')}>
                  <BarChart3 className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
                  工作量统计
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => navigate('/settings')}>
                  <Settings className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
                  个人设置
                </DropdownMenuItem>

                {visibleAdminItems.length > 0 && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuLabel>管理</DropdownMenuLabel>
                    {visibleAdminItems.map((item) => (
                      <DropdownMenuItem key={item.to} onSelect={() => navigate(item.to)}>
                        {item.icon}
                        {item.label}
                      </DropdownMenuItem>
                    ))}
                  </>
                )}

                <DropdownMenuSeparator />

                <DropdownMenuItem
                  variant="destructive"
                  disabled={logoutMutation.isPending}
                  onSelect={() => logoutMutation.mutate()}
                >
                  <LogOut className="h-3.5 w-3.5" strokeWidth={1.75} />
                  退出登录
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>

        {/* 断线重连提示条 */}
        {showDisconnectBanner && (
          <div
            role="status"
            className="shrink-0 bg-amber-100 px-4 py-1.5 text-center text-xs font-medium text-amber-900"
          >
            连接中断，正在重连
          </div>
        )}

        {/* 主内容区域 */}
        {isCanvasPage ? (
          <main className="flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden bg-white p-0">
            <Outlet />
          </main>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <main
              className={cn(
                'mx-auto w-full min-w-0 p-4 sm:p-6',
                isWorkloadActive ? 'max-w-7xl' : 'max-w-5xl',
              )}
            >
              <Outlet />
            </main>
          </div>
        )}

        {/* 顶栏原地新建/编辑/删除工作表弹窗 */}
        <CreateWorksheetModal
          open={createOpen}
          onOpenChange={setCreateOpen}
          onCreated={(wsId) => navigate(`/worksheets/${wsId}`)}
        />
        <EditWorksheetModal worksheet={editingWs} onClose={() => setEditingWs(null)} />
        <DeleteWorksheetDialog
          worksheet={deletingWs}
          onClose={() => setDeletingWs(null)}
          onDeleted={(deletedId) => {
            if (location.pathname === `/worksheets/${deletedId}`) {
              navigate('/', { replace: true });
            }
          }}
        />
      </div>
    </TopBarSlotsContext.Provider>
  );
}
