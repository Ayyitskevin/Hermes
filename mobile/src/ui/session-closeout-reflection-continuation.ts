import {
  buildSessionCloseoutContinuation,
  type SessionCloseoutContinuation,
} from "../application/session-closeout-continuation";
import {
  type DailyReflectionRhythmContinuation,
} from "../application/daily-reflection-rhythm-continuation";
import {
  validateDailyJournalIdentifier,
  validateDailyJournalIsoDate,
} from "../application/prepare-daily-journal";
import type { JournalWorkspaceSnapshot } from "../core/types";
import { escapeHtml } from "../core/html";
import { dailyReflectionRhythmAction } from "./daily-journal-sheet";
import { focusChromeSafeElement } from "./focus-chrome-safe";

type ReflectionCloseoutContinuation = Extract<
  SessionCloseoutContinuation,
  { readonly kind: "reflection" }
>;

export interface SessionCloseoutReflectionContinuationActions {
  readonly open: (continuation: SessionCloseoutContinuation) => void;
  readonly fail: (continuation: SessionCloseoutContinuation) => void;
}

interface BoundOriginStructure {
  readonly screen: HTMLElement;
  readonly layers: readonly Readonly<{
    readonly parent: HTMLElement;
    readonly child: Element;
    readonly index: number;
    readonly previous: Element | null;
    readonly next: Element | null;
  }>[];
}

const reflectionCloseoutBindings = new WeakMap<HTMLElement, AbortController>();

const FULL_DATE = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "long",
  day: "numeric",
  timeZone: "UTC",
});

const DISPLACED_REFLECTION_CLOSEOUT_SELECTOR = [
  "[data-dashboard-review-progress]",
  "[data-review-queue]",
  "[data-session-closeout-reflection-origin]",
  "[data-session-closeout-reflection]",
  "[data-session-closeout-reflection-error]",
].join(", ");

function validateEntryIdentity(
  target: Readonly<DailyReflectionRhythmContinuation>,
): void {
  if (target.status === "missing") {
    if (target.entry !== null) {
      throw new Error(
        "A missing session-closeout reflection cannot carry a saved head identity.",
      );
    }
    return;
  }
  if (
    target.status !== "draft"
    || target.entry === null
    || target.entry.state !== "draft"
  ) {
    throw new Error(
      "A session-closeout reflection must target one missing or draft daily reflection.",
    );
  }
  validateDailyJournalIdentifier(
    target.entry.entryVersionId,
    "Session-closeout daily reflection entry version ID",
  );
  if (!Number.isSafeInteger(target.entry.version) || target.entry.version < 1) {
    throw new Error(
      "Session-closeout daily reflection version must be a positive safe integer.",
    );
  }
  if (!/^[a-f0-9]{64}$/.test(target.entry.revision)) {
    throw new Error(
      "Session-closeout daily reflection revision must be a 256-bit lowercase hexadecimal value.",
    );
  }
}

function validateContinuation(
  continuation: SessionCloseoutContinuation,
): asserts continuation is ReflectionCloseoutContinuation {
  if (
    continuation.kind !== "reflection"
    || (continuation.origin !== "dashboard" && continuation.origin !== "journal")
    || !Number.isSafeInteger(continuation.completedTradeCount)
    || continuation.completedTradeCount < 1
  ) {
    throw new Error("The session-closeout reflection continuation is invalid.");
  }
  validateDailyJournalIsoDate(continuation.reflection.isoDate);
  validateEntryIdentity(continuation.reflection);
}

function reflectionMatches(
  left: Readonly<DailyReflectionRhythmContinuation>,
  right: Readonly<DailyReflectionRhythmContinuation>,
): boolean {
  if (
    left.isoDate !== right.isoDate
    || left.status !== right.status
    || (left.entry === null) !== (right.entry === null)
  ) return false;
  if (left.entry === null || right.entry === null) return true;
  return left.entry.entryVersionId === right.entry.entryVersionId
    && left.entry.version === right.entry.version
    && left.entry.revision === right.entry.revision
    && left.entry.state === right.entry.state;
}

function continuationMatches(
  snapshot: JournalWorkspaceSnapshot,
  maximumIsoDate: string,
  continuation: ReflectionCloseoutContinuation,
): boolean {
  try {
    const current = buildSessionCloseoutContinuation(
      snapshot,
      continuation.origin,
      validateDailyJournalIsoDate(maximumIsoDate),
    );
    return current !== null
      && current.kind === "reflection"
      && current.origin === continuation.origin
      && current.completedTradeCount === continuation.completedTradeCount
      && reflectionMatches(current.reflection, continuation.reflection);
  } catch {
    return false;
  }
}

