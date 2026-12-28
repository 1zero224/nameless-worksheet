import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '../errors.js';
import type { WorkloadEngine } from '../workload/engine.js';
import { parseBody, parseUuidParam } from './helpers.js';

const categoryEnum = z.enum(['av', 'comic', 'magazine', 'song', 'weekly', 'excluded']);
const includeModeEnum = z.enum(['published_or_done', 'published_only', 'published_or_artifact']);
const durationSourceEnum = z.enum(['title_range', 'duration_col', 'bili_video', 'subtitle']);
const textSourceEnum = z.enum(['txt', 'docx', 'md', 'subtitle']);
const pageSourceEnum = z.enum(['page_col', 'images_zip', 'bili_dynamic', 'title_page_range']);
const multiAttachmentStrategyEnum = z.enum(['ai_needed', 'latest', 'prefer_proofread']);
const standardStageEnum = z.enum(['timing', 'trans', 'proof', 'post', 'typeset', 'weekly_part']);

const ruleConfigSchema = z.object({
  category: categoryEnum,
  includeMode: includeModeEnum.default('published_or_done'),
  stageMappings: z.record(z.string(), standardStageEnum).default({}),
  durationSources: z.array(durationSourceEnum).default([]),
  textSources: z.array(textSourceEnum).default([]),
  pageSources: z.array(pageSourceEnum).default([]),
  multiAttachmentStrategy: multiAttachmentStrategyEnum.default('prefer_proofread'),
  dedupSameSizeAttachments: z.boolean().default(true),
  ignoreUnmappedStageNotes: z.boolean().default(true),
});

const summaryQuerySchema = z.object({
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  category: categoryEnum.optional(),
  worksheetId: z.uuid().optional(),
});

const recomputeBodySchema = z.object({
  taskId: z.uuid().optional(),
  worksheetId: z.uuid().optional(),
  ruleSetId: z.uuid().optional(),
});

const stageMetricOverrideSchema = z.object({
  durationSec: z
    .number()
    .int()
    .min(0)
    .max(86400 * 10)
    .optional(),
  cnChars: z.number().int().min(0).max(10_000_000).optional(),
  jpChars: z.number().int().min(0).max(10_000_000).optional(),
  pageCount: z.number().int().min(0).max(10_000).optional(),
});

const updateTaskWorkloadSchema = z.object({
  category: categoryEnum.optional(),
  durationSec: z
    .number()
    .int()
    .min(0)
    .max(86400 * 10)
    .optional(),
  cnChars: z.number().int().min(0).max(10_000_000).optional(),
  jpChars: z.number().int().min(0).max(10_000_000).optional(),
  pageCount: z.number().int().min(0).max(10_000).optional(),
  stageOverrides: z.partialRecord(standardStageEnum, stageMetricOverrideSchema).optional(),
  manualOverride: z.boolean().optional(),
});

const createRuleSetSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().max(400).optional(),
  config: ruleConfigSchema,
});

const updateRuleSetSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().max(400).optional(),
  config: ruleConfigSchema.optional(),
});

const bindWorksheetRuleSchema = z.object({
  ruleSetId: z.uuid().nullable(),
});

const previewRuleSetSchema = z.object({
  ruleSetId: z.uuid(),
  worksheetId: z.uuid(),
  configOverride: ruleConfigSchema.optional(),
});

