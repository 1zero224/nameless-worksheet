import type { CreateWorkloadAliasBody, UserListItem, WorkloadAliasDto } from '@nw/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { ApiError, apiFetch } from '@/api/client.js';
import { queryKeys } from '@/api/keys.js';
import { useToast } from '@/components/ui/overlays.js';
import { Alert, Badge, Button, Card, Input, Label } from '@/components/ui/primitives.js';
import { SelectField } from '@/components/ui/select.js';

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('zh-CN', { hour12: false });
}

export function WorkloadAliasesTab({ canManage }: { canManage: boolean }) {
  const queryClient = useQueryClient();
  const { pushToast } = useToast();

  const [aliasName, setAliasName] = useState('');
  const [selectedUserId, setSelectedUserId] = useState<string>('');
  const [targetDisplayName, setTargetDisplayName] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const aliasesQuery = useQuery<WorkloadAliasDto[], ApiError>({
    queryKey: queryKeys.workloadAliases,
    queryFn: () => apiFetch<WorkloadAliasDto[]>('/api/workload/aliases'),
  });

  const usersQuery = useQuery<UserListItem[], ApiError>({
    queryKey: queryKeys.users,
    queryFn: () => apiFetch<UserListItem[]>('/api/users'),
  });

  const createMutation = useMutation({
    mutationFn: (body: CreateWorkloadAliasBody) =>
      apiFetch<WorkloadAliasDto>('/api/workload/aliases', {
        method: 'POST',
        body,
      }),
    onSuccess: () => {
      setFormError(null);
      setAliasName('');
      setSelectedUserId('');
      setTargetDisplayName('');
      pushToast({ variant: 'success', message: '已保存别名映射' });
      void queryClient.invalidateQueries({ queryKey: queryKeys.workloadAliases });
      void queryClient.invalidateQueries({ queryKey: queryKeys.workloadAll });
    },
    onError: (err) => {
      setFormError(err instanceof ApiError ? err.message : '新增别名失败');
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ ok: boolean }>(`/api/workload/aliases/${id}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      pushToast({ variant: 'success', message: '已删除别名映射' });
      void queryClient.invalidateQueries({ queryKey: queryKeys.workloadAliases });
      void queryClient.invalidateQueries({ queryKey: queryKeys.workloadAll });
    },
    onError: (err) => {
      pushToast({
        variant: 'error',
        message: err instanceof ApiError ? err.message : '删除别名失败',
      });
    },
  });

  const users = usersQuery.data ?? [];
  const aliases = aliasesQuery.data ?? [];

  const handleSelectUser = (userId: string) => {
    setSelectedUserId(userId);
    if (userId) {
      const found = users.find((u) => u.id === userId);
      if (found) setTargetDisplayName(found.displayName);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const trimmedAlias = aliasName.trim();
    const trimmedTarget = targetDisplayName.trim();
    if (!trimmedAlias) {
      setFormError('请输入别名或旧显示名');
      return;
    }
    if (!trimmedTarget) {
      setFormError('请选择目标用户或输入目标显示名');
      return;
    }
    createMutation.mutate({
      aliasName: trimmedAlias,
      targetDisplayName: trimmedTarget,
      targetUserId: selectedUserId || null,
    });
  };

  return (
    <div className="space-y-5" data-testid="workload-aliases-panel">
      {!canManage && (
        <Alert variant="info">
          当前角色仅有只读查看权限；新增或删除别名归一化映射需要管理员权限。
        </Alert>
      )}

      {canManage && (
        <Card className="space-y-4 p-4 sm:p-5">
          <div>
            <h2 className="text-base font-semibold text-zinc-950">新增别名映射</h2>
            <p className="mt-0.5 text-xs text-zinc-500">
              将历史表格或纯文本负责人中的旧显示名/别名归一化到统一用户或标准显示名，汇总榜单时自动合并统计。
            </p>
          </div>

          {formError && <Alert variant="error">{formError}</Alert>}

          <form
            onSubmit={handleSubmit}
            className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 lg:items-end"
          >
            <div>
              <Label htmlFor="wl-alias-name">别名 / 旧显示名</Label>
              <Input
                id="wl-alias-name"
                data-testid="workload-alias-name-input"
                value={aliasName}
                onChange={(e) => setAliasName(e.target.value)}
                placeholder="例如：旧称呼"
                maxLength={80}
              />
            </div>

            <div>
              <Label htmlFor="wl-alias-user">关联用户（可选）</Label>
              <SelectField
                id="wl-alias-user"
                value={selectedUserId}
                onValueChange={handleSelectUser}
                placeholder="不关联，仅填显示名"
                options={[
                  { value: '', label: '不关联，仅填目标显示名' },
                  ...users.map((u) => ({
                    value: u.id,
                    label: u.displayName,
                  })),
                ]}
              />
            </div>

            <div>
              <Label htmlFor="wl-alias-target">目标显示名</Label>
              <Input
                id="wl-alias-target"
                data-testid="workload-alias-target-input"
                value={targetDisplayName}
                onChange={(e) => setTargetDisplayName(e.target.value)}
                placeholder="归一化后的显示名"
                maxLength={80}
              />
            </div>

            <div>
              <Button
                type="submit"
                data-testid="workload-alias-submit-btn"
                disabled={createMutation.isPending}
                className="w-full gap-1.5 sm:w-auto"
              >
                <Plus className="h-3.5 w-3.5" />
                {createMutation.isPending ? '保存中…' : '添加映射'}
              </Button>
            </div>
          </form>
        </Card>
      )}

      <Card className="space-y-4 p-4 sm:p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-zinc-950">已配置的别名映射</h2>
          <Badge variant="default">{aliases.length} 条</Badge>
        </div>

        {aliasesQuery.isLoading ? (
          <p className="py-6 text-center text-sm text-zinc-500">加载中…</p>
        ) : aliasesQuery.isError ? (
          <Alert variant="error">{aliasesQuery.error?.message ?? '加载别名列表失败'}</Alert>
        ) : aliases.length === 0 ? (
          <p className="py-8 text-center text-sm text-zinc-500">暂无别名映射记录</p>
        ) : (
          <div className="overflow-x-auto">
            <table
              className="w-full min-w-[520px] text-left text-sm"
              data-testid="workload-aliases-table"
            >
              <thead className="border-b border-black/[0.08] text-xs text-zinc-500">
                <tr>
                  <th className="py-2 pr-3 font-medium">别名 / 旧显示名</th>
                  <th className="py-2 pr-3 font-medium">归一化目标</th>
                  <th className="py-2 pr-3 font-medium">关联状态</th>
                  <th className="py-2 pr-3 font-medium">创建时间</th>
                  {canManage && <th className="py-2 text-right font-medium">操作</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[0.05]">
                {aliases.map((item) => (
                  <tr key={item.id} className="hover:bg-zinc-50/70">
                    <td className="py-2.5 pr-3 font-medium text-zinc-900">{item.aliasName}</td>
                    <td className="py-2.5 pr-3 text-zinc-800">
                      <span className="inline-flex items-center gap-1.5">
                        <ArrowRight className="h-3.5 w-3.5 text-zinc-400" />
                        <span>{item.targetDisplayName}</span>
                      </span>
                    </td>
                    <td className="py-2.5 pr-3">
                      {item.targetUserId ? (
                        <Badge variant="success">已关联用户</Badge>
                      ) : (
                        <Badge variant="muted">仅显示名</Badge>
                      )}
                    </td>
                    <td className="py-2.5 pr-3 text-xs text-zinc-500">
                      {formatDateTime(item.createdAt)}
                    </td>
                    {canManage && (
                      <td className="py-2.5 text-right">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          data-testid={`workload-alias-delete-${item.id}`}
                          disabled={deleteMutation.isPending}
                          onClick={() => deleteMutation.mutate(item.id)}
                          className="gap-1 text-red-600 hover:bg-red-50 hover:text-red-700"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          删除
                        </Button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
