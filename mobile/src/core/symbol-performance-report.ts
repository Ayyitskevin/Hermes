import {
  compareSignedDecimals,
  divideSignedDecimals,
  sumSignedDecimals,
} from "./signed-decimal";
import {
  REPORT_ACCEPTED_COMPLETE_RESULT_R_DEFINITION,
  acceptedCompleteResultRExact,
} from "./report-result-r";
import type {
  JournalWorkspaceSnapshot,
  TradePreview,
  TradeSide,
} from "./types";

export const SYMBOL_PERFORMANCE_REPORT_VERSION = "symbol-performance-report-v1" as const;

/**
 * Canonical derived-report contract. Property and array order are checksum
 * input; changing any semantic requires a new report version.
 */
export const SYMBOL_PERFORMANCE_REPORT_DEFINITION = Object.freeze({
  version: SYMBOL_PERFORMANCE_REPORT_VERSION,
  inputs: Object.freeze({
    projection: "current-projection",
    cash: "resultPnlExact",
    symbol: "current-projection.symbol",
    resultR: "resultRMetric.value",
  }),
  scope: "whole-workspace",
  cohort: Object.freeze({
    exclusionPrecedence: Object.freeze([
      "status-not-closed=>openOrPartial",
      "missing-resultPnlExact=>missingRealizedPnl",
    ] as const),
    inclusion: "closed+exact-realized-pnl",
    conservation: "each-trade-counts-exactly-once-across-included-or-excluded",
    groupMembership: "each-included-trade-belongs-to-exactly-one-exact-symbol-label",
  }),
  groupOrder: "symbol:ascending-code-unit",
  aggregation: Object.freeze({
    netPnl: "exact-sum(resultPnlExact)",
    winCount: "count(resultPnlExact>0);zero-is-not-win",
    cashExpectancy: "round-half-away-from-zero(exact-net-pnl/trade-count,12)",
    averageR: "round-half-away-from-zero(exact-defined-r-sum/r-trade-count,12)",
    missingR: "exclude-from-r-mean-and-retain-rTradeCount-coverage",
  }),
  acceptedR: REPORT_ACCEPTED_COMPLETE_RESULT_R_DEFINITION,
  evidenceOrder: Object.freeze([
    "tradedOn:descending",
    "tradeSubjectId:ascending",
  ] as const),
  migration: Object.freeze({
    decision: "derived-only-recompute",
    archiveShapeChange: false,
    exportCompatibility: "existing-archives-retain-inputs;current-runtime-recomputes",
  }),
});

export const SYMBOL_PERFORMANCE_REPORT_DEFINITION_CANONICAL_JSON = JSON.stringify(
  SYMBOL_PERFORMANCE_REPORT_DEFINITION,
);

/** Pinned SHA-256 of SYMBOL_PERFORMANCE_REPORT_DEFINITION_CANONICAL_JSON. */
export const SYMBOL_PERFORMANCE_REPORT_DEFINITION_SHA256 =
  "171cebb9fcb6de1352eca186309928c0a617eeb1c0d79409f9e213a3ffcf7d1d" as const;

export interface SymbolPerformanceTradeEvidence {
  readonly tradeSubjectId: string;
  readonly accountLabel: string;
  readonly symbol: string;
  readonly assetClass: TradePreview["assetClass"];
  readonly side: TradeSide;
  readonly tradedOn: string;
  readonly sessionLabel: string;
  readonly resultPnlExact: string;
  readonly resultRExact: string | null;
}

export interface SymbolPerformanceGroup {
  readonly symbol: string;
  readonly tradeCount: number;
  readonly winCount: number;
  readonly netPnlExact: string;
  readonly cashExpectancyExact: string;
  readonly averageRExact: string | null;
  readonly rTradeCount: number;
  readonly tradeSubjectIds: readonly string[];
  readonly evidence: readonly SymbolPerformanceTradeEvidence[];
}

export interface SymbolPerformanceExclusionCounts {
  readonly openOrPartial: number;
  readonly missingRealizedPnl: number;
}

export interface SymbolPerformanceReportMetadata {
  readonly version: typeof SYMBOL_PERFORMANCE_REPORT_VERSION;
  readonly definitionSha256: typeof SYMBOL_PERFORMANCE_REPORT_DEFINITION_SHA256;
  readonly currencyCode: string;
  readonly timeZone: string;
  readonly accountLabel: string;
  readonly periodLabel: string;
  readonly totalTradeCount: number;
  readonly includedTradeCount: number;
  readonly exclusions: SymbolPerformanceExclusionCounts;
}

