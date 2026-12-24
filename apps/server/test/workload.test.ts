import type { Assignee, WorkloadSummaryResponse } from '@nw/shared';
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
    const transColId = colsByName.get('翻译')!;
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

    // 8. 手动修正锁定 & 解除恢复自动解析
    const patchRes = await env.app.inject({
      method: 'PATCH',
      url: `/api/workload/tasks/${taskId}`,
      headers: headers(projectA.admin.cookie),
      payload: { durationSec: 1200, cnChars: 500, manualOverride: true },
    });
    expect(patchRes.statusCode).toBe(200);

    const recomputeRes = await env.app.inject({
      method: 'POST',
      url: '/api/workload/recompute',
      headers: headers(projectA.admin.cookie),
      payload: {},
    });
    expect(recomputeRes.json().skippedManual).toBe(1);

    // 恢复自动解析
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
    const transColId = colsByName.get('翻译')!;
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
});