function actionLabel(continuation: ReflectionCloseoutContinuation): Readonly<{
  accessible: string;
  visible: string;
}> {
  const isoDate = validateDailyJournalIsoDate(continuation.reflection.isoDate);
  const date = new Date(`${isoDate}T12:00:00.000Z`);
  const dateLabel = FULL_DATE.format(date);
  return continuation.reflection.status === "missing"
    ? Object.freeze({
        accessible: `Write latest session reflection for ${dateLabel} before Plan Check`,
        visible: "Write latest reflection",
      })
    : Object.freeze({
        accessible: `Continue latest session reflection draft for ${dateLabel} before Plan Check`,
        visible: "Continue latest reflection",
      });
}

export function sessionCloseoutReflectionAction(
  continuation: SessionCloseoutContinuation,
): string {
  validateContinuation(continuation);
  const target = continuation.reflection;
  const label = actionLabel(continuation);
  const entryAttributes = target.entry === null
    ? ""
    : ` data-session-closeout-entry-id="${escapeHtml(target.entry.entryVersionId)}" data-session-closeout-version="${target.entry.version}" data-session-closeout-revision="${target.entry.revision}"`;
  return `<button class="secondary-button" type="button" data-session-closeout-reflection="${continuation.origin}" data-session-closeout-completed="${continuation.completedTradeCount}" data-session-closeout-date="${target.isoDate}" data-session-closeout-status="${target.status}"${entryAttributes} aria-haspopup="dialog" aria-label="${label.accessible}">${label.visible}</button>`;
}

export function sessionCloseoutReflectionFailure(
  continuation: SessionCloseoutContinuation,
): string {
  validateContinuation(continuation);
  return `<p class="form-error session-closeout-reflection-error" data-session-closeout-reflection-error="${continuation.origin}" role="alert" tabindex="-1" hidden></p>`;
}

export function clearSessionCloseoutReflectionContinuationBinding(
  root: HTMLElement,
): void {
  reflectionCloseoutBindings.get(root)?.abort();
  reflectionCloseoutBindings.delete(root);
}

export function removeDisplacedSessionCloseoutReflectionArtifacts(
  root: HTMLElement,
): void {
  const screen = root.querySelector<HTMLElement>("#screen");
  root.querySelectorAll<HTMLElement>(DISPLACED_REFLECTION_CLOSEOUT_SELECTOR)
    .forEach((artifact) => {
      if (screen === null || !screen.contains(artifact)) artifact.remove();
    });
}

function isRenderedElement(element: HTMLElement, checkOpacity = true): boolean {
  if (
    !element.isConnected
    || element.closest('[hidden], [inert], [aria-hidden="true"]') !== null
  ) return false;
  let current: HTMLElement | null = element;
  while (current !== null) {
    const style = window.getComputedStyle(current);
    if (
      style.display === "none"
      || style.visibility === "hidden"
      || style.visibility === "collapse"
      || (checkOpacity && Number.parseFloat(style.opacity) === 0)
      || style.contentVisibility === "hidden"
    ) return false;
    current = current.parentElement;
  }
  return element.getClientRects().length > 0;
}

function isVisibleWithinChrome(root: HTMLElement, element: HTMLElement): boolean {
  if (!isRenderedElement(element)) return false;
  const bounds = element.getBoundingClientRect();
  const topbar = root.querySelector<HTMLElement>(".topbar");
  const tabbar = root.querySelector<HTMLElement>(".tabbar");
  const topbarBounds = topbar?.getBoundingClientRect();
  const tabbarBounds = tabbar?.getBoundingClientRect();
  const topbarPosition = topbar === null
    ? "static"
    : window.getComputedStyle(topbar).position;
  const tabbarPosition = tabbar === null
    ? "static"
    : window.getComputedStyle(tabbar).position;
  const topBoundary = (
    (topbarPosition === "fixed" || topbarPosition === "sticky")
    && topbarBounds !== undefined
    && topbarBounds.bottom > 0
  ) ? topbarBounds.bottom : 0;
  const bottomBoundary = (
    (tabbarPosition === "fixed" || tabbarPosition === "sticky")
    && tabbarBounds !== undefined
    && tabbarBounds.top < window.innerHeight
  ) ? tabbarBounds.top : window.innerHeight;
  if (
    bounds.width <= 0
    || bounds.height <= 0
    || bounds.left < 0
    || bounds.right > window.innerWidth
    || bounds.top < topBoundary
    || bounds.bottom > bottomBoundary
  ) return false;
  const centerX = Math.min(
    window.innerWidth - 1,
    Math.max(0, bounds.left + bounds.width / 2),
  );
  const centerY = Math.min(
    window.innerHeight - 1,
    Math.max(0, bounds.top + bounds.height / 2),
  );
  return root.ownerDocument.elementsFromPoint(centerX, centerY)
    .some((candidate) => candidate === element || element.contains(candidate));
}

