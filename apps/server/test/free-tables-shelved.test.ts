import type {
  BoardResponse,
  MyTasksResponse,
  SearchResponse,
  TaskDetail,
  WorksheetFullResponse,
  WorksheetSummary,
} from '@nw/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestEnv, createTwoProjects, TEST_ORIGIN, type TestEnv } from './helpers.js';

describe('阶段 5 T4: 自由表格、通用文档在线表与已搁置状态', () => {
  let env: TestEnv;

  beforeAll(async () => {
    env = await createTestEnv();
  });

  afterAll(async () => {
    await env.cleanup();
  });

  it('自由表格 CRUD、禁建工序列、多行文本、/docs 放置、搜索与看板彻底隔离', async () => {
    const { projectA, projectB } = await createTwoProjects(env.app.ctx.db);

    // 1. 新建顶栏自由表格（默认 3 列）
    const freeRes = await env.app.inject({
      method: 'POST',
      url: '/api/worksheets',
      headers: {
        cookie: projectA.user.cookie,
        origin: TEST_ORIGIN,
        'content-type': 'application/json',
      },
      payload: JSON.stringify({ name: '相关收益自由表', template: 'free_blank' }),
    });
    expect(freeRes.statusCode).toBe(201);
    const { worksheet: freeWs, columns: freeCols } = freeRes.json();
    expect(freeWs.kind).toBe('free');
    expect(freeWs.placement).toBe('topbar');
    expect(freeCols).toHaveLength(3);

    // 2. 自由表禁止新增 stage 工序列
    const badStage = await env.app.inject({
      method: 'POST',
      url: `/api/worksheets/${freeWs.id}/columns`,
      headers: {
        cookie: projectA.user.cookie,
        origin: TEST_ORIGIN,
        'content-type': 'application/json',
      },
      payload: JSON.stringify({ name: '非法工序', type: 'stage' }),
    });
    expect(badStage.statusCode).toBe(400);

    // 3. 自由表允许省略 title 直接写多行 customValues（上限 2000 字符）
    const multilineNote = '第一行说明\r\n第二行详情\n第三行备注';
    const rowRes = await env.app.inject({
      method: 'POST',
      url: `/api/worksheets/${freeWs.id}/tasks`,
      headers: {
        cookie: projectA.user.cookie,
        origin: TEST_ORIGIN,
        'content-type': 'application/json',
      },
      payload: JSON.stringify({
        customValues: { [freeCols[0].id]: multilineNote, [freeCols[1].id]: '800元' },
      }),
    });
    expect(rowRes.statusCode).toBe(201);
    const freeRow = rowRes.json();
    expect(freeRow.customValues[freeCols[0].id]).toBe('第一行说明\n第二行详情\n第三行备注');
    expect(freeRow.title).toBe('第一行说明 第二行详情 第三行备注');

    // 4. 在 /docs 建在线自由表格（placement='docs' 自动强制 kind='free'）
    const docsSheetRes = await env.app.inject({
      method: 'POST',
      url: '/api/worksheets',
      headers: {
        cookie: projectA.user.cookie,
        origin: TEST_ORIGIN,
        'content-type': 'application/json',
      },
      payload: JSON.stringify({
        name: '⭐翻译对照表⭐',
        placement: 'docs',
        initialColumns: [
          { name: '日文/原词', type: 'text' },
          { name: '中文译名', type: 'text' },
        ],
      }),
    });
    expect(docsSheetRes.statusCode).toBe(201);
    const { worksheet: docsWs, columns: docsCols } = docsSheetRes.json();
    expect(docsWs.kind).toBe('free');
    expect(docsWs.placement).toBe('docs');
    expect(docsCols).toHaveLength(2);

    const termRowRes = await env.app.inject({
      method: 'POST',
      url: `/api/worksheets/${docsWs.id}/tasks`,
      headers: {
        cookie: projectA.user.cookie,
        origin: TEST_ORIGIN,
        'content-type': 'application/json',
      },
      payload: JSON.stringify({
        workName: '通用日语',
        customValues: {
          [docsCols[0].id]: 'トゲナシトゲアリ',
          [docsCols[1].id]: '无刺有刺',
        },
      }),
    });
    expect(termRowRes.statusCode).toBe(201);
    const termRow = termRowRes.json();

    // 5. GET /api/worksheets?placement=topbar 与 ?placement=docs 严格过滤
    const topbarList = (
      await env.app.inject({
        method: 'GET',
        url: '/api/worksheets?placement=topbar',
        headers: { cookie: projectA.user.cookie },
      })
    ).json() as WorksheetSummary[];
    expect(topbarList.map((w) => w.id)).toEqual([freeWs.id]);

    const docsList = (
      await env.app.inject({
        method: 'GET',
        url: '/api/worksheets?placement=docs',
        headers: { cookie: projectA.user.cookie },
      })
    ).json() as WorksheetSummary[];
    expect(docsList.map((w) => w.id)).toEqual([docsWs.id]);

    // 6. 融合搜索命中 /docs 在线表格归入 docSheets，且跨项目 404/不可见
    const searchRes = await env.app.inject({
      method: 'GET',
      url: `/api/search?q=${encodeURIComponent('无刺有刺')}`,
      headers: { cookie: projectA.user.cookie },
    });
    expect(searchRes.statusCode).toBe(200);
    const searchBody = searchRes.json() as SearchResponse;
    expect(
      searchBody.docSheets?.some((d) => d.worksheetId === docsWs.id && d.taskId === termRow.id),
    ).toBe(true);

    const searchCross = await env.app.inject({
      method: 'GET',
      url: `/api/search?q=${encodeURIComponent('无刺有刺')}`,
      headers: { cookie: projectB.user.cookie },
    });
    expect((searchCross.json() as SearchResponse).docSheets ?? []).toHaveLength(0);

    // 7. 看板与我的任务绝不出现自由表格
    const boardRes = await env.app.inject({
      method: 'GET',
      url: '/api/board',
      headers: { cookie: projectA.user.cookie },
    });
    const board = boardRes.json() as BoardResponse;
    expect(board.worksheets.some((w) => w.id === freeWs.id || w.id === docsWs.id)).toBe(false);
    expect(board.cards).toHaveLength(0);
  });

  it('已搁置（shelved）任务离开看板与我的任务，切回未发布后恢复上看板', async () => {
    const { projectA } = await createTwoProjects(env.app.ctx.db);

    const wsRes = await env.app.inject({
      method: 'POST',
      url: '/api/worksheets',
      headers: {
        cookie: projectA.admin.cookie,
        origin: TEST_ORIGIN,
        'content-type': 'application/json',
      },
      payload: JSON.stringify({ name: '视频制作表', template: 'standard_video' }),
    });
    const { worksheet, columns } = wsRes.json();
    const axisCol = columns.find((c: { name: string }) => c.name === '时轴');

    const taskRes = await env.app.inject({
      method: 'POST',
      url: `/api/worksheets/${worksheet.id}/tasks`,
      headers: {
        cookie: projectA.admin.cookie,
        origin: TEST_ORIGIN,
        'content-type': 'application/json',
      },
      payload: JSON.stringify({ title: '撞车待搁置任务' }),
    });
    const task = taskRes.json();

    // 分配给普通用户并设为进行中
    await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${task.id}/stages/${axisCol.id}`,
      headers: {
        cookie: projectA.admin.cookie,
        origin: TEST_ORIGIN,
        'content-type': 'application/json',
      },
      payload: JSON.stringify({
        assignees: [{ type: 'user', userId: projectA.user.id }],
        status: 'in_progress',
        baseRevision: 0,
      }),
    });

    // 初始出现在看板与我的任务
    const board1 = (
      await env.app.inject({
        method: 'GET',
        url: '/api/board',
        headers: { cookie: projectA.user.cookie },
      })
    ).json() as BoardResponse;
    expect(board1.cards.some((c) => c.taskId === task.id)).toBe(true);
    expect(board1.myInProgress.some((c) => c.taskId === task.id)).toBe(true);

    // 设为已搁置
    const shelveRes = await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${task.id}`,
      headers: {
        cookie: projectA.admin.cookie,
        origin: TEST_ORIGIN,
        'content-type': 'application/json',
      },
      payload: JSON.stringify({ changes: { publishStatus: 'shelved' } }),
    });
    expect(shelveRes.statusCode).toBe(200);
    expect(shelveRes.json().publishStatus).toBe('shelved');

    // 立即离开看板与我的任务
    const board2 = (
      await env.app.inject({
        method: 'GET',
        url: '/api/board',
        headers: { cookie: projectA.user.cookie },
      })
    ).json() as BoardResponse;
    expect(board2.cards.some((c) => c.taskId === task.id)).toBe(false);
    expect(board2.myInProgress.some((c) => c.taskId === task.id)).toBe(false);

    const myTasks2 = (
      await env.app.inject({
        method: 'GET',
        url: '/api/my-tasks',
        headers: { cookie: projectA.user.cookie },
      })
    ).json() as MyTasksResponse;
    expect([...myTasks2.inProgress, ...myTasks2.notStarted, ...myTasks2.completed]).toHaveLength(0);

    // 切回未发布后立刻回到看板
    const reactivateRes = await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${task.id}`,
      headers: {
        cookie: projectA.admin.cookie,
        origin: TEST_ORIGIN,
        'content-type': 'application/json',
      },
      payload: JSON.stringify({ changes: { publishStatus: 'unpublished' } }),
    });
    expect(reactivateRes.statusCode).toBe(200);
    const board3 = (
      await env.app.inject({
        method: 'GET',
        url: '/api/board',
        headers: { cookie: projectA.user.cookie },
      })
    ).json() as BoardResponse;
    expect(board3.cards.some((c) => c.taskId === task.id)).toBe(true);
  });

  it('归属作品的任务由作品统一管理发布/搁置状态，移出作品或解散分组时继承作品发布状态', async () => {
    const { projectA } = await createTwoProjects(env.app.ctx.db);

    const wsRes = await env.app.inject({
      method: 'POST',
      url: '/api/worksheets',
      headers: {
        cookie: projectA.admin.cookie,
        origin: TEST_ORIGIN,
        'content-type': 'application/json',
      },
      payload: JSON.stringify({ name: '作品级发布测试表', template: 'standard_video' }),
    });
    expect(wsRes.statusCode).toBe(201);
    const { worksheet: ws } = wsRes.json() as { worksheet: { id: string } };

    const workRes = await env.app.inject({
      method: 'POST',
      url: `/api/worksheets/${ws.id}/works`,
      headers: {
        cookie: projectA.admin.cookie,
        origin: TEST_ORIGIN,
        'content-type': 'application/json',
      },
      payload: JSON.stringify({ name: '测试演唱会作品' }),
    });
    expect(workRes.statusCode).toBe(201);
    const work = workRes.json() as { id: string; publishStatus: string };
    expect(work.publishStatus).toBe('unpublished');

    const t1 = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${ws.id}/tasks`,
        headers: {
          cookie: projectA.admin.cookie,
          origin: TEST_ORIGIN,
          'content-type': 'application/json',
        },
        payload: JSON.stringify({ title: '分段一', workId: work.id }),
      })
    ).json() as TaskDetail;

    const t2 = (
      await env.app.inject({
        method: 'POST',
        url: `/api/worksheets/${ws.id}/tasks`,
        headers: {
          cookie: projectA.admin.cookie,
          origin: TEST_ORIGIN,
          'content-type': 'application/json',
        },
        payload: JSON.stringify({ title: '分段二', workId: work.id }),
      })
    ).json() as TaskDetail;

    // 1. 禁止直接修改归属作品任务的发布状态
    const forbidRes = await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${t1.id}`,
      headers: {
        cookie: projectA.admin.cookie,
        origin: TEST_ORIGIN,
        'content-type': 'application/json',
      },
      payload: JSON.stringify({ changes: { publishStatus: 'published' } }),
    });
    expect(forbidRes.statusCode).toBe(400);

    // 1b. 允许归属作品的子任务独立维护 publishUrl / publishedAt
    const subUrlRes = await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${t2.id}`,
      headers: {
        cookie: projectA.admin.cookie,
        origin: TEST_ORIGIN,
        'content-type': 'application/json',
      },
      payload: JSON.stringify({
        changes: {
          publishedAt: '2026-05-02',
          publishUrl: 'https://example.com/concert-part2',
        },
        force: true,
      }),
    });
    expect(subUrlRes.statusCode).toBe(200);
    const t2Updated = subUrlRes.json() as TaskDetail;
    expect(t2Updated.publishedAt).toBe('2026-05-02');
    expect(t2Updated.publishUrl).toBe('https://example.com/concert-part2');

    // 2. 通过作品接口设为已发布，整组任务立即离开看板
    const pubWorkRes = await env.app.inject({
      method: 'PATCH',
      url: `/api/worksheets/${ws.id}/works/${work.id}`,
      headers: {
        cookie: projectA.admin.cookie,
        origin: TEST_ORIGIN,
        'content-type': 'application/json',
      },
      payload: JSON.stringify({
        publishStatus: 'published',
        publishedAt: '2026-05-01',
        publishUrl: 'https://example.com/concert',
      }),
    });
    expect(pubWorkRes.statusCode).toBe(200);

    const boardAfterPub = (
      await env.app.inject({
        method: 'GET',
        url: '/api/board',
        headers: { cookie: projectA.user.cookie },
      })
    ).json() as BoardResponse;
    expect(boardAfterPub.cards.some((c) => c.taskId === t1.id || c.taskId === t2.id)).toBe(false);

    // 3. 将分段一移出作品为独立任务，应自动继承作品当前发布状态与日期/链接
    const detachRes = await env.app.inject({
      method: 'PATCH',
      url: `/api/tasks/${t1.id}`,
      headers: {
        cookie: projectA.admin.cookie,
        origin: TEST_ORIGIN,
        'content-type': 'application/json',
      },
      payload: JSON.stringify({ changes: { workId: null }, force: true }),
    });
    expect(detachRes.statusCode).toBe(200);
    const detached = detachRes.json() as TaskDetail;
    expect(detached.workId).toBeNull();
    expect(detached.publishStatus).toBe('published');
    expect(detached.publishedAt).toBe('2026-05-01');
    expect(detached.publishUrl).toBe('https://example.com/concert');

    // 4. 将作品改为已搁置并解散分组，分段二应继承已搁置状态
    await env.app.inject({
      method: 'PATCH',
      url: `/api/worksheets/${ws.id}/works/${work.id}`,
      headers: {
        cookie: projectA.admin.cookie,
        origin: TEST_ORIGIN,
        'content-type': 'application/json',
      },
      payload: JSON.stringify({ publishStatus: 'shelved' }),
    });
    const ungroupRes = await env.app.inject({
      method: 'POST',
      url: `/api/worksheets/${ws.id}/works/${work.id}/ungroup`,
      headers: {
        cookie: projectA.admin.cookie,
        origin: TEST_ORIGIN,
        'content-type': 'application/json',
      },
      payload: JSON.stringify({ deleteSharedArtifacts: false }),
    });
    expect(ungroupRes.statusCode).toBe(200);

    const wsFull = (
      await env.app.inject({
        method: 'GET',
        url: `/api/worksheets/${ws.id}`,
        headers: { cookie: projectA.admin.cookie },
      })
    ).json() as WorksheetFullResponse;
    const t2After = wsFull.tasks.find((t) => t.id === t2.id);
    expect(t2After?.workId).toBeNull();
    expect(t2After?.publishStatus).toBe('shelved');
    expect(t2After?.publishedAt).toBe('2026-05-02');
    expect(t2After?.publishUrl).toBe('https://example.com/concert-part2');
  });
});
