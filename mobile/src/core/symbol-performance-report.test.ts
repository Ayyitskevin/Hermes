import { describe, expect, it } from "vitest";

import { sha256Hex } from "../adapters/sqlite/schema/checksum";
import { DEMO_WORKSPACE } from "../data/demo";
import {
  SYMBOL_PERFORMANCE_REPORT_DEFINITION,
  SYMBOL_PERFORMANCE_REPORT_DEFINITION_CANONICAL_JSON,
  SYMBOL_PERFORMANCE_REPORT_DEFINITION_SHA256,
  SYMBOL_PERFORMANCE_REPORT_VERSION,
  buildSymbolPerformanceReport,
} from "./symbol-performance-report";
import { deriveTradeMetricsV1 } from "./trade-metrics";
import type { JournalWorkspaceSnapshot, TradePreview } from "./types";

interface TradeOptions {
  readonly id: string;
  readonly symbol?: string;
  readonly pnl?: string | null;
  readonly initialRisk?: string | null;
  readonly status?: TradePreview["status"];
  readonly tradedOn?: string;
  readonly accountId?: string;
  readonly accountLabel?: string;
  readonly side?: TradePreview["side"];
}

function trade({
  id,
  symbol = "AAPL",
  pnl = "1",
  initialRisk = pnl === null ? null : "1",
  status = "closed",
  tradedOn = "2026-07-01",
  accountId = "account-primary",
  accountLabel = "Primary",
  side = "long",
}: TradeOptions): TradePreview {
  const source = DEMO_WORKSPACE.trades[0];
  if (source === undefined) throw new Error("The demo fixture has no base trade.");
  const metrics = deriveTradeMetricsV1({
    assetClass: "stock",
    netRealizedPnl: pnl === null ? null : { amount: pnl, currency: "USD" },
    initialRisk: initialRisk === null || pnl === null
      ? null
      : { amount: initialRisk, currency: "USD" },
    fullEntryNotional: { amount: "100", currency: "USD" },
    isPartial: status === "open",
  });
  return {
    ...source,
    id: `projection-${id}`,
    tradeSubjectId: `subject-${id}`,
    reviewId: `review-${id}`,
    accountId,
    accountLabel,
    symbol,
    side,
    status,
    averageExit: status === "closed" ? 101 : null,
    resultPnl: pnl === null ? null : Number(pnl),
    resultPnlExact: pnl,
    resultR: metrics.resultR.value === null ? null : Number(metrics.resultR.value),
    percentReturn: metrics.percentReturn.value === null
      ? null
      : Number(metrics.percentReturn.value),
    resultRMetric: metrics.resultR,
    percentReturnMetric: metrics.percentReturn,
    tradedOn,
    reviewSessionDates: [tradedOn],
    sessionLabel: `${tradedOn} session`,
    initialRisk: initialRisk === null ? null : { amount: initialRisk, currency: "USD" },
    executions: [],
  };
}

function snapshot(trades: readonly TradePreview[]): JournalWorkspaceSnapshot {
  return {
    ...DEMO_WORKSPACE,
    provenance: "local",
    provenanceLabel: "ON-DEVICE JOURNAL",
    accountLabel: "2 accounts",
    accountOptions: [
      { id: "account-primary", label: "Primary", tradeCount: trades.length },
      { id: "account-swing", label: "Swing", tradeCount: trades.length },
    ],
    periodLabel: "Jul 1–5, 2026",
    timeZone: "America/New_York",
    trades,
  };
}

function withResultRMetric(
  source: TradePreview,
  changes: Readonly<Record<string, unknown>>,
): TradePreview {
  return {
    ...source,
    resultRMetric: {
      ...source.resultRMetric,
      ...changes,
    } as unknown as TradePreview["resultRMetric"],
  };
}