function captureBoundOriginStructure(
  root: HTMLElement,
  button: HTMLButtonElement,
): BoundOriginStructure | null {
  const screens = Array.from(root.querySelectorAll<HTMLElement>("#screen"));
  const screen = screens[0];
  if (
    screens.length !== 1
    || screen === undefined
    || !screen.contains(button)
  ) return null;
  const layers: Array<Readonly<{
    readonly parent: HTMLElement;
    readonly child: Element;
    readonly index: number;
    readonly previous: Element | null;
    readonly next: Element | null;
  }>> = [];
  let child: Element = button;
  while (child !== screen) {
    const parent = child.parentElement;
    if (parent === null) return null;
    layers.push(Object.freeze({
      parent,
      child,
      index: Array.from(parent.children).indexOf(child),
      previous: child.previousElementSibling,
      next: child.nextElementSibling,
    }));
    child = parent;
  }
  return Object.freeze({ screen, layers: Object.freeze(layers) });
}

function boundOriginStructureMatches(
  root: HTMLElement,
  structure: BoundOriginStructure,
): boolean {
  const screens = Array.from(root.querySelectorAll<HTMLElement>("#screen"));
  if (screens.length !== 1 || screens[0] !== structure.screen) return false;
  return structure.layers.every((layer) => {
    if (
      !layer.parent.isConnected
      || layer.child.parentElement !== layer.parent
    ) return false;
    const current = Array.from(layer.parent.children);
    return current.indexOf(layer.child) === layer.index
      && layer.child.previousElementSibling === layer.previous
      && layer.child.nextElementSibling === layer.next;
  });
}

function expectedElementHtml(
  root: HTMLElement,
  html: string,
  selector: string,
): string | null {
  const template = root.ownerDocument.createElement("template");
  template.innerHTML = html;
  const elements = template.content.querySelectorAll<HTMLElement>(selector);
  return elements.length === 1 && elements[0] !== undefined
    ? elements[0].outerHTML
    : null;
}

function dashboardStructureMatches(
  root: HTMLElement,
  source: HTMLElement,
  button: HTMLButtonElement,
  error: HTMLElement,
): boolean {
  const cards = Array.from(root.querySelectorAll<HTMLElement>(
    "[data-dashboard-review-progress]",
  ));
  const headings = Array.from(root.querySelectorAll<HTMLElement>(
    "[data-dashboard-review-progress-title]",
  ));
  const reviewActions = Array.from(root.querySelectorAll<HTMLButtonElement>(
    'button[data-trade-review-origin="dashboard-review-progress"]',
  ));
  const card = cards[0];
  const heading = headings[0];
  const screen = root.querySelector<HTMLElement>("#screen");
  const stack = screen?.firstElementChild;
  const actions = card?.querySelector<HTMLElement>(".review-progress-actions") ?? null;
  const sessionEvidence = actions?.querySelector<HTMLButtonElement>(
    'button[data-route="reports"][data-report-target="review-session-coverage-title"]',
  ) ?? null;
  return cards.length === 1
    && headings.length === 1
    && reviewActions.length === 0
    && card !== undefined
    && heading !== undefined
    && source === card
    && stack instanceof HTMLElement
    && stack.classList.contains("screen-stack")
    && stack.getAttribute("aria-labelledby") === "dashboard-title"
    && card.parentElement === stack
    && card.previousElementSibling?.matches("[data-dashboard-net-result]") === true
    && card.nextElementSibling?.matches("[data-dashboard-import-continuation]") === true
    && card.dataset.dashboardReviewProgress === "clear"
    && card.dataset.dashboardReviewSubject === undefined
    && heading.id === "dashboard-review-progress-title"
    && heading.dataset.dashboardReviewProgressTitle === "clear"
    && heading.dataset.dashboardReviewSubject === undefined
    && card.contains(heading)
    && actions !== null
    && actions.children.length === 2
    && actions.children[0] === button
    && actions.children[1] === sessionEvidence
    && sessionEvidence !== null
    && !sessionEvidence.disabled
    && error.parentElement === card
    && error.previousElementSibling === actions;
}

