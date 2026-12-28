import type {
  Assignee,
  WorkloadAliasDto,
  WorkloadRulePreviewResponse,
  WorkloadRuleSetDto,
  WorkloadRuleSetsResponse,
  WorkloadSummaryResponse,
} from '@nw/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { schema } from '../src/db/index.js';
import { resolveAssigneeIdentity } from '../src/workload/engine.js';
import {
  isArchiveLegendRow,
  parseDurationSec,
  parseTitleTimeRangeSec,
  splitFreeTextNames,
} from '../src/workload/parsers.js';
import {
  createTestEnv,
  createTwoProjects,
  type SeededProject,
  TEST_ORIGIN,
  type TestEnv,
} from './helpers.js';

describe('事件驱动工作量自动统计（/api/workload/*）', () => {
  let env: TestEnv;
  let projectA: SeededProject;
  let projectB: SeededProject;

  const headers = (cookie: string, isWrite = true) => ({
    cookie,
    ...(isWrite ? { origin: TEST_ORIGIN, 'content-type': 'application/json' } : {}),
  });

  beforeAll(async () => {
    env = await createTestEnv();
    const seeded = await createTwoProjects(env.app.ctx.db);
    projectA = seeded.projectA;
    projectB = seeded.projectB;
  });

  afterAll(async () => {
    await env.cleanup();
  });

  it('任务发布后自动解析已挂载的 .ass 附件，按多人均分、后期/压制同人去重，并排除直播表', async () => {
    // 1. 创建「长视频全熟」工作表（含时轴/翻译/校对/后期/压制）
    const avWsRes = await env.app.inject({
      method: 'POST',
      url: '/api/worksheets',
      headers: headers(projectA.admin.cookie),
      payload: { name: '长视频全熟', color: 'sky', template: 'standard_video' },
    });
    expect(avWsRes.statusCode).toBe(201);
    const avWs = avWsRes.json();
    const avWsId: string = avWs.worksheet.id;
    const colsByName = new Map<string, string>(
      avWs.columns.map((c: { id: string; name: string }) => [c.name, c.id]),
    );

    // 补充后期和压制列
    const postCol = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${avWsId}/columns`,
        headers: headers(projectA.admin.cookie),
        payload: { name: '后期', type: 'stage' },
      })
    ).json();
    const encCol = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${avWsId}/columns`,
        headers: headers(projectA.admin.cookie),
        payload: { name: '压制', type: 'stage' },
      })
    ).json();

    // 2. 创建未发布任务
    const task = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${avWsId}/tasks`,
        headers: headers(projectA.admin.cookie),
        payload: { title: '武道馆幕后花絮' },
      })
    ).json();
    const taskId: string = task.id;

    // 3. 填写工序格：翻译 2 人均分，后期和压制同一人（应去重只记一次）
    const transColId = colsByName.get('翻译');
    expect(transColId).toBeDefined();
    if (!transColId) throw new Error('expected transColId');
    const timingColId = colsByName.get('时轴')!;

    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${taskId}/stages/${timingColId}`,
      headers: headers(projectA.admin.cookie),
      payload: {
        assignees: [{ type: 'user', userId: projectA.admin.id }],
        status: 'done',
        baseRevision: 0,
      },
    });
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${taskId}/stages/${transColId}`,
      headers: headers(projectA.admin.cookie),
      payload: {
        assignees: [
          { type: 'user', userId: projectA.admin.id },
          { type: 'user', userId: projectA.user.id },
        ],
        status: 'done',
        baseRevision: 0,
      },
    });
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${taskId}/stages/${postCol.id}`,
      headers: headers(projectA.admin.cookie),
      payload: {
        assignees: [{ type: 'user', userId: projectA.user.id }],
        status: 'done',
        baseRevision: 0,
      },
    });
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${taskId}/stages/${encCol.id}`,
      headers: headers(projectA.admin.cookie),
      payload: {
        assignees: [{ type: 'user', userId: projectA.user.id }],
        status: 'done',
        baseRevision: 0,
      },
    });

    // 4. 通过真实上传流程挂载一份 10 分钟（600秒）、20 个中文字的 .ass 字幕
    const assContent = Buffer.from(
      [
        '[Events]',
        'Dialogue: 0,0:00:01.00,0:05:00.00,Default,,0,0,0,,第一句十个中文字测试',
        'Dialogue: 0,0:05:01.00,0:10:00.00,Default,,0,0,0,,第二句十个中文字测试',
      ].join('\n'),
      'utf8',
    );
    const initRes = await env.app.inject({
      method: 'POST',
      url: '/api/uploads/sessions',
      headers: headers(projectA.admin.cookie),
      payload: {
        mode: 'create_artifact',
        scope: { kind: 'task', taskId },
        name: 'ep01_final.ass',
        filename: 'ep01_final.ass',
        sizeBytes: assContent.length,
        mimeType: 'text/plain',
        idempotencyKey: 'workload-test-ass-0001',
      },
    });
    expect(initRes.statusCode).toBe(201);
    const initUp = initRes.json();
    expect(initUp.singlePutUrl).toBeTruthy();

    const putRes = await fetch(initUp.singlePutUrl, {
      method: 'PUT',
      headers: { 'content-type': initUp.mimeType },
      body: assContent,
    });
    expect(putRes.ok).toBe(true);

    const completeRes = await env.app.inject({
      method: 'POST',
      url: `/api/uploads/sessions/${initUp.sessionId}/complete`,
      headers: headers(projectA.admin.cookie),
      payload: {},
    });
    expect(completeRes.statusCode).toBe(200);

    // 5. 把任务状态切换为「已发布」——应自动触发后台解析，无需手工调 recompute
    const pubRes = await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${taskId}`,
      headers: headers(projectA.admin.cookie),
      payload: { changes: { publishStatus: 'published', publishedAt: '2026-06-01' } },
    });
    expect(pubRes.statusCode).toBe(200);

    await env.app.ctx.workloadEngine.flush();

    // 6. 同时建一张「周报」表和一张「直播与转播」表验证篇数去重与排除规则
    const wkWs = (
      await env.app.inject({
        method: 'POST',
        url: '/api/worksheets',
        headers: headers(projectA.admin.cookie),
        payload: { name: '周报', color: 'amber', template: 'blank' },
      })
    ).json();
    const editCol = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${wkWs.worksheet.id}/columns`,
        headers: headers(projectA.admin.cookie),
        payload: { name: '编辑', type: 'stage' },
      })
    ).json();
    const artCol = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${wkWs.worksheet.id}/columns`,
        headers: headers(projectA.admin.cookie),
        payload: { name: '美工', type: 'stage' },
      })
    ).json();
    const wkTask = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${wkWs.worksheet.id}/tasks`,
        headers: headers(projectA.admin.cookie),
        payload: { title: '刺刺周报第1期' },
      })
    ).json();
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${wkTask.id}/stages/${editCol.id}`,
      headers: headers(projectA.admin.cookie),
      payload: {
        assignees: [{ type: 'user', userId: projectA.admin.id }],
        status: 'done',
        baseRevision: 0,
      },
    });
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${wkTask.id}/stages/${artCol.id}`,
      headers: headers(projectA.admin.cookie),
      payload: {
        assignees: [{ type: 'user', userId: projectA.admin.id }],
        status: 'done',
        baseRevision: 0,
      },
    });
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${wkTask.id}`,
      headers: headers(projectA.admin.cookie),
      payload: { changes: { publishStatus: 'published', publishedAt: '2026-06-02' } },
    });

    const liveWs = (
      await env.app.inject({
        method: 'POST',
        url: '/api/worksheets',
        headers: headers(projectA.admin.cookie),
        payload: { name: '直播与转播', color: 'rose', template: 'blank' },
      })
    ).json();
    const liveTask = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${liveWs.worksheet.id}/tasks`,
        headers: headers(projectA.admin.cookie),
        payload: { title: '某次转播' },
      })
    ).json();
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${liveTask.id}`,
      headers: headers(projectA.admin.cookie),
      payload: { changes: { publishStatus: 'published' } },
    });

    await env.app.ctx.workloadEngine.flush();

    // 7. 查询工作量汇总
    const summaryRes = await env.app.inject({
      method: 'GET',
      url: '/api/workload/summary',
      headers: headers(projectA.admin.cookie, false),
    });
    expect(summaryRes.statusCode).toBe(200);
    const summary = summaryRes.json() as WorkloadSummaryResponse;

    expect(summary.overview.totalTasks).toBe(2); // 音视频 + 周报（直播与转播被排除）
    expect(summary.overview.autoOk).toBe(2);

    const adminStats = summary.people.find((p) => p.userId === projectA.admin.id);
    const userStats = summary.people.find((p) => p.userId === projectA.user.id);
    expect(adminStats).toBeDefined();
    expect(userStats).toBeDefined();

    // 时轴 10 分钟；翻译 2 人均分各 5 分钟（音视频类不统计字数）；周报同人两列只计 1 篇
    expect(adminStats?.avTimingMin).toBe(10);
    expect(adminStats?.avTransMin).toBe(5);
    expect(adminStats?.weeklyPieces).toBe(1);

    // 后期 + 压制同一人去重，只计 10 分钟（而非 20 分钟）
    expect(userStats?.avTransMin).toBe(5);
    expect(userStats?.avPostMin).toBe(10);

    // 8. 手动修正锁定（含按工序单独覆盖）& 解除恢复自动解析
    const patchRes = await env.app.inject({
      method: 'PATCH',
      url: `/api/workload/tasks/${taskId}`,
      headers: headers(projectA.admin.cookie),
      payload: {
        durationSec: 1200,
        cnChars: 500,
        stageOverrides: {
          trans: { durationSec: 480 }, // 翻译仅 8 分钟，2 人均分各 4 分钟；时轴/后期仍沿用基准 20 分钟
        },
        manualOverride: true,
      },
    });
    expect(patchRes.statusCode).toBe(200);

    const afterOverride = (
      await env.app.inject({
        method: 'GET',
        url: '/api/workload/summary',
        headers: headers(projectA.admin.cookie, false),
      })
    ).json() as WorkloadSummaryResponse;
    const adminOverridden = afterOverride.people.find((p) => p.userId === projectA.admin.id);
    const userOverridden = afterOverride.people.find((p) => p.userId === projectA.user.id);
    expect(adminOverridden?.avTimingMin).toBe(20);
    expect(adminOverridden?.avTransMin).toBe(4);
    expect(userOverridden?.avTransMin).toBe(4);
    expect(userOverridden?.avPostMin).toBe(20);
    expect(afterOverride.tasks.find((t) => t.taskId === taskId)?.stageOverrides).toEqual({
      trans: { durationSec: 480 },
    });

    const recomputeRes = await env.app.inject({
      method: 'POST',
      url: '/api/workload/recompute',
      headers: headers(projectA.admin.cookie),
      payload: {},
    });
    expect(recomputeRes.json().skippedManual).toBe(1);

    // 恢复自动解析（同时清空 stageOverrides）
    await env.app.inject({
      method: 'PATCH',
      url: `/api/workload/tasks/${taskId}`,
      headers: headers(projectA.admin.cookie),
      payload: { manualOverride: false },
    });
    const afterReset = (
      await env.app.inject({
        method: 'GET',
        url: '/api/workload/summary',
        headers: headers(projectA.admin.cookie, false),
      })
    ).json() as WorkloadSummaryResponse;
    const avItem = afterReset.tasks.find((t) => t.taskId === taskId);
    expect(avItem?.status).toBe('auto_ok');
    expect(avItem?.durationSec).toBe(600);
    expect(avItem?.cnChars).toBe(0);
    expect(avItem?.stageOverrides).toEqual({});

    // 9. 项目隔离：projectB 看不到 projectA 的数据
    const bSummary = (
      await env.app.inject({
        method: 'GET',
        url: '/api/workload/summary',
        headers: headers(projectB.admin.cookie, false),
      })
    ).json() as WorkloadSummaryResponse;
    expect(bSummary.overview.totalTasks).toBe(0);
  });

  it('未发布和已搁置的任务只要挂载了文件即照常统计，且未动工的下游工序不提前计入', async () => {
    // 使用 projectB 独立验证，避免与上个用例数据串扰
    const wsRes = await env.app.inject({
      method: 'POST',
      url: '/api/worksheets',
      headers: headers(projectB.admin.cookie),
      payload: { name: '中短视频', color: 'sky', template: 'standard_video' },
    });
    expect(wsRes.statusCode).toBe(201);
    const ws = wsRes.json();
    const wsId: string = ws.worksheet.id;
    const colsByName = new Map<string, string>(
      ws.columns.map((c: { id: string; name: string }) => [c.name, c.id]),
    );
    const transColId = colsByName.get('翻译');
    expect(transColId).toBeDefined();
    if (!transColId) throw new Error('expected transColId');
    const proofColId = colsByName.get('校对')!;

    // 1. 未发布且无任何附件的纯坑位任务 -> 不应计入
    const emptyTask = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${wsId}/tasks`,
        headers: headers(projectB.admin.cookie),
        payload: { title: '纯坑位未动工任务' },
      })
    ).json();
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${emptyTask.id}/stages/${transColId}`,
      headers: headers(projectB.admin.cookie),
      payload: {
        assignees: [{ type: 'user', userId: projectB.admin.id }],
        status: 'todo',
        baseRevision: 0,
      },
    });

    // 2. 已搁置任务，但翻译格挂载了 .ass 字幕文件（校对格仅认领 todo 未交文件）-> 应统计翻译，不提前统计校对
    const shelvedTask = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${wsId}/tasks`,
        headers: headers(projectB.admin.cookie),
        payload: { title: '搁置但已翻译完成的视频' },
      })
    ).json();
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${shelvedTask.id}`,
      headers: headers(projectB.admin.cookie),
      payload: { changes: { publishStatus: 'shelved' } },
    });
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${shelvedTask.id}/stages/${transColId}`,
      headers: headers(projectB.admin.cookie),
      payload: {
        assignees: [{ type: 'user', userId: projectB.admin.id }],
        status: 'in_progress',
        baseRevision: 0,
      },
    });
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${shelvedTask.id}/stages/${proofColId}`,
      headers: headers(projectB.admin.cookie),
      payload: {
        assignees: [{ type: 'user', userId: projectB.user.id }],
        status: 'todo',
        baseRevision: 0,
      },
    });

    // 给翻译工序格挂载一份 5 分钟（300 秒）、10 个中文字的 .ass 字幕
    const assBuf = Buffer.from(
      '[Events]\nDialogue: 0,0:00:01.00,0:05:00.00,Default,,0,0,0,,搁置任务十个中文字测\n',
      'utf8',
    );
    const initRes = await env.app.inject({
      method: 'POST',
      url: '/api/uploads/sessions',
      headers: headers(projectB.admin.cookie),
      payload: {
        mode: 'create_artifact',
        scope: { kind: 'stage', taskId: shelvedTask.id, stageColumnId: transColId },
        name: 'shelved_trans.ass',
        filename: 'shelved_trans.ass',
        sizeBytes: assBuf.length,
        mimeType: 'text/plain',
        idempotencyKey: 'workload-test-shelved-ass-0001',
      },
    });
    expect(initRes.statusCode).toBe(201);
    const up = initRes.json();
    const putRes = await fetch(up.singlePutUrl, {
      method: 'PUT',
      headers: { 'content-type': up.mimeType },
      body: assBuf,
    });
    expect(putRes.ok).toBe(true);
    const doneRes = await env.app.inject({
      method: 'POST',
      url: `/api/uploads/sessions/${up.sessionId}/complete`,
      headers: headers(projectB.admin.cookie),
      payload: {},
    });
    expect(doneRes.statusCode).toBe(200);

    await env.app.ctx.workloadEngine.flush();

    const summaryRes = await env.app.inject({
      method: 'GET',
      url: '/api/workload/summary',
      headers: headers(projectB.admin.cookie, false),
    });
    expect(summaryRes.statusCode).toBe(200);
    const summary = summaryRes.json() as WorkloadSummaryResponse;

    // 只计入挂载了文件的 shelvedTask，不计入无文件的 emptyTask
    expect(summary.overview.totalTasks).toBe(1);
    expect(summary.tasks[0]?.taskId).toBe(shelvedTask.id);
    expect(summary.tasks[0]?.durationSec).toBe(300);
    expect(summary.tasks[0]?.cnChars).toBe(0);

    const adminStats = summary.people.find((p) => p.userId === projectB.admin.id);
    const userStats = summary.people.find((p) => p.userId === projectB.user.id);
    expect(adminStats?.avTransMin).toBe(5);
    // 校对仅 todo 且未挂文件，不应被提前计入
    expect(userStats).toBeUndefined();
  });

  it('解析器兼容全角冒号/英文时长/留念表图例行，且歌曲类保留字数、多段共用作品级总轴按段均分', async () => {
    // 1. 解析器单测
    expect(parseTitleTimeRangeSec('P1 0：00：00 - 0：19：58')).toBe(1198);
    expect(parseTitleTimeRangeSec('P1 00：00 - 05：00')).toBe(300);
    expect(parseDurationSec('22min25s')).toBe(1345);
    expect(parseDurationSec('28m')).toBe(1680);
    expect(parseDurationSec('0:00-13:00')).toBe(780);
    expect(splitFreeTextNames('不用翻')).toEqual([]);
    expect(splitFreeTextNames('甘甘 7.3')).toEqual(['甘甘']);
    expect(isArchiveLegendRow('注：绿色为已经发布')).toBe(true);
    expect(isArchiveLegendRow('以下为已发布视频')).toBe(true);

    // 2. 歌曲类保留日中字数 + 时长
    const songWs = (
      await env.app.inject({
        method: 'POST',
        url: '/api/worksheets',
        headers: headers(projectB.admin.cookie),
        payload: { name: '歌曲翻译', color: 'emerald', template: 'blank' },
      })
    ).json();
    const songTransCol = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${songWs.worksheet.id}/columns`,
        headers: headers(projectB.admin.cookie),
        payload: { name: '全曲翻译', type: 'stage' },
      })
    ).json();
    const songTask = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${songWs.worksheet.id}/tasks`,
        headers: headers(projectB.admin.cookie),
        payload: { title: '名もなき何もかも' },
      })
    ).json();
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${songTask.id}/stages/${songTransCol.id}`,
      headers: headers(projectB.admin.cookie),
      payload: {
        assignees: [{ type: 'user', userId: projectB.admin.id }],
        status: 'done',
        baseRevision: 0,
      },
    });
    const songAssBuf = Buffer.from(
      '[Events]\nDialogue: 0,0:00:00.00,0:03:00.00,Default,,0,0,0,,あいうえお\nDialogue: 0,0:00:00.00,0:03:00.00,Default,,0,0,0,,皆无其名测试\n',
      'utf8',
    );
    const songUp = (
      await env.app.inject({
        method: 'POST',
        url: '/api/uploads/sessions',
        headers: headers(projectB.admin.cookie),
        payload: {
          mode: 'create_artifact',
          scope: { kind: 'task', taskId: songTask.id },
          name: 'song_lyrics.ass',
          filename: 'song_lyrics.ass',
          sizeBytes: songAssBuf.length,
          mimeType: 'text/plain',
          idempotencyKey: 'workload-test-song-ass-0001',
        },
      })
    ).json();
    await fetch(songUp.singlePutUrl, {
      method: 'PUT',
      headers: { 'content-type': songUp.mimeType },
      body: songAssBuf,
    });
    await env.app.inject({
      method: 'POST',
      url: `/api/uploads/sessions/${songUp.sessionId}/complete`,
      headers: headers(projectB.admin.cookie),
      payload: {},
    });
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${songTask.id}`,
      headers: headers(projectB.admin.cookie),
      payload: { changes: { publishStatus: 'published' } },
    });

    // 3. 作品级全场 .ass 被 2 条分段任务共用：一条带标题时间段，一条无时间段按段数均分
    const concertWs = (
      await env.app.inject({
        method: 'POST',
        url: '/api/worksheets',
        headers: headers(projectB.admin.cookie),
        payload: { name: '长视频全熟', color: 'sky', template: 'standard_video' },
      })
    ).json();
    const concertCols = new Map<string, string>(
      concertWs.columns.map((c: { id: string; name: string }) => [c.name, c.id]),
    );
    const concertTransColId = concertCols.get('翻译');
    expect(concertTransColId).toBeDefined();
    const work = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${concertWs.worksheet.id}/works`,
        headers: headers(projectB.admin.cookie),
        payload: { name: '3rd专场演唱会' },
      })
    ).json();
    const seg1 = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${concertWs.worksheet.id}/tasks`,
        headers: headers(projectB.admin.cookie),
        payload: { title: 'P1 00：00 - 10：00', workId: work.id },
      })
    ).json();
    const seg2 = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${concertWs.worksheet.id}/tasks`,
        headers: headers(projectB.admin.cookie),
        payload: { title: '开场视频', workId: work.id },
      })
    ).json();
    for (const seg of [seg1, seg2]) {
      await env.app.inject({
        method: 'PATCH',
        url: `/api/tasks/${seg.id}/stages/${concertTransColId}`,
        headers: headers(projectB.admin.cookie),
        payload: {
          assignees: [{ type: 'user', userId: projectB.user.id }],
          status: 'done',
          baseRevision: 0,
        },
      });
    }
    const workAssBuf = Buffer.from(
      '[Events]\nDialogue: 0,0:00:00.00,0:30:00.00,Default,,0,0,0,,全场字幕测试\n',
      'utf8',
    );
    const workUp = (
      await env.app.inject({
        method: 'POST',
        url: '/api/uploads/sessions',
        headers: headers(projectB.admin.cookie),
        payload: {
          mode: 'create_artifact',
          scope: { kind: 'work', workId: work.id },
          name: '3rd_full.ass',
          filename: '3rd_full.ass',
          sizeBytes: workAssBuf.length,
          mimeType: 'text/plain',
          idempotencyKey: 'workload-test-work-ass-0001',
        },
      })
    ).json();
    await fetch(workUp.singlePutUrl, {
      method: 'PUT',
      headers: { 'content-type': workUp.mimeType },
      body: workAssBuf,
    });
    await env.app.inject({
      method: 'POST',
      url: `/api/uploads/sessions/${workUp.sessionId}/complete`,
      headers: headers(projectB.admin.cookie),
      payload: {},
    });
    await env.app.inject({
      method: 'PATCH',
      url: `/api/works/${work.id}`,
      headers: headers(projectB.admin.cookie),
      payload: { publishStatus: 'published' },
    });

    await env.app.ctx.workloadEngine.flush();

    const summary = (
      await env.app.inject({
        method: 'GET',
        url: '/api/workload/summary',
        headers: headers(projectB.admin.cookie, false),
      })
    ).json() as WorkloadSummaryResponse;

    const songItem = summary.tasks.find((t) => t.taskId === songTask.id);
    expect(songItem?.status).toBe('auto_ok');
    expect(songItem?.durationSec).toBe(180);
    expect(songItem?.jpChars).toBe(5);
    expect(songItem?.cnChars).toBe(6);

    const seg1Item = summary.tasks.find((t) => t.taskId === seg1.id);
    const seg2Item = summary.tasks.find((t) => t.taskId === seg2.id);
    expect(seg1Item?.status).toBe('auto_ok');
    expect(seg1Item?.durationSec).toBe(600); // 标题时间段 00：00 - 10：00
    expect(seg1Item?.cnChars).toBe(0);
    expect(seg2Item?.status).toBe('auto_ok');
    expect(seg2Item?.durationSec).toBe(900); // 作品全场 30 分钟 / 2 段 = 15 分钟
    expect(seg2Item?.cnChars).toBe(0);
  });

  it('防御异常负责人数据（如 kind:"user" 或缺 name）不导致汇总接口报 500', async () => {
    const userById = new Map([[projectA.admin.id, '管理员甲']]);
    const userIdByName = new Map([['管理员甲', projectA.admin.id]]);

    // 单元测试：resolveAssigneeIdentity
    expect(
      resolveAssigneeIdentity({ type: 'user', userId: projectA.admin.id }, userById, userIdByName),
    ).toEqual({
      personKey: `u:${projectA.admin.id}`,
      userId: projectA.admin.id,
      displayName: '管理员甲',
    });
    expect(
      resolveAssigneeIdentity({ type: 'text', name: ' 校对乙 ' }, userById, userIdByName),
    ).toEqual({
      personKey: 't:校对乙',
      userId: null,
      displayName: '校对乙',
    });
    expect(
      resolveAssigneeIdentity({ kind: 'text', name: '历史文本丙' }, userById, userIdByName),
    ).toEqual({
      personKey: 't:历史文本丙',
      userId: null,
      displayName: '历史文本丙',
    });
    expect(
      resolveAssigneeIdentity({ kind: 'user', userId: projectA.admin.id }, userById, userIdByName),
    ).toBeNull();
    expect(resolveAssigneeIdentity({ type: 'text' }, userById, userIdByName)).toBeNull();
    expect(
      resolveAssigneeIdentity({ type: 'text', name: null }, userById, userIdByName),
    ).toBeNull();
    expect(
      resolveAssigneeIdentity({ type: 'user', userId: '' }, userById, userIdByName),
    ).toBeNull();
    expect(resolveAssigneeIdentity(null, userById, userIdByName)).toBeNull();

    // 集成测试：直接写入脏 JSONB 至 stage_cells 后请求 GET /api/workload/summary 仍返回 200
    const wsRes = await env.app.inject({
      method: 'POST',
      url: '/api/worksheets',
      headers: headers(projectA.admin.cookie),
      payload: { name: '中短视频', color: 'sky', template: 'standard_video' },
    });
    expect(wsRes.statusCode).toBe(201);
    const ws = wsRes.json();
    const colsByName = new Map<string, string>(
      ws.columns.map((c: { id: string; name: string }) => [c.name, c.id]),
    );
    const proofColId = colsByName.get('校对')!;
    const task = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${ws.worksheet.id}/tasks`,
        headers: headers(projectA.admin.cookie),
        payload: { title: '异常负责人防御测试 00:00 - 10:00' },
      })
    ).json();

    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${task.id}/stages/${proofColId}`,
      headers: headers(projectA.admin.cookie),
      payload: {
        assignees: [{ type: 'user', userId: projectA.admin.id }],
        status: 'done',
        baseRevision: 0,
      },
    });
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${task.id}`,
      headers: headers(projectA.admin.cookie),
      payload: { changes: { publishStatus: 'published' } },
    });

    const malformedAssignees = [
      { kind: 'user', userId: projectA.user.id },
      { type: 'text' },
      { type: 'text', name: null },
      { type: 'user', userId: '' },
      null,
      { type: 'user', userId: projectA.admin.id },
      { kind: 'text', name: '历史纯文本丁' },
    ] as unknown as Assignee[];

    await env.app.ctx.db
      .update(schema.stageCells)
      .set({ assignees: malformedAssignees })
      .where(eq(schema.stageCells.taskId, task.id));

    await env.app.ctx.workloadEngine.flush();

    const summaryRes = await env.app.inject({
      method: 'GET',
      url: '/api/workload/summary',
      headers: headers(projectA.admin.cookie, false),
    });
    expect(summaryRes.statusCode).toBe(200);
    const summary = summaryRes.json() as WorkloadSummaryResponse;
    const item = summary.tasks.find((t) => t.taskId === task.id);
    expect(item).toBeDefined();
    expect(item?.durationSec).toBe(600);
    // 合法的 admin（10分/2=5分）与历史纯文本丁（5分）均正常计入，脏记录被安全忽略
    expect(item?.stageAssignees.proof).toHaveLength(2);
    expect(item?.stageAssignees.proof).toContain('历史纯文本丁');
    const adminStats = summary.people.find((p) => p.userId === projectA.admin.id);
    const legacyStats = summary.people.find((p) => p.displayName === '历史纯文本丁');
    expect(adminStats?.avProofMin).toBe(5);
    expect(legacyStats?.avProofMin).toBe(5);
  });

  it('支持内置规则集初始化、自定义规则集 CRUD、工作表绑定、实时试跑预览（不写库）与按工作表/规则集重算', async () => {
    // 1. 获取规则集列表（自动初始化 6 套内置规则集）
    const listRes = await env.app.inject({
      method: 'GET',
      url: '/api/workload/rule-sets',
      headers: headers(projectA.admin.cookie, false),
    });
    expect(listRes.statusCode).toBe(200);
    const listData = listRes.json() as WorkloadRuleSetsResponse;
    expect(listData.ruleSets.filter((r) => r.isBuiltin)).toHaveLength(6);

    const builtinAv = listData.ruleSets.find((r) => r.name === '音视频标准');
    expect(builtinAv).toBeDefined();
    if (!builtinAv) throw new Error('expected builtinAv');

    // 内置规则集不可删除
    const delBuiltinRes = await env.app.inject({
      method: 'DELETE',
      url: `/api/workload/rule-sets/${builtinAv.id}`,
      headers: headers(projectA.admin.cookie),
    });
    expect(delBuiltinRes.statusCode).toBe(409);

    // 2. 创建自定义规则集
    const createRes = await env.app.inject({
      method: 'POST',
      url: '/api/workload/rule-sets',
      headers: headers(projectA.admin.cookie),
      payload: {
        name: '自定义专栏规则',
        description: '仅从标题时长或正文统计',
        config: {
          category: 'magazine',
          includeMode: 'published_only',
          stageMappings: { 专翻: 'trans', 专校: 'proof' },
          durationSources: [],
          textSources: ['md', 'txt'],
          pageSources: ['title_page_range'],
          multiAttachmentStrategy: 'prefer_proofread',
          dedupSameSizeAttachments: true,
          ignoreUnmappedStageNotes: true,
        },
      },
    });
    expect(createRes.statusCode).toBe(201);
    const customRule = createRes.json() as WorkloadRuleSetDto;
    expect(customRule.isBuiltin).toBe(false);
    expect(customRule.config.stageMappings).toEqual({ 专翻: 'trans', 专校: 'proof' });

    // 重名创建返回 409
    const dupRes = await env.app.inject({
      method: 'POST',
      url: '/api/workload/rule-sets',
      headers: headers(projectA.admin.cookie),
      payload: { name: '自定义专栏规则', config: customRule.config },
    });
    expect(dupRes.statusCode).toBe(409);

    // 3. 新建测试工作表并绑定自定义规则集
    const ws = (
      await env.app.inject({
        method: 'POST',
        url: '/api/worksheets',
        headers: headers(projectA.admin.cookie),
        payload: { name: '特别企划', color: 'indigo', template: 'blank' },
      })
    ).json();
    const wsId: string = ws.worksheet.id;
    const customTransCol = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${wsId}/columns`,
        headers: headers(projectA.admin.cookie),
        payload: { name: '专翻', type: 'stage' },
      })
    ).json();
    const t1 = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${wsId}/tasks`,
        headers: headers(projectA.admin.cookie),
        payload: { title: '访谈特辑 (001--010)' },
      })
    ).json();
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${t1.id}/stages/${customTransCol.id}`,
      headers: headers(projectA.admin.cookie),
      payload: {
        assignees: [{ type: 'user', userId: projectA.admin.id }],
        status: 'done',
        baseRevision: 0,
      },
    });
    const mdBuf = Buffer.from('# 标题\n日本語テスト\n中文翻译八个字测\n', 'utf8');
    const up = (
      await env.app.inject({
        method: 'POST',
        url: '/api/uploads/sessions',
        headers: headers(projectA.admin.cookie),
        payload: {
          mode: 'create_artifact',
          scope: { kind: 'task', taskId: t1.id },
          name: 'interview.md',
          filename: 'interview.md',
          sizeBytes: mdBuf.length,
          mimeType: 'text/markdown',
          idempotencyKey: 'workload-test-md-0001',
        },
      })
    ).json();
    await fetch(up.singlePutUrl, {
      method: 'PUT',
      headers: { 'content-type': up.mimeType },
      body: mdBuf,
    });
    await env.app.inject({
      method: 'POST',
      url: `/api/uploads/sessions/${up.sessionId}/complete`,
      headers: headers(projectA.admin.cookie),
      payload: {},
    });
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${t1.id}`,
      headers: headers(projectA.admin.cookie),
      payload: { changes: { publishStatus: 'published', publishedAt: '2026-07-01' } },
    });
    await env.app.ctx.workloadEngine.flush();

    // 绑定工作表到自定义规则集
    const bindRes = await env.app.inject({
      method: 'PUT',
      url: `/api/workload/worksheets/${wsId}/rule`,
      headers: headers(projectA.admin.cookie),
      payload: { ruleSetId: customRule.id },
    });
    expect(bindRes.statusCode).toBe(200);
    expect(bindRes.json().isExplicit).toBe(true);

    // 绑定状态下删除规则集应返回 409
    const delBoundRes = await env.app.inject({
      method: 'DELETE',
      url: `/api/workload/rule-sets/${customRule.id}`,
      headers: headers(projectA.admin.cookie),
    });
    expect(delBoundRes.statusCode).toBe(409);

    // 4. 实时试跑预览（Dry-run）：不写库，返回新旧 diff 与选中文件
    const previewRes = await env.app.inject({
      method: 'POST',
      url: '/api/workload/rule-sets/preview',
      headers: headers(projectA.admin.cookie),
      payload: {
        ruleSetId: customRule.id,
        worksheetId: wsId,
      },
    });
    expect(previewRes.statusCode).toBe(200);
    const preview = previewRes.json() as WorkloadRulePreviewResponse;
    expect(preview.totalTasks).toBe(1);
    const pItem = preview.items[0];
    expect(pItem).toBeDefined();
    if (!pItem) throw new Error('expected preview item');
    expect(pItem.taskId).toBe(t1.id);
    expect(pItem.status).toBe('auto_ok');
    expect(pItem.jpChars).toBe(6); // 日本語テスト
    expect(pItem.cnChars).toBe(10); // 标题(2) + 中文翻译八个字测(8)
    expect(pItem.pageCount).toBe(10); // 001--010
    expect(pItem.selectedFiles).toContain('interview.md');
    // 之前按默认 av 规则算的快照未受 preview 影响（prevStatus 为 missing_source，尚未重算）
    expect(pItem.prevStatus).toBe('missing_source');

    // 5. 按 ruleSetId 局部重算，快照更新为新规则结果
    const recomputeByRuleRes = await env.app.inject({
      method: 'POST',
      url: '/api/workload/recompute',
      headers: headers(projectA.admin.cookie),
      payload: { ruleSetId: customRule.id },
    });
    expect(recomputeByRuleRes.statusCode).toBe(200);
    expect(recomputeByRuleRes.json().autoOk).toBe(1);

    // 6. 解绑后可删除自定义规则集
    const unbindRes = await env.app.inject({
      method: 'PUT',
      url: `/api/workload/worksheets/${wsId}/rule`,
      headers: headers(projectA.admin.cookie),
      payload: { ruleSetId: null },
    });
    expect(unbindRes.statusCode).toBe(200);
    expect(unbindRes.json().isExplicit).toBe(false);

    const delOkRes = await env.app.inject({
      method: 'DELETE',
      url: `/api/workload/rule-sets/${customRule.id}`,
      headers: headers(projectA.admin.cookie),
    });
    expect(delOkRes.statusCode).toBe(200);
  });

  it('歌曲标准 TXT 优先且不与 ASS 混算、多候选附件优选校对终稿不取 max()、忽略非映射列备注', async () => {
    const uploadAttachment = async (opts: {
      cookie: string;
      scope:
        | { kind: 'task'; taskId: string }
        | { kind: 'stage'; taskId: string; stageColumnId: string };
      filename: string;
      content: string;
      idempotencyKey: string;
    }) => {
      const buf = Buffer.from(opts.content, 'utf8');
      const initRes = await env.app.inject({
        method: 'POST',
        url: '/api/uploads/sessions',
        headers: headers(opts.cookie),
        payload: {
          mode: 'create_artifact',
          scope: opts.scope,
          name: opts.filename,
          filename: opts.filename,
          sizeBytes: buf.length,
          mimeType: 'text/plain',
          idempotencyKey: opts.idempotencyKey,
        },
      });
      expect(initRes.statusCode).toBe(201);
      const init = initRes.json();
      await fetch(init.singlePutUrl, {
        method: 'PUT',
        headers: { 'content-type': init.mimeType },
        body: buf,
      });
      await env.app.inject({
        method: 'POST',
        url: `/api/uploads/sessions/${init.sessionId}/complete`,
        headers: headers(opts.cookie),
        payload: {},
      });
    };

    // 1. 歌曲表：同时挂 .txt 和字数更多的 .ass，且非映射列「初版」有分工备注
    const songWs = (
      await env.app.inject({
        method: 'POST',
        url: '/api/worksheets',
        headers: headers(projectB.admin.cookie),
        payload: { name: '歌曲翻译2', color: 'emerald', template: 'blank' },
      })
    ).json();
    const songWsId: string = songWs.worksheet.id;
    const transCol = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${songWsId}/columns`,
        headers: headers(projectB.admin.cookie),
        payload: { name: '翻译', type: 'stage' },
      })
    ).json();
    const draftCol = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${songWsId}/columns`,
        headers: headers(projectB.admin.cookie),
        payload: { name: '初版', type: 'stage' },
      })
    ).json();

    const songTask = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${songWsId}/tasks`,
        headers: headers(projectB.admin.cookie),
        payload: { title: '爆ぜて咲く' },
      })
    ).json();
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${songTask.id}/stages/${transCol.id}`,
      headers: headers(projectB.admin.cookie),
      payload: {
        assignees: [{ type: 'user', userId: projectB.admin.id }],
        status: 'done',
        baseRevision: 0,
      },
    });
    // 非映射列「初版」写分工说明，由于 ignoreUnmappedStageNotes=true，不应触发 ai_needed
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${songTask.id}/stages/${draftCol.id}`,
      headers: headers(projectB.admin.cookie),
      payload: {
        assignees: [{ type: 'user', userId: projectB.user.id }],
        status: 'done',
        note: '前半后半各翻一半',
        baseRevision: 0,
      },
    });

    await uploadAttachment({
      cookie: projectB.admin.cookie,
      scope: { kind: 'task', taskId: songTask.id },
      filename: 'lyrics_final.txt',
      content: 'あいうえ\n定稿四字\n',
      idempotencyKey: 'song-txt-pref-01',
    });
    await uploadAttachment({
      cookie: projectB.admin.cookie,
      scope: { kind: 'task', taskId: songTask.id },
      filename: 'lyrics_karaoke.ass',
      content:
        '[Events]\nDialogue: 0,0:00:00.00,0:04:00.00,Default,,0,0,0,,あいうえおかきくけこ\nDialogue: 0,0:00:00.00,0:04:00.00,Default,,0,0,0,,这是非常长的特效字幕重复十个中文字\n',
      idempotencyKey: 'song-ass-pref-02',
    });
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${songTask.id}`,
      headers: headers(projectB.admin.cookie),
      payload: { changes: { publishStatus: 'published', publishedAt: '2026-08-01' } },
    });

    // 2. 杂志表：校对格挂 1 份终稿 + 翻译格挂 1 份字数更多的初稿 -> prefer_proofread 选校对格，绝不跨文件取 max()
    const magWs = (
      await env.app.inject({
        method: 'POST',
        url: '/api/worksheets',
        headers: headers(projectB.admin.cookie),
        payload: { name: '杂志', color: 'amber', template: 'blank' },
      })
    ).json();
    const magWsId: string = magWs.worksheet.id;
    const magTransCol = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${magWsId}/columns`,
        headers: headers(projectB.admin.cookie),
        payload: { name: '翻译', type: 'stage' },
      })
    ).json();
    const magProofCol = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${magWsId}/columns`,
        headers: headers(projectB.admin.cookie),
        payload: { name: '校对', type: 'stage' },
      })
    ).json();
    const magTask = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${magWsId}/tasks`,
        headers: headers(projectB.admin.cookie),
        payload: { title: '声优访谈' },
      })
    ).json();
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${magTask.id}/stages/${magTransCol.id}`,
      headers: headers(projectB.admin.cookie),
      payload: {
        assignees: [{ type: 'user', userId: projectB.admin.id }],
        status: 'done',
        baseRevision: 0,
      },
    });
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${magTask.id}/stages/${magProofCol.id}`,
      headers: headers(projectB.admin.cookie),
      payload: {
        assignees: [{ type: 'user', userId: projectB.user.id }],
        status: 'done',
        baseRevision: 0,
      },
    });
    // 翻译格挂初稿（字数多很多）
    await uploadAttachment({
      cookie: projectB.admin.cookie,
      scope: { kind: 'stage', taskId: magTask.id, stageColumnId: magTransCol.id },
      filename: 'draft.txt',
      content: 'あいうえおかきくけこさしすせそ\n这是很长的未校对初稿版本一共有二十个中文字符测试\n',
      idempotencyKey: 'workload-mag-draft-0001',
    });
    // 校对格挂终稿（字数较少，但必须选中校对格附件）
    await uploadAttachment({
      cookie: projectB.admin.cookie,
      scope: { kind: 'stage', taskId: magTask.id, stageColumnId: magProofCol.id },
      filename: 'proofread_v2.txt',
      content: 'あいう\n校对定稿五字\n',
      idempotencyKey: 'workload-mag-proof-0002',
    });
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${magTask.id}`,
      headers: headers(projectB.admin.cookie),
      payload: { changes: { publishStatus: 'published', publishedAt: '2026-08-02' } },
    });

    await env.app.ctx.workloadEngine.flush();

    const summary = (
      await env.app.inject({
        method: 'GET',
        url: '/api/workload/summary',
        headers: headers(projectB.admin.cookie, false),
      })
    ).json() as WorkloadSummaryResponse;

    const songItem = summary.tasks.find((t) => t.taskId === songTask.id);
    expect(songItem).toBeDefined();
    if (!songItem) throw new Error('expected songItem');
    expect(songItem.status).toBe('auto_ok');
    expect(songItem.aiReasons).toEqual([]);
    expect(songItem.jpChars).toBe(4); // 只取 .txt
    expect(songItem.cnChars).toBe(4); // 只取 .txt
    expect(songItem.durationSec).toBe(240); // 仍从 .ass 提取时长

    const magItem = summary.tasks.find((t) => t.taskId === magTask.id);
    expect(magItem).toBeDefined();
    if (!magItem) throw new Error('expected magItem');
    expect(magItem.status).toBe('auto_ok');
    expect(magItem.jpChars).toBe(3); // 只取校对格附件，不跨文件取 max()
    expect(magItem.cnChars).toBe(6);
  });

  it('未发布任务全 not_started 时不误计入、分年筛选严格跳过无日期并统计 undatedExcludedCount、别名归一化支持纯文本与已有用户合并', async () => {
    const ws = (
      await env.app.inject({
        method: 'POST',
        url: '/api/worksheets',
        headers: headers(projectA.admin.cookie),
        payload: { name: '总集篇测试表', color: 'sky', template: 'standard_video' },
      })
    ).json();
    const wsId: string = ws.worksheet.id;
    const colsByName = new Map<string, string>(
      ws.columns.map((c: { id: string; name: string }) => [c.name, c.id]),
    );
    const transColId = colsByName.get('翻译');
    expect(transColId).toBeDefined();
    if (!transColId) throw new Error('expected transColId');

    // 1. 未发布任务 + 作品级附件 + 所有工序格均为 not_started 且无工序级附件 -> 不计入任何人的工作量
    const work = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${wsId}/works`,
        headers: headers(projectA.admin.cookie),
        payload: { name: '总集篇对轴表' },
      })
    ).json();
    const unstartedTask = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${wsId}/tasks`,
        headers: headers(projectA.admin.cookie),
        payload: { title: '未动工段落 00:00 - 20:00', workId: work.id },
      })
    ).json();
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${unstartedTask.id}/stages/${transColId}`,
      headers: headers(projectA.admin.cookie),
      payload: {
        assignees: [{ type: 'text', name: '不应计入者' }],
        status: 'not_started',
        baseRevision: 0,
      },
    });
    const assBuf = Buffer.from(
      '[Events]\nDialogue: 0,0:00:00.00,0:20:00.00,Default,,0,0,0,,测试\n',
      'utf8',
    );
    const workUp = (
      await env.app.inject({
        method: 'POST',
        url: '/api/uploads/sessions',
        headers: headers(projectA.admin.cookie),
        payload: {
          mode: 'create_artifact',
          scope: { kind: 'work', workId: work.id },
          name: 'work_full.ass',
          filename: 'work_full.ass',
          sizeBytes: assBuf.length,
          mimeType: 'text/plain',
          idempotencyKey: 'unstarted-work-ass-01',
        },
      })
    ).json();
    await fetch(workUp.singlePutUrl, {
      method: 'PUT',
      headers: { 'content-type': workUp.mimeType },
      body: assBuf,
    });
    await env.app.inject({
      method: 'POST',
      url: `/api/uploads/sessions/${workUp.sessionId}/complete`,
      headers: headers(projectA.admin.cookie),
      payload: {},
    });

    // 2. 两条已发布任务用于验证分年筛选与别名归一化（含已有 USER 合并）
    const datedTask = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${wsId}/tasks`,
        headers: headers(projectA.admin.cookie),
        payload: { title: '有日期任务 00:00 - 10:00' },
      })
    ).json();
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${datedTask.id}/stages/${transColId}`,
      headers: headers(projectA.admin.cookie),
      payload: {
        assignees: [{ type: 'user', userId: projectA.user.id }],
        status: 'done',
        baseRevision: 0,
      },
    });
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${datedTask.id}`,
      headers: headers(projectA.admin.cookie),
      payload: { changes: { publishStatus: 'published', publishedAt: '2025-05-01' } },
    });

    const undatedTask = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${wsId}/tasks`,
        headers: headers(projectA.admin.cookie),
        payload: { title: '无日期任务 00:00 - 06:00' },
      })
    ).json();
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${undatedTask.id}/stages/${transColId}`,
      headers: headers(projectA.admin.cookie),
      payload: {
        assignees: [{ type: 'text', name: '旧马甲别名' }],
        status: 'done',
        baseRevision: 0,
      },
    });
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${undatedTask.id}`,
      headers: headers(projectA.admin.cookie),
      payload: { changes: { publishStatus: 'published', publishedAt: null } },
    });

    await env.app.ctx.workloadEngine.flush();

    // 验证未动工任务不被计入
    const fullSummary = (
      await env.app.inject({
        method: 'GET',
        url: '/api/workload/summary',
        headers: headers(projectA.admin.cookie, false),
      })
    ).json() as WorkloadSummaryResponse;
    expect(fullSummary.tasks.find((t) => t.taskId === unstartedTask.id)).toBeUndefined();
    expect(fullSummary.people.find((p) => p.displayName === '不应计入者')).toBeUndefined();
    expect(fullSummary.overview.undatedExcludedCount).toBe(0);

    // 验证分年筛选严格排除无日期任务，并正确计数 undatedExcludedCount
    const filtered2025 = (
      await env.app.inject({
        method: 'GET',
        url: '/api/workload/summary?from=2025-01-01&to=2025-12-31',
        headers: headers(projectA.admin.cookie, false),
      })
    ).json() as WorkloadSummaryResponse;
    expect(filtered2025.tasks.find((t) => t.taskId === datedTask.id)).toBeDefined();
    expect(filtered2025.tasks.find((t) => t.taskId === undatedTask.id)).toBeUndefined();
    expect(filtered2025.overview.undatedExcludedCount).toBeGreaterThanOrEqual(1);

    // 验证别名归一化：同时把纯文本「旧马甲别名」和已有用户 projectA.user 的 displayName 都映射到 projectA.admin
    const [userRow] = await env.app.ctx.db
      .select({ displayName: schema.users.displayName })
      .from(schema.users)
      .where(eq(schema.users.id, projectA.user.id));
    const [adminRow] = await env.app.ctx.db
      .select({ displayName: schema.users.displayName })
      .from(schema.users)
      .where(eq(schema.users.id, projectA.admin.id));
    if (!userRow || !adminRow) throw new Error('expected user and admin rows');

    const alias1Res = await env.app.inject({
      method: 'POST',
      url: '/api/workload/aliases',
      headers: headers(projectA.admin.cookie),
      payload: {
        aliasName: '旧马甲别名',
        targetDisplayName: adminRow.displayName,
        targetUserId: projectA.admin.id,
      },
    });
    expect(alias1Res.statusCode).toBe(201);
    const alias1 = alias1Res.json() as WorkloadAliasDto;

    const alias2Res = await env.app.inject({
      method: 'POST',
      url: '/api/workload/aliases',
      headers: headers(projectA.admin.cookie),
      payload: {
        aliasName: userRow.displayName,
        targetDisplayName: adminRow.displayName,
        targetUserId: projectA.admin.id,
      },
    });
    expect(alias2Res.statusCode).toBe(201);
    const alias2 = alias2Res.json() as WorkloadAliasDto;

    const aliasesList = (
      await env.app.inject({
        method: 'GET',
        url: '/api/workload/aliases',
        headers: headers(projectA.admin.cookie, false),
      })
    ).json() as WorkloadAliasDto[];
    expect(aliasesList.length).toBeGreaterThanOrEqual(2);

    const mergedSummary = (
      await env.app.inject({
        method: 'GET',
        url: '/api/workload/summary',
        headers: headers(projectA.admin.cookie, false),
      })
    ).json() as WorkloadSummaryResponse;
    // 纯文本别名与被合并的 user 都不再独立出现
    expect(mergedSummary.people.find((p) => p.displayName === '旧马甲别名')).toBeUndefined();
    expect(mergedSummary.people.find((p) => p.userId === projectA.user.id)).toBeUndefined();
    const mergedAdmin = mergedSummary.people.find((p) => p.userId === projectA.admin.id);
    expect(mergedAdmin).toBeDefined();
    if (!mergedAdmin) throw new Error('expected mergedAdmin');
    // datedTask(10分) + undatedTask(6分) 均并入 admin
    expect(mergedAdmin.avTransMin).toBeGreaterThanOrEqual(16);

    // 清理别名
    for (const id of [alias1.id, alias2.id]) {
      const delRes = await env.app.inject({
        method: 'DELETE',
        url: `/api/workload/aliases/${id}`,
        headers: headers(projectA.admin.cookie),
      });
      expect(delRes.statusCode).toBe(200);
    }
  });

  it('GET /api/workload/summary 支持按 worksheetId 单表过滤，排除表或不存在表返回空结果不报错', async () => {
    const ws1 = (
      await env.app.inject({
        method: 'POST',
        url: '/api/worksheets',
        headers: headers(projectA.admin.cookie),
        payload: { name: '单表过滤测试表A', color: 'sky', template: 'standard_video' },
      })
    ).json();
    const ws2 = (
      await env.app.inject({
        method: 'POST',
        url: '/api/worksheets',
        headers: headers(projectA.admin.cookie),
        payload: { name: '单表过滤测试表B', color: 'emerald', template: 'standard_video' },
      })
    ).json();
    const excludedWs = (
      await env.app.inject({
        method: 'POST',
        url: '/api/worksheets',
        headers: headers(projectA.admin.cookie),
        payload: { name: '直播与转播_单表过滤', color: 'rose', template: 'blank' },
      })
    ).json();

    const t1 = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${ws1.worksheet.id}/tasks`,
        headers: headers(projectA.admin.cookie),
        payload: { title: '表A任务 00:00 - 08:00' },
      })
    ).json();
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${t1.id}`,
      headers: headers(projectA.admin.cookie),
      payload: { changes: { publishStatus: 'published' } },
    });

    const t2 = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${ws2.worksheet.id}/tasks`,
        headers: headers(projectA.admin.cookie),
        payload: { title: '表B任务 00:00 - 12:00' },
      })
    ).json();
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${t2.id}`,
      headers: headers(projectA.admin.cookie),
      payload: { changes: { publishStatus: 'published' } },
    });

    await env.app.ctx.workloadEngine.flush();

    // 1. 仅查询 ws1
    const res1 = await env.app.inject({
      method: 'GET',
      url: `/api/workload/summary?worksheetId=${ws1.worksheet.id}`,
      headers: headers(projectA.admin.cookie, false),
    });
    expect(res1.statusCode).toBe(200);
    const body1 = res1.json() as WorkloadSummaryResponse;
    expect(body1.tasks).toHaveLength(1);
    expect(body1.tasks[0]?.taskId).toBe(t1.id);
    expect(body1.tasks[0]?.worksheetId).toBe(ws1.worksheet.id);
    expect(body1.overview.totalTasks).toBe(1);

    // 2. 查询 excluded 类型工作表返回空列表而非报错
    const resExcluded = await env.app.inject({
      method: 'GET',
      url: `/api/workload/summary?worksheetId=${excludedWs.worksheet.id}`,
      headers: headers(projectA.admin.cookie, false),
    });
    expect(resExcluded.statusCode).toBe(200);
    const bodyExcluded = resExcluded.json() as WorkloadSummaryResponse;
    expect(bodyExcluded.tasks).toEqual([]);
    expect(bodyExcluded.overview.totalTasks).toBe(0);

    // 3. 查询不存在的 UUID 也返回空列表而非报错
    const resMissing = await env.app.inject({
      method: 'GET',
      url: '/api/workload/summary?worksheetId=00000000-0000-4000-8000-000000000000',
      headers: headers(projectA.admin.cookie, false),
    });
    expect(resMissing.statusCode).toBe(200);
    const bodyMissing = resMissing.json() as WorkloadSummaryResponse;
    expect(bodyMissing.tasks).toEqual([]);
    expect(bodyMissing.overview.totalTasks).toBe(0);
  });
});
