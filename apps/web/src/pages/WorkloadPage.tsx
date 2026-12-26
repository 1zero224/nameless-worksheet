import { BarChart3, SlidersHorizontal, UserCheck } from 'lucide-react';
import { useSearchParams } from 'react-router';
import { useMe } from '@/app/AuthContext.js';
import { cn } from '@/components/ui/primitives.js';
import { WorkloadAliasesTab } from '@/components/workload/WorkloadAliasesTab.js';
import { WorkloadRulesTab } from '@/components/workload/WorkloadRulesTab.js';
import { WorkloadSummaryTab } from '@/components/workload/WorkloadSummaryTab.js';

type WorkloadTab = 'summary' | 'rules' | 'aliases';

const VALID_TABS: WorkloadTab[] = ['summary', 'rules', 'aliases'];

export function WorkloadPage() {
  const { data: me } = useMe();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get('tab');
  const activeTab: WorkloadTab = VALID_TABS.includes(rawTab as WorkloadTab)
    ? (rawTab as WorkloadTab)
    : 'summary';

  const canManage = Boolean(me?.permissions.includes('worksheets.manage'));

  const handleTabChange = (tab: WorkloadTab) => {
    const next = new URLSearchParams(searchParams);
    if (tab === 'summary') {
      next.delete('tab');
    } else {
      next.set('tab', tab);
    }
    setSearchParams(next, { replace: true });
  };

  return (
    <div className="min-w-0 space-y-5" data-testid="workload-page">
      {/* 页面标题与主 Tab */}
      <div className="flex flex-col gap-3 border-b border-black/[0.08] pb-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-zinc-950">工作量统计</h1>
          <p className="mt-0.5 text-xs text-zinc-500">
            5 大统计类型独立核算、可复用规则集配置与实时试跑预览、负责人别名归一化管理
          </p>
        </div>

        <div
          className="inline-flex w-full flex-wrap gap-1 rounded-[3px] border border-black/[0.08] bg-zinc-100/70 p-0.5 sm:w-auto"
          role="tablist"
          aria-label="工作量统计功能切换"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'summary'}
            data-testid="workload-tab-summary"
            onClick={() => handleTabChange('summary')}
            className={cn(
              'inline-flex flex-1 items-center justify-center gap-1.5 rounded-[2px] px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer sm:flex-initial',
              activeTab === 'summary'
                ? 'bg-white text-zinc-950 shadow-xs'
                : 'text-zinc-600 hover:text-zinc-950',
            )}
          >
            <BarChart3 className="h-3.5 w-3.5" />
            <span>统计总览</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'rules'}
            data-testid="workload-tab-rules"
            onClick={() => handleTabChange('rules')}
            className={cn(
              'inline-flex flex-1 items-center justify-center gap-1.5 rounded-[2px] px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer sm:flex-initial',
              activeTab === 'rules'
                ? 'bg-white text-zinc-950 shadow-xs'
                : 'text-zinc-600 hover:text-zinc-950',
            )}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>规则集与试跑</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'aliases'}
            data-testid="workload-tab-aliases"
            onClick={() => handleTabChange('aliases')}
            className={cn(
              'inline-flex flex-1 items-center justify-center gap-1.5 rounded-[2px] px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer sm:flex-initial',
              activeTab === 'aliases'
                ? 'bg-white text-zinc-950 shadow-xs'
                : 'text-zinc-600 hover:text-zinc-950',
            )}
          >
            <UserCheck className="h-3.5 w-3.5" />
            <span>别名归一化</span>
          </button>
        </div>
      </div>

      {activeTab === 'summary' && <WorkloadSummaryTab />}
      {activeTab === 'rules' && <WorkloadRulesTab canManage={canManage} />}
      {activeTab === 'aliases' && <WorkloadAliasesTab canManage={canManage} />}
    </div>
  );
}
