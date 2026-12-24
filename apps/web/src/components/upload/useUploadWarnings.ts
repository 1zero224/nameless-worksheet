import type { ArtifactScopeKind, UploadWarning, WorksheetFullResponse } from '@nw/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { apiFetch } from '@/api/client.js';
import { queryKeys } from '@/api/keys.js';
import { analyzeUploadFileWarnings } from '@/components/upload/upload-preflight.js';

export function useUploadWarnings(params: {
  enabled: boolean;
  file: File | null;
  scopeKind: ArtifactScopeKind;
  worksheetId: string | null | undefined;
  taskId: string | null | undefined;
  stageColumnId: string | null | undefined;
  artifactName?: string | null;
}): UploadWarning[] {
  const { enabled, file, scopeKind, worksheetId, taskId, stageColumnId, artifactName } = params;
  const shouldCheck =
    enabled &&
    Boolean(file) &&
    (scopeKind === 'task' || scopeKind === 'stage') &&
    Boolean(worksheetId && taskId);

  const { data: wsData } = useQuery<WorksheetFullResponse>({
    queryKey: worksheetId ? queryKeys.worksheet(worksheetId) : ['worksheets', 'none'],
    queryFn: () => apiFetch<WorksheetFullResponse>(`/api/worksheets/${worksheetId}`),
    enabled: shouldCheck,
  });

  const task = taskId ? (wsData?.tasks.find((t) => t.id === taskId) ?? null) : null;
  const stageCol = stageColumnId
    ? (wsData?.columns.find((c) => c.id === stageColumnId) ?? null)
    : null;
  const durCol = wsData?.columns.find((c) => c.name === '时长') ?? null;
  const taskDurationRaw = durCol && task ? (task.customValues[durCol.id] ?? null) : null;
  const worksheetName = wsData?.worksheet.name ?? null;
  const taskTitle = task?.title ?? null;
  const stageColumnName = stageCol?.name ?? null;

  const [warnings, setWarnings] = useState<UploadWarning[]>([]);

  useEffect(() => {
    if (!shouldCheck || !file) {
      setWarnings([]);
      return;
    }

    let cancelled = false;
    void analyzeUploadFileWarnings(file, {
      scopeKind,
      worksheetName,
      stageColumnName,
      artifactName,
      taskTitle,
      taskDurationRaw,
    }).then((result) => {
      if (!cancelled) {
        setWarnings(result);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [
    shouldCheck,
    file,
    scopeKind,
    worksheetName,
    stageColumnName,
    artifactName,
    taskTitle,
    taskDurationRaw,
  ]);

  return warnings;
}
