import { expect, test, type Locator, type Page } from "@playwright/test";

const BASE_ORIGIN = "http://127.0.0.1:4173";
const ONBOARDING_KEY = "hermes.journal.onboarding.v2";

async function startDemo(page: Page): Promise<void> {
  await page.addInitScript(
    (key) => window.localStorage.setItem(key, "complete"),
    ONBOARDING_KEY,
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Explore demo journal" }).click();
  await expect(page.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Reports", exact: true }).click();
}

function symbolReport(page: Page): Locator {
  return page.locator("[data-symbol-performance]");
}

function symbolDetails(report: Locator, symbol: string): Locator {
  return report.locator("details[data-symbol-performance-group-index]", {
    has: report.page().locator(".plan-check-summary-label > strong", { hasText: symbol }),
  });
}

test("symbol breakdown reconciles whole-workspace exact evidence offline", async ({ page }) => {
  const externalRequests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin !== BASE_ORIGIN) externalRequests.push(request.url());
  });

  await startDemo(page);
  const report = symbolReport(page);
  await expect(report).toBeVisible();
  await expect(report.getByRole("heading", { name: "Symbol breakdown", exact: true }))
    .toBeVisible();
  await expect(report).toContainText("symbol-performance-report-v1");
  await expect(report).toContainText(
    "171cebb9fcb6de1352eca186309928c0a617eeb1c0d79409f9e213a3ffcf7d1d",
  );
  await expect(report).toContainText("8 of 8 trades");
  await expect(report).toContainText("0 open or partial");
  await expect(report).toContainText("across the whole workspace");
  await expect(report).toContainText("stable symbol code-unit order");
  await expect(report).toContainText("not a performance ranking or recommendation");
  await expect(report).toContainText("strict replay-validated");
  await expect(report).toContainText("half away from zero to 12 decimal places");
  await expect(report).toContainText("do not rescope this v1 report");
  await expect(report).toContainText("investment advice");

  const labels = report.locator(
    ".symbol-performance-group .plan-check-summary-label > strong",
  );
  await expect(labels).toHaveText(["AAPL", "AMD", "META", "MSFT", "NVDA"]);

  const more = report.getByRole("button", { name: "Show 3 more symbol groups" });
  expect((await more.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await more.click();
  await expect(labels).toHaveText([
    "AAPL",
    "AMD",
    "META",
    "MSFT",
    "NVDA",
    "QQQ",
    "SPY",
    "TSLA",
  ]);
  await expect(more).toBeHidden();
  await expect(symbolDetails(report, "QQQ").locator("summary")).toBeFocused();

  const expected = new Map([
    ["AAPL", "+180 USD expectancy"],
    ["AMD", "+90 USD expectancy"],
    ["META", "+140 USD expectancy"],
    ["MSFT", "-100 USD expectancy"],
    ["NVDA", "+220 USD expectancy"],
    ["QQQ", "-50 USD expectancy"],
    ["SPY", "-100 USD expectancy"],
    ["TSLA", "-70 USD expectancy"],
  ]);
  for (const [symbol, expectancy] of expected) {
    const group = symbolDetails(report, symbol);
    const summary = group.locator("summary");
    await expect(summary).toContainText("1 closed trade");
    await expect(summary).toContainText(expectancy);
    await summary.press("Enter");
    await expect(group).toHaveAttribute("open", "");
    await expect(group.locator("[data-symbol-performance-trade]"))
      .toHaveAttribute("data-symbol-performance-trade", `demo-subject-${symbol.toLowerCase()}`);
    await expect(group).toContainText("1 of 1 with compatible risk");
  }
  expect(externalRequests).toEqual([]);
});

test("symbol breakdown reflows at 320px and 200% text without horizontal overflow", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await startDemo(page);
  await page.evaluate(() => {
    document.documentElement.dataset.testTextScale = "200";
  });

  const report = symbolReport(page);
  await report.getByRole("button", { name: "Show 3 more symbol groups" }).click();
  for (const summary of await report.locator(".symbol-performance-group summary").all()) {
    await summary.press("Enter");
  }
  await report.locator(".symbol-performance-evidence p").first().evaluate((element) => {
    element.textContent = "W".repeat(500);
  });

  const overflow = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth - window.innerWidth,
    offenders: Array.from(
      document.querySelectorAll<HTMLElement>(
        "[data-symbol-performance], [data-symbol-performance] *",
      ),
    )
      .map((element) => ({
        label: `${element.tagName.toLowerCase()}#${element.id}.${String(element.className)}`,
        own: element.scrollWidth - element.clientWidth,
        right: Math.ceil(element.getBoundingClientRect().right - window.innerWidth),
      }))
      .filter((candidate) => candidate.own > 1 || candidate.right > 1)
      .slice(0, 20),
    report: (() => {
      const element = document.querySelector<HTMLElement>("[data-symbol-performance]");
      return element === null ? null : element.scrollWidth - element.clientWidth;
    })(),
  }));
  expect(overflow.report).not.toBeNull();
  expect(
    overflow.document,
    `Overflow evidence: ${JSON.stringify(overflow.offenders)}`,
  ).toBeLessThanOrEqual(1);
  expect(overflow.offenders).toEqual([]);
  expect(overflow.report ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(1);
});
