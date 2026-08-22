import { expect, test, type Page } from "@playwright/test";

const BASE_ORIGIN = "http://127.0.0.1:4173";
const ONBOARDING_KEY = "hermes.journal.onboarding.v2";

async function startPastOnboarding(page: Page): Promise<void> {
  await page.addInitScript((key) => window.localStorage.setItem(key, "complete"), ONBOARDING_KEY);
  await page.goto("/");
  await page.getByRole("button", { name: "Explore demo journal" }).click();
  await expect(page.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();
  await expect(page.locator(".topbar .demo-badge")).toHaveText("DEMO");
}

test("first launch stays offline, explains the journal, and persists completion", async ({ page }) => {
  const externalRequests: string[] = [];
  const browserErrors: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin !== BASE_ORIGIN) externalRequests.push(request.url());
  });
  page.on("pageerror", (error) => browserErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });

  await page.goto("/");
  const dialog = page.getByRole("dialog", { name: "Hermes Journal welcome" });
  const progress = page.getByRole("progressbar", { name: "Welcome progress" });
  await expect(dialog).toBeVisible();
  await expect(page.getByRole("heading", { name: "See your trading clearly." })).toBeFocused();
  await expect(progress).toHaveAttribute("aria-valuetext", "Step 1 of 3");
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("button", { name: "Continue" })).toBeFocused();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Find the patterns." })).toBeFocused();
  await expect(progress).toHaveAttribute("aria-valuetext", "Step 2 of 3");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Private by default." })).toBeFocused();
  await expect(progress).toHaveAttribute("aria-valuetext", "Step 3 of 3");
  await expect(page.getByRole("button", { name: "Start my journal" })).toBeVisible();
  await page.getByRole("button", { name: "Explore fictional demo" }).click();

  await expect(page.locator("#screen")).toBeFocused();
  await expect(page.locator(".topbar .demo-badge")).toHaveText("DEMO");
  await expect(page.locator("[data-tab]")).toHaveCount(5);
  await expect(page.locator(".equity-line")).toHaveAttribute("points", /0\.0,[\d.]+ 12\.5,[\d.]+/);
  await expect(page.locator("#screen [style]")).toHaveCount(0);
  await expect(page.getByText("RISK BEFORE SIGNAL", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Confirmed bull", { exact: true })).toHaveCount(0);
  for (const tab of ["Trades", "Journal", "Reports", "More", "Dashboard"]) {
    await page.getByRole("button", { name: tab, exact: true }).click();
  }
  await expect(page.locator("body")).not.toHaveClass(/modal-open/);
  await page.reload();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Build your journal" })).toBeVisible();
  await expect(page.locator(".topbar .demo-badge")).toHaveText("NEW");
  expect(externalRequests).toEqual([]);
  expect(browserErrors).toEqual([]);
});

