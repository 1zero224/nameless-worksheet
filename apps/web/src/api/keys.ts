export const queryKeys = {
  me: ['auth', 'me'] as const,
  users: ['users'] as const,
  stageAssigneeStats: ['stages', 'assignee-stats'] as const,
  invites: ['invites'] as const,
  invitePreview: (token: string) => ['invites', 'preview', token] as const,
  resetPreview: (token: string) => ['password-resets', 'preview', token] as const,
  claimPreview: (token: string) => ['account-claims', 'preview', token] as const,
  boardColumns: ['board-columns'] as const,
  worksheets: ['worksheets'] as const,
  worksheet: (id: string) => ['worksheets', id] as const,
  changeLogs: (worksheetId: string, taskId?: string | null) =>
    ['change-logs', worksheetId, taskId ?? 'all'] as const,
  board: ['board'] as const,
  myTasks: ['my-tasks'] as const,
  search: (params: Record<string, string>) => ['search', params] as const,
  docsAll: ['docs'] as const,
  docs: (q?: string) => ['docs', q ?? ''] as const,
  docsChangeLogs: ['docs-change-logs'] as const,
  workArtifactsAll: ['work-artifacts'] as const,
  workArtifacts: (workId: string) => ['work-artifacts', workId] as const,
  taskArtifactsAll: ['task-artifacts'] as const,
  taskArtifacts: (taskId: string) => ['task-artifacts', taskId] as const,
  workloadAll: ['workload'] as const,
  workloadSummary: (params: {
    from?: string;
    to?: string;
    category?: string;
    worksheetId?: string;
  }) => ['workload', 'summary', params] as const,
  workloadRuleSets: ['workload', 'rule-sets'] as const,
  workloadAliases: ['workload', 'aliases'] as const,
};