function journalStructureMatches(
  root: HTMLElement,
  source: HTMLElement,
  button: HTMLButtonElement,
  error: HTMLElement,
): boolean {
  const queues = Array.from(root.querySelectorAll<HTMLElement>("[data-review-queue]"));
  const queueTitles = Array.from(root.querySelectorAll<HTMLElement>("#review-queue-title"));
  const clearTitles = Array.from(root.querySelectorAll<HTMLElement>(
    "[data-review-queue-clear-title]",
  ));
  const groups = Array.from(root.querySelectorAll<HTMLElement>("[data-review-queue-group]"));
  const quickReviews = Array.from(root.querySelectorAll<HTMLElement>("[data-quick-review]"));
  const batchForms = Array.from(root.querySelectorAll<HTMLElement>("#batch-review-form"));
  const queue = queues[0];
  const queueTitle = queueTitles[0];
  const clearTitle = clearTitles[0];
  const screen = root.querySelector<HTMLElement>("#screen");
  const stack = screen?.firstElementChild;
  const actions = source.querySelector<HTMLElement>(".quick-actions");
  return queues.length === 1
    && queueTitles.length === 1
    && clearTitles.length === 1
    && groups.length === 0
    && quickReviews.length === 0
    && batchForms.length === 0
    && queue !== undefined
    && queueTitle !== undefined
    && clearTitle !== undefined
    && stack instanceof HTMLElement
    && stack.classList.contains("screen-stack")
    && stack.getAttribute("aria-labelledby") === "journal-title"
    && queue.parentElement === stack
    && queue.previousElementSibling?.matches(".review-queue-summary") === true
    && queue.nextElementSibling?.matches("[data-daily-reflection-rhythm]") === true
    && queue.dataset.reviewQueueWaiting === "0"
    && queue.contains(queueTitle)
    && source.parentElement === queue
    && clearTitle.id === "review-queue-clear-title"
    && clearTitle.parentElement === source
    && actions !== null
    && actions.children.length === 1
    && actions.firstElementChild === button
    && error.parentElement === source
    && error.previousElementSibling === actions;
}

function triggerMatches(
  root: HTMLElement,
  snapshot: JournalWorkspaceSnapshot,
  maximumIsoDate: string,
  continuation: ReflectionCloseoutContinuation,
  button: HTMLButtonElement,
  requireVisible = true,
): boolean {
  const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>(
    "button[data-session-closeout-reflection]",
  ));
  const errors = Array.from(root.querySelectorAll<HTMLElement>(
    "[data-session-closeout-reflection-error]",
  ));
  const sources = Array.from(root.querySelectorAll<HTMLElement>(
    "[data-session-closeout-reflection-origin]",
  ));
  const error = errors[0];
  const source = sources[0];
  const expectedAction = expectedElementHtml(
    root,
    sessionCloseoutReflectionAction(continuation),
    "button[data-session-closeout-reflection]",
  );
  const expectedError = expectedElementHtml(
    root,
    sessionCloseoutReflectionFailure(continuation),
    "[data-session-closeout-reflection-error]",
  );
  if (
    buttons.length !== 1
    || buttons[0] !== button
    || errors.length !== 1
    || error === undefined
    || sources.length !== 1
    || source === undefined
    || source.dataset.sessionCloseoutReflectionOrigin !== continuation.origin
    || !source.contains(button)
    || !source.contains(error)
    || button.disabled
    || button.outerHTML !== expectedAction
    || error.outerHTML !== expectedError
    || !continuationMatches(snapshot, maximumIsoDate, continuation)
    || (requireVisible && !isVisibleWithinChrome(root, button))
  ) return false;
  return continuation.origin === "dashboard"
    ? dashboardStructureMatches(root, source, button, error)
    : journalStructureMatches(root, source, button, error);
}