const createAliasSchema = z.object({
  aliasName: z.string().trim().min(1).max(80),
  targetDisplayName: z.string().trim().min(1).max(80),
  targetUserId: z.uuid().nullable().optional(),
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
    const body = parseBody(recomputeBodySchema, request.body ?? {});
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
    return workloadEngine.recomputeProject(auth.projectId, {
      worksheetId: body.worksheetId,
      ruleSetId: body.ruleSetId,
    });
  });

  // PATCH /api/workload/tasks/:taskId
  app.patch<{ Params: { taskId: string } }>(
    '/api/workload/tasks/:taskId',
    { config: { access: 'authenticated' } },
    async (request) => {
      const auth = request.auth;
      if (!auth) throw new AppError('UNAUTHENTICATED');
      const taskId = parseUuidParam(request.params.taskId);
      const body = parseBody(updateTaskWorkloadSchema, request.body);
      await workloadEngine.updateTaskWorkload(auth.projectId, taskId, body);
      return { ok: true };
    },
  );

  // ---- 规则集与工作表绑定 ----

  // GET /api/workload/rule-sets
  app.get('/api/workload/rule-sets', { config: { access: 'authenticated' } }, async (request) => {
    const auth = request.auth;
    if (!auth) throw new AppError('UNAUTHENTICATED');
    return workloadEngine.listRuleSets(auth.projectId);
  });

  // POST /api/workload/rule-sets
  app.post(
    '/api/workload/rule-sets',
    { config: { access: { permission: 'worksheets.manage' } } },
    async (request, reply) => {
      const auth = request.auth;
      if (!auth) throw new AppError('UNAUTHENTICATED');
      const body = parseBody(createRuleSetSchema, request.body);
      const created = await workloadEngine.createRuleSet(auth.projectId, body);
      return reply.code(201).send(created);
    },
  );

  // PATCH /api/workload/rule-sets/:id
  app.patch<{ Params: { id: string } }>(
    '/api/workload/rule-sets/:id',
    { config: { access: { permission: 'worksheets.manage' } } },
    async (request) => {
      const auth = request.auth;
      if (!auth) throw new AppError('UNAUTHENTICATED');
      const ruleSetId = parseUuidParam(request.params.id);
      const body = parseBody(updateRuleSetSchema, request.body);
      return workloadEngine.updateRuleSet(auth.projectId, ruleSetId, body);
    },
  );

  // DELETE /api/workload/rule-sets/:id
  app.delete<{ Params: { id: string } }>(
    '/api/workload/rule-sets/:id',
    { config: { access: { permission: 'worksheets.manage' } } },
    async (request) => {
      const auth = request.auth;
      if (!auth) throw new AppError('UNAUTHENTICATED');
      const ruleSetId = parseUuidParam(request.params.id);
      await workloadEngine.deleteRuleSet(auth.projectId, ruleSetId);
      return { ok: true };
    },
  );

  // PUT /api/workload/worksheets/:worksheetId/rule
  app.put<{ Params: { worksheetId: string } }>(
    '/api/workload/worksheets/:worksheetId/rule',
    { config: { access: { permission: 'worksheets.manage' } } },
    async (request) => {
      const auth = request.auth;
      if (!auth) throw new AppError('UNAUTHENTICATED');
      const worksheetId = parseUuidParam(request.params.worksheetId);
      const body = parseBody(bindWorksheetRuleSchema, request.body);
      return workloadEngine.bindWorksheetRule(auth.projectId, worksheetId, body.ruleSetId);
    },
  );

  // POST /api/workload/rule-sets/preview
  app.post(
    '/api/workload/rule-sets/preview',
    { config: { access: 'authenticated' } },
    async (request) => {
      const auth = request.auth;
      if (!auth) throw new AppError('UNAUTHENTICATED');
      const body = parseBody(previewRuleSetSchema, request.body);
      return workloadEngine.previewRuleSet(auth.projectId, body);
    },
  );

  // ---- 别名归一化 ----

  // GET /api/workload/aliases
  app.get('/api/workload/aliases', { config: { access: 'authenticated' } }, async (request) => {
    const auth = request.auth;
    if (!auth) throw new AppError('UNAUTHENTICATED');
    return workloadEngine.listAliases(auth.projectId);
  });

  // POST /api/workload/aliases
  app.post(
    '/api/workload/aliases',
    { config: { access: { permission: 'worksheets.manage' } } },
    async (request, reply) => {
      const auth = request.auth;
      if (!auth) throw new AppError('UNAUTHENTICATED');
      const body = parseBody(createAliasSchema, request.body);
      const saved = await workloadEngine.createAlias(auth.projectId, body);
      return reply.code(201).send(saved);
    },
  );

  // DELETE /api/workload/aliases/:id
  app.delete<{ Params: { id: string } }>(
    '/api/workload/aliases/:id',
    { config: { access: { permission: 'worksheets.manage' } } },
    async (request) => {
      const auth = request.auth;
      if (!auth) throw new AppError('UNAUTHENTICATED');
      const aliasId = parseUuidParam(request.params.id);
      await workloadEngine.deleteAlias(auth.projectId, aliasId);
      return { ok: true };
    },
  );
}
