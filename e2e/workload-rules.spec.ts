import { type APIRequestContext, expect, type Page, test } from '@playwright/test';
import { loginViaUi, readE2eState } from './helpers.js';

const ORIGIN = 'http://127.0.0.1:3100';
const ADMIN_LOGIN = 'admin_e2e';
const ADMIN_PW = 'AdminE2eSecret_2026!';

async function ensureAdminSession(
  request: APIRequestContext,
): Promise<{ cookie: string; userId: string; displayName: string }> {
  let cookie: string | undefined;

  const tryLogin = await request.post(`${ORIGIN}/api/auth/login`, {
    headers: { origin: ORIGIN },
    data: { loginName: ADMIN_LOGIN, password: ADMIN_PW },
  });
  if (tryLogin.ok()) {
    cookie = (tryLogin.headers()['set-cookie'] ?? '').match(/nw_session=[^;]+/)?.[0];
  }

  if (!cookie) {
    const { resetUrl } = readE2eState();
    const token = resetUrl.split('/reset/')[1];
    const resetRes = await request.post(`${ORIGIN}/api/password-resets/${token}`, {
      headers: { origin: ORIGIN },
      data: { password: ADMIN_PW },
    });
    expect(resetRes.ok()).toBe(true);

    const login2 = await request.post(`${ORIGIN}/api/auth/login`, {
      headers: { origin: ORIGIN },
      data: { loginName: ADMIN_LOGIN, password: ADMIN_PW },
    });
    expect(login2.ok()).toBe(true);
    cookie = (login2.headers()['set-cookie'] ?? '').match(/nw_session=[^;]+/)?.[0];
  }

  if (!cookie) throw new Error('管理员登录未返回会话 Cookie');

  const meRes = await request.get(`${ORIGIN}/api/auth/me`, {
    headers: { cookie },
  });
  expect(meRes.ok()).toBe(true);
  const me = (await meRes.json()) as {
    user: { id: string; displayName: string };
  };
  return { cookie, userId: me.user.id, displayName: me.user.displayName };
}

function attachErrorCollectors(page: Page): { consoleErrors: string[]; pageErrors: string[] } {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });
  return { consoleErrors, pageErrors };
}

async function expectNoHorizontalOverflowWithin1Px(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    metrics.scrollWidth,
    `页面出现横向溢出: scrollWidth=${metrics.scrollWidth}, innerWidth=${metrics.innerWidth}`,
  ).toBeLessThanOrEqual(metrics.innerWidth + 1);
}