describe("symbol-performance report v1", () => {
  it("pins a canonical deeply immutable definition and replay checksum", () => {
    expect(SYMBOL_PERFORMANCE_REPORT_DEFINITION_CANONICAL_JSON).toBe(
      JSON.stringify(SYMBOL_PERFORMANCE_REPORT_DEFINITION),
    );
    expect(sha256Hex(SYMBOL_PERFORMANCE_REPORT_DEFINITION_CANONICAL_JSON)).toBe(
      SYMBOL_PERFORMANCE_REPORT_DEFINITION_SHA256,
    );
    expect(SYMBOL_PERFORMANCE_REPORT_DEFINITION).toMatchObject({
      version: SYMBOL_PERFORMANCE_REPORT_VERSION,
      inputs: {
        projection: "current-projection",
        cash: "resultPnlExact",
        symbol: "current-projection.symbol",
      },
      scope: "whole-workspace",
      cohort: {
        exclusionPrecedence: [
          "status-not-closed=>openOrPartial",
          "missing-resultPnlExact=>missingRealizedPnl",
        ],
      },
      groupOrder: "symbol:ascending-code-unit",
      aggregation: {
        winCount: "count(resultPnlExact>0);zero-is-not-win",
      },
      acceptedR: {
        metric: "result-r",
        definitionVersion: "result-r-v1",
        fractionDigits: 12,
        roundingMode: "half_away_from_zero",
        isPartial: false,
      },
      migration: {
        decision: "derived-only-recompute",
        archiveShapeChange: false,
      },
    });
    expect(Object.isFrozen(SYMBOL_PERFORMANCE_REPORT_DEFINITION)).toBe(true);
    expect(Object.isFrozen(SYMBOL_PERFORMANCE_REPORT_DEFINITION.inputs)).toBe(true);
    expect(Object.isFrozen(SYMBOL_PERFORMANCE_REPORT_DEFINITION.cohort)).toBe(true);
    expect(Object.isFrozen(
      SYMBOL_PERFORMANCE_REPORT_DEFINITION.cohort.exclusionPrecedence,
    )).toBe(true);
    expect(Object.isFrozen(SYMBOL_PERFORMANCE_REPORT_DEFINITION.aggregation)).toBe(true);
    expect(Object.isFrozen(SYMBOL_PERFORMANCE_REPORT_DEFINITION.acceptedR)).toBe(true);
    expect(Object.isFrozen(SYMBOL_PERFORMANCE_REPORT_DEFINITION.evidenceOrder)).toBe(true);
    expect(Object.isFrozen(SYMBOL_PERFORMANCE_REPORT_DEFINITION.migration)).toBe(true);
  });

  it("applies exclusion precedence and conserves every trade exactly once", () => {
    const report = buildSymbolPerformanceReport(snapshot([
      trade({ id: "included" }),
      trade({ id: "open", status: "open", pnl: null }),
      trade({ id: "missing", pnl: null }),
    ]));

    expect(report.metadata).toEqual({
      version: SYMBOL_PERFORMANCE_REPORT_VERSION,
      definitionSha256: SYMBOL_PERFORMANCE_REPORT_DEFINITION_SHA256,
      currencyCode: "USD",
      timeZone: "America/New_York",
      accountLabel: "2 accounts",
      periodLabel: "Jul 1–5, 2026",
      totalTradeCount: 3,
      includedTradeCount: 1,
      exclusions: {
        openOrPartial: 1,
        missingRealizedPnl: 1,
      },
    });
    expect(
      report.metadata.includedTradeCount
      + Object.values(report.metadata.exclusions).reduce((sum, count) => sum + count, 0),
    ).toBe(report.metadata.totalTradeCount);
  });

  it("groups exact symbols across accounts and orders exact evidence deterministically", () => {
    const report = buildSymbolPerformanceReport(snapshot([
      trade({ id: "a", symbol: "AAPL", pnl: "0.1", initialRisk: "0.2", tradedOn: "2026-07-03" }),
      trade({ id: "b", symbol: "AAPL", pnl: "0.2", initialRisk: "0.1", tradedOn: "2026-07-03", accountId: "account-swing", accountLabel: "Swing" }),
      trade({ id: "c", symbol: "AAPL", pnl: "-0.1", initialRisk: null, tradedOn: "2026-07-04" }),
      trade({ id: "zero", symbol: "AAPL", pnl: "0", initialRisk: "1", tradedOn: "2026-07-02" }),
      trade({ id: "msft", symbol: "MSFT", pnl: "5", initialRisk: "2" }),
    ]));

    expect(report.groups.map((group) => group.symbol)).toEqual(["AAPL", "MSFT"]);
    expect(report.groups[0]).toMatchObject({
      symbol: "AAPL",
      tradeCount: 4,
      winCount: 2,
      netPnlExact: "0.2",
      cashExpectancyExact: "0.05",
      averageRExact: "0.833333333333",
      rTradeCount: 3,
      tradeSubjectIds: ["subject-c", "subject-a", "subject-b", "subject-zero"],
    });
    expect(report.groups[0]?.evidence.map((evidence) => evidence.accountLabel)).toEqual([
      "Primary",
      "Primary",
      "Swing",
      "Primary",
    ]);
  });

  it("keeps exact cash while rejecting tampered R evidence", () => {
    const compatible = trade({ id: "compatible", pnl: "10", initialRisk: "4" });
    const tampered = withResultRMetric(
      trade({ id: "tampered", pnl: "10", initialRisk: "4" }),
      { value: "2.500000000001" },
    );
    const group = buildSymbolPerformanceReport(snapshot([compatible, tampered])).groups[0];

    expect(group).toMatchObject({
      netPnlExact: "20",
      cashExpectancyExact: "10",
      averageRExact: "2.5",
      rTradeCount: 1,
    });
    expect(group?.evidence.map((evidence) => evidence.resultRExact)).toEqual(["2.5", null]);
  });

  it("returns deeply immutable report evidence", () => {
    const report = buildSymbolPerformanceReport(snapshot([
      trade({ id: "immutable", symbol: "<AAPL & friends>" }),
    ]));

    expect(Object.isFrozen(report)).toBe(true);
    expect(Object.isFrozen(report.metadata)).toBe(true);
    expect(Object.isFrozen(report.metadata.exclusions)).toBe(true);
    expect(Object.isFrozen(report.groups)).toBe(true);
    expect(Object.isFrozen(report.groups[0])).toBe(true);
    expect(Object.isFrozen(report.groups[0]?.tradeSubjectIds)).toBe(true);
    expect(Object.isFrozen(report.groups[0]?.evidence)).toBe(true);
    expect(Object.isFrozen(report.groups[0]?.evidence[0])).toBe(true);
  });
});
