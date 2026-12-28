import {
  type TaskWorkloadItemDto,
  type UpdateTaskWorkloadBody,
  WORKLOAD_CATEGORY_LABELS,
  type WorkloadCategory,
  type WorkloadStageMetricOverride,
  type WorkloadStageOverrides,
  type WorkloadStandardStage,
} from '@nw/shared';
import { useMutation } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { ApiError, apiFetch } from '@/api/client.js';
import { ModalDialog, useToast } from '@/components/ui/overlays.js';
import { Alert, Button, Input, Label } from '@/components/ui/primitives.js';
import { SelectField } from '@/components/ui/select.js';
import { ALL_WORKLOAD_CATEGORIES, WORKLOAD_STANDARD_STAGE_LABELS } from './constants.js';

interface StageOverrideDraft {
  durationMin: string;
  jpChars: string;
  cnChars: string;
  pageCount: string;
}

const STAGES_BY_CATEGORY: Record<WorkloadCategory, WorkloadStandardStage[]> = {
  av: ['timing', 'trans', 'proof', 'post'],
  comic: ['trans', 'proof', 'typeset'],
  magazine: ['trans', 'proof', 'typeset'],
  song: ['trans', 'proof'],
  weekly: [],
  excluded: [],
};

function initStageDrafts(
  overrides: WorkloadStageOverrides | undefined,
): Record<WorkloadStandardStage, StageOverrideDraft> {
  const allStages: WorkloadStandardStage[] = [
    'timing',
    'trans',
    'proof',
    'post',
    'typeset',
    'weekly_part',
  ];
  const out = {} as Record<WorkloadStandardStage, StageOverrideDraft>;
  for (const st of allStages) {
    const ov = overrides?.[st];
    out[st] = {
      durationMin:
        ov?.durationSec !== undefined ? String(Number((ov.durationSec / 60).toFixed(2))) : '',
      jpChars: ov?.jpChars !== undefined ? String(ov.jpChars) : '',
      cnChars: ov?.cnChars !== undefined ? String(ov.cnChars) : '',
      pageCount: ov?.pageCount !== undefined ? String(ov.pageCount) : '',
    };
  }
  return out;
}

