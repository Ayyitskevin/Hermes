import { expect, test, type Page } from "@playwright/test";

const BASE_ORIGIN = "http://127.0.0.1:4173";
const ONBOARDING_KEY = "hermes.journal.onboarding.v2";
const DEFINITION_SHA256 =
  "aa22d3477dde427be1e7db2a61a540f671c13020bcab60863155cef442a220c9";

function logExternalRequests(page: Page): string[] {
  const requests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      (url.protocol === "http:" || url.protocol === "https:")
      && url.origin !== BASE_ORIGIN
    ) {
      requests.push(request.url());
    }
  });
  return requests;
}

async function startDemo(page: Page): Promise<void> {
  await page.addInitScript(
    (key) => window.localStorage.setItem(key, "complete"),
    ONBOARDING_KEY,
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Explore demo journal" }).click();
  await page.getByRole("button", { name: "Reports", exact: true }).click();
  await expect(page.locator("#weekly-review-title")).toBeVisible();
}

async function localStorageSnapshot(page: Page): Promise<readonly string[]> {
  return page.evaluate(() => (
    Array.from({ length: window.localStorage.length }, (_, index) => {
      const key = window.localStorage.key(index);
      return JSON.stringify([
        key,
        key === null ? null : window.localStorage.getItem(key),
      ]);
    }).sort()
  ));
}

async function importRepeatedClosedTrades(
  page: Page,
  tradeCount: number,
): Promise<void> {
  await page.addInitScript(
    (key) => window.localStorage.setItem(key, "complete"),
    ONBOARDING_KEY,
  );
  await page.goto("/");
  const startedAt = Date.parse("2026-07-09T14:00:00.000Z");
  const rows = Array.from({ length: tradeCount }, (_, index) => {
    const openedAt = new Date(startedAt + index * 120_000).toISOString();
    const closedAt = new Date(
      startedAt + index * 120_000 + 60_000,
    ).toISOString();
    return [
      `weekly-${index}-in,AAPL,BTO,1,100,0,USD,${openedAt}`,
      `weekly-${index}-out,AAPL,STC,1,101,0,USD,${closedAt}`,
    ];
  }).flat();
  const csv = [
    "execution_id,symbol,side,quantity,price,fee,currency,executed_at",
    ...rows,
    "",
  ].join("\r\n");
  await page.locator("#import-file").setInputFiles({
    name: "weekly-review-pagination.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });
  await page.locator("#import-account").fill("Primary brokerage");
  await page.getByRole("button", { name: "Preview CSV" }).click();
  await page.getByRole("button", {
    name: `Import ${tradeCount * 2} executions`,
  }).click();
  await page.getByRole("button", { name: "Reports", exact: true }).click();
}

test(
  "weekly review exposes exact process evidence without inventing a calendar week",
  async ({ page, context }) => {
    const externalRequests = logExternalRequests(page);
    await startDemo(page);
    await context.setOffline(true);
    const storageBefore = await localStorageSnapshot(page);
    const section = page.locator("[data-weekly-review]");

    await expect(section).toContainText("evidence-linked-weekly-review-v1");
    await expect(section).toContainText(DEFINITION_SHA256);
    await expect(section.locator(".weekly-review-meta")).toContainText(
      "6 trading sessions",
    );
    await expect(section.locator(".weekly-review-meta")).toContainText(
      "8 session–trade assignments",
    );
    await expect(section.locator(".weekly-review-meta")).toContainText(
      "0 daily reflections",
    );
    await expect(section.locator("[data-weekly-review-comparison]")).toHaveText(
      "A 5-versus-5 comparison requires 10 retained trading sessions. Hermes currently has 6. No comparison is shown, and Hermes does not ask you to trade more to create one.",
    );

    const groups = section.locator("[data-weekly-review-group]");
    await expect(groups).toHaveCount(2);
    await expect(groups.nth(0)).toHaveAttribute(
      "data-weekly-review-group",
      "newest_five",
    );
    await expect(groups.nth(1)).toHaveAttribute(
      "data-weekly-review-group",
      "prior_five",
    );
    await expect(groups.nth(0).locator(":scope > summary")).toContainText(
      "Newest 5 trading sessions5 sessions · 6 assignments",
    );
    await expect(groups.nth(1).locator(":scope > summary")).toContainText(
      "Prior 5 trading sessions1 session · 2 assignments",
    );
    await groups.nth(0).locator(":scope > summary").click();
    await groups.nth(1).locator(":scope > summary").click();
    await expect(groups.nth(0)).toContainText(
      "Recorded dates, newest first: 2026-07-09, 2026-07-08, 2026-07-07, 2026-07-06, 2026-07-02.",
    );
    await expect(groups.nth(1)).toContainText(
      "Recorded dates, newest first: 2026-07-01.",
    );
    await expect(groups.nth(0)).toContainText(
      "Completed daily reflections2 of 5",
    );
    await expect(groups.nth(0)).toContainText(
      "Draft · missing reflections0 · 3",
    );

    const evidence = section.locator("[data-weekly-review-evidence]");
    await expect(evidence).toHaveCount(8);
    const identities = await evidence.evaluateAll((rows) => rows.map((row) => ({
      identity: JSON.parse(
        row.getAttribute("data-weekly-review-evidence") ?? "null",
      ) as unknown,
      subject: row.getAttribute("data-weekly-review-trade"),
    })));
    expect(new Set(identities.map(({ identity }) => JSON.stringify(identity))).size)
      .toBe(8);
    for (const item of identities) {
      expect(Array.isArray(item.identity)).toBe(true);
      const identity = item.identity as unknown[];
      expect(identity).toHaveLength(8);
      expect(identity[1]).toBe(item.subject);
      expect(["pending", "draft", "completed"]).toContain(identity[2]);
      expect(["none", "draft", "completed"]).toContain(identity[3]);
      expect(["missing", "draft", "completed"]).toContain(identity[4]);
    }
    await expect(section).not.toContainText("Net P&L");
    await expect(section).not.toContainText("Win rate");
    await expect(section).not.toContainText("Average R");
    await expect(section).not.toContainText("Expectancy");
    expect(await localStorageSnapshot(page)).toEqual(storageBefore);
    expect(externalRequests).toEqual([]);
  },
);

test(
  "weekly-review trade evidence reopens the exact trade and fails closed after identity tampering",
  async ({ page, context }) => {
    const externalRequests = logExternalRequests(page);
    await startDemo(page);
    await context.setOffline(true);
    const storageBefore = await localStorageSnapshot(page);
    const group = page.locator(
      '[data-weekly-review-group="newest_five"]',
    );
    await group.locator(":scope > summary").click();
    const row = group.locator(
      '[data-weekly-review-trade="demo-subject-qqq"]',
    );
    const action = row.locator(".report-trade-action");

    await expect(action).toHaveAccessibleName(
      "Open QQQ trade for the newest five recorded trading sessions on 2026-07-09 — ETF, Demo Swing, Jul 9 · Morning",
    );
    await action.click();
    const dialog = page.getByRole("dialog", {
      name: /QQQ trade review · ETF · Demo Swing · Jul 9 · Morning/u,
    });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("[data-trade-review-report-context]"))
      .toHaveText(
        "Opened from Weekly review. This full-workspace report does not use or change your Trades filters.",
      );
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(action).toBeFocused();

    await row.evaluate((element) => {
      const identity = JSON.parse(
        element.dataset.weeklyReviewEvidence ?? "null",
      ) as unknown[];
      identity[2] = "pending";
      identity[3] = "none";
      element.dataset.weeklyReviewEvidence = JSON.stringify(identity);
    });
    await action.click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const error = page.locator("[data-trade-review-open-error]");
    await expect(error).toHaveText(
      "Hermes could not open this exact trade because its stable local identity is unavailable.",
    );
    await expect(error).toBeFocused();
    await expect(page.locator("#screen")).not.toHaveAttribute("inert", "");
    expect(await localStorageSnapshot(page)).toEqual(storageBefore);
    expect(externalRequests).toEqual([]);
  },
);

test(
  "weekly-review evidence pagination registers only exact app-owned suffixes",
  async ({ page, context }) => {
    const externalRequests = logExternalRequests(page);
    await importRepeatedClosedTrades(page, 56);
    await context.setOffline(true);
    const storageBefore = await localStorageSnapshot(page);
    const group = page.locator(
      '[data-weekly-review-group="newest_five"]',
    );
    await group.locator(":scope > summary").click();
    const rows = group.locator("[data-weekly-review-evidence]");
    const status = group.locator("[data-weekly-review-showing]");
    const more = group.locator("[data-weekly-review-more]");

    await expect(rows).toHaveCount(25);
    await expect(status).toHaveText(
      "Showing 25 of 56 session–trade assignments",
    );
    await expect(more).toHaveText("Show 25 more");
    await more.click();
    await expect(rows).toHaveCount(50);
    await expect(status).toHaveText(
      "Showing 50 of 56 session–trade assignments",
    );
    await expect(more).toHaveText("Show 6 more");
    await more.click();
    await expect(rows).toHaveCount(56);
    await expect(status).toHaveText(
      "Showing 56 of 56 session–trade assignments",
    );
    await expect(status).toBeFocused();
    await expect(more).toBeHidden();

    const finalAction = rows.last().locator(".report-trade-action");
    await finalAction.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("[data-trade-review-report-context]"))
      .toContainText("Opened from Weekly review.");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(finalAction).toBeFocused();
    expect(await localStorageSnapshot(page)).toEqual(storageBefore);
    expect(externalRequests).toEqual([]);
  },
);

for (const viewport of [
  { width: 320, height: 568 },
  { width: 421, height: 568 },
] as const) {
  test(
    `weekly review remains operable at ${viewport.width}px and 200% text`,
    async ({ page, context }) => {
      const externalRequests = logExternalRequests(page);
      await page.setViewportSize(viewport);
      await startDemo(page);
      await page.evaluate(() => {
        document.documentElement.dataset.testTextScale = "200";
      });
      await context.setOffline(true);
      const storageBefore = await localStorageSnapshot(page);
      const section = page.locator("[data-weekly-review]");
      const group = section.locator(
        '[data-weekly-review-group="newest_five"]',
      );
      const summary = group.locator(":scope > summary");
      await summary.click();
      const action = group.locator(".report-trade-action").first();
      for (const control of [summary, action]) {
        const box = await control.boundingBox();
        expect(box).not.toBeNull();
        expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
        expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
      }
      const overflow = await section.evaluate((element) => ({
        document: document.documentElement.scrollWidth - window.innerWidth,
        section: element.scrollWidth - element.clientWidth,
        offenders: Array.from(element.querySelectorAll<HTMLElement>("*"))
          .map((candidate) => {
            const rect = candidate.getBoundingClientRect();
            return {
              rendered: candidate.getClientRects().length > 0,
              own: candidate.scrollWidth - candidate.clientWidth,
              left: Math.floor(rect.left),
              right: Math.ceil(rect.right - window.innerWidth),
            };
          })
          .filter((candidate) => (
            candidate.rendered
            && (
              candidate.own > 1
              || candidate.left < -1
              || candidate.right > 1
            )
          ))
          .slice(0, 20),
      }));
      expect(
        overflow.document,
        `Overflow evidence: ${JSON.stringify(overflow.offenders)}`,
      ).toBeLessThanOrEqual(1);
      expect(overflow.section).toBeLessThanOrEqual(1);
      expect(overflow.offenders).toEqual([]);
      expect(await localStorageSnapshot(page)).toEqual(storageBefore);
      expect(externalRequests).toEqual([]);
    },
  );
}