test.describe('工作量统计（/workload）：统计总览、可复用规则集试跑与别名归一化', () => {
  test('完整端到端流程（桌面端 + 390×844 窄屏验收）', async ({ browser, request }) => {
    const admin = await ensureAdminSession(request);

    // 造数：创建 1 张用于试跑预览的测试工作表，包含 1 条完工任务（标题含时间段）
    const wsName = '工作量规则试跑测试表';
    const wsRes = await request.post(`${ORIGIN}/api/worksheets`, {
      headers: { cookie: admin.cookie, origin: ORIGIN },
      data: { name: wsName, color: 'sky', template: 'standard_video' },
    });
    expect(wsRes.status()).toBe(201);
    const { worksheet, columns } = (await wsRes.json()) as {
      worksheet: { id: string };
      columns: Array<{ id: string; name: string; type: string }>;
    };

    const taskRes = await request.post(`${ORIGIN}/api/worksheets/${worksheet.id}/tasks`, {
      headers: { cookie: admin.cookie, origin: ORIGIN },
      data: { title: 'P1 0:00:00 - 0:15:00', workName: '工作量试跑作品' },
    });
    expect(taskRes.status()).toBe(201);
    const task = (await taskRes.json()) as { id: string };

    // 再创建 1 条无所属作品的独立任务，验证原表顺序下直接以一级卡片展示（不套未分组盒子）
    const standaloneTaskRes = await request.post(`${ORIGIN}/api/worksheets/${worksheet.id}/tasks`, {
      headers: { cookie: admin.cookie, origin: ORIGIN },
      data: { title: '独立任务 0:00:00 - 0:08:00' },
    });
    expect(standaloneTaskRes.status()).toBe(201);
    const standaloneTask = (await standaloneTaskRes.json()) as { id: string };

    // 将全部工序列设为已完成，确保 published_or_done 模式下必被纳入试跑预览
    const stageCols = columns.filter((c) => c.type === 'stage');
    expect(stageCols.length).toBeGreaterThan(0);
    for (const targetTaskId of [task.id, standaloneTask.id]) {
      for (const col of stageCols) {
        const patchRes = await request.patch(
          `${ORIGIN}/api/tasks/${targetTaskId}/stages/${col.id}`,
          {
            headers: { cookie: admin.cookie, origin: ORIGIN },
            data: {
              assignees: [{ type: 'user', userId: admin.userId }],
              status: 'done',
              baseRevision: 0,
            },
          },
        );
        expect(patchRes.ok()).toBe(true);
      }
    }

    // 1. 桌面端：管理员登录并点击顶栏进入 /workload
    const desktopCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await desktopCtx.newPage();
    await loginViaUi(page, ADMIN_LOGIN, ADMIN_PW);
    const desktopErrors = attachErrorCollectors(page);

    const topbarWorkloadTab = page.getByTestId('topbar-workload-tab');
    await expect(topbarWorkloadTab).toBeVisible();
    await topbarWorkloadTab.click();
    await expect(page).toHaveURL(/\/workload/);
    await expect(page.getByTestId('workload-page')).toBeVisible();

    // 2. Tab 1（统计总览）：验证 5 大类独立榜单标签均存在
    await expect(page.getByTestId('workload-tab-summary')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('workload-summary-panel')).toBeVisible();

    for (const cat of ['av', 'comic', 'magazine', 'song', 'weekly'] as const) {
      await expect(page.getByTestId(`workload-board-tab-${cat}`)).toBeVisible();
    }

    // 3. Tab 2（规则集与试跑）：验证 6 套内置规则集 -> 新建自定义规则集 -> 试跑预览 -> 清理删除
    await page.getByTestId('workload-tab-rules').click();
    await expect(page.getByTestId('workload-rules-panel')).toBeVisible();

    const ruleSetList = page.getByTestId('workload-ruleset-list');
    await expect(ruleSetList).toBeVisible();
    await expect(ruleSetList.getByText('内置', { exact: true })).toHaveCount(6);

    // 新建自定义规则集
    const customRuleName = '测试歌曲纯TXT规则';
    await page.getByTestId('workload-ruleset-create-btn').click();
    await expect(page.getByTestId('workload-new-ruleset-name-input')).toBeVisible();
    await page.getByTestId('workload-new-ruleset-name-input').fill(customRuleName);

    const [createRuleRes] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().endsWith('/api/workload/rule-sets') && res.request().method() === 'POST',
      ),
      page.getByTestId('workload-new-ruleset-submit-btn').click(),
    ]);
    expect(createRuleRes.status()).toBe(201);
    await expect(page.getByTestId('workload-ruleset-name-input')).toHaveValue(customRuleName);
    await expect(ruleSetList).toContainText(customRuleName);

    // 选中刚才创建的测试工作表：无需点击试跑，核对台应直接渲染真实任务行与算值
    const worksheetSelect = page.getByRole('combobox', { name: '选择试跑工作表' });
    await expect(worksheetSelect).toBeVisible();
    await worksheetSelect.click();
    await page.getByRole('option', { name: new RegExp(wsName) }).click();

    const workbenchTable = page.getByTestId('workload-workbench-table');
    await expect(workbenchTable).toBeVisible();
    await expect(workbenchTable).not.toContainText('未分组任务');

    const workGroup = page.getByTestId('workload-work-group').filter({ hasText: '工作量试跑作品' });
    await expect(workGroup).toHaveCount(1);
    await expect(workGroup).toContainText('1 条任务');
    await expect(workGroup).toContainText('小计：15 分');

    const standaloneCard = page
      .getByTestId('workload-standalone-card')
      .filter({ hasText: '独立任务 0:00:00 - 0:08:00' });
    await expect(standaloneCard).toHaveCount(1);
    await expect(standaloneCard).toContainText('8 分');

    const taskRow = workGroup
      .getByTestId('workload-workbench-row')
      .filter({ hasText: 'P1 0:00:00 - 0:15:00' });
    await expect(taskRow).toHaveCount(1);
    await expect(taskRow).toContainText('15 分');

    // 验证作品分组可折叠/展开
    const groupToggle = workGroup.getByTestId('workload-work-group-toggle');
    await groupToggle.click();
    await expect(taskRow).toHaveCount(0);
    await groupToggle.click();
    await expect(taskRow).toHaveCount(1);

    // 点击核对台任务行 -> 右侧滑出 TaskDetailDrawer 且展示工作量解析明细卡片
    await taskRow.click();
    const drawer = page.getByTestId('task-detail-drawer');
    await expect(drawer).toBeVisible();
    const workloadCard = page.getByTestId('task-drawer-workload-card');
    await expect(workloadCard).toBeVisible();
    await expect(workloadCard).toContainText('命中证据');
    await expect(workloadCard).toContainText('15 分');

    const drawerRecomputeBtn = page.getByTestId('task-drawer-workload-recompute-btn');
    const drawerManualBtn = page.getByTestId('task-drawer-workload-manual-btn');
    await expect(drawerRecomputeBtn).toBeVisible();
    await expect(drawerManualBtn).toBeVisible();

    // 在抽屉内直接点击「重算此任务」，等待 POST /api/workload/recompute 返回 200
    const [recomputeTaskRes] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().endsWith('/api/workload/recompute') && res.request().method() === 'POST',
      ),
      drawerRecomputeBtn.click(),
    ]);
    expect(recomputeTaskRes.status()).toBe(200);

    // 关闭抽屉，验证核对台依然正常展示
    await page.getByRole('button', { name: '关闭侧栏' }).click();
    await expect(drawer).toBeHidden();
    await expect(workbenchTable).toBeVisible();
    await expect(taskRow).toBeVisible();
    await expect(taskRow).toContainText('15 分');

    // 点击「试跑预览（不落库）」叠加差异对比
    const previewBtn = page.getByTestId('workload-preview-btn');
    await expect(previewBtn).toBeEnabled();
    const [previewRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().endsWith('/api/workload/rule-sets/preview') &&
          res.request().method() === 'POST',
      ),
      previewBtn.click(),
    ]);
    expect(previewRes.ok()).toBe(true);

    await expect(page.getByTestId('workload-preview-banner')).toBeVisible();
    await expect(page.getByTestId('workload-preview-summary')).toBeVisible();
    await expect(page.getByTestId('workload-preview-summary')).toContainText(wsName);
    await expect(page.getByTestId('workload-preview-table')).toBeVisible();
    await expect(page.getByTestId('workload-preview-table')).toContainText('P1 0:00:00 - 0:15:00');
    const previewExitBtn = page.getByTestId('workload-preview-exit-btn');
    await expect(previewExitBtn).toBeVisible();
    await previewExitBtn.click();
    await expect(page.getByTestId('workload-preview-banner')).toBeHidden();
    await expect(workbenchTable).toBeVisible();

    // 删除刚才新建的自定义规则集，保持环境干净
    await page.getByTestId('workload-ruleset-delete-btn').click();
    const [deleteRuleRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/workload/rule-sets/') && res.request().method() === 'DELETE',
      ),
      page.getByRole('button', { name: '确认删除' }).click(),
    ]);
    expect(deleteRuleRes.ok()).toBe(true);
    await expect(ruleSetList).not.toContainText(customRuleName);

    // 4. Tab 3（别名归一化）：新增别名映射 -> 验证出现 -> 删除并验证移除
    await page.getByTestId('workload-tab-aliases').click();
    await expect(page.getByTestId('workload-aliases-panel')).toBeVisible();

    const aliasName = '测试别名_E2E';
    await page.getByTestId('workload-alias-name-input').fill(aliasName);
    await page.getByTestId('workload-alias-target-input').fill(admin.displayName);

    const [createAliasRes] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().endsWith('/api/workload/aliases') && res.request().method() === 'POST',
      ),
      page.getByTestId('workload-alias-submit-btn').click(),
    ]);
    expect(createAliasRes.status()).toBe(201);

    const aliasTable = page.getByTestId('workload-aliases-table');
    await expect(aliasTable).toBeVisible();
    const aliasRow = aliasTable.locator('tbody tr', { hasText: aliasName });
    await expect(aliasRow).toBeVisible();
    await expect(aliasRow).toContainText(admin.displayName);

    // 删除刚才新增的别名映射
    const [deleteAliasRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/api/workload/aliases/') && res.request().method() === 'DELETE',
      ),
      aliasRow.locator('[data-testid^="workload-alias-delete-"]').click(),
    ]);
    expect(deleteAliasRes.ok()).toBe(true);
    await expect(aliasRow).toHaveCount(0);

    expect(desktopErrors.consoleErrors, '桌面端不应产生 console error').toEqual([]);
    expect(desktopErrors.pageErrors, '桌面端不应产生未捕获 pageerror').toEqual([]);
    await desktopCtx.close();

    // 5. 390×844 窄屏视口：访问 /workload 切换 3 个 Tab，验证无横向溢出且无报错
    const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const mobilePage = await mobileCtx.newPage();
    await loginViaUi(mobilePage, ADMIN_LOGIN, ADMIN_PW);
    const mobileErrors = attachErrorCollectors(mobilePage);
    await mobilePage.goto('/workload');
    await expect(mobilePage.getByTestId('workload-page')).toBeVisible();

    // Tab 1: 统计总览
    await expect(mobilePage.getByTestId('workload-summary-panel')).toBeVisible();
    await expectNoHorizontalOverflowWithin1Px(mobilePage);

    // Tab 2: 规则集与试跑
    await mobilePage.getByTestId('workload-tab-rules').click();
    await expect(mobilePage.getByTestId('workload-rules-panel')).toBeVisible();
    await expectNoHorizontalOverflowWithin1Px(mobilePage);

    // Tab 3: 别名归一化
    await mobilePage.getByTestId('workload-tab-aliases').click();
    await expect(mobilePage.getByTestId('workload-aliases-panel')).toBeVisible();
    await expectNoHorizontalOverflowWithin1Px(mobilePage);

    expect(mobileErrors.consoleErrors, '窄屏端不应产生 console error').toEqual([]);
    expect(mobileErrors.pageErrors, '窄屏端不应产生未捕获 pageerror').toEqual([]);
    await mobileCtx.close();
  });
});
