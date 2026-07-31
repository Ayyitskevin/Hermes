import type { JournalApplication } from "../application/journal-application";
import { CsvImportRolledBackError } from "../application/journal-application";
import type {
  CsvImportCommitResult,
  PreparedCsvImport,
} from "../application/journal-store";
import { JournalImportError } from "../application/journal-store";
import {
  DEFAULT_CSV_LIMITS,
  type CsvHeaderMapping,
  type CsvImportField,
} from "../core/csv";
import { escapeHtml } from "../core/html";
import type { JournalWorkspaceSnapshot } from "../core/types";
import { focusChromeSafeElement } from "./focus-chrome-safe";

const CSV_FIELDS: ReadonlyArray<{ readonly id: CsvImportField; readonly label: string }> = [
  { id: "executionId", label: "Execution ID (optional)" },
  { id: "symbol", label: "Symbol" },
  { id: "side", label: "Side" },
  { id: "quantity", label: "Quantity" },
  { id: "price", label: "Price" },
  { id: "fee", label: "Fee (optional)" },
  { id: "currency", label: "Currency (optional)" },
  { id: "executedAt", label: "Executed at" },
];

function countNoun(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function importTool(snapshot: JournalWorkspaceSnapshot): string {
  const defaultTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const accountValue = "";
  return `<article class="card import-tool" data-import-tool aria-labelledby="import-tool-title">
    <p class="card-label">GENERIC BROKER CSV</p>
    <h2 id="import-tool-title" data-import-tool-title tabindex="-1">Import executions</h2>
    <p>Hermes previews and validates the file before one atomic on-device commit. Required columns: symbol, side, quantity, price, and execution time.</p>
    <form id="csv-import-form" novalidate>
      <div class="field-grid">
        <label>Account name<input id="import-account" name="account" type="text" maxlength="256" value="${escapeHtml(accountValue)}" placeholder="e.g. Brokerage" autocomplete="off" required /></label>
        <label>Time zone<input id="import-time-zone" name="timeZone" type="text" maxlength="100" value="${escapeHtml(snapshot.provenance === "empty" ? defaultTimeZone : snapshot.timeZone)}" autocomplete="off" required /></label>
        <label>Workspace currency<input id="import-currency" name="currency" type="text" maxlength="3" value="${escapeHtml(snapshot.currencyCode)}" autocapitalize="characters" required /></label>
        <label>CSV file<input id="import-file" name="file" type="file" accept=".csv,text/csv,text/plain" required /></label>
      </div>
      <p class="helper-text">Timestamps without an offset use the selected IANA time zone. The first journal version intentionally prevents mixed-currency aggregation.</p>
      <button class="primary-button" type="submit" data-import-preview-submit>Preview CSV</button>
      <p id="import-status" class="result-count" role="status" aria-live="polite" tabindex="-1"></p>
      <div id="import-preview"></div>
    </form>
  </article>`;
}

/**
 * Recovery-only surface while one exact prepared import is committing or
 * uncertain: no file, account, time zone, currency, preview, mapping, or
 * commit controls exist — only the retained status card may render.
 */
export function importToolRecovery(): string {
  return `<article class="card import-tool" data-import-tool aria-labelledby="import-tool-title">
    <p class="card-label">GENERIC BROKER CSV</p>
    <h2 id="import-tool-title" data-import-tool-title tabindex="-1">Import executions</h2>
    <p>Hermes could not confirm whether the exact prepared import committed. Fresh capture stays locked until its status is known.</p>
    <p id="import-status" class="result-count" role="status" aria-live="polite" tabindex="-1"></p>
    <div id="import-preview"></div>
  </article>`;
}

function mappingFromControls(container: HTMLElement): CsvHeaderMapping {
  const read = (field: CsvImportField): number | null => {
    const value = container.querySelector<HTMLSelectElement>(`[data-csv-field="${field}"]`)?.value ?? "";
    return value === "" ? null : Number(value);
  };
  return {
    executionId: read("executionId"),
    symbol: read("symbol"),
    side: read("side"),
    quantity: read("quantity"),
    price: read("price"),
    fee: read("fee"),
    currency: read("currency"),
    executedAt: read("executedAt"),
  };
}

function preparedPreviewTemplate(prepared: PreparedCsvImport): string {
  const preview = prepared.preview;
  const mapping = preview.mapping;
  const headers = preview.header?.cells.map((cell) => cell.value) ?? [];
  const issueRows = preview.issues.slice(0, 8).map((issue) => `<li class="${issue.severity === "error" ? "negative" : ""}">
    <strong>${escapeHtml(issue.code.replaceAll("_", " "))}</strong> ${escapeHtml(issue.message)}
  </li>`).join("");
  const remainingIssueCount = Math.max(preview.issues.length - 8, 0);
  const sampleRows = preview.rows.slice(0, 5).map((row) => `<div class="report-row" role="row">
    <strong role="cell">${escapeHtml(row.symbol)}</strong>
    <span role="cell">${escapeHtml(row.side.toUpperCase())}</span>
    <span role="cell">${escapeHtml(row.quantity)}</span>
    <span role="cell">${escapeHtml(row.price)}</span>
  </div>`).join("");
  const selects = CSV_FIELDS.map((field) => `<label>${escapeHtml(field.label)}<select data-csv-field="${field.id}">
    <option value="">Not mapped</option>
    ${headers.map((header, index) => `<option value="${index}" ${mapping?.[field.id] === index ? "selected" : ""}>${escapeHtml(header || `Column ${index + 1}`)}</option>`).join("")}
  </select></label>`).join("");
  return `<section class="import-preview-card" aria-labelledby="preview-title">
    <div class="section-title"><div><p class="card-label">VALIDATION PREVIEW</p><h3 id="preview-title" tabindex="-1">${preview.status === "ready" ? "Ready to import" : "Needs attention"}</h3></div><span>${preview.validRows} valid · ${preview.rejectedRows} rejected · ${preview.skippedRows} skipped</span></div>
    ${headers.length === 0 ? "" : `<details class="mapping-details" ${preview.status === "invalid" ? "open" : ""}><summary>Review column mapping</summary><div class="field-grid">${selects}</div></details>`}
    ${issueRows.length === 0 ? "" : `<ul class="issue-list">${issueRows}${remainingIssueCount === 0 ? "" : `<li>And ${remainingIssueCount} more issues. Correct the source file or mapping and preview again.</li>`}</ul>`}
    ${sampleRows.length === 0 ? "" : `<div class="report-table" role="table" aria-label="Execution preview"><div class="report-row report-header" role="row"><span role="columnheader">Symbol</span><span role="columnheader">Side</span><span role="columnheader">Qty</span><span role="columnheader">Price</span></div>${sampleRows}</div>`}
    ${preview.status === "ready" ? `<button class="primary-button" id="commit-import" type="button">Import ${countNoun(preview.validRows, "execution")}</button>` : ""}
  </section>`;
}

/**
 * The exact frozen command whose commit status is in flight or uncertain. It
 * lives above any single render so route-away/back and rerenders can never
 * expose fresh capture while the outcome is unknown.
 */
export interface CsvCommitRecoveryState {
  readonly prepared: PreparedCsvImport;
  status: "committing" | "uncertain";
}

export interface CsvCommitRecoveryController {
  readonly current: CsvCommitRecoveryState | null;
  readonly notice: string | null;
  begin(prepared: PreparedCsvImport): CsvCommitRecoveryState;
  markCommitting(): void;
  markUncertain(): void;
  clear(notice?: string): void;
  consumeNotice(): void;
}

export function bindImportForm(
  root: HTMLElement,
  application: JournalApplication,
  refresh: (
    result: CsvImportCommitResult,
    announcement: string,
  ) => Promise<void>,
  beginCapture: () => void,
  recovery: CsvCommitRecoveryController,
  rerender: () => void,
): void {
  const form = root.querySelector<HTMLFormElement>("#csv-import-form");
  const previewContainer = root.querySelector<HTMLElement>("#import-preview");
  const status = root.querySelector<HTMLElement>("#import-status");
  if (!previewContainer || !status) return;

  const focusFeedback = (target: HTMLElement): void => {
    focusChromeSafeElement(root, target, "nearest");
  };

  const lockKnownCommit = (button: HTMLButtonElement | null): void => {
    form?.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>(
      "input, select, button",
    ).forEach((control) => { control.disabled = true; });
    if (button !== null) button.textContent = "Import saved";
  };

  const showRefreshOnlyRecovery = (
    result: CsvImportCommitResult,
    announcement: string,
    button: HTMLButtonElement | null,
  ): void => {
    lockKnownCommit(button);
    root.querySelector("[data-import-refresh-retry]")?.remove();
    const recoveryHost = form?.isConnected && previewContainer.isConnected
      ? previewContainer
      : root.querySelector<HTMLElement>("#screen");
    if (recoveryHost === null || recoveryHost === undefined) {
      throw new Error("The confirmed import refresh recovery has no visible host.");
    }
    const recoveryCard = document.createElement("section");
    recoveryCard.className = "card form-error import-refresh-recovery";
    recoveryCard.dataset.importRefreshRetry = "";
    recoveryCard.setAttribute("aria-labelledby", "import-refresh-retry-title");
    recoveryCard.innerHTML = `<h4 id="import-refresh-retry-title" tabindex="-1">Import saved; review continuation needs attention</h4><p><strong>Do not import the CSV again.</strong> Retry only the receipt refresh; Hermes will not read, prepare, or commit the file again.</p><button class="secondary-button" type="button" data-import-refresh-retry-button>Retry receipt refresh</button><p class="helper-text" data-import-refresh-retry-status role="status" aria-live="polite" tabindex="-1"></p>`;
    recoveryHost.append(recoveryCard);
    const retry = recoveryCard.querySelector<HTMLButtonElement>(
      "button[data-import-refresh-retry-button]",
    );
    const retryStatus = recoveryCard.querySelector<HTMLElement>(
      "[data-import-refresh-retry-status]",
    );
    if (retry === null || retryStatus === null) {
      throw new Error("The confirmed import refresh recovery could not be created.");
    }
    retry.addEventListener("click", async () => {
      retry.disabled = true;
      recoveryCard.setAttribute("aria-busy", "true");
      retryStatus.textContent = "Reloading only the confirmed immutable receipt.";
      try {
        await refresh(result, announcement);
      } catch {
        if (!recoveryCard.isConnected) return;
        retry.disabled = false;
        recoveryCard.removeAttribute("aria-busy");
        retryStatus.textContent = "Receipt refresh could not finish. Try again; do not import the CSV again.";
        focusFeedback(retryStatus);
      }
    });
    const heading = recoveryCard.querySelector<HTMLElement>("#import-refresh-retry-title");
    if (heading !== null) focusFeedback(heading);
  };

  const settle = async (state: CsvCommitRecoveryState): Promise<void> => {
    let result: CsvImportCommitResult;
    try {
      result = await application.commitCsvSafely(state.prepared);
    } catch (error) {
      if (recovery.current !== state) return;
      if (error instanceof JournalImportError || error instanceof CsvImportRolledBackError) {
        // Known terminal outcome: restore ordinary capture with its message.
        recovery.clear(error.message);
        rerender();
        return;
      }
      // Unknown outcome: keep the exact command locked for status recovery.
      recovery.markUncertain();
      rerender();
      return;
    }
    if (recovery.current !== state) return;
    recovery.clear();
    const alreadyPresent = result.receipt.acceptedRows - result.receipt.executionCount;
    const reconciliation =
      `${countNoun(result.receipt.acceptedRows, "accepted row")} = ` +
      `${countNoun(result.receipt.executionCount, "new or restored execution version")} + ` +
      countNoun(alreadyPresent, "already-present row");
    const announcement = result.outcome === "duplicate"
      ? `This exact CSV was already imported; its existing receipt records ${reconciliation}. No records were duplicated.`
      : `${reconciliation}; reversible receipt created.`;
    try {
      await refresh(result, announcement);
    } catch {
      showRefreshOnlyRecovery(result, announcement, null);
    }
  };

  const renderCommitRecovery = (state: CsvCommitRecoveryState): void => {
    form?.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>(
      "input, select, button",
    ).forEach((control) => { control.disabled = true; });
    const committing = state.status === "committing";
    previewContainer.innerHTML = `<section class="card form-error import-commit-recovery" data-import-commit-recovery aria-labelledby="import-commit-recovery-title">
      <h4 id="import-commit-recovery-title" tabindex="-1">Confirm this exact import</h4>
      <p><strong>Do not choose or prepare the file again.</strong> Hermes could not confirm whether this exact CSV import committed. Check its status; Hermes will not read or prepare the file again.</p>
      <button class="secondary-button" type="button" data-import-commit-recovery-button ${committing ? "disabled" : ""}>${committing ? "Checking import status…" : "Check import status"}</button>
      <p class="helper-text" data-import-commit-recovery-status role="status" aria-live="polite" tabindex="-1"></p>
    </section>`;
    const retryButton = previewContainer.querySelector<HTMLButtonElement>(
      "[data-import-commit-recovery-button]",
    );
    const retryStatus = previewContainer.querySelector<HTMLElement>(
      "[data-import-commit-recovery-status]",
    );
    retryButton?.addEventListener("click", () => {
      if (recovery.current !== state || retryButton.disabled) return;
      recovery.markCommitting();
      retryButton.disabled = true;
      retryButton.textContent = "Checking import status…";
      if (retryStatus !== null) {
        retryStatus.textContent = "Checking this exact prepared import; the file is not read again.";
      }
      void settle(state);
    });
    status.textContent = "Import status unconfirmed. Only this exact prepared import can be checked.";
  };

  if (recovery.current !== null) {
    renderCommitRecovery(recovery.current);
    return;
  }
  const fileInput = root.querySelector<HTMLInputElement>("#import-file");
  if (!form || !fileInput) return;
  if (recovery.notice !== null) {
    status.textContent = recovery.notice;
    recovery.consumeNotice();
  }

  let rawInput: string | null = null;
  let sourceName: string | null = null;
  let prepared: PreparedCsvImport | null = null;
  let previewGeneration = 0;
  let previewing = false;

  const clearPreparedFile = (): void => {
    prepared = null;
    rawInput = null;
    sourceName = null;
    previewContainer.innerHTML = "";
  };

  const selection = (mapping?: CsvHeaderMapping) => ({
    rawInput: rawInput ?? "",
    sourceName: sourceName ?? "broker.csv",
    accountName: root.querySelector<HTMLInputElement>("#import-account")?.value.trim() ?? "",
    timeZone: root.querySelector<HTMLInputElement>("#import-time-zone")?.value.trim() ?? "",
    defaultCurrency: root.querySelector<HTMLInputElement>("#import-currency")?.value.trim().toUpperCase() ?? "",
    ...(mapping === undefined ? {} : { mapping }),
  });

  const renderPrepared = (next: PreparedCsvImport, focusField?: CsvImportField): void => {
    prepared = next;
    previewContainer.innerHTML = preparedPreviewTemplate(next);
    previewContainer.querySelectorAll<HTMLSelectElement>("[data-csv-field]").forEach((select) => {
      select.addEventListener("change", () => {
        try {
          const changedField = select.dataset.csvField as CsvImportField | undefined;
          renderPrepared(
            application.prepareCsv(selection(mappingFromControls(previewContainer))),
            changedField,
          );
          status.textContent = "Column mapping updated.";
        } catch (error) {
          status.textContent = error instanceof Error ? error.message : "Could not update the mapping.";
        }
      });
    });
    const commitButton = previewContainer.querySelector<HTMLButtonElement>("#commit-import");
    commitButton?.addEventListener("click", async (event) => {
      const button = event.currentTarget;
      if (
        !(button instanceof HTMLButtonElement)
        || prepared === null
        || recovery.current !== null
      ) return;
      const state = recovery.begin(prepared);
      // Lock before the first store call: the recovery-only surface replaces
      // every fresh capture control synchronously for the entire committing
      // and uncertain window. The exact frozen state object is preserved.
      try {
        rerender();
      } catch {
        // The lock could not be established, so no store call may follow.
        // This is a known non-start: clear the pending state, restore ordinary
        // capture, and say plainly that nothing was written.
        recovery.clear(
          "The import could not start safely. Nothing was written; preview the CSV and try again.",
        );
        rerender();
        return;
      }
      await settle(state);
    });
    if (focusField !== undefined) {
      const target = next.preview.status === "ready"
        ? commitButton
        : previewContainer.querySelector<HTMLSelectElement>(`[data-csv-field="${focusField}"]`);
      if (target !== null) focusFeedback(target);
    }
  };

  const invalidateOptions = (): void => {
    const wasPreviewing = previewing;
    previewGeneration += 1;
    previewing = false;
    if (prepared === null && !wasPreviewing) return;
    prepared = null;
    previewContainer.innerHTML = "";
    status.textContent = "Import options changed. Preview the CSV again before committing.";
  };
  for (const id of ["#import-account", "#import-time-zone", "#import-currency"]) {
    root.querySelector<HTMLInputElement>(id)?.addEventListener("input", invalidateOptions);
  }

  fileInput.addEventListener("change", () => {
    previewGeneration += 1;
    previewing = false;
    clearPreparedFile();
    const file = fileInput.files?.[0];
    if (file !== undefined) beginCapture();
    status.textContent = file === undefined ? "Choose a CSV file." : `${file.name} selected. Preview it before import.`;
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const previewAttempt = ++previewGeneration;
    previewing = false;
    const file = fileInput.files?.[0];
    if (file === undefined) {
      clearPreparedFile();
      status.textContent = "Choose a CSV file first.";
      focusFeedback(status);
      return;
    }
    if (file.size > DEFAULT_CSV_LIMITS.maxBytes) {
      clearPreparedFile();
      status.textContent = `CSV is ${file.size} bytes; the limit is ${DEFAULT_CSV_LIMITS.maxBytes} bytes.`;
      focusFeedback(status);
      return;
    }
    status.textContent = "Reading and validating locally…";
    previewing = true;
    try {
      const nextRawInput = await file.text();
      if (previewAttempt !== previewGeneration || fileInput.files?.[0] !== file) return;
      previewing = false;
      rawInput = nextRawInput;
      sourceName = file.name.trim() || "broker.csv";
      renderPrepared(application.prepareCsv(selection()));
      status.textContent = prepared?.preview.status === "ready"
        ? "Preview is ready. Confirm the mapping and execution count."
        : "Resolve the preview errors before import.";
      const previewTitle = previewContainer.querySelector<HTMLElement>("#preview-title");
      if (previewTitle !== null) focusFeedback(previewTitle);
    } catch (error) {
      if (previewAttempt !== previewGeneration || fileInput.files?.[0] !== file) return;
      previewing = false;
      clearPreparedFile();
      status.textContent = error instanceof Error ? error.message : "Could not preview this CSV.";
      focusFeedback(status);
    }
  });
}
