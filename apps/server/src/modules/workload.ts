import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '../errors.js';
import type { WorkloadEngine } from '../workload/engine.js';
import { parseBody } from './helpers.js';

const summaryQuerySchema = z.object({
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  category: z.enum(['av', 'comic', 'magazine', 'song', 'weekly', 'excluded']).optional(),
});

const recomputeBodySchema = z.object({
  taskId: z.uuid().optional(),
});

const updateTaskWorkloadSchema = z.object({
  category: z.enum(['av', 'comic', 'magazine', 'song', 'weekly', 'excluded']).optional(),
  durationSec: z
    .number()
    .int()
    .min(0)
    .max(86400 * 10)
    .optional(),
  cnChars: z.number().int().min(0).max(10_000_000).optional(),
  jpChars: z.number().int().min(0).max(10_000_000).optional(),
  pageCount: z.number().int().min(0).max(10_000).optional(),
  manualOverride: z.boolean().optional(),
});

export function registerWorkloadRoutes(
  app: FastifyInstance,
  deps: { workloadEngine: WorkloadEngine },
): void {
  const { workloadEngine } = deps;

  // GET /api/workload/summary
  app.get('/api/workload/summary', { config: { access: 'authenticated' } }, async (request) => {
    const auth = request.auth;
    if (!auth) throw new AppError('UNAUTHENTICATED');
    const parsed = summaryQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) {
      throw new AppError('VALIDATION_FAILED', '查询参数格式无效');
    }
    return workloadEngine.getWorkloadSummary(auth.projectId, parsed.data);
  });

  // POST /api/workload/recompute
  app.post('/api/workload/recompute', { config: { access: 'authenticated' } }, async (request) => {
    const auth = request.auth;
    if (!auth) throw new AppError('UNAUTHENTICATED');
    const body = parseBody(recomputeBodySchema, request.body);
    if (body.taskId) {
      const r = await workloadEngine.computeTaskSnapshot(auth.projectId, body.taskId, {
        force: true,
      });
      return {
        processed: r.status === 'removed' ? 0 : 1,
        autoOk: r.status === 'auto_ok' ? 1 : 0,
        aiNeeded: r.status === 'ai_needed' ? 1 : 0,
        missingSource: r.status === 'missing_source' ? 1 : 0,
        skippedManual: r.status === 'skipped_manual' ? 1 : 0,
      };
    }
    return workloadEngine.recomputeProject(auth.projectId);
  });

  // PATCH /api/workload/tasks/:taskId
  app.patch<{ Params: { taskId: string } }>(
    '/api/workload/tasks/:taskId',
    { config: { access: 'authenticated' } },
    async (request) => {
      const auth = request.auth;
      if (!auth) throw new AppError('UNAUTHENTICATED');
      const body = parseBody(updateTaskWorkloadSchema, request.body);
      await workloadEngine.updateTaskWorkload(auth.projectId, request.params.taskId, body);
      return { ok: true };
    },
  );
}
