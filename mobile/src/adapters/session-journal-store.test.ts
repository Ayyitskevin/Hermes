import { describe, expect, it } from "vitest";

import { prepareCsvImport } from "../application/prepare-csv-import";
import type { JournalPlaybookDefinitionRecord } from "../application/journal-store";
import { JournalImportError } from "../application/journal-store";
import { JournalManualExecutionError } from "../application/journal-store";
import { preparePlaybookDefinition } from "../application/prepare-playbook-definition";
import {
  prepareManualExecution,
  type ManualExecutionInput,
} from "../application/prepare-manual-execution";
import { SessionJournalStore } from "./session-journal-store";
import {
  sessionCsvReceiptAnchorMatches,
  sessionCsvReceiptFactsMatch,
  type SessionJournalPayload,
} from "./session-journal-restore";

const IMPORT_A = "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
  + "fill-1,AAPL,BUY,1,100,0,USD,2026-07-01T13:30:00Z";

const IMPORT_B = "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
  + "fill-1,AAPL,BUY,1,100,0,USD,2026-07-01T13:30:00Z\r\n"
  + "fill-2,AAPL,SELL,1,110,0,USD,2026-07-01T14:30:00Z";

function prepared(rawInput: string, sourceName: string) {
  return prepareCsvImport({
    rawInput,
    sourceName,
    accountName: "Primary brokerage",
    timeZone: "America/New_York",
    defaultCurrency: "USD",
  });
}

function manual(
  submissionDigit: string,
  overrides: Partial<ManualExecutionInput> = {},
) {
  return prepareManualExecution({
    submissionId: submissionDigit.repeat(64),
    accountName: "Primary brokerage",
    timeZone: "America/New_York",
    defaultCurrency: "USD",
    symbol: "AAPL",
    assetClass: "stock",
    side: "BUY",
    positionEffect: "OPEN",
    quantity: "1",
    price: "100",
    fee: "0",
    executedAt: "2026-07-01T09:30:00",
    ...overrides,
  });
}

function playbookCreate(
  submissionDigit: string,
  name = "Momentum",
  rules: readonly string[] = ["Wait for confirmation", "Respect the stop"],
) {
  return preparePlaybookDefinition({
    submissionId: submissionDigit.repeat(64),
    action: "create",
    playbookId: null,
    expectedPreviousVersionId: null,
    name,
    rules,
  });
}

function playbookRevision(
  submissionDigit: string,
  action: "edit" | "archive" | "restore",
  current: JournalPlaybookDefinitionRecord,
  overrides: { readonly name?: string; readonly rules?: readonly string[] } = {},
) {
  return preparePlaybookDefinition({
    submissionId: submissionDigit.repeat(64),
    action,
    playbookId: current.id,
    expectedPreviousVersionId: current.versionId,
    name: overrides.name ?? current.name,
    rules: overrides.rules ?? current.rules,
  });
}