export function bindSessionCloseoutReflectionContinuation(
  root: HTMLElement,
  snapshot: JournalWorkspaceSnapshot,
  maximumIsoDate: string,
  continuation: SessionCloseoutContinuation,
  actions: SessionCloseoutReflectionContinuationActions,
): void {
  validateContinuation(continuation);
  validateDailyJournalIsoDate(maximumIsoDate);
  clearSessionCloseoutReflectionContinuationBinding(root);
  const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>(
    "button[data-session-closeout-reflection]",
  ));
  const button = buttons[0];
  if (
    buttons.length !== 1
    || button === undefined
    || !triggerMatches(
      root,
      snapshot,
      maximumIsoDate,
      continuation,
      button,
      false,
    )
  ) {
    throw new Error(
      "The session-closeout reflection continuation structure is inconsistent.",
    );
  }
  const binding = new AbortController();
  reflectionCloseoutBindings.set(root, binding);
  let boundStructure: BoundOriginStructure | null = null;
  queueMicrotask(() => {
    if (
      binding.signal.aborted
      || !triggerMatches(
        root,
        snapshot,
        maximumIsoDate,
        continuation,
        button,
        false,
      )
    ) return;
    boundStructure = captureBoundOriginStructure(root, button);
  });
  let activating = false;
  root.addEventListener("click", (event) => {
    const eventTarget = event.target;
    const trigger = eventTarget instanceof Element
      ? eventTarget.closest<HTMLButtonElement>("button")
      : null;
    if (
      trigger === null
      || (
        trigger !== button
        && !trigger.hasAttribute("data-session-closeout-reflection")
      )
    ) return;
    if (activating) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    activating = true;
    button.closest<HTMLElement>(".screen-stack")
      ?.style.setProperty("animation", "none");
    if (
      trigger !== button
      || boundStructure === null
      || !boundOriginStructureMatches(root, boundStructure)
      || !triggerMatches(
        root,
        snapshot,
        maximumIsoDate,
        continuation,
        button,
      )
    ) {
      actions.fail(continuation);
      return;
    }
    try {
      actions.open(continuation);
    } catch {
      actions.fail(continuation);
    }
  }, { capture: true, signal: binding.signal });
}

function exactRhythmDestination(
  root: HTMLElement,
  continuation: ReflectionCloseoutContinuation,
): Readonly<{
  action: HTMLButtonElement;
  row: HTMLElement;
}> | null {
  const screens = Array.from(root.querySelectorAll<HTMLElement>("#screen"));
  const journalTitles = Array.from(root.querySelectorAll<HTMLElement>("#journal-title"));
  const sections = Array.from(root.querySelectorAll<HTMLElement>(
    "[data-daily-reflection-rhythm]",
  ));
  const rhythmTitles = Array.from(root.querySelectorAll<HTMLElement>(
    "#daily-reflection-rhythm-title",
  ));
  const screen = screens[0];
  const stack = screen?.firstElementChild;
  const section = sections[0];
  const rhythmTitle = rhythmTitles[0];
  const rows = Array.from(root.querySelectorAll<HTMLElement>(
    "[data-reflection-session]",
  )).filter((candidate) => (
    candidate.dataset.reflectionSession === continuation.reflection.isoDate
  ));
  const row = rows[0];
  if (
    screens.length !== 1
    || journalTitles.length !== 1
    || sections.length !== 1
    || rhythmTitles.length !== 1
    || !(stack instanceof HTMLElement)
    || !stack.classList.contains("screen-stack")
    || stack.getAttribute("aria-labelledby") !== "journal-title"
    || section === undefined
    || rhythmTitle === undefined
    || section.parentElement !== stack
    || section.previousElementSibling?.matches("[data-review-queue]") !== true
    || section.nextElementSibling?.getAttribute("aria-labelledby") !== "daily-notes-title"
    || section.getAttribute("aria-labelledby") !== "daily-reflection-rhythm-title"
    || rhythmTitle.parentElement?.parentElement !== section
    || rows.length !== 1
    || row === undefined
    || row.closest("[data-daily-reflection-rhythm]") !== section
    || row.parentElement?.matches(".reflection-rhythm-strip") !== true
    || row.dataset.reflectionSessionStatus !== continuation.reflection.status
  ) return null;

  const actions = Array.from(root.querySelectorAll<HTMLButtonElement>(
    "button[data-daily-entry-rhythm-date]",
  )).filter((candidate) => (
    candidate.dataset.dailyEntryRhythmDate === continuation.reflection.isoDate
  ));
  const action = actions[0];
  const expectedAction = expectedElementHtml(
    root,
    dailyReflectionRhythmAction(continuation.reflection),
    "button[data-daily-entry-rhythm-date]",
  );
  if (
    actions.length !== 1
    || action === undefined
    || action.parentElement !== row
    || row.lastElementChild !== action
    || row.querySelectorAll("button").length !== 1
    || action.disabled
    || action.outerHTML !== expectedAction
  ) return null;
  return Object.freeze({ action, row });
}