test("journal navigation, search, sizing, settings, and touch targets work", async ({ page }) => {
  await startPastOnboarding(page);
  const destinations = [
    ["Dashboard", "Dashboard"],
    ["Trades", "Trades"],
    ["Journal", "Journal"],
    ["Reports", "Reports"],
    ["More", "More"],
  ] as const;

  for (const [tab, heading] of destinations) {
    const tabButton = page.getByRole("button", { name: tab, exact: true });
    await tabButton.click();
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    await expect(tabButton).toHaveAttribute("aria-current", "page");
  }

  await page.getByRole("button", { name: "Trades", exact: true }).click();
  const search = page.getByRole("searchbox", { name: "Search scoped trades" });
  await search.fill("Chased entry");
  await expect(page.getByRole("status")).toHaveText("Showing 1 of 8 trades");
  await expect(page.locator(".trade-card:visible")).toHaveCount(1);
  await expect(page.getByRole("heading", { name: "SPY", exact: true })).toBeVisible();
  await search.fill("not-a-trade");
  await expect(page.locator(".trade-card:visible")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "No trades match this search" })).toBeVisible();
  await search.fill("");
  await expect(page.locator(".trade-card:visible")).toHaveCount(8);

  await page.getByRole("button", { name: "Journal", exact: true }).click();
  await expect(page.getByRole("button", { name: "Calculate plan" })).toHaveCount(0);
  await page.getByRole("button", { name: "More", exact: true }).click();
  await expect(page.getByRole("button", { name: "Calculate plan" })).toHaveCount(1);
  await page.getByRole("button", { name: "Calculate plan" }).click();
  await expect(page.getByText("20.00%", { exact: true })).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.getByRole("button", { name: "Dashboard", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeLessThanOrEqual(1);

  const settingsButton = page.getByRole("button", { name: "Open settings" });
  await settingsButton.click();
  await expect(page.locator(".topbar")).toHaveAttribute("inert", "");
  await expect(page.locator("#screen")).toHaveAttribute("inert", "");
  await expect(page.locator("#screen")).toHaveAttribute("aria-hidden", "true");
  await expect(page.locator(".tabbar")).toHaveAttribute("inert", "");
  await expect(page.getByRole("button", { name: "Close settings" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("button", { name: "Replay welcome" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Close settings" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Return to my journal" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Replay welcome" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Close settings" })).toBeFocused();
  await page.getByRole("button", { name: "Close settings" }).click();
  await expect(settingsButton).toBeFocused();
  await expect(page.locator("#screen")).not.toHaveAttribute("aria-hidden", "true");

  await settingsButton.click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeHidden();
  await expect(settingsButton).toBeFocused();

  await settingsButton.click();
  await page.getByRole("button", { name: "Replay welcome" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Explore fictional demo" }).click();
  await expect(page.locator("#screen")).toBeFocused();

  for (const control of await page.locator("button:visible, input:visible").all()) {
    const box = await control.boundingBox();
    expect(box, "visible control should have a layout box").not.toBeNull();
    expect(box?.width ?? 0, "control width").toBeGreaterThanOrEqual(44);
    expect(box?.height ?? 0, "control height").toBeGreaterThanOrEqual(44);
  }
});

test("welcome and settings remain reachable at 200% text in short landscape", async ({ page }) => {
  await page.setViewportSize({ width: 568, height: 320 });
  await page.goto("/");
  await page.evaluate(() => {
    document.documentElement.dataset.testTextScale = "200";
  });

  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("button", { name: "Explore fictional demo" })).toBeVisible();
  await page.getByRole("button", { name: "Explore fictional demo" }).click();

  for (const tab of ["Dashboard", "Trades", "Journal", "Reports", "More"]) {
    await page.getByRole("button", { name: tab, exact: true }).click();
    const routeOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(routeOverflow, `${tab} horizontal overflow`).toBeLessThanOrEqual(1);
  }
  await expect(page.locator("html")).toHaveAttribute("data-test-text-scale", "200");
  const fontSizes = await page.evaluate(() => ({
    root: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
    input: Number.parseFloat(getComputedStyle(document.querySelector("#entry") as Element).fontSize),
  }));
  expect(fontSizes.root).toBeGreaterThanOrEqual(31);
  expect(fontSizes.input).toBeGreaterThanOrEqual(31);

  await page.getByRole("button", { name: "Open settings" }).click();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Replay welcome" })).toBeVisible();

  const horizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(horizontalOverflow).toBeLessThanOrEqual(1);
});

test("CSV preview commits exact executions and receipt rollback removes their projections", async ({ page }) => {
  await page.addInitScript((key) => window.localStorage.setItem(key, "complete"), ONBOARDING_KEY);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Build your journal" })).toBeVisible();

  const csv = [
    "symbol,side,quantity,price,fee,currency,executed_at",
    "AAPL,BUY,2,100,1,USD,2026-07-09T14:30:00Z",
    "AAPL,SELL,2,110,1,USD,2026-07-09T15:30:00Z",
    "",
  ].join("\r\n");
  await page.locator("#import-file").setInputFiles({
    name: "broker-export.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });
  await page.locator("#import-asset-class").selectOption("stock");
  await page.locator("#import-account").fill("Primary brokerage");
  await page.getByRole("button", { name: "Preview CSV" }).click();
  await expect(page.getByRole("heading", { name: "Ready to import" })).toBeVisible();
  await expect(page.getByText("2 valid · 0 rejected · 0 skipped")).toBeVisible();
  await page.getByRole("button", { name: "Import 2 executions" }).click();

  await expect(page.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();
  await expect(page.getByText("+$18.00", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("1 trade with realized P&L", { exact: false })).toBeVisible();
  await expect(page.locator("#route-announcer")).toHaveText(
    "2 executions accepted with a reversible receipt.",
  );

  await page.getByRole("button", { name: "More", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Import history" })).toBeVisible();
  await expect(page.getByText("broker-export.csv", { exact: true }).first()).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Roll back this import" }).click();
  await expect(page.getByText("ROLLED BACK", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Roll back this import" })).toHaveCount(0);
  await expect(page.locator("#route-announcer")).toHaveText(
    "Import rolled back. Its immutable receipt remains in history.",
  );

  await page.getByRole("button", { name: "Dashboard", exact: true }).click();
  await expect(page.getByText("+$0.00", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("0 trades with realized P&L", { exact: false })).toBeVisible();

  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.locator("#import-file").setInputFiles({
    name: "broker-export.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });
  await page.locator("#import-asset-class").selectOption("stock");
  await expect(page.locator("#import-account")).toHaveValue("");
  await page.locator("#import-account").fill("Primary brokerage");
  await page.getByRole("button", { name: "Preview CSV" }).click();
  await expect(page.getByRole("heading", { name: "Ready to import" })).toBeVisible();
  await page.getByRole("button", { name: "Import 2 executions" }).click();

  await expect(page.getByRole("heading", { name: "Import history" })).toBeVisible();
  await expect(page.locator(".import-history-row")).toHaveCount(2);
  await expect(page.getByText("ROLLED BACK", { exact: true })).toHaveCount(1);
  await expect(page.getByText("COMMITTED", { exact: true })).toHaveCount(1);
  await page.getByRole("button", { name: "Dashboard", exact: true }).click();
  await expect(page.getByText("+$18.00", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("1 trade with realized P&L", { exact: false })).toBeVisible();
});

test("same-symbol mixed Stock/ETF rows stay explicit through review and queue controls", async ({ page }) => {
  await page.addInitScript((key) => window.localStorage.setItem(key, "complete"), ONBOARDING_KEY);
  await page.goto("/");
  const csv = [
    "execution_id,symbol,asset_class,side,quantity,price,currency,executed_at",
    "spy-stock-in,SPY,STOCK,BTO,1,490,USD,2026-07-09T14:30:00Z",
    "spy-stock-out,SPY,,STC,1,495,USD,2026-07-09T15:00:00Z",
    "spy-in,SPY,ETF,BTO,1,500,USD,2026-07-09T15:30:00Z",
    "spy-out,SPY,ETF,STC,1,505,USD,2026-07-09T16:00:00Z",
    "",
  ].join("\r\n");
  await page.locator("#import-file").setInputFiles({
    name: "mixed-assets.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });
  await page.locator("#import-asset-class").selectOption("stock");
  await page.locator("#import-account").fill("Primary brokerage");
  await page.getByRole("button", { name: "Preview CSV" }).click();

  await expect(page.getByRole("heading", { name: "Ready to import" })).toBeVisible();
  await expect(page.getByText("SPY · Stock", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("SPY · ETF", { exact: true }).first()).toBeVisible();
  await expect(page.locator(".import-preview-card")).toContainText("Fallback asset class: Stock");
  await page.getByRole("button", { name: "Import 4 executions" }).click();

  const recentRows = page.locator(".trade-row").filter({ hasText: "SPY" });
  await expect(recentRows.filter({ hasText: "Stock" })).toHaveCount(1);
  await expect(recentRows.filter({ hasText: "ETF" })).toHaveCount(1);

  await page.getByRole("button", { name: "Trades", exact: true }).click();
  const spyCards = page.locator(".trade-card").filter({
    has: page.getByRole("heading", { name: "SPY", exact: true }),
  });
  const stock = spyCards.filter({
    has: page.locator(".status-chip").filter({ hasText: /^Stock$/u }),
  });
  const etf = spyCards.filter({
    has: page.locator(".status-chip").filter({ hasText: /^ETF$/u }),
  });
  await expect(stock).toHaveCount(1);
  await expect(etf).toHaveCount(1);
  await expect(stock.locator("[data-review-trade]")).toHaveAccessibleName(/SPY Stock/iu);
  await expect(etf.locator("[data-review-trade]")).toHaveAccessibleName(/SPY ETF/iu);

  await stock.locator("[data-review-trade]").click();
  await expect(page.getByRole("dialog", { name: "SPY trade review · Stock" })).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await etf.locator("[data-review-trade]").click();
  await expect(page.getByRole("dialog", { name: "SPY trade review · ETF" })).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();

  await page.getByRole("button", { name: "Journal", exact: true }).click();
  await expect(page.getByRole("heading", { name: "SPY · Stock" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "SPY · ETF" })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /Select SPY Stock/iu })).toHaveCount(1);
  await expect(page.getByRole("checkbox", { name: /Select SPY ETF/iu })).toHaveCount(1);
});

test("unsupported mapped asset class blocks the batch with exact cell evidence", async ({ page }) => {
  await page.addInitScript((key) => window.localStorage.setItem(key, "complete"), ONBOARDING_KEY);
  await page.goto("/");
  const csv = [
    "execution_id,symbol,asset_class,side,quantity,price,currency,executed_at",
    "option-in,SPY,OPTION,BTO,1,10,USD,2026-07-09T14:30:00Z",
    "",
  ].join("\r\n");
  await page.locator("#import-file").setInputFiles({
    name: "unsupported-class.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });
  await page.locator("#import-asset-class").selectOption("stock");
  await page.locator("#import-account").fill("Primary brokerage");
  await page.getByRole("button", { name: "Preview CSV" }).click();

  await expect(page.getByRole("heading", { name: "Needs attention" })).toBeVisible();
  await expect(page.locator(".issue-list")).toContainText(/csv invalid asset class/iu);
  await expect(page.locator(".issue-evidence")).toContainText(
    'CSV row 2 · source line 2 · column 3 · field Asset class (optional) · raw value "OPTION"',
  );
  await expect(page.locator("#commit-import")).toHaveCount(0);
});

test("editing import options invalidates a ready preview before commit", async ({ page }) => {
  await page.addInitScript((key) => window.localStorage.setItem(key, "complete"), ONBOARDING_KEY);
  await page.goto("/");
  const csv = [
    "symbol,side,quantity,price,currency,executed_at",
    "AAPL,BUY,1,100,USD,2026-07-09T14:30:00Z",
    "",
  ].join("\r\n");
  await page.locator("#import-account").fill("Primary brokerage");
  await page.locator("#import-file").setInputFiles({
    name: "broker-export.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });
  await page.getByRole("button", { name: "Preview CSV" }).click();
  await expect(page.locator("#import-asset-class")).toBeFocused();
  await expect(page.locator("#import-asset-class")).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#import-status")).toHaveText(
    "Choose Stock or ETF as the fallback asset class.",
  );
  await page.locator("#import-asset-class").selectOption("stock");
  await expect(page.locator("#import-status")).toHaveText(
    "Stock fallback selected. Preview the CSV.",
  );
  await page.getByRole("button", { name: "Preview CSV" }).click();
  await expect(page.getByRole("button", { name: "Import 1 execution" })).toBeVisible();

  await page.locator("#import-asset-class").selectOption("etf");

  await expect(page.getByRole("button", { name: "Import 1 execution" })).toHaveCount(0);
  await expect(page.getByRole("status")).toHaveText(
    "Import options changed. Preview the CSV again before committing.",
  );
  await page.getByRole("button", { name: "Preview CSV" }).click();
  await expect(page.getByText("AAPL · ETF", { exact: true })).toBeVisible();
  await expect(page.getByText("Fallback asset class:")).toContainText("ETF");
});

test("the final required column mapping moves focus to the commit action", async ({ page }) => {
  await page.addInitScript((key) => window.localStorage.setItem(key, "complete"), ONBOARDING_KEY);
  await page.goto("/");
  const csv = [
    "c1,c2,c3,c4,c5",
    "AAPL,BUY,1,100,2026-07-09T14:30:00Z",
    "",
  ].join("\r\n");
  await page.locator("#import-account").fill("Primary brokerage");
  await page.locator("#import-file").setInputFiles({
    name: "manual-mapping.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });
  await page.locator("#import-asset-class").selectOption("stock");
  await page.getByRole("button", { name: "Preview CSV" }).click();
  await expect(page.getByRole("heading", { name: "Needs attention" })).toBeVisible();

  await page.locator('[data-csv-field="symbol"]').selectOption("0");
  await page.locator('[data-csv-field="side"]').selectOption("1");
  await page.locator('[data-csv-field="quantity"]').selectOption("2");
  await page.locator('[data-csv-field="price"]').selectOption("3");
  await page.locator('[data-csv-field="executedAt"]').selectOption("4");

  await expect(page.getByRole("button", { name: "Import 1 execution" })).toBeFocused();
});

test("rolled-back receipts keep their own account and the next import requires an explicit account", async ({ page }) => {
  await page.addInitScript((key) => window.localStorage.setItem(key, "complete"), ONBOARDING_KEY);
  await page.goto("/");
  const csvFor = (symbol: string) => [
    "execution_id,symbol,side,quantity,price,currency,executed_at",
    `${symbol}-entry,${symbol},BTO,1,100,USD,2026-07-09T14:30:00Z`,
    `${symbol}-exit,${symbol},STC,1,110,USD,2026-07-09T15:30:00Z`,
    "",
  ].join("\r\n");
  const selectFile = async (name: string, symbol: string) => {
    await page.locator("#import-file").setInputFiles({
      name,
      mimeType: "text/csv",
      buffer: Buffer.from(csvFor(symbol)),
    });
    await page.locator("#import-asset-class").selectOption("stock");
  };

  await page.locator("#import-account").fill("Account Alpha");
  await selectFile("alpha.csv", "AAPL");
  await page.getByRole("button", { name: "Preview CSV" }).click();
  await page.getByRole("button", { name: "Import 2 executions" }).click();
  await page.getByRole("button", { name: "More", exact: true }).click();

  await expect(page.locator("#import-account")).toHaveValue("");
  await page.locator("#import-account").fill("Account Beta");
  await selectFile("beta.csv", "MSFT");
  await page.getByRole("button", { name: "Preview CSV" }).click();
  await page.getByRole("button", { name: "Import 2 executions" }).click();

  const betaReceipt = page.locator(".import-history-row").filter({ hasText: "beta.csv" });
  page.once("dialog", (dialog) => dialog.accept());
  await betaReceipt.getByRole("button", { name: "Roll back this import" }).click();

  await expect(page.locator(".import-receipt")).toContainText("Account Beta");
  await expect(page.locator(".import-history-row").filter({ hasText: "beta.csv" }))
    .toContainText("Account Beta");
  await expect(page.locator("#import-account")).toHaveValue("");
});

test("CSV asset-class selection and preview reflow at 320px with 200% text", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.addInitScript((key) => window.localStorage.setItem(key, "complete"), ONBOARDING_KEY);
  await page.goto("/");
  await page.evaluate(() => {
    document.documentElement.dataset.testTextScale = "200";
  });
  const csv = [
    "symbol,side,quantity,price,currency,executed_at",
    "SPY,BUY,1,500,USD,2026-07-09T14:30:00Z",
    "",
  ].join("\r\n");
  await page.locator("#import-file").setInputFiles({
    name: "narrow-etf.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });
  await page.locator("#import-asset-class").selectOption("etf");
  await page.locator("#import-account").fill("Primary brokerage");
  await page.getByRole("button", { name: "Preview CSV" }).click();
  await expect(page.getByText("SPY · ETF", { exact: true })).toBeVisible();

  const layout = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    targets: Array.from(document.querySelectorAll<HTMLElement>(
      '#csv-import-form button, #csv-import-form input, #csv-import-form select',
    )).filter((element) => element.getClientRects().length > 0).map((element) => ({
      id: element.id,
      width: element.getBoundingClientRect().width,
      height: element.getBoundingClientRect().height,
    })),
  }));
  expect(layout.overflow).toBeLessThanOrEqual(1);
  for (const target of layout.targets) {
    expect(target.width, `${target.id} width`).toBeGreaterThanOrEqual(44);
    expect(target.height, `${target.id} height`).toBeGreaterThanOrEqual(44);
  }
});