describe("browser session journal ownership", () => {
  it("keeps manual fills idempotent and outside CSV rollback ownership", async () => {
    let nowMs = 1_800_000_000_000;
    const store = new SessionJournalStore({ nowMs: () => nowMs++ });
    try {
      const entryCommand = manual("7");
      const entry = await store.commitManualExecution(entryCommand);
      const duplicate = await store.commitManualExecution(entryCommand);
      expect(duplicate).toMatchObject({
        outcome: "duplicate",
        executionId: entry.executionId,
      });
      expect(await store.loadUnacknowledgedManualExecutions()).toEqual([{
        submissionId: entryCommand.submissionId,
        executionId: entry.executionId,
        symbol: "AAPL",
        side: "BUY",
      }]);
      await store.acknowledgeManualExecution(entryCommand.submissionId);
      expect(await store.loadUnacknowledgedManualExecutions()).toEqual([]);

      const imported = await store.commitCsvImport(prepared(
        "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
          + "csv-exit,AAPL,STC,1,110,0,USD,2026-07-01T14:30:00Z",
        "exit.csv",
      ));
      const rolledBack = await store.rollbackImport(
        imported.receipt.id,
        "Remove only the imported exit",
      );
      expect(rolledBack.ledger.executions).toHaveLength(1);
      expect(rolledBack.ledger.executions[0]?.id).toBe(entry.executionId);
      expect(rolledBack.ledger.projection.trades[0]).toMatchObject({
        status: "OPEN",
        remainingQuantity: "1",
      });
    } finally {
      await store.close();
    }
  });

  it("proves exact manual commit evidence only for the frozen prepared command", async () => {
    const store = new SessionJournalStore();
    try {
      const command = manual("7");
      const committed = await store.commitManualExecution(command);

      await expect(store.loadManualExecutionCommitEvidence(manual("8")))
        .resolves.toBeNull();

      const evidence = await store.loadManualExecutionCommitEvidence(command);
      expect(evidence?.executionId).toBe(committed.executionId);
      expect(evidence?.ledger.executions.map((execution) => execution.id))
        .toEqual([committed.executionId]);

      // Exact replay preserves the evidence without mutating it.
      await store.commitManualExecution(command);
      const replay = await store.loadManualExecutionCommitEvidence(command);
      expect(replay?.executionId).toBe(committed.executionId);

      // A changed canonical command is a deterministic conflict, never success.
      await expect(store.loadManualExecutionCommitEvidence(manual("7", { price: "101" })))
        .rejects.toBeInstanceOf(JournalManualExecutionError);
      await expect(store.loadManualExecutionCommitEvidence(manual("7", { fee: "1" })))
        .rejects.toBeInstanceOf(JournalManualExecutionError);
      await expect(store.loadManualExecutionCommitEvidence({
        ...command,
        enteredAt: "2026-07-01T09:31:00",
      })).rejects.toBeInstanceOf(JournalManualExecutionError);

      const ledger = await store.load();
      expect(ledger.executions).toHaveLength(1);
      expect(ledger.executions[0]?.price).toBe("100");
    } finally {
      await store.close();
    }
  });

  it("keeps exact manual evidence provable after export key-order normalization", async () => {
    const source = new SessionJournalStore();
    const restored = new SessionJournalStore();
    try {
      const command = manual("7");
      const committed = await source.commitManualExecution(command);
      const artifact = await source.exportUserData();
      await restored.commitUserDataRestore(
        await restored.prepareUserDataRestore(artifact.contents),
      );

      // Canonical export JSON sorts object keys: the restored command carries
      // sorted property order while prepareManualExecution rebuilds
      // constructor order. Exact evidence must survive that difference.
      const evidence = await restored.loadManualExecutionCommitEvidence(command);
      expect(evidence?.executionId).toBe(committed.executionId);

      const duplicate = await restored.commitManualExecution(command);
      expect(duplicate).toMatchObject({
        outcome: "duplicate",
        executionId: committed.executionId,
      });

      const after = await restored.exportUserData();
      expect(after.archive.stateSha256).toBe(artifact.archive.stateSha256);
      expect(after.archive.reportSha256).toBe(artifact.archive.reportSha256);
    } finally {
      await source.close();
      await restored.close();
    }
  });

  it("proves exact CSV import evidence only through independently bound receipts", async () => {
    const store = new SessionJournalStore();
    try {
      const command = prepared(IMPORT_A, "fills.csv");
      const committed = await store.commitCsvImport(command);
      const ledgerBefore = JSON.stringify(await store.load());

      const evidence = await store.loadCsvImportCommitEvidence(command);
      if (evidence?.status !== "active") throw new Error("Expected active exact evidence.");
      expect(evidence.receipt.id).toBe(committed.receipt.id);
      expect(evidence.ledger.imports.map((receipt) => receipt.id))
        .toEqual([committed.receipt.id]);

      // Zero matches for another exact command is no proof.
      await expect(store.loadCsvImportCommitEvidence(prepared(IMPORT_B, "other.csv")))
        .resolves.toBeNull();
      // Changed identity fields never prove the frozen command.
      await expect(store.loadCsvImportCommitEvidence(prepared(IMPORT_A, "renamed.csv")))
        .resolves.toBeNull();
      await expect(store.loadCsvImportCommitEvidence(prepareCsvImport({
        rawInput: IMPORT_A,
        sourceName: "fills.csv",
        accountName: "Other brokerage",
        timeZone: "America/New_York",
        defaultCurrency: "USD",
      }))).resolves.toBeNull();
      await expect(store.loadCsvImportCommitEvidence(prepareCsvImport({
        rawInput: IMPORT_A,
        sourceName: "fills.csv",
        accountName: "Primary brokerage",
        timeZone: "UTC",
        defaultCurrency: "USD",
      }))).resolves.toBeNull();
      await expect(store.loadCsvImportCommitEvidence(prepared(IMPORT_B, "fills.csv")))
        .resolves.toBeNull();
      // A tampered command is deterministic, never evidence.
      await expect(store.loadCsvImportCommitEvidence({
        ...command,
        revision: "0".repeat(64),
      })).rejects.toBeInstanceOf(JournalImportError);

      // Evidence is read-only.
      expect(JSON.stringify(await store.load())).toBe(ledgerBefore);

      // Exact rolled-back classification stays distinct from active proof.
      await store.rollbackImport(committed.receipt.id, "Import used the wrong account");
      const rolledBack = await store.loadCsvImportCommitEvidence(command);
      if (rolledBack?.status !== "rolled-back") {
        throw new Error("Expected typed rolled-back evidence.");
      }
      expect(rolledBack.receipt.id).toBe(committed.receipt.id);

      // Re-import after rollback proves the new active receipt again.
      const reimported = await store.commitCsvImport(command);
      expect(reimported.outcome).toBe("committed");
      const reimportEvidence = await store.loadCsvImportCommitEvidence(command);
      if (reimportEvidence?.status !== "active") {
        throw new Error("Expected active evidence after re-import.");
      }
      expect(reimportEvidence.receipt.id).toBe(reimported.receipt.id);

      // A rebound revision index is not proof, for evidence or commit.
      const other = await store.commitCsvImport(prepared(IMPORT_B, "second.csv"));
      const internals = store as unknown as {
        receiptByRevision: Map<string, string>;
      };
      internals.receiptByRevision.set(command.revision, other.receipt.id);
      await expect(store.loadCsvImportCommitEvidence(command)).resolves.toBeNull();
      await expect(store.commitCsvImport(command)).rejects.toThrow(
        /receipt index is inconsistent/,
      );
      // The genuinely indexed command still reconciles.
      const otherEvidence = await store.loadCsvImportCommitEvidence(
        prepared(IMPORT_B, "second.csv"),
      );
      expect(otherEvidence?.status).toBe("active");
    } finally {
      await store.close();
    }
  });

  it("never reads the original CSV command after boundary verification", async () => {
    const store = new SessionJournalStore();
    try {
      const command = prepared(IMPORT_A, "fills.csv");
      const postVerificationGuard = (stack: string): boolean => (
        !/verifyPreparedCsvImport|prepareCsvImport|csvImportRevision|previewGenericCsvImport|enforceLedgerCapabilities|enforceWorkspaceCurrency|Snapshot|cloneMapping|deepFreeze|validatedName/.test(
          stack,
        )
      );
      const proxied = new Proxy(command, {
        get(target, property, receiver) {
          const stack = new Error().stack ?? "";
          if (postVerificationGuard(stack)) {
            throw new Error(`Post-verification read of the original command: ${String(property)}`);
          }
          return Reflect.get(target, property, receiver);
        },
      });
      const committed = await store.commitCsvImport(proxied);
      expect(committed.outcome).toBe("committed");
      const duplicate = await store.commitCsvImport(proxied);
      expect(duplicate.outcome).toBe("duplicate");
      const evidence = await store.loadCsvImportCommitEvidence(proxied);
      expect(evidence?.status).toBe("active");
    } finally {
      await store.close();
    }
  });

  it("rejects revision rebinds between commands whose rows normalize identically", async () => {
    const store = new SessionJournalStore();
    try {
      const rawCrlf = "execution_id,symbol,side,quantity,price,fee,currency,executed_at\r\n"
        + "fill-1,AAPL,BTO,1,100,0,USD,2026-07-18T14:30:00Z\r\n";
      const commandA = prepareCsvImport({
        rawInput: rawCrlf,
        sourceName: "fills.csv",
        accountName: "Primary brokerage",
        timeZone: "America/New_York",
        defaultCurrency: "USD",
      });
      const commandB = prepareCsvImport({
        rawInput: rawCrlf.replaceAll("\r\n", "\n"),
        sourceName: "fills.csv",
        accountName: "Primary brokerage",
        timeZone: "America/New_York",
        defaultCurrency: "USD",
      });
      // Different raw bytes and revisions, identical normalized rows.
      expect(commandB.revision).not.toBe(commandA.revision);
      expect(commandB.preview.rows).toEqual(commandA.preview.rows);
      expect(commandB.preview.validRows).toBe(commandA.preview.validRows);
      expect(commandB.preview.skippedRows).toBe(commandA.preview.skippedRows);

      await store.commitCsvImport(commandA);
      const internals = store as unknown as {
        receiptByRevision: Map<string, string>;
      };
      const receiptId = internals.receiptByRevision.get(commandA.revision);
      if (receiptId === undefined) throw new Error("Expected the indexed receipt.");
      internals.receiptByRevision.delete(commandA.revision);
      internals.receiptByRevision.set(commandB.revision, receiptId);

      // The receipt-owned binding still names command A: B gets no duplicate
      // and no evidence even though its rows are indistinguishable.
      await expect(store.commitCsvImport(commandB)).rejects.toThrow(
        /receipt index is inconsistent/,
      );
      await expect(store.loadCsvImportCommitEvidence(commandB)).resolves.toBeNull();
    } finally {
      await store.close();
    }
  });

  it("preserves receipt-owned bindings through export and restore for exact replay", async () => {
    const source = new SessionJournalStore();
    const restored = new SessionJournalStore();
    try {
      const command = prepared(IMPORT_A, "fills.csv");
      const committed = await source.commitCsvImport(command);
      const artifact = await source.exportUserData();
      const payload = artifact.archive.payload.data as unknown as {
        readonly stateVersion: number;
        readonly csvImportBindings: readonly (readonly [
          string,
          { readonly revision: string | null; readonly command: unknown },
        ])[];
      };
      expect(payload.stateVersion).toBe(5);
      expect(payload.csvImportBindings).toHaveLength(1);
      expect(payload.csvImportBindings[0]?.[1].revision).toBe(command.revision);
      expect(payload.csvImportBindings[0]?.[1].command).not.toBeNull();

      await restored.commitUserDataRestore(
        await restored.prepareUserDataRestore(artifact.contents),
      );
      // Canonical key order changed nothing: evidence and duplicate replay
      // still bind the complete command.
      const evidence = await restored.loadCsvImportCommitEvidence(command);
      if (evidence?.status !== "active") throw new Error("Expected active evidence.");
      expect(evidence.receipt.id).toBe(committed.receipt.id);
      const duplicate = await restored.commitCsvImport(command);
      expect(duplicate).toMatchObject({
        outcome: "duplicate",
        receipt: { id: committed.receipt.id },
      });
      const after = await restored.exportUserData();
      expect(after.archive.stateSha256).toBe(artifact.archive.stateSha256);
    } finally {
      await source.close();
      await restored.close();
    }
  });

  it("classifies the newest coherent rolled-back receipt across repeated cycles", async () => {
    const scriptedNowMs = (values: readonly number[]): (() => number) => {
      let index = 0;
      return () => values[index++] ?? values.at(-1) ?? 0;
    };
    const variants: ReadonlyArray<readonly [
      string,
      () => number,
      (firstId: string, secondId: string) => string,
    ]> = [
      // importedAtUs "9000" vs "11000": lexical comparison would pick the
      // older receipt; numeric recorded time must win.
      ["digit-crossing recorded times", scriptedNowMs([9, 9, 11, 11]), (_firstId, secondId) => secondId],
      ["constant clock tie-break", () => 1_800_000_000_000, (firstId, secondId) => (
        firstId > secondId ? firstId : secondId
      )],
    ];
    for (const [label, nowMs, expectedReceiptId] of variants) {
      const store = new SessionJournalStore({ nowMs });
      try {
        const command = prepared(IMPORT_A, "fills.csv");
        const first = await store.commitCsvImport(command);
        await store.rollbackImport(first.receipt.id, "First import used the wrong account");
        const second = await store.commitCsvImport(command);
        await store.rollbackImport(second.receipt.id, "Second import duplicated history");

        const evidence = await store.loadCsvImportCommitEvidence(command);
        if (evidence?.status !== "rolled-back") {
          throw new Error(`Expected typed rolled-back evidence for ${label}.`);
        }
        // Two exact historical receipts classify deterministically: newest by
        // rollback time, stable receipt ID on a tie.
        expect(evidence.receipt.id, label).toBe(
          expectedReceiptId(first.receipt.id, second.receipt.id),
        );
        expect(evidence.ledger.imports).toHaveLength(2);
      } finally {
        await store.close();
      }
    }
  });

  it("rejects a receipt anchor whose timestamp is not an exact millisecond multiple", async () => {
    const store = new SessionJournalStore();
    try {
      const command = prepared(IMPORT_A, "fills.csv");
      const committed = await store.commitCsvImport(command);
      const artifact = await store.exportUserData();
      const payload = artifact.archive.payload.data as unknown as {
        readonly csvImportBindings: readonly (readonly [
          string,
          {
            readonly revision: string | null;
            readonly command: unknown;
            readonly receiptOrdinal: number | null;
          },
        ])[];
      };
      const bindingEntry = payload.csvImportBindings[0];
      if (bindingEntry === undefined || payload.csvImportBindings.length !== 1) {
        throw new Error("Expected one receipt binding in the anchor fixture.");
      }
      const binding = bindingEntry[1] as unknown as Parameters<
        typeof sessionCsvReceiptAnchorMatches
      >[1];
      expect(sessionCsvReceiptAnchorMatches(committed.receipt, binding)).toBe(true);
      // A non-aligned timestamp can never alias the same receipt ID.
      const micros = BigInt(committed.receipt.importedAtUs);
      expect(
        sessionCsvReceiptAnchorMatches(
          { ...committed.receipt, importedAtUs: String(micros + 500n) },
          binding,
        ),
      ).toBe(false);
      expect(
        sessionCsvReceiptAnchorMatches(
          { ...committed.receipt, importedAtUs: String(micros + 1n) },
          binding,
        ),
      ).toBe(false);
    } finally {
      await store.close();
    }
  });

  it("rejects a source-identity collision whose repeated rows carry different facts", async () => {
    const store = new SessionJournalStore();
    try {
      const repeated = prepareCsvImport({
        rawInput: "execution_id,symbol,side,quantity,price,fee,currency,executed_at\r\n"
          + "fill-1,AAPL,BTO,1,100,0,USD,2026-07-18T14:30:00Z\r\n"
          + "fill-1,AAPL,BTO,1,100,0,USD,2026-07-18T14:30:00Z",
        sourceName: "fills.csv",
        accountName: "Primary brokerage",
        timeZone: "America/New_York",
        defaultCurrency: "USD",
      });
      const committed = await store.commitCsvImport(repeated);
      expect(committed.receipt).toMatchObject({ acceptedRows: 2, executionCount: 1 });
      const artifact = await store.exportUserData();
      const payload = artifact.archive.payload.data as unknown as SessionJournalPayload;
      const context = {
        workspace: payload.workspace,
        accounts: payload.accounts,
        instruments: payload.instruments,
        activeExecutions: payload.activeExecutions,
        inactiveExecutions: payload.inactiveExecutions,
        receiptCount: payload.receipts.length,
      };
      // Identical repeated rows keep their legitimate multiplicity…
      expect(sessionCsvReceiptFactsMatch(context, committed.receipt, repeated)).toBe(true);
      // …but one identity with two fact sets is never proof.
      const colliding = prepareCsvImport({
        rawInput: "execution_id,symbol,side,quantity,price,fee,currency,executed_at\r\n"
          + "fill-1,AAPL,BTO,1,100,0,USD,2026-07-18T14:30:00Z\r\n"
          + "fill-1,AAPL,BTO,9,999,0,USD,2026-07-18T15:00:00Z",
        sourceName: "fills.csv",
        accountName: "Primary brokerage",
        timeZone: "America/New_York",
        defaultCurrency: "USD",
      });
      expect(colliding.preview.status).toBe("ready");
      expect(sessionCsvReceiptFactsMatch(context, committed.receipt, colliding)).toBe(false);
    } finally {
      await store.close();
    }
  });

  it("keeps manual ETF and generic-CSV stock identities separate by asset class", async () => {
    const store = new SessionJournalStore();
    try {
      const manualEtf = await store.commitManualExecution(manual("9", {
        symbol: "SPY",
        assetClass: "etf",
      }));
      const imported = await store.commitCsvImport(prepared(
        "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
          + "csv-spy,SPY,BUY,1,500,0,USD,2026-07-01T14:30:00Z",
        "spy.csv",
      ));
      expect(imported.ledger.instruments
        .filter((instrument) => instrument.symbol === "SPY")
        .map((instrument) => instrument.assetClass)
        .sort()).toEqual(["etf", "stock"]);
      expect(imported.ledger.executions.find((execution) => execution.id === manualEtf.executionId)
        ?.instrumentId).not.toBe(imported.ledger.executions.find((execution) => (
        execution.id !== manualEtf.executionId
      ))?.instrumentId);
    } finally {
      await store.close();
    }
  });

  it("leaves browser state unchanged when a manual close cannot normalize", async () => {
    const store = new SessionJournalStore();
    try {
      const before = await store.load();
      await expect(store.commitManualExecution(manual("8", {
        side: "SELL",
        positionEffect: "CLOSE",
      }))).rejects.toThrow(/CLOSE execution cannot act on a flat position/);
      expect(await store.load()).toEqual(before);
    } finally {
      await store.close();
    }
  });

  it("keeps shared fills active while a later overlapping receipt remains active", async () => {
    let nowMs = 1_800_000_000_000;
    const store = new SessionJournalStore({ nowMs: () => nowMs++ });
    try {
      const first = await store.commitCsvImport(prepared(IMPORT_A, "first.csv"));
      const second = await store.commitCsvImport(prepared(IMPORT_B, "second.csv"));
      expect(second.ledger.executions).toHaveLength(2);
      expect(second.receipt).toMatchObject({ acceptedRows: 2, executionCount: 1 });
      const firstEvidence = await store.loadImportReviewEvidence(first.receipt.id);
      const secondEvidence = await store.loadImportReviewEvidence(second.receipt.id);
      expect(firstEvidence.occurrenceExecutionIds).toHaveLength(1);
      expect(secondEvidence.occurrenceExecutionIds).toHaveLength(2);
      expect(new Set(secondEvidence.occurrenceExecutionIds).size).toBe(2);
      expect(secondEvidence.receipt).toEqual(second.receipt);
      expect(Object.isFrozen(secondEvidence.occurrenceExecutionIds)).toBe(true);

      const afterFirstRollback = await store.rollbackImport(
        first.receipt.id,
        "Remove the earlier overlapping import",
      );
      expect(afterFirstRollback.ledger.executions).toHaveLength(2);
      expect(afterFirstRollback.ledger.projection.trades[0]?.moneyTotals[0]?.netPnl).toBe("10");
      await expect(store.loadImportReviewEvidence(first.receipt.id))
        .rejects.toThrow(/active receipt/i);
      await expect(store.loadImportReviewEvidence(second.receipt.id))
        .resolves.toMatchObject({ occurrenceExecutionIds: secondEvidence.occurrenceExecutionIds });

      const duplicate = await store.commitCsvImport(prepared(IMPORT_B, "second.csv"));
      expect(duplicate.outcome).toBe("duplicate");
      expect(duplicate.ledger.executions).toHaveLength(2);
      expect((await store.loadImportReviewEvidence(duplicate.receipt.id)).occurrenceExecutionIds)
        .toEqual(secondEvidence.occurrenceExecutionIds);

      const afterSecondRollback = await store.rollbackImport(
        second.receipt.id,
        "Remove the remaining overlapping import",
      );
      expect(afterSecondRollback.ledger.executions).toEqual([]);
      await expect(store.loadImportReviewEvidence(second.receipt.id))
        .rejects.toThrow(/active receipt/i);

      const restored = await store.commitCsvImport(prepared(IMPORT_B, "restored.csv"));
      expect(restored.receipt.id).not.toBe(second.receipt.id);
      expect((await store.loadImportReviewEvidence(restored.receipt.id)).occurrenceExecutionIds)
        .toEqual(secondEvidence.occurrenceExecutionIds);
    } finally {
      await store.close();
    }
  });

  it("creates a distinct zero-version receipt when identical content is renamed", async () => {
    const store = new SessionJournalStore();
    try {
      const first = await store.commitCsvImport(prepared(IMPORT_B, "fills.csv"));
      const renamed = await store.commitCsvImport(prepared(IMPORT_B, "renamed-fills.csv"));

      expect(renamed.outcome).toBe("committed");
      expect(renamed.receipt.id).not.toBe(first.receipt.id);
      expect(renamed.receipt).toMatchObject({
        sourceName: "renamed-fills.csv",
        acceptedRows: 2,
        executionCount: 0,
      });
      expect(renamed.ledger.executions).toHaveLength(2);
      expect(renamed.ledger.imports).toHaveLength(2);
      expect((await store.loadImportReviewEvidence(renamed.receipt.id)).occurrenceExecutionIds)
        .toEqual((await store.loadImportReviewEvidence(first.receipt.id)).occurrenceExecutionIds);
    } finally {
      await store.close();
    }
  });

  it("preserves repeated accepted-row occurrence multiplicity for one execution", async () => {
    const store = new SessionJournalStore();
    const repeated = "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
      + "same-fill,AAPL,BUY,1,100,0,USD,2026-07-01T13:30:00Z\r\n"
      + "same-fill,AAPL,BUY,1,100,0,USD,2026-07-01T13:30:00Z";
    try {
      const committed = await store.commitCsvImport(prepared(repeated, "repeated.csv"));
      const evidence = await store.loadImportReviewEvidence(committed.receipt.id);

      expect(committed.receipt).toMatchObject({ acceptedRows: 2, executionCount: 1 });
      expect(evidence.occurrenceExecutionIds).toHaveLength(2);
      expect(new Set(evidence.occurrenceExecutionIds).size).toBe(1);
      expect(evidence.occurrenceExecutionIds[0]).toBe(evidence.occurrenceExecutionIds[1]);
    } finally {
      await store.close();
    }
  });

  it("leaves session state unchanged when a dependent rollback cannot normalize", async () => {
    let nowMs = 1_800_000_000_000;
    const store = new SessionJournalStore({ nowMs: () => nowMs++ });
    const entryCsv = "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
      + "entry,AAPL,BTO,1,100,0,USD,2026-07-01T13:30:00Z";
    const exitCsv = "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
      + "exit,AAPL,STC,1,110,0,USD,2026-07-01T14:30:00Z";
    try {
      const entry = await store.commitCsvImport(prepared(entryCsv, "entry.csv"));
      await store.commitCsvImport(prepared(exitCsv, "exit.csv"));
      const before = await store.load();

      await expect(store.rollbackImport(
        entry.receipt.id,
        "Attempt an invalid dependent rollback",
      )).rejects.toThrow(/CLOSE execution cannot act on a flat position/);

      expect(await store.load()).toEqual(before);
    } finally {
      await store.close();
    }
  });

  it("uses stable global ordering for equal-timestamp imports and reordered restoration", async () => {
    let nowMs = 1_800_000_000_000;
    const store = new SessionJournalStore({ nowMs: () => nowMs++ });
    const entry = "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
      + "z-entry,AAPL,BTO,1,100,0,USD,2026-07-01T13:30:00Z";
    const exit = "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
      + "a-exit,AAPL,STC,1,110,0,USD,2026-07-01T13:30:00Z";
    try {
      await store.commitCsvImport(prepared(entry, "entry.csv"));
      const closed = await store.commitCsvImport(prepared(exit, "exit.csv"));
      expect(closed.ledger.executions.map((execution) => execution.ledgerSequence)).toEqual(["1", "2"]);
      expect(closed.ledger.projection.trades[0]?.moneyTotals[0]?.netPnl).toBe("10");
    } finally {
      await store.close();
    }

    const restoreStore = new SessionJournalStore({ nowMs: () => nowMs++ });
    const original = "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
      + "entry,AAPL,BTO,1,100,0,USD,2026-07-01T13:30:00Z\r\n"
      + "exit,AAPL,STC,1,110,0,USD,2026-07-01T13:30:00Z";
    const reversed = "Execution ID,Symbol,Side,Quantity,Price,Fee,Currency,Timestamp\r\n"
      + "exit,AAPL,STC,1,110,0,USD,2026-07-01T13:30:00Z\r\n"
      + "entry,AAPL,BTO,1,100,0,USD,2026-07-01T13:30:00Z";
    try {
      const first = await restoreStore.commitCsvImport(prepared(original, "original.csv"));
      await restoreStore.rollbackImport(first.receipt.id, "Restore in reverse source order");
      const restored = await restoreStore.commitCsvImport(prepared(reversed, "reversed.csv"));

      expect(restored.ledger.executions.map((execution) => execution.ledgerSequence)).toEqual(["2", "1"]);
      expect(restored.ledger.projection.trades[0]?.moneyTotals[0]?.netPnl).toBe("10");
    } finally {
      await restoreStore.close();
    }
  });

  it("clamps rollback audit time when the browser clock moves backward", async () => {
    const times = [2_000, 1_000];
    const store = new SessionJournalStore({ nowMs: () => times.shift() ?? 1_000 });
    try {
      const committed = await store.commitCsvImport(prepared(IMPORT_A, "clock.csv"));
      const rolledBack = await store.rollbackImport(
        committed.receipt.id,
        "Clock moved backward after import",
      );

      expect(committed.receipt.importedAtUs).toBe("2000000");
      expect(rolledBack.ledger.imports[0]?.rolledBackAtUs).toBe("2000000");
    } finally {
      await store.close();
    }
  });

  it("returns already-rolled-back for any terminal replay with zero new effects", async () => {
    let nowMs = 1_800_000_000_000;
    const store = new SessionJournalStore({ nowMs: () => nowMs++ });
    try {
      const committed = await store.commitCsvImport(prepared(IMPORT_A, "replay.csv"));
      const first = await store.rollbackImport(
        committed.receipt.id,
        "First exact rollback reason",
      );
      expect(first.outcome).toBe("rolled-back");
      expect(first.receiptId).toBe(committed.receipt.id);
      const afterFirst = await store.load();

      // A replay with any reason — different, unnormalized, or invalid — is
      // the same terminal operation: no clock, ID, or write effects.
      for (const replayReason of [
        "A different replay reason is ignored",
        "ab",
        "x".repeat(600),
      ]) {
        const replay = await store.rollbackImport(committed.receipt.id, replayReason);
        expect(replay.outcome).toBe("already-rolled-back");
        expect(replay.receiptId).toBe(committed.receipt.id);
        expect(replay.ledger).toEqual(afterFirst);
      }
      expect(await store.load()).toEqual(afterFirst);

      // The first normalized reason is immutable across export.
      const artifact = await store.exportUserData();
      const payload = artifact.archive.payload.data as unknown as SessionJournalPayload;
      expect(payload.rollbackReasons).toEqual([
        [committed.receipt.id, "First exact rollback reason"],
      ]);
    } finally {
      await store.close();
    }
  });

  it("types missing receipts and invalid first-rollback reasons deterministically", async () => {
    const store = new SessionJournalStore({ nowMs: () => 1_800_000_000_000 });
    try {
      const committed = await store.commitCsvImport(prepared(IMPORT_A, "typed.csv"));
      // Existence resolves before reason validation.
      await expect(store.rollbackImport("session-receipt:missing", "ab"))
        .rejects.toMatchObject({
          name: "JournalImportRollbackError",
          conflict: { code: "receipt_not_found" },
        });
      await expect(store.rollbackImport(committed.receipt.id, "ab"))
        .rejects.toMatchObject({
          name: "JournalImportRollbackError",
          conflict: { code: "invalid_reason" },
        });
      await expect(store.rollbackImport(committed.receipt.id, "x".repeat(501)))
        .rejects.toMatchObject({
          name: "JournalImportRollbackError",
          conflict: { code: "invalid_reason" },
        });
      await expect(store.rollbackImport(committed.receipt.id, "   "))
        .rejects.toMatchObject({
          name: "JournalImportRollbackError",
          conflict: { code: "invalid_reason" },
        });
      // The rejected attempts left the receipt active.
      const evidence = await store.loadImportRollbackEvidence(committed.receipt.id);
      expect(evidence?.state).toBe("active");
      expect((await store.load()).imports[0]?.rolledBackAtUs).toBeNull();
    } finally {
      await store.close();
    }
  });

  it("returns coherent tagged evidence for active, rolled-back, and missing receipts", async () => {
    const store = new SessionJournalStore({ nowMs: () => 1_800_000_000_000 });
    try {
      const committed = await store.commitCsvImport(prepared(IMPORT_A, "evidence.csv"));
      expect(await store.loadImportRollbackEvidence("session-receipt:missing")).toBeNull();

      const active = await store.loadImportRollbackEvidence(committed.receipt.id);
      expect(active?.state).toBe("active");
      expect(active?.receiptId).toBe(committed.receipt.id);
      expect(active?.reason).toBeNull();
      expect(active?.ledger.imports).toEqual([committed.receipt]);
      expect(Object.isFrozen(active)).toBe(true);

      await store.rollbackImport(committed.receipt.id, "Evidence reason persists");
      const terminal = await store.loadImportRollbackEvidence(committed.receipt.id);
      expect(terminal?.state).toBe("rolled-back");
      expect(terminal?.receiptId).toBe(committed.receipt.id);
      expect(terminal?.reason).toBe("Evidence reason persists");
      expect(terminal?.ledger.imports[0]?.rolledBackAtUs).not.toBeNull();
    } finally {
      await store.close();
    }
  });

  it("settles concurrent different reasons with one immutable winner", async () => {
    const store = new SessionJournalStore({ nowMs: () => 1_800_000_000_000 });
    try {
      const committed = await store.commitCsvImport(prepared(IMPORT_A, "race.csv"));
      const [first, second] = await Promise.all([
        store.rollbackImport(committed.receipt.id, "First concurrent reason"),
        store.rollbackImport(committed.receipt.id, "Second concurrent reason"),
      ]);
      expect([first.outcome, second.outcome]).toEqual(["rolled-back", "already-rolled-back"]);
      expect(first.ledger).toEqual(second.ledger);
      const artifact = await store.exportUserData();
      const payload = artifact.archive.payload.data as unknown as SessionJournalPayload;
      expect(payload.rollbackReasons).toEqual([
        [committed.receipt.id, "First concurrent reason"],
      ]);
    } finally {
      await store.close();
    }
  });

  it("leaves session state unchanged when storing the rollback reason fails", async () => {
    const store = new SessionJournalStore({ nowMs: () => 1_800_000_000_000 });
    try {
      const committed = await store.commitCsvImport(prepared(IMPORT_A, "atomic.csv"));
      const before = await store.load();
      const originalSet = Map.prototype.set;
      Map.prototype.set = function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
        if (key === committed.receipt.id) {
          throw new Error("Injected rollback reason store failure.");
        }
        return originalSet.call(this, key, value);
      } as typeof Map.prototype.set;
      try {
        await expect(store.rollbackImport(
          committed.receipt.id,
          "Reason storage fails atomically",
        )).rejects.toThrow("Injected rollback reason store failure.");
      } finally {
        Map.prototype.set = originalSet;
      }
      // The thrown Map.set happened before any live assignment: the receipt
      // is still active, unchanged, and retryable.
      expect(await store.load()).toEqual(before);
      const retry = await store.rollbackImport(
        committed.receipt.id,
        "Reason storage fails atomically",
      );
      expect(retry.outcome).toBe("rolled-back");
    } finally {
      await store.close();
    }
  });

  it("fails closed when a terminal receipt loses its rollback reason entry", async () => {
    const store = new SessionJournalStore({ nowMs: () => 1_800_000_000_000 });
    try {
      const committed = await store.commitCsvImport(prepared(IMPORT_A, "incoherent.csv"));
      await store.rollbackImport(committed.receipt.id, "Terminal state then entry loss");
      const internals = store as unknown as {
        rollbackReasons: Map<string, string | null>;
      };
      internals.rollbackReasons.delete(committed.receipt.id);

      // An incoherent missing entry is never a terminal success and never
      // evidence; it is an unknown outcome that becomes typed uncertainty.
      await expect(store.rollbackImport(committed.receipt.id, "Any replay reason"))
        .rejects.toThrow(/rollback reason entry/);
      expect(await store.loadImportRollbackEvidence(committed.receipt.id)).toBeNull();
    } finally {
      await store.close();
    }
  });

  it("keeps stable playbook identities, immutable retry results, and lifecycle heads", async () => {
    const times = [2_000, 1_000];
    const store = new SessionJournalStore({ nowMs: () => times.shift() ?? 1_000 });
    try {
      const create = playbookCreate("1", "Zulu");
      const created = await store.commitPlaybookDefinition(create);
      expect(created).toMatchObject({
        outcome: "committed",
        definition: {
          id: create.playbookId,
          versionId: create.versionId,
          version: 1,
          revision: create.revision,
          name: "Zulu",
          state: "active",
          rules: ["Wait for confirmation", "Respect the stop"],
          recordedAtUs: "2000000",
        },
      });

      const immediateRetry = await store.commitPlaybookDefinition(create);
      expect(immediateRetry).toMatchObject({
        outcome: "duplicate",
        definition: {
          versionId: create.versionId,
          revision: create.revision,
          version: 1,
          name: "Zulu",
          rules: ["Wait for confirmation", "Respect the stop"],
        },
      });
      await expect(store.commitPlaybookDefinition(
        playbookCreate("1", "Changed after submission"),
      )).rejects.toMatchObject({ conflict: { code: "submission_changed" } });
      await expect(store.commitPlaybookDefinition(
        playbookCreate("2", "zULU"),
      )).rejects.toMatchObject({ conflict: { code: "duplicate_name" } });
      expect(await store.loadPlaybookLibrary()).toEqual([created.definition]);

      const staleEdit = playbookRevision("4", "edit", created.definition, {
        name: "Stale edit",
      });
      const edit = playbookRevision("3", "edit", created.definition, {
        name: "Gamma",
        rules: ["Enter on the close", "Risk one unit"],
      });
      const edited = await store.commitPlaybookDefinition(edit);
      expect(edited.definition).toMatchObject({
        id: created.definition.id,
        versionId: edit.versionId,
        revision: edit.revision,
        version: 2,
        name: "Gamma",
        state: "active",
        rules: ["Enter on the close", "Risk one unit"],
        recordedAtUs: "2001000",
      });

      const historicalRetry = await store.commitPlaybookDefinition(create);
      expect(historicalRetry).toMatchObject({
        outcome: "duplicate",
        definition: {
          id: create.playbookId,
          versionId: create.versionId,
          revision: create.revision,
          version: 1,
          name: "Zulu",
          state: "active",
          rules: ["Wait for confirmation", "Respect the stop"],
          recordedAtUs: "2000000",
        },
        library: [{
          versionId: edited.definition.versionId,
          version: 2,
          name: "Gamma",
        }],
      });
      await expect(store.commitPlaybookDefinition(staleEdit))
        .rejects.toMatchObject({ conflict: { code: "definition_changed" } });
      expect(await store.loadPlaybookLibrary()).toEqual([edited.definition]);

      const archived = await store.commitPlaybookDefinition(
        playbookRevision("5", "archive", edited.definition),
      );
      expect(archived.definition).toMatchObject({
        id: created.definition.id,
        version: 3,
        name: "Gamma",
        state: "archived",
        rules: edited.definition.rules,
        recordedAtUs: "2002000",
      });
      expect(await store.loadPlaybookLibrary()).toEqual([archived.definition]);
      await expect(store.commitPlaybookDefinition(
        playbookCreate("6", "gAmMa"),
      )).rejects.toMatchObject({ conflict: { code: "duplicate_name" } });
      await expect(store.commitPlaybookDefinition(
        playbookRevision("7", "edit", archived.definition, { name: "Not allowed" }),
      )).rejects.toMatchObject({ conflict: { code: "invalid_transition" } });
      expect(await store.loadPlaybookLibrary()).toEqual([archived.definition]);

      const restored = await store.commitPlaybookDefinition(
        playbookRevision("8", "restore", archived.definition),
      );
      expect(restored.definition).toMatchObject({
        id: created.definition.id,
        version: 4,
        name: "Gamma",
        state: "active",
        recordedAtUs: "2003000",
      });
      const alpha = await store.commitPlaybookDefinition(
        playbookCreate("9", "Alpha", ["Define invalidation"]),
      );
      expect((await store.loadPlaybookLibrary()).map(({ name }) => name))
        .toEqual(["Alpha", "Gamma"]);
      expect(alpha.library.map(({ id }) => id))
        .toEqual([alpha.definition.id, restored.definition.id]);
      expect((await store.load()).playbooks).toEqual([]);

      const artifact = await store.exportUserData();
      const payload = artifact.archive.payload.data as unknown as {
        readonly stateVersion: number;
        readonly playbookDefinitionIdentities: readonly unknown[];
        readonly playbookDefinitionVersions: readonly unknown[];
        readonly playbookDefinitionHeads: readonly unknown[];
        readonly playbookDefinitionSubmissions: readonly unknown[];
      };
      expect(artifact.archive.payload.version).toBe(5);
      expect(payload.stateVersion).toBe(5);
      expect(payload.playbookDefinitionIdentities).toHaveLength(2);
      expect(payload.playbookDefinitionVersions).toHaveLength(5);
      expect(payload.playbookDefinitionHeads).toHaveLength(2);
      expect(payload.playbookDefinitionSubmissions).toHaveLength(5);
      expect(artifact.archive.summary.playbooks).toBe("2");
    } finally {
      await store.close();
    }
  });
});