export interface SymbolPerformanceReport {
  readonly metadata: SymbolPerformanceReportMetadata;
  readonly groups: readonly SymbolPerformanceGroup[];
}

function stableCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function evidenceCompare(
  left: SymbolPerformanceTradeEvidence,
  right: SymbolPerformanceTradeEvidence,
): number {
  return stableCompare(right.tradedOn, left.tradedOn)
    || stableCompare(left.tradeSubjectId, right.tradeSubjectId);
}

function evidenceFromTrade(
  trade: TradePreview,
  expectedCurrency: string,
): SymbolPerformanceTradeEvidence {
  if (trade.resultPnlExact === null) {
    throw new Error("Included symbol evidence must have exact realized P&L.");
  }
  return Object.freeze({
    tradeSubjectId: trade.tradeSubjectId,
    accountLabel: trade.accountLabel,
    symbol: trade.symbol,
    assetClass: trade.assetClass,
    side: trade.side,
    tradedOn: trade.tradedOn,
    sessionLabel: trade.sessionLabel,
    resultPnlExact: trade.resultPnlExact,
    resultRExact: acceptedCompleteResultRExact(trade, expectedCurrency),
  });
}

function buildGroup(
  symbol: string,
  evidence: readonly SymbolPerformanceTradeEvidence[],
): SymbolPerformanceGroup {
  const orderedEvidence = Object.freeze([...evidence].sort(evidenceCompare));
  const tradeSubjectIds = Object.freeze(
    orderedEvidence.map((trade) => trade.tradeSubjectId),
  );
  const netPnlExact = sumSignedDecimals(
    orderedEvidence.map((trade) => trade.resultPnlExact),
  );
  const exactRValues = orderedEvidence
    .map((trade) => trade.resultRExact)
    .filter((value): value is string => value !== null);
  return Object.freeze({
    symbol,
    tradeCount: orderedEvidence.length,
    winCount: orderedEvidence.filter((trade) => (
      compareSignedDecimals(trade.resultPnlExact, "0") > 0
    )).length,
    netPnlExact,
    cashExpectancyExact: divideSignedDecimals(
      netPnlExact,
      String(orderedEvidence.length),
      12,
    ),
    averageRExact: exactRValues.length === 0
      ? null
      : divideSignedDecimals(
          sumSignedDecimals(exactRValues),
          String(exactRValues.length),
          12,
        ),
    rTradeCount: exactRValues.length,
    tradeSubjectIds,
    evidence: orderedEvidence,
  });
}

export function buildSymbolPerformanceReport(
  snapshot: JournalWorkspaceSnapshot,
): SymbolPerformanceReport {
  const evidenceBySymbol = new Map<string, SymbolPerformanceTradeEvidence[]>();
  const exclusions = {
    openOrPartial: 0,
    missingRealizedPnl: 0,
  };

  for (const trade of snapshot.trades) {
    if (trade.status !== "closed") {
      exclusions.openOrPartial += 1;
      continue;
    }
    if (trade.resultPnlExact === null) {
      exclusions.missingRealizedPnl += 1;
      continue;
    }
    const evidence = evidenceFromTrade(trade, snapshot.currencyCode);
    const symbolEvidence = evidenceBySymbol.get(trade.symbol) ?? [];
    symbolEvidence.push(evidence);
    evidenceBySymbol.set(trade.symbol, symbolEvidence);
  }

  const groups = Object.freeze(
    [...evidenceBySymbol.entries()]
      .sort(([left], [right]) => stableCompare(left, right))
      .map(([symbol, evidence]) => buildGroup(symbol, evidence)),
  );
  const includedTradeCount = groups.reduce(
    (sum, group) => sum + group.tradeCount,
    0,
  );
  const metadata: SymbolPerformanceReportMetadata = Object.freeze({
    version: SYMBOL_PERFORMANCE_REPORT_VERSION,
    definitionSha256: SYMBOL_PERFORMANCE_REPORT_DEFINITION_SHA256,
    currencyCode: snapshot.currencyCode,
    timeZone: snapshot.timeZone,
    accountLabel: snapshot.accountLabel,
    periodLabel: snapshot.periodLabel,
    totalTradeCount: snapshot.trades.length,
    includedTradeCount,
    exclusions: Object.freeze(exclusions),
  });

  return Object.freeze({
    metadata,
    groups,
  });
}
