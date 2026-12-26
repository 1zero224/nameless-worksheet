import {
  type TaskWorkloadItemDto,
  type UpdateTaskWorkloadBody,
  WORKLOAD_CATEGORY_LABELS,
  type WorkloadCategory,
} from '@nw/shared';
import { useMutation } from '@tanstack/react-query';
import { RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { ApiError, apiFetch } from '@/api/client.js';
import { ModalDialog, useToast } from '@/components/ui/overlays.js';
import { Alert, Button, Input, Label } from '@/components/ui/primitives.js';
import { SelectField } from '@/components/ui/select.js';
import { ALL_WORKLOAD_CATEGORIES } from './constants.js';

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
    saveMutation.mutate({
      category,
      durationSec: Math.round(durationMin * 60),
      jpChars: Math.round(jpChars),
      cnChars: Math.round(cnChars),
      pageCount: Math.round(pageCount),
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
            <Label htmlFor="wl-edit-duration">时长（分钟，可填小数）</Label>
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
            <Label htmlFor="wl-edit-pages">张数 / 页数</Label>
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
            <Label htmlFor="wl-edit-jp">日文字数</Label>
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
            <Label htmlFor="wl-edit-cn">中文字数</Label>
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

        <p className="text-xs text-zinc-500">
          保存手动修正后，该任务将锁定保护，后续自动事件与全量重算不会覆盖；可随时点击「恢复自动解析」解除锁定。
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
