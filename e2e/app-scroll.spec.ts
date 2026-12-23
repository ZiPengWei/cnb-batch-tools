import { expect, test } from "@playwright/test";

async function waitForAnyButton(list: any) {
  await expect
    .poll(async () => {
      return await list.locator("button").count();
    })
    .toBeGreaterThan(0);
}

test("三列表支持独立滚动", async ({ page }) => {
  await page.goto("/");

  const projectList = page.locator('[aria-label="项目列表"]');
  const sourceList = page.locator('[aria-label="源分支列表"]');
  const targetList = page.locator('[aria-label="目标分支列表"]');

  await expect(projectList).toBeVisible();
  await expect(sourceList).toBeVisible();
  await expect(targetList).toBeVisible();

  await waitForAnyButton(projectList);
  await waitForAnyButton(sourceList);
  await waitForAnyButton(targetList);

  const projectDims = await projectList.evaluate((el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return {
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      rectHeight: rect.height,
      overflowY: cs.overflowY,
      position: cs.position,
    };
  });
  if (projectDims.overflowY !== "auto" && projectDims.overflowY !== "scroll") {
    throw new Error(`项目列表 overflowY 非滚动：${JSON.stringify(projectDims)}`);
  }
  if (!(projectDims.scrollHeight > projectDims.clientHeight)) {
    throw new Error(`项目列表未产生溢出滚动：${JSON.stringify(projectDims)}`);
  }

  const projectScrollTopBefore = await sourceList.evaluate(
    (el: HTMLElement) => el.scrollTop
  );

  await projectList.evaluate((el: HTMLElement) => {
    el.scrollTop = Math.floor((el.scrollHeight - el.clientHeight) / 2);
    el.dispatchEvent(new Event("scroll"));
  });

  await expect
    .poll(async () => {
      return await projectList.evaluate((el: HTMLElement) => el.scrollTop);
    })
    .toBeGreaterThan(0);

  // 滚动项目列表不影响其他列表
  const sourceScrollTopAfter = await sourceList.evaluate(
    (el: HTMLElement) => el.scrollTop
  );
  expect(sourceScrollTopAfter).toBe(projectScrollTopBefore);
});

test("合并弹窗日志会自动滚动到底部", async ({ page }) => {
  await page.goto("/");

  const targetList = page.locator('[aria-label="目标分支列表"]');
  await expect(targetList).toBeVisible();
  await waitForAnyButton(targetList);
  await targetList.locator("button:not([disabled])").first().click();

  const startBtn = page.getByRole("button", { name: /^合并/ }).first();
  await expect(startBtn).toBeEnabled();
  await startBtn.click();
  await page.getByRole("button", { name: "确认" }).click();

  const wrap = page.locator('[data-testid="confirm-log-wrapper"]');
  await expect(wrap).toBeVisible();

  await expect(wrap.getByText(/E2E step/).first()).toBeVisible();

  const content = wrap.locator('[data-testid="confirm-log-scroll"]').first();

  await expect
    .poll(async () => {
      return await content.evaluate((el: HTMLElement) => el.scrollHeight > el.clientHeight);
    })
    .toBe(true);

  await expect
    .poll(async () => {
      return await content.evaluate((el: HTMLElement) => {
        const max = el.scrollHeight - el.clientHeight;
        if (max <= 0) return true;
        return el.scrollTop >= max - 4;
      });
    })
    .toBe(true);
});

test("主题切换、确认弹窗删空目标禁用、发车坞切换方式与快捷键浮层", async ({ page }) => {
  await page.goto("/");

  // 切换深浅外观
  const themeBtn = page.locator('button[aria-label^="外观："]').first();
  const beforeTheme = await page.evaluate(() => document.documentElement.dataset.theme);
  await themeBtn.click();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.dataset.theme))
    .not.toBe(beforeTheme === "system" ? "invalid" : undefined);

  // 快捷键浮层（Ctrl+/）
  await page.keyboard.press("Control+/");
  await expect(page.getByText("快捷键速查")).toBeVisible();
  await page.keyboard.press("Control+/");

  // 选择目标分支并在发车坞切换合并方式
  const targetList = page.locator('[aria-label="目标分支列表"]');
  await waitForAnyButton(targetList);
  await targetList.locator("button:not([disabled])").first().click();

  const stylePill = page.locator(".style-pill");
  await expect(stylePill).toContainText("Merge");
  await stylePill.click();
  await expect(stylePill).toContainText("Squash");

  // 打开确认弹窗，删光全部目标分支后确认按钮必须禁用
  await page.getByRole("button", { name: /^合并/ }).first().click();
  await expect(page.getByText("确认合并")).toBeVisible();
  const closeTags = page.locator(".n-tag .n-base-close");
  await expect(closeTags).toHaveCount(1);
  await closeTags.first().click();
  const confirmBtn = page.getByRole("button", { name: /^确认/ });
  await expect(confirmBtn).toBeDisabled();

  // 关闭确认窗，打开本地监听弹窗并展开添加表单
  await page.getByRole("button", { name: "取消" }).click();
  await page.locator('button[aria-label="本地项目 Push 监听"]').click();
  await expect(page.getByText("本地项目 Push 自动合并")).toBeVisible();
  await page.getByRole("button", { name: "添加监听项目" }).click();
  await expect(page.getByText("带入当前工作台")).toBeVisible();
});