export function TaskManualEditDialog({
  task,
  onClose,
  onSaved,
}: {
  task: TaskWorkloadItemDto | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { pushToast } = useToast();
  const [category, setCategory] = useState<WorkloadCategory>(task?.category ?? 'av');
  const [durationMinInput, setDurationMinInput] = useState<string>(
    task ? String(Number((task.durationSec / 60).toFixed(2))) : '0',
  );
  const [jpCharsInput, setJpCharsInput] = useState<string>(task ? String(task.jpChars) : '0');
  const [cnCharsInput, setCnCharsInput] = useState<string>(task ? String(task.cnChars) : '0');
  const [pageCountInput, setPageCountInput] = useState<string>(task ? String(task.pageCount) : '0');
  const [stageDrafts, setStageDrafts] = useState<Record<WorkloadStandardStage, StageOverrideDraft>>(
    () => initStageDrafts(task?.stageOverrides),
  );
  const [stageSectionOpen, setStageSectionOpen] = useState<boolean>(() =>
    Boolean(task && Object.keys(task.stageOverrides ?? {}).length > 0),
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const saveMutation = useMutation({
    mutationFn: (body: UpdateTaskWorkloadBody) => {
      if (!task) throw new Error('未选择任务');
      return apiFetch<{ ok: boolean }>(`/api/workload/tasks/${task.taskId}`, {
        method: 'PATCH',
        body,
      });
    },
    onSuccess: (_res, variables) => {
      pushToast({
        variant: 'success',
        message:
          variables.manualOverride === false
            ? '已恢复自动解析并重算快照'
            : '已保存手动修正并锁定该任务',
      });
      onSaved();
      onClose();
    },
    onError: (err) => {
      setErrorMsg(err instanceof ApiError ? err.message : '保存失败，请稍后重试');
    },
  });

  if (!task) return null;

  const relevantStages = STAGES_BY_CATEGORY[category];

  const updateStageDraft = (
    st: WorkloadStandardStage,
    field: keyof StageOverrideDraft,
    val: string,
  ) => {
    setStageDrafts((prev) => ({
      ...prev,
      [st]: { ...prev[st], [field]: val },
    }));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const durationMin = Number(durationMinInput);
    const jpChars = Number(jpCharsInput);
    const cnChars = Number(cnCharsInput);
    const pageCount = Number(pageCountInput);
    if (
      !Number.isFinite(durationMin) ||
      durationMin < 0 ||
      !Number.isFinite(jpChars) ||
      jpChars < 0 ||
      !Number.isFinite(cnChars) ||
      cnChars < 0 ||
      !Number.isFinite(pageCount) ||
      pageCount < 0
    ) {
      setErrorMsg('数值必须为非负有效数字');
      return;
    }

    const stageOverrides: WorkloadStageOverrides = {};
    for (const st of relevantStages) {
      const draft = stageDrafts[st];
      const entry: WorkloadStageMetricOverride = {};

      if (category === 'av' || category === 'song') {
        if (draft.durationMin.trim() !== '') {
          const v = Number(draft.durationMin);
          if (!Number.isFinite(v) || v < 0) {
            setErrorMsg(`${WORKLOAD_STANDARD_STAGE_LABELS[st]}时长必须为非负有效数字`);
            return;
          }
          entry.durationSec = Math.round(v * 60);
        }
      }
      if (category === 'song' || (category === 'magazine' && (st === 'trans' || st === 'proof'))) {
        if (draft.jpChars.trim() !== '') {
          const v = Number(draft.jpChars);
          if (!Number.isFinite(v) || v < 0) {
            setErrorMsg(`${WORKLOAD_STANDARD_STAGE_LABELS[st]}日文字数必须为非负有效数字`);
            return;
          }
          entry.jpChars = Math.round(v);
        }
        if (draft.cnChars.trim() !== '') {
          const v = Number(draft.cnChars);
          if (!Number.isFinite(v) || v < 0) {
            setErrorMsg(`${WORKLOAD_STANDARD_STAGE_LABELS[st]}中文字数必须为非负有效数字`);
            return;
          }
          entry.cnChars = Math.round(v);
        }
      }
      if (category === 'comic' || (category === 'magazine' && st === 'typeset')) {
        if (draft.pageCount.trim() !== '') {
          const v = Number(draft.pageCount);
          if (!Number.isFinite(v) || v < 0) {
            setErrorMsg(`${WORKLOAD_STANDARD_STAGE_LABELS[st]}张数必须为非负有效数字`);
            return;
          }
          entry.pageCount = Math.round(v);
        }
      }

      if (Object.keys(entry).length > 0) {
        stageOverrides[st] = entry;
      }
    }

    saveMutation.mutate({
      category,
      durationSec: Math.round(durationMin * 60),
      jpChars: Math.round(jpChars),
      cnChars: Math.round(cnChars),
      pageCount: Math.round(pageCount),
      stageOverrides,
      manualOverride: true,
    });
  };

  return (
    <ModalDialog
      open={Boolean(task)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="手动修正工作量"
      description={`${task.worksheetName}${task.workTitle ? ` · ${task.workTitle}` : ''} · ${task.title}`}
      maxWidthClass="max-w-lg"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {errorMsg && <Alert variant="error">{errorMsg}</Alert>}

        <div>
          <Label htmlFor="wl-edit-category">统计类型</Label>
          <SelectField
            id="wl-edit-category"
            value={category}
            onValueChange={(v) => setCategory(v as WorkloadCategory)}
            options={ALL_WORKLOAD_CATEGORIES.map((c) => ({
              value: c,
              label: WORKLOAD_CATEGORY_LABELS[c],
            }))}
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="wl-edit-duration">任务基准时长（分钟，可填小数）</Label>
            <Input
              id="wl-edit-duration"
              type="number"
              min={0}
              step="0.1"
              value={durationMinInput}
              onChange={(e) => setDurationMinInput(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="wl-edit-pages">任务基准张数 / 页数</Label>
            <Input
              id="wl-edit-pages"
              type="number"
              min={0}
              step={1}
              value={pageCountInput}
              onChange={(e) => setPageCountInput(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="wl-edit-jp">任务基准日文字数</Label>
            <Input
              id="wl-edit-jp"
              type="number"
              min={0}
              step={1}
              value={jpCharsInput}
              onChange={(e) => setJpCharsInput(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="wl-edit-cn">任务基准中文字数</Label>
            <Input
              id="wl-edit-cn"
              type="number"
              min={0}
              step={1}
              value={cnCharsInput}
              onChange={(e) => setCnCharsInput(e.target.value)}
            />
          </div>
        </div>

        {/* 按工序单独指定（可选） */}
        {relevantStages.length > 0 && (
          <div className="rounded-[4px] border border-black/[0.08] bg-zinc-50/60 p-3">
            <button
              type="button"
              data-testid="workload-stage-overrides-toggle"
              onClick={() => setStageSectionOpen((v) => !v)}
              className="flex w-full items-center justify-between gap-2 text-left text-xs font-semibold text-zinc-800 cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5">
                {stageSectionOpen ? (
                  <ChevronDown className="h-3.5 w-3.5 text-zinc-500" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5 text-zinc-500" />
                )}
                按工序单独指定指标（可选）
              </span>
              <span className="text-[11px] font-normal text-zinc-400">
                留空默认沿用上方任务基准值
              </span>
            </button>

            {stageSectionOpen && (
              <div className="mt-3 space-y-2.5 border-t border-black/[0.06] pt-2.5">
                {relevantStages.map((st) => {
                  const draft = stageDrafts[st];
                  const assignees = task.stageAssignees[st] ?? [];
                  return (
                    <div
                      key={st}
                      className="space-y-1.5 rounded-[3px] border border-black/[0.06] bg-white p-2.5"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-medium text-zinc-900">
                          {WORKLOAD_STANDARD_STAGE_LABELS[st]}
                        </span>
                        {assignees.length > 0 && (
                          <span className="truncate text-[11px] text-zinc-400">
                            {assignees.join('、')}
                          </span>
                        )}
                      </div>

                      {category === 'av' && (
                        <Input
                          aria-label={`${WORKLOAD_STANDARD_STAGE_LABELS[st]}单独时长（分钟）`}
                          data-testid={`workload-stage-override-${st}-duration`}
                          type="number"
                          min={0}
                          step="0.1"
                          value={draft.durationMin}
                          onChange={(e) => updateStageDraft(st, 'durationMin', e.target.value)}
                          placeholder={`留空沿用基准（${durationMinInput || '0'} 分）`}
                          className="h-8 text-xs"
                        />
                      )}

                      {category === 'comic' && (
                        <Input
                          aria-label={`${WORKLOAD_STANDARD_STAGE_LABELS[st]}单独张数`}
                          data-testid={`workload-stage-override-${st}-pages`}
                          type="number"
                          min={0}
                          step={1}
                          value={draft.pageCount}
                          onChange={(e) => updateStageDraft(st, 'pageCount', e.target.value)}
                          placeholder={`留空沿用基准（${pageCountInput || '0'} 张）`}
                          className="h-8 text-xs"
                        />
                      )}

                      {category === 'magazine' && st === 'typeset' && (
                        <Input
                          aria-label="嵌字单独张数"
                          data-testid={`workload-stage-override-${st}-pages`}
                          type="number"
                          min={0}
                          step={1}
                          value={draft.pageCount}
                          onChange={(e) => updateStageDraft(st, 'pageCount', e.target.value)}
                          placeholder={`留空沿用基准（${pageCountInput || '0'} 张）`}
                          className="h-8 text-xs"
                        />
                      )}

                      {category === 'magazine' && (st === 'trans' || st === 'proof') && (
                        <div className="grid grid-cols-2 gap-2">
                          <Input
                            aria-label={`${WORKLOAD_STANDARD_STAGE_LABELS[st]}单独日文字数`}
                            type="number"
                            min={0}
                            step={1}
                            value={draft.jpChars}
                            onChange={(e) => updateStageDraft(st, 'jpChars', e.target.value)}
                            placeholder={`日文（默认 ${jpCharsInput || '0'}）`}
                            className="h-8 text-xs"
                          />
                          <Input
                            aria-label={`${WORKLOAD_STANDARD_STAGE_LABELS[st]}单独中文字数`}
                            type="number"
                            min={0}
                            step={1}
                            value={draft.cnChars}
                            onChange={(e) => updateStageDraft(st, 'cnChars', e.target.value)}
                            placeholder={`中文（默认 ${cnCharsInput || '0'}）`}
                            className="h-8 text-xs"
                          />
                        </div>
                      )}

                      {category === 'song' && (
                        <div className="grid grid-cols-3 gap-2">
                          <Input
                            aria-label={`${WORKLOAD_STANDARD_STAGE_LABELS[st]}单独时长`}
                            type="number"
                            min={0}
                            step="0.1"
                            value={draft.durationMin}
                            onChange={(e) => updateStageDraft(st, 'durationMin', e.target.value)}
                            placeholder={`时长（${durationMinInput || '0'}分）`}
                            className="h-8 text-xs"
                          />
                          <Input
                            aria-label={`${WORKLOAD_STANDARD_STAGE_LABELS[st]}单独日文字数`}
                            type="number"
                            min={0}
                            step={1}
                            value={draft.jpChars}
                            onChange={(e) => updateStageDraft(st, 'jpChars', e.target.value)}
                            placeholder={`日文（${jpCharsInput || '0'}）`}
                            className="h-8 text-xs"
                          />
                          <Input
                            aria-label={`${WORKLOAD_STANDARD_STAGE_LABELS[st]}单独中文字数`}
                            type="number"
                            min={0}
                            step={1}
                            value={draft.cnChars}
                            onChange={(e) => updateStageDraft(st, 'cnChars', e.target.value)}
                            placeholder={`中文（${cnCharsInput || '0'}）`}
                            className="h-8 text-xs"
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        <p className="text-xs text-zinc-500">
          保存手动修正后，该任务将锁定保护，后续自动事件与全量重算不会覆盖；可随时点击「恢复自动解析」解除锁定并清空单独指定的工序覆盖。
        </p>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          {task.manualOverride ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="workload-task-restore-auto-btn"
              disabled={saveMutation.isPending}
              onClick={() => saveMutation.mutate({ manualOverride: false })}
              className="gap-1.5"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              恢复自动解析
            </Button>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={saveMutation.isPending}
              onClick={onClose}
            >
              取消
            </Button>
            <Button
              type="submit"
              data-testid="workload-task-save-manual-btn"
              disabled={saveMutation.isPending}
            >
              {saveMutation.isPending ? '保存中…' : '保存手动修正'}
            </Button>
          </div>
        </div>
      </form>
    </ModalDialog>
  );
}