export function openSessionCloseoutReflectionDestination(
  root: HTMLElement,
  snapshot: JournalWorkspaceSnapshot,
  maximumIsoDate: string,
  continuation: SessionCloseoutContinuation,
): void {
  validateContinuation(continuation);
  const maximumDate = validateDailyJournalIsoDate(maximumIsoDate);
  if (!continuationMatches(snapshot, maximumDate, continuation)) {
    throw new Error(
      "The session-closeout reflection destination no longer matches the journal.",
    );
  }
  const destination = exactRhythmDestination(root, continuation);
  if (destination === null) {
    throw new Error(
      "The exact session-closeout daily reflection destination is unavailable.",
    );
  }
  if (
    root.querySelectorAll("[data-daily-entry-backdrop]").length !== 0
    || root.querySelectorAll("[data-daily-entry-open-error]").length !== 0
  ) {
    throw new Error(
      "The session-closeout reflection destination is not in a clean open state.",
    );
  }
  focusChromeSafeElement(root, destination.action, "nearest");
  if (root.ownerDocument.activeElement !== destination.action) {
    throw new Error(
      "The exact session-closeout reflection action could not receive focus.",
    );
  }
  destination.action.click();

  const backdrops = Array.from(root.querySelectorAll<HTMLElement>(
    "[data-daily-entry-backdrop]",
  ));
  const sheets = Array.from(root.querySelectorAll<HTMLElement>(
    ".daily-journal-sheet",
  ));
  const forms = Array.from(root.querySelectorAll<HTMLFormElement>(
    "#daily-entry-form",
  ));
  const dates = Array.from(root.querySelectorAll<HTMLInputElement>(
    "#daily-entry-date",
  ));
  const titles = Array.from(root.querySelectorAll<HTMLElement>("#daily-entry-title"));
  const openErrors = Array.from(root.querySelectorAll<HTMLElement>(
    "[data-daily-entry-open-error]",
  ));
  const backdrop = backdrops[0];
  const sheet = sheets[0];
  const form = forms[0];
  const date = dates[0];
  const title = titles[0];
  if (
    backdrops.length !== 1
    || sheets.length !== 1
    || forms.length !== 1
    || dates.length !== 1
    || titles.length !== 1
    || openErrors.length !== 0
    || backdrop === undefined
    || sheet === undefined
    || form === undefined
    || date === undefined
    || title === undefined
    || backdrop.parentElement !== root
    || sheet.parentElement !== backdrop
    || form.closest("[data-daily-entry-backdrop]") !== backdrop
    || sheet.getAttribute("role") !== "dialog"
    || sheet.getAttribute("aria-modal") !== "true"
    || date.value !== continuation.reflection.isoDate
    || date.max !== maximumDate
    || !date.readOnly
    || root.ownerDocument.activeElement !== title
  ) {
    throw new Error(
      "The exact session-closeout daily reflection sheet did not open safely.",
    );
  }
}

export function showSessionCloseoutReflectionFailure(
  root: HTMLElement,
  continuation: SessionCloseoutContinuation,
): void {
  validateContinuation(continuation);
  const sources = Array.from(root.querySelectorAll<HTMLElement>(
    `[data-session-closeout-reflection-origin="${continuation.origin}"]`,
  ));
  const errors = Array.from(root.querySelectorAll<HTMLElement>(
    `[data-session-closeout-reflection-error="${continuation.origin}"]`,
  ));
  const source = sources[0];
  const error = errors[0];
  const expectedError = expectedElementHtml(
    root,
    sessionCloseoutReflectionFailure(continuation),
    "[data-session-closeout-reflection-error]",
  );
  if (
    sources.length !== 1
    || errors.length !== 1
    || source === undefined
    || error === undefined
    || !source.contains(error)
    || error.outerHTML !== expectedError
  ) {
    throw new Error(
      "The session-closeout reflection failure target is unavailable.",
    );
  }
  error.hidden = false;
  error.textContent = "Hermes could not open the exact latest-session reflection continuation. Your journal did not change.";
  focusChromeSafeElement(root, error);
}
