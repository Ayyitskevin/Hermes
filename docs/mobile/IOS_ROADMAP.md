# Hermes Journal iOS product roadmap

Status: active delivery roadmap · M0 beta scope frozen 2026-07-30

The authoritative product, audience, stack, pricing, and validation decisions
live in [the product blueprint](PRODUCT_BLUEPRINT.md). This document tracks the
delivery sequence for that contract.

## Product decision

Hermes Journal is an original, mobile-first trading journal whose launch cohort
is adult, phone-first stock and ETF traders. Options, futures, crypto, forex,
and prop workflows remain discovery segments until their data contracts exist.
It replaces the earlier single-trader cockpit direction. TradeZella is
used only to benchmark useful capabilities; Hermes must not copy its protected
name, copy, graphics, assets, or interface. Hermes is not affiliated with,
endorsed by, or sponsored by TradeZella.

Working product promise:

> A private trade journal that shows what is working—without a required
> subscription.

Commercial research record (requires explicit owner approval before use):

- iPhone first, Android after iOS behavior and data contracts stabilize.
- Research $19.99, $29.99, and $39.99 upfront price cells, with $29.99 as the
  primary hypothesis. Do not configure or promise any price yet.
- No Core subscription and no second lifetime-unlock purchase.
- Core journal records and reports work without an account or network service.
- The app never places or modifies a brokerage order.
- A future hosted Connect service requires the blueprint's retention,
  willingness-to-pay, rights, privacy, security, and unit-economics gates; it
  can never be required for local Core features.

“Hermes Journal” is a working name. `app.hermesjournal.mobile` is a provisional,
neutral bundle identifier. Name, trademark, domain, and App Store availability
must be cleared before the App Store record is created. Apple does not allow the
bundle ID to change after a build has been uploaded, so no build may be uploaded
under the provisional identifier until that gate is cleared.

## M0 gate record

M0 freezes a Linux/production-Chromium candidate with manual stock/ETF fills,
generic stock-only CSV, exact import and rollback reconciliation, trade/day
reviews, versioned playbooks, deterministic reports, unencrypted JSON export,
and matching-runtime empty-journal restore. It is not a native, TestFlight, App
Store, or production-readiness claim.

Recorded owner decisions:

- D1: preserve public MIT distribution through beta.
- D2: research $19.99/$29.99/$39.99 one-time Core cells with $29.99 primary;
  configure no commerce.
- D3: target 25 prospects and 20 activated phone-first stock/ETF traders;
  recruiting channels and actual rights-cleared broker exports remain open.
- D4: hold native, account, device, identity, support, privacy, signing, and
  release prerequisites before M1.
- D5: retain the OpenCode workflow byte-for-byte for a separate approved
  security design, skip C3, and claim no full supply-chain closure.

### M0 issue-ready backlog

These are local drafts only. Creating milestones or issues is an external write
that still requires owner approval.

| ID | Milestone | Title | Depends on | Required evidence |
|---|---|---|---|---|
| H-101 | M1 | Prove CocoaPods/Xcode candidate at exact SHA | D4 and M0 | Lock/workspace plus Xcode 26+ build/test |
| H-102 | M1 | Prove SQLCipher, Keychain, migration, and lifecycle | H-101 | Simulator and physical-device matrix |
| H-103 | M1 | Prove native Files export/restore and network surface | H-101 | Archive digest equality plus network/console inspection |
| H-201 | M2 | Design and implement verified Delete All Data | Human destructive-design approval | Database/Keychain/file cleanup receipt and interruption tests |
| H-202 | M2 | Complete backup/restore/continued-write ownership | H-102 and H-103 | Full archive parity and post-restore write |
| H-203 | M2 | Bound screenshot attachment lifecycle | H-202 | Quota/type/orphan/export/restore/delete evidence |
| H-301 | M3 | Recruit target cohort and select broker fixtures | D3 | Rights-cleared fixtures and named testers |
| H-302 | M3 | Ship Files/Share activation and first review | H-301 | 4/5 task success and timing gates |
| H-401 | M4 | Add Weekly Review readiness and local beta receipt | M3 cohort | Privacy-negative tests and reproducible denominators |
| H-501 | M5 | Build privacy/legal/support/TestFlight package | D1, D2, D4, and M1-M4 | Privacy report, archive, metadata, and runbook |
| H-601 | M6 | Decide paid release | All prior gates | Retention, demand, integrity, economics, and human approval |

## Opportunity and honest rating

- **7/10** micro-product potential as a polished, privacy-oriented alternative
  to the core import → journal → review workflow.
- **4/10** if marketed as literal parity with every hosted TradeZella service
  at any one-time research price; real-time integrations, licensed data, hosted
  sync, and recurring AI
  have continuing costs.
- **5/10 current readiness**: the execution ledger, generic CSV loop, manual
  capture, versioned trade review, Durable Daily Journal v1, Trade Browser
  Scope v1, Structured Trades Facets v1, Dynamic Review Facets v1, Reports
  Navigator v1, Report Trade Continuation v1, Mistake Patterns v1, Emotion
  Patterns v1, Tag Patterns v1, Direction Mix v1, Symbol Breakdown v1,
  Opening Weekday Mix v1,
  Review Session Coverage v1, Evidence-Linked Weekly Review v1, Account Review
  Coverage v1, Dashboard Recent
  Trade Continuation v1, Exact
  Setup Facet v1, Review Queue Focus v1, Calendar-Day Reflection Continuation
  v1, Daily Reflection Return Focus v1, Exact Scoped Activity-Day Stepper v1,
  Dashboard Review Return Focus v1, Manual Entry Validation Focus v1, CSV
  Preview Feedback Focus v1, Import Receipt Reconciliation v1, Daily Reflection
  Rhythm v1, Guided Account Overview v1, Manual Capture Review Continuation v1,
  Generic CSV Receipt Review Continuation v1, Compact Trades Filters v1,
  Quick Review Continuation v1, Dashboard Import Continuation v1, Local
  Playbook Library V1, export, and matching-runtime local restore are
  implemented. Browser Recovery Continuity proves a restored daily draft can
  append and survive a second restore; Exact-Command Recovery proves an
  ambiguous daily save retains and replays only its original command. However,
  native schema-v5/playbook persistence and restore acceptance, verified
  deletion, deeper reports, attachments, and Mac/device evidence remain
  incomplete.

TradeZella's current help-center pricing, reverified 2026-07-17, lists Essential
at $35 monthly/$315 annually, Pro at $59/$531, and Ultra at $99/$891. That gives
Hermes a large proposed price wedge, but price alone is not the product: fast
mobile review, user-owned data, reliable import, and trustworthy analytics must
carry the value. Public TradeZella pricing surfaces have conflicted; reverify
before external comparative positioning.

The $19.99/$29.99/$39.99 cells must be modeled at both Apple's standard and
eligible reduced commission before taxes, refunds, support, and operating
costs. No cell is configured or approved. The
[Apple Developer Program](https://developer.apple.com/programs/whats-included/)
also has an annual membership cost. Recheck commission eligibility and
[App Store pricing](https://developer.apple.com/help/app-store-connect/manage-app-pricing/set-a-price)
before launch; maintenance and support still need a unit-economics gate.

## Capability boundary

| Layer | Hermes Journal commitment |
|---|---|
| Proposed one-time paid Core | Stock/ETF execution journal; manual entry; generic stock CSV preview/deduplication/rollback; trades/calendar; daily/trade reviews; tags/playbooks; deterministic reports; unencrypted JSON export; empty-journal matching-runtime restore; position sizing. Attachments, arbitrary restore, and verified deletion are held. |
| Local post-launch depth | Prioritized broker CSV parser packs; options/futures contracts; MAE/MFE and exit efficiency when data supports them; journal templates; richer comparison reports; PDF/share summaries; user-supplied price-file analysis; optional local or bring-your-own-key assistance |
| Not included without a new approved model | Developer-funded real-time sync across hundreds of brokers; hosted multi-device storage; licensed tick/Level II history; turnkey cloud replay/backtesting; recurring AI credits; mentor communities; prop-firm monitoring; high-touch managed support |

The flat price must never depend on an unpriced recurring service. Features with
ongoing costs need user-supplied infrastructure or a separately approved product
decision.

## Information architecture

Five destinations:

1. **Dashboard** — net P&L, versioned-risk-backed R, core metrics, curve,
   calendar, process review, actionable recent trades.
2. **Trades** — search, filters, list/calendar views, trade detail, executions, notes, tags, screenshots.
3. **Journal** — daily notes, trade reviews, templates, emotions/mistakes, playbooks, rules.
4. **Reports** — currency expectancy, profit factor, drawdown, streaks, and
   breakdowns by setup, tag, symbol, direction, day, and time; R expectancy
   requires compatible stored risk bases.
5. **More** — imports, accounts, tags/playbooks, planning tools, export/restore, settings, privacy, help, and legal.

Add/manual-import actions are task controls, not navigation tabs. They appear
only when their durable workflow exists; the foundation must not ship dead
buttons that imply records can be saved.

## Runtime architecture

```text
Capacitor iOS shell
  mobile task-oriented UI
    typed application services
      pure TypeScript journal and analytics core
        native repository configured to require SQLCipher
        file import/export adapters
        plugin secret API with configured iOS Keychain prefix
        Keychain adapter for future user-owned credentials
        best-effort platform lifecycle adapters
```

Python, FastAPI, APScheduler, systemd, and the legacy cockpit are not embedded in
the phone. A deterministic legacy calculation is reused only after it is
extracted behind a neutral contract and shared golden fixture.

## Execution-first data model

The mobile schema is new; it does not evolve the legacy percent-only journal row.
Numbered migrations will cover:

- workspaces, accounts, brokers, and base currencies;
- import batches, source rows, mappings, validation results, and rollback state;
- instruments and contracts;
- executions/fills with side, quantity, price, fee, commission, currency, and time;
- normalized trades that group partial entries/exits without discarding source evidence;
- notes, attachments, tags and tag categories;
- playbooks, rules, and per-trade rule reviews;
- daily journal entries and report snapshots;
- export schema version and migration history.

Imports must be idempotent. Source rows remain explainable, duplicate files do
not duplicate performance, and a failed batch cannot leave a partial journal.

## Delivery phases

### Phase 0 — neutral paid-app foundation (delivered in the current draft)

Delivered:

- Vite/TypeScript/Capacitor 8 workspace and CocoaPods iPhone target.
- Original Hermes Journal identity, with personal photography naming removed.
- Dashboard, Trades, Journal, Reports, and More navigation.
- Three-step journal onboarding with the empty private journal as the primary
  choice and persistent, explicit fictional-demo provenance.
- A semantic opening surface plus fail-closed Startup Recovery v1. A failed
  initial open never falls back to demo/browser storage; factory cleanup is
  confirmed or a constructed application is closed before one guarded
  full-document retry is offered, and an unconfirmed teardown requires a full
  app close/reopen.
- Eight coherent fictional trades with P&L/R/win-rate/profit-factor/expectancy
  derived from the same records.
- Working trade search and position-size planning tool.
- Safe areas, 44-point controls, focus containment/return, route announcements,
  reduced motion, and 200% short-landscape browser coverage.
- Production WebView CSP with `connect-src 'none'` and bundled subresources
  restricted to local `self`/`data` sources, with no network requests in Hermes
  app code. The pinned SQLite plugin's unused native HTTP-download bridge
  remains a dependency audit/removal gate.
- Linux CI for locked install, TypeScript, unit tests, browser flows, bundle
  build, byte-identical Capacitor public-copy verification, selected generated-
  config contract validation, explicit tracked native/lockfile drift, and the
  legacy Python safety suite. Its job summary reports CocoaPods, Xcode,
  Simulator, iPhone, SQLCipher/Keychain lifecycle, VoiceOver, and Dynamic Type
  as NOT RUN.

Not delivered in Phase 0: durable financial records, manual entry, CSV file
selection, native device/Xcode evidence, final branding, or App Store metadata.

### Phase 1 — durable import → journal → report slice

Delivered in the current vertical slice. Here, "delivered" means checked-in
source/configuration plus Linux SQL.js, mock, and Chromium evidence; it is not
observed plugin/device behavior:

- Numbered SQLite v1 ledger and v2 durable-manual-submission migrations with
  STRICT tables, foreign keys, checksums,
  immutable import/execution facts, mutable heads, and generation-scoped derived
  projections.
- SQLCipher configuration through pinned `@capacitor-community/sqlite` 8.1.0,
  plus app code that generates a random secret and passes it to the plugin's
  secret API under the configured iOS Keychain prefix.
- Generic RFC 4180 CSV selection, mapping/remapping, exact raw-row provenance,
  explicit limits, IANA-zone parsing, DST gap/fold rejection, and exact decimal
  validation entirely on device.
- Stale-preview protection, single-workspace currency enforcement, idempotent
  active duplicate files, same-source changed-payload conflicts, per-account
  receipt attribution, immutable import-occurrence coverage, atomic commit, and
  dependency-aware rollback/restoration through void and non-void versions.
- Deterministic FIFO normalization for partial entries/exits, long/short
  reversals, proportional fees/rebates, contract multipliers, and
  currency-separated totals, with stable equal-timestamp ordering and
  opening-allocation trade identities.
- Replay-safe migration statements plus implemented native-adapter fail-closed
  checks for missing plugin secrets, configured encryption, SQLite/SQLCipher
  integrity, foreign keys, schema version, and migration receipts.
- Explicit empty, fictional-demo, and real-workspace UI states; imported
  execution projections drive the Dashboard, Trades, Reports, calendar, curve,
  import history, and rollback controls.
- Two-step manual execution capture with exact string decimals, stock/ETF and
  account identity, side/position effect, IANA time plus optional explicit UTC
  offset, tamper-evident review, replay-safe submission identity, immutable
  `manual` source facts, atomic projection rebuild, and an unacknowledged-command
  record intended to reside in encrypted native storage and reconcile a lost
  response on relaunch.
- Manual-only journals remain distinct from import receipts, while CSV receipt
  rollback cannot deactivate independently entered manual facts.
- SQLite v3 immutable review versions and optimistic heads attached to stable
  trade subjects, including reusable setup/mistake/emotion/tag vocabulary,
  playbooks, rule outcomes, user-confirmed risk, and optional planned stops.
- Single-Trade Review Exact-Command Recovery v1 retains the individual sheet's
  frozen prepared batch across unknown status and exposes exact replay only.
  Ordered member receipts recover historical committed versions; same-call
  domain errors after an earlier unknown remain ambiguous, fresh stale-head
  rejection preserves the form and blocks obsolete submits, and post-proof
  render failure offers refresh only. Production Chromium proves no form
  reread/new ID, privacy/focus, 320px/200% recovery layout, exact archive
  cardinality, and zero persistence during refresh.
- Individual Trade Review Stale-Head Recovery v1 now proves and displays the
  sole coherent newer review from one exact fresh local snapshot while
  retaining every raw form/rule value. Complete-form, non-merge consent rotates
  identity and requires a separate save; completed heads stay completed and a
  second race repeats the gate. Chromium proves the offline v1→v4 journey,
  failed evidence refresh, focus, 320px/200% reflow, one head, and four
  receipts. SQLite proves the four-link chain and unchanged state across both
  rejected stale commands. Native bridge/multi-scene/lifecycle, relaunch, and
  device accessibility remain open. Atomic batch ambiguous recovery is a
  separate human-gated HIGH because it requires a durable batch receipt and
  schema/migration/export/restore decisions.
- Batch Tag Known-Commit Refresh-Only Recovery v1 now makes the resolved-result
  UI one-way: its modal owns focus and background inertness before save, a
  direct committed result retains its atomic claim, a reconciled duplicate
  result explicitly withholds batch identity, and redraw retries perform zero
  persistence. Chromium proves pre-commit cleanup, repeated activation,
  privacy-safe copy, exact member heads/receipts, unchanged execution
  provenance, and 320px/200% layout. Unknown-result exact replay and native
  acceptance remain open.
- SQLite v4 immutable daily-reflection versions and one optimistic head per
  workspace-local date. Trading and no-trade days support explicit draft or
  completed saves, optional headline/note/emotion/tags/self-reported process
  score, idempotent lost-response reconciliation, and read-only demo examples.
  The date is durable identity; the process score is excluded from performance,
  Direction Mix, Opening Weekday Mix, Plan Check, Setup Breakdown, Mistake
  Patterns, Emotion Patterns, Tag Patterns, Symbol Breakdown, Review Session
  Coverage, and Account Review Coverage analytics.
- Daily Journal Stale-Head Recovery v1 preserves the raw form after a
  deterministic optimistic conflict, disables the obsolete submission, loads
  one fresh local snapshot, and displays its different newer head before the
  user may accept that head as the base. A fresh submission ID plus a second
  explicit save appends the successor; missing/unchanged/reload-failed evidence
  stays blocked. Chromium proves this state machine offline, including three
  immutable versions, one head, three receipts, focus, 320px/200% reflow, and
  long-token wrapping. Native multi-scene/lifecycle acceptance remains open.
- Daily Journal Exact-Command Recovery v1 retains the frozen prepared command
  across an unknown outcome and enables only exact replay. Receipt identity is
  checked before the current head, so a committed command still reconciles
  after a successor advances; identical text under another submission is not
  proof. Deterministic stale enters the preserve/review/consent flow, repeated
  ambiguity stays locked, and a proven commit with failed rendering offers
  refresh only. Chromium proves offline focus containment, generic copy,
  320px/200% reflow, no form reread/new ID, immutable history, and no external
  request. Native bridge/lifecycle acceptance remains open.
- Exact, versioned result-R and stock/ETF percent-return definitions with pinned
  rounding, inspectable numerator/denominator evidence, partial-exit labeling,
  incompatible-input null reasons, and fee/short/repeating-ratio fixtures.
- Trade-detail execution inspection, durable review edits, pending/draft/
  completed queues, atomic batch tagging, and session streaks that follow the
  blueprint's any-execution-date/at-least-one-saved-review definition.
- Local Playbook Library V1 provides stable definition IDs, immutable create/
  edit/archive/restore versions, exact ordered name/rule snapshots, and
  deterministic current heads. Applying a saved revision is explicit and binds
  that immutable identity to the review. Free-text stays ad hoc with a null
  link, and legacy review-derived names are never guessed or promoted. This is
  a separate Core increment outside the preserved 38 Slice D / 32 derived-only /
  six write-capable counters. User-authored reflection templates remain open.
- Slice C-B user-owned data v1 keeps the outer `hermes-journal-export` envelope
  at v1. Current native export is `sqlite-table-set` payload v2 for schema v5
  with 40 tables and 314 ordered columns; current browser development export is
  `browser-session-state` payload v5. Both include complete playbook definition/
  version/rule/head/submission/link history. Trial restore and commit recompute
  table, state, governed-report, summary, foreign-key, and `quick_check`
  evidence, reject different nonempty state, and reconcile an exact already-
  restored retry.
- Restore also accepts prior schema-v4 native payload v1 and browser payloads
  v2 through v4, but only after verifying their original state, report, and
  summary claims. Browser migrations add an empty explicit library, null
  review-definition links, and explicit null recovery bindings; they never
  promote legacy text or infer recovery proof. Current native v2/schema-v5 and
  browser-v5 round trips preserve full history, continued immutable writes, and
  exact re-export.
- Browser development remains non-native evidence. The local UI is absent in
  demo, blocks nonempty journals, requires verified preview and confirmation,
  rejects `File.size` above 64 MiB before reading, and enforces an independent
  67,108,864-byte UTF-8 parser limit.
- Recovery Continuity v1 still proves that a restored daily draft can append and
  survive a second restore, and superseded file reads cannot expose approval.
  Current playbook restore tests additionally prove exact history and links,
  continued writes, and deterministic re-export.
- The current archive remains incomplete as a native backup: attachment catalog
  v1 is empty, archives with attachments are rejected, and native Files,
  WKWebView/lifecycle, low-storage, near-limit-memory, SQLCipher/Keychain,
  VoiceOver, Dynamic Type, and physical-device behavior are NOT RUN. Delete All
  Data is unavailable. Browser v1 and pre-v4 native table sets are unsupported;
  on-device v4→v5 retained-data/interruption proof remains a Mac/iPhone gate.
- The first governed insight slice is local and derived-only: Plan Check uses
  current projections and current completed review heads to reconcile exact
  followed/broken cash cohorts, accepts only replay-matching `result-r-v1`
  evidence for R coverage, shows every contributing trade and saved rule,
  discloses account/currency/time zone/period and exclusions, renders evidence
  25 rows at a time, and withholds its observational cash comparison until each
  cohort has at least three trades. Definition
  `plan-adherence-report-v1` is pinned by SHA-256
  `0f092c3bdd6c5051e97f5be0f1c7758a01e3159875adf660b1b0ea00f970ae85`;
  restore recomputes it from existing archive inputs with no schema/archive
  shape change.
- Governed Setup Breakdown replaces the earlier lossy setup summary. Definition
  `setup-performance-report-v1` is pinned by SHA-256
  `5779276cbbc4278136f96bbaca167216c60b395cdad4a8bb4cf9c3b5f272601b`.
  It groups only completed reviewed closed trades with exact realized P&L and a
  classified current setup, reconciles all four exclusion buckets, preserves
  exact cash, admits only strict replay-compatible R, and orders groups by
  stable setup-name code unit rather than outcome. It renders at most five
  groups per action and 25 contributors per group per evidence action, focuses
  the first newly revealed group, and links every included trade to evidence.
  Existing archives retain all inputs; a focused test proves governed reports
  recompute identically after browser export and restore.
- Mistake Patterns v1 is a count-only report over exact saved mistake labels on
  current completed review heads. Definition `mistake-patterns-report-v1` is
  pinned by SHA-256
  `f94fc896308348f55a665aeafba665f0f3d4ee50fc225c4dba1087bc2babad3c`.
  Open and closed trades are equally eligible; pending/draft reviews and
  completed heads without assignments reconcile separately. Unique included
  trades and total assignments conserve independently when a trade has several
  labels. Groups use stable mistake-name code-unit order, evidence uses traded
  date descending then subject ID, and presentation reveals at most five groups
  and 25 contributors per action. No financial, rate, rank, causal, predictive,
  advisory, schema, store, archive, or digest-shape change is included.
- Emotion Patterns v1 is a count-only report over the one exact optional emotion
  on each current completed review head. Definition
  `emotion-patterns-report-v1` is pinned by SHA-256
  `d674eceb0d641512f106f9f1c6b37e23fe1a2ecd0d43e54b7e48865fa594adb4`.
  Open and closed trades are equally eligible; pending/draft reviews and
  completed heads without an emotion reconcile separately. Each included trade
  contributes to exactly one group, so included trades and assignments conserve
  exactly. Groups use stable emotion-name code-unit order, evidence uses traded
  date descending then subject ID, and presentation reveals at most five groups
  and 25 contributors per action. No financial, rate, intensity, rank, causal,
  predictive, advisory, schema, store, archive, or digest-shape change is
  included.
- Tag Patterns v1 is a count-only report over exact saved tags on current
  completed review heads. Definition `tag-patterns-report-v1` is pinned by
  SHA-256
  `ad24da67086c74558203d89b9fe27f2d8907f6170b29fa5320e0aada88405c27`.
  Pending/draft reviews and completed heads without a tag reconcile separately.
  Unique included trades and total assignments conserve independently when a
  trade has several tags. The builder validates the exact saved-review label
  contract without repair, groups by stable tag-name code-unit order, and
  orders evidence by traded date descending then subject ID. Presentation
  reveals at most five groups and 25 contributors per action. Saved vocabulary,
  Daily Journal tags, historical heads, position state, results, and Trades
  filters do not affect eligibility or grouping. No financial, rate, rank,
  reward, causal, predictive, advisory, schema, store, archive, or digest-shape
  change is included.
- Direction Mix v1 is a count-only report over every trade in the current
  full-workspace projection. Definition `direction-mix-report-v1` is pinned by
  SHA-256
  `0a55af9905699cc62746c99b5b4e7dd664588d8b526eefb207e9fb2bb77b3ab2`.
  It has no exclusions: every unique, valid stable-ID trade appears once in the
  fixed Long then Short groups, including zero-count groups. Position and review
  status are validated evidence only and do not change inclusion, grouping, or
  ordering; authored review content, results, currency, and Trades filters are
  not consumed. Evidence uses traded date descending then stable subject ID and
  presentation reveals 25 contributors per action. No financial, percentage,
  rate, rank, causal, predictive, advisory, schema, store, archive, or
  digest-shape change is included.
- Symbol Breakdown v1 is a count-only report over every trade in the current
  full-workspace projection. Definition `symbol-breakdown-report-v1` is pinned
  by SHA-256
  `33c47664633d24b75a80cde1dfac46e366f2e04ecccc852ce807792743cb8aef`.
  It has no exclusions: every valid unique stable-ID trade appears exactly once
  in its exact `(symbol, assetClass)` group. The same symbol and asset class
  merges across accounts; an identical symbol stored as Stock and ETF remains
  separate, with groups ordered by symbol code unit then fixed Stock before ETF.
  Evidence uses traded date descending then stable subject ID. The builder
  captures one fixed dense indexed data cohort without using a custom iterator,
  captures every trade reference before reading any trade field, and reads each
  consumed scalar once. Consumed snapshot fields, indexed slots, and consumed
  trade fields must be own data properties; accessors fail closed without
  invocation. Canonical symbol,
  asset class, side, position/review state, real 1970–9999 Gregorian date, and subject
  identity validate or fail closed without repair. Presentation reveals five
  groups and 25 contributors per action, gives otherwise indistinguishable
  repeated trades stable group-position labels, and focuses each first newly
  revealed action. Each rendered review action is bound in memory to its original
  row element, group, evidence ordinal, and stable subject ID. Structural or
  registered Symbol origin cannot be downgraded by stripping action/section
  markers or moving the registered action. Activation rechecks the binding, exact
  group and current row position, unique row/action membership, and current trade.
  A mismatched registered row/ordinal/identity or an unregistered clone retaining
  any Symbol-specific row/group/list/card marker fails visibly with chrome-safe
  focus and no write. Valid continuation
  returns to the trigger after close and the heading after save. Trade Browser
  scope, authored review content, Daily Journal state, and result fields are not
  consumed; restore recomputes identical version, checksum, groups, counts,
  order, and identities. No P&L, percentage, rate, rank, comparison, reward,
  prediction, advice, schema, store, archive shape, digest input, preference,
  native source, dependency, or network change is included. The current
  snapshot has no venue/listing identity; any venue-aware grouping must be a
  separately defined v2 rather than a silent v1 change.
- Opening Weekday Mix v1 is a count-only report over every trade in the current
  full-workspace projection. Definition
  `opening-weekday-mix-report-v1` is pinned by SHA-256
  `6f205c00826d547f1f0640bec0acceac836e707c4a95287d2e35f4ae62e01cf8`.
  It has no exclusions: every unique valid stable-ID trade appears once in the
  fixed Monday-through-Sunday groups, including zero-count groups, according to
  the canonical workspace-local opening date already derived from the
  immutable ledger. Real Gregorian dates from 1970 through 9999 validate or
  fail closed. Later allocations, exits, and reviews do not regroup a trade.
  Evidence uses opening date descending then stable subject ID and presentation
  reveals 25 contributors per action. Reviews, results, currency, and Trades
  filters are not consumed. No financial, percentage, rate, comparison,
  ranking, reward, causal, predictive, target, advisory, schema, store,
  archive, or digest-shape change is included.
- Review Session Coverage v1 is a count-only report over canonical current
  full-workspace calendar sessions and their durable trade contributions.
  Definition `review-session-coverage-report-v1` is pinned by SHA-256
  `8fafa15893363476f1d0433c8fbb70d3db000b6c4a75bfd9a621862c52244113`.
  A session is reviewed when at least one exactly resolved current trade has a
  saved draft or completed head whose strictly ascending `reviewSessionDates`
  include that date; the current streak is the maximal reviewed suffix ending
  at the latest trading session, so no-trade calendar gaps do not break it and
  an unreviewed latest session yields a zero streak. Three fixed groups—Current
  streak, Reviewed before streak, and Unreviewed—conserve sessions separately
  from calendar-date/trade assignments. Evidence uses date descending then
  stable subject ID, identifies each assignment's current review and coverage
  state, and opens the exact stable-ID trade through existing continuation.
  The fictional demo reconciles 6 of 6 reviewed sessions, a six-session current
  streak, and eight assignments. `reviewProgress` total, reviewed, and streak
  counts are cross-checks only. P&L, currency, Daily Journal, outcomes, and
  Trade Browser scope are not consumed; no rate, ranking, reward, advice,
  schema, store, archive, or digest-shape change is included.
- Evidence-Linked Weekly Review v1 is a separate derived Core reporting
  increment outside the preserved Slice D counters. Definition
  `evidence-linked-weekly-review-v1` is pinned by SHA-256
  `aa22d3477dde427be1e7db2a61a540f671c13020bcab60863155cef442a220c9`
  and pins Review Session Coverage v1 by version and checksum. Fixed
  `newest_five` and `prior_five` groups contain adjacent recorded trading
  sessions, not calendar weeks, and remain visible with zero or partial
  history. Older sessions/assignments and no-trade reflection heads are
  explicit exclusions. Fewer than ten retained sessions shows available
  evidence but no comparison and never asks the user to trade more.
  Each group separately counts sessions with any saved review coverage,
  sessions whose every exact contributor has completed coverage for that date,
  and missing/draft/completed current reflection heads. Exact evidence identity
  binds date, stable subject, review and coverage state, reflection state, and
  the nullable entry-version identity. P&L, currency, outcomes, authored
  reflection fields, process score, rates, deltas, conclusions, rankings,
  predictions, and advice are not inputs or outputs. The feature adds no schema,
  migration, store command, archive/digest/export shape, preference, dependency,
  native source, or network path; matching-runtime restore recomputes equality.
- Account Review Coverage v1 is the thirty-eighth bounded Slice D increment and
  the thirty-second derived-only presentation/projection increment. Definition
  `account-review-coverage-report-v1` is pinned by SHA-256
  `a4c1021010d1c854db7b10d05475ef4cbe696c4a09e20d8c9e8f83fc711d308a`.
  It includes every retained stable account, including accounts with no current
  trades, in deterministic label-code-unit then stable-ID order; duplicate
  labels are disambiguated by their retained account position. Every current
  trade is conserved exactly once as draft, pending, completed, or open.
  Global waiting reconciles `reviewProgress.pendingTrades` and equals draft
  plus pending, while draft and completed totals reconcile their corresponding
  progress counts. Open position state is explicit, overrides review-state
  grouping, and is excluded from closed-cohort actions.
  The report is count-only: it calculates no financial comparison, rate, rank,
  prediction, or advice. A nonzero draft, pending, or completed closed cohort
  can explicitly open Trades with an exact stable-account + closed-position +
  review-state scope built from empty browser state. Activation revalidates the
  cohort and destination, focuses the exact filter summary, and restores the
  prior tab and browser state on mismatch. This route uses its own cohort
  binder, not the nine non-Symbol per-trade continuation sources. No report or
  route state enters persistence; matching-runtime export/restore recomputes
  identical version, checksum, accounts, groups, counts, and stable subjects.
  Account CRUD, broker identity, and financial account comparisons remain open.
  Native SQLCipher, VoiceOver, keyboard, lifecycle, and Dynamic Type acceptance
  are NOT RUN on Linux and remain a Mac/iPhone gate.
- Trade Browser Scope v1 derives an all-account or stable single-account view
  over optional inclusive workspace-local allocation/activity dates. Exact
  contribution P&L, trade, allocation, and day counts reconcile from calendar
  evidence; selected days intersect the retained account/range; activity-month
  navigation skips empty scoped months; search changes card visibility only;
  every card shows its account and separates scoped contribution from
  whole-trade P&L. Session state survives internal navigation and valid ledger
  refreshes, then resets on mode switch/reload. Dashboard headline/equity/review
  and all eleven governed reports intentionally remain whole-workspace.
- Structured Trades Facets v1 adds fixed exact asset-class, direction,
  position-state, and review-state controls over already-scoped cards. The four
  facets AND with normalized search and never change scope evidence, exact P&L,
  counts, the calendar, Dashboard, or governed Reports. Clear search and filters
  preserves account/date/day scope; Clear all resets both layers. Facet state is
  session-only, survives internal navigation and valid refresh, and resets on a
  mode switch or reload. This derived layer changes no schema, store, archive,
  or report definition.
- Dynamic Review Facets v1 adds exact Mistake, Emotion, and Tag selects derived
  from current `TradePreview` assignments across the whole workspace, not
  unused saved vocabulary. Values reuse the saved-review normalization and
  limits; choices are stable code-unit ordered, detached, and deeply frozen.
  The three selects AND with the four fixed facets, normalized search, and
  existing account/date/day scope. A well-formed selection that loses its final
  current assignment remains visible as not currently assigned and yields zero
  cards rather than a silently broadened view. These session-only filters retain
  valid refresh state, reset on mode switch or reload, and never change exact
  scope evidence/totals, the calendar, Dashboard, governed Reports, schema,
  store, archive, or report definitions.
- Exact Setup Facet v1 adds a classified-only exact Setup select derived from
  current whole-workspace `TradePreview` assignments. The canonical absent
  **Unclassified** placeholder is excluded, but an explicitly saved setup with
  that literal name remains a real option. Setup composes with the other seven
  facets, normalized search, and scope; a stale valid selection stays visible
  and yields zero cards. It is session-only and changes no scope evidence,
  calendar, Dashboard, report, store, archive, digest, schema, or financial
  definition.
- Review Queue Focus v1 derives a detached, deeply frozen, fail-closed grouping
  projection from current closed trades whose current review state is
  unfinished. It requires unique stable subject identities, coherent current
  review heads, and exact waiting/draft/completed count reconciliation against
  `reviewProgress`; invalid evidence throws rather than being repaired,
  dropped, or defaulted. Only nonempty **Drafts** then **Not started** groups
  render, preserving canonical snapshot order within each group. After a
  confirmed queue-origin single-review save or resolved
  batch-tag refresh redraws Journal, focus moves to the first surviving group
  heading or the stable **Review queue clear** heading when none survives.
  Existing versioned
  review and atomic batch writes, recovery states, and ownership are unchanged;
  no queue/focus/group state enters SQLite, the browser journal, an archive,
  digest, report, or financial formula. Schema v4, the five primary tabs, ten
  report targets, and eight governed reports are unchanged. Native VoiceOver,
  hardware-keyboard, Dynamic Type, lifecycle, reflow, and focus acceptance
  remain a Mac/iPhone hold.
- Quick Review Continuation v1 is the thirty-fifth bounded Slice D increment
  and the sixth write-capable product exception. A local, nonempty Review Queue
  exposes one **Review now** action for its canonical first draft, then first
  not-started trade; demo and empty journals expose no launcher. The compact
  existing review sheet keeps immutable outcome/execution evidence closed by
  default, preserves every authored field, and offers at most six
  case-insensitively unique saved setup/emotion choices without replacing free
  entry. **Save draft & pause** redraws Journal and focuses **Review now**.
  Completing through the unchanged versioned review and recovery path refreshes
  the canonical queue and opens only the exact next validated trade; final
  completion focuses **Review queue clear**. Missing, duplicate, detached,
  disabled, stale, or tampered origin/subject evidence fails visibly before
  modal, randomness, inert state, or persistence. A known-save continuation
  failure stays visible and never repeats the write. No schema, migration, new
  store command, archive/digest/export shape, report, formula, preference,
  dependency, native source, or network path changed. Native SQLite,
  VoiceOver, hardware-keyboard, lifecycle, and Dynamic Type acceptance remain
  held for the Mac/iPhone gate.
- Dashboard Import Continuation v1 is the thirty-sixth bounded Slice D increment
  and the thirtieth derived-only presentation/navigation increment. One
  secondary **Import latest session** action follows the canonical local
  Dashboard review-progress card and routes to the existing generic stock CSV
  importer; empty keeps its inline importer and demo exposes none. Activation
  rechecks the exact Dashboard chain, original card/action, optional confirmed-
  manual recovery, exact More/manual/import adjacency, and every required form/
  file/Preview/status/preview control. It focuses **Import executions** without
  opening a picker, reading a file, previewing, preparing, committing,
  persisting, touching browser/protected storage, or networking. A replaced,
  cloned, moved, or duplicated origin action fails visibly when attempted.
  Destination evidence additionally fails when missing, cloned, moved,
  duplicated, hidden, disabled, or unable to receive focus; displaced
  interactive artifacts are removed before rebuild.
  Confirmed-post-commit receipt recovery outranks stale snapshot provenance and
  renders dedicated recovery-only Dashboard/More surfaces: capture, stale
  receipt history, review/rollback, restore, and sizing are withheld while the
  import flow retains one exact receipt retry plus read-only export. An
  independently confirmed manual-save retry may coexist in its own canonical
  position. No schema, migration, parser,
  store command, archive/digest/export shape, report, formula, preference,
  dependency, native source, or network path changed. Generic CSV remains
  stock-only; the six write-capable exceptions stay fixed. Native VoiceOver,
  hardware-keyboard, Dynamic Type, lifecycle, Files, WKWebView, and physical-
  device acceptance remain held for the Mac/iPhone gate.
- Review-Clear Plan Check Continuation v1 is the thirty-seventh bounded Slice D
  increment and the thirty-first derived-only presentation/navigation
  increment. A private snapshot exposes **Open plan check** on Dashboard and
  Journal only when the fail-closed Review Queue reconciles zero waiting trades
  and at least one completed reviewed closed trade. Final review completion
  continues to focus **Review queue clear** without automatic navigation. A
  later explicit activation rechecks the captured origin/count and exact
  control topology, opens only the fixed exact snapshot-derived full-workspace
  Plan Check, and proves one unique focusable `plan-check-title`; changed origin or
  destination evidence redraws the exact source with a focused error. Demo,
  empty, waiting, and zero-completed states are unchanged. No Plan Check
  version/checksum/cohort/formula/exclusion/evidence/drill-down, schema, store
  command, review write, preference, cursor, archive/export shape, dependency,
  native source, file, network, advice, order, or broker path changes. Native
  VoiceOver, hardware-keyboard, Dynamic Type, safe-area, lifecycle, and
  physical-device acceptance remain held for the Mac/iPhone gate. An unresolved
  local manual-recovery scan or confirmed import/manual-save recovery suppresses
  both origins until the snapshot reconciles.
- Reflection-Aware Session Closeout v1 is a separate Core product-hardening
  increment outside the historical Slice D counters. Once Review Queue is clear,
  Dashboard and Journal derive the latest nonfuture session from the visible
  seven-session reflection rhythm. Missing and unique-draft states expose an
  exact **Write latest reflection** or **Continue latest reflection** route into
  the existing date-locked Daily Journal editor; only a completed reflection
  exposes the contextual **Open plan check** action. Direct Reports navigation
  remains available. Activation rechecks the source, date, draft identity,
  rhythm row/action, and locked editor; stale, moved, cloned, duplicated, hidden,
  or changing evidence fails back to the exact source before a save. A completed
  reflection returns to Journal and focuses the now-eligible Plan Check action
  without auto-navigation; a draft returns to its exact row. Existing unresolved
  or known-commit recovery suppresses both contextual steps. This composition
  adds no schema, migration, store command, receipt, archive/export shape,
  report, formula, preference, dependency, native source, file, network, advice,
  order, or broker path and does not create a seventh write-capable exception.
  Native VoiceOver, hardware-keyboard, Dynamic Type, safe-area, lifecycle,
  SQLite/SQLCipher, and physical-device behavior remain NOT RUN.
- Calendar-Day Reflection Continuation v1 renders the full-workspace Daily
  Journal state for the exact selected activity date inside its Trades card.
  Local non-future actions carry a canonical date that must agree with the
  selected Trade Browser state and card before the editor, random submission
  identity, inert state, or persistence can begin. Exact creates lock that date
  instead of using the generic newest-unoccupied default; draft/completed
  actions continue the unique current head. Demo and future dates remain
  read-only. Direct save, exact replay, and known-commit refresh recovery focus
  the rebuilt reflection status while retaining account/date/day scope, query,
  and all nine exact facets. The reflection remains a whole-workspace-date
  record and never marks the trading session reviewed. Existing Daily Journal
  persistence/recovery is reused without schema, store-command, report,
  formula, archive, digest, preference, dependency, or native-source changes.
  Native VoiceOver, keyboard, Dynamic Type, lifecycle, and physical-device
  persistence acceptance remain held.
- Daily Reflection Return Focus v1 gives every current Journal reflection card
  an exact date identity and focusable heading. After direct save, exact replay,
  or confirmed-commit refresh retry, Journal redraws and focus returns to the
  unique same-date heading from the prepared command, then **Daily notes**, then
  the screen. Post-refresh focus for generic creation follows its validated
  prepared date without rereading mutable DOM or reverting to the pre-open
  default. Calendar-origin precedence,
  cancel return, and unresolved recovery ownership are unchanged. The slice is
  presentation-only and adds no persistence, schema, store command, archive,
  digest, report, formula, preference, dependency, or native source. Native
  VoiceOver, hardware-keyboard, lifecycle, and Dynamic Type acceptance remain
  held.
- Exact Scoped Activity-Day Stepper v1 adds previous/next controls inside the
  selected Trades day card. Adjacency comes only from the validated,
  account/date-scoped activity cohort, skips no-activity dates, crosses months,
  and is independent of query and all nine exact facets. Activation rebuilds
  from live session state, retains scope/filter state, updates only selected
  day and displayed month, announces position plus reconciled evidence, and
  focuses the exact rebuilt date heading. Invalid or tampered identity fails
  visibly without selection or persistence. It is presentation-only and adds
  no schema, store command, archive, digest, report, formula, preference,
  dependency, or native source. Native VoiceOver, hardware-keyboard, lifecycle,
  multi-scene, and Dynamic Type acceptance remain held.
- Dashboard Review Return Focus v1 uses the existing fail-closed Review Queue
  projection to choose the Weekly Review Rhythm CTA in fixed **Drafts** then
  **Not started** order and to render the exact reconciled waiting/clear state.
  One card, focusable heading, marked origin action, and stable trade subject
  must agree before modal, random identity, inert state, or persistence.
  Connected-trigger dismissal returns to the exact CTA. Confirmed direct save,
  exact replay, and known-commit refresh retry redraw Dashboard and focus the
  unique rebuilt rhythm heading; a missing or duplicate heading falls to the
  screen without another write. Unresolved recovery retains modal ownership,
  and Dashboard recent-trade, Reports, Trades, and Journal queue focus remains
  unchanged. The slice is presentation-only and adds no schema, store command,
  archive, digest, report, formula, route, preference, dependency, or native
  source. Native VoiceOver, hardware-keyboard, safe-area, lifecycle,
  multi-scene, and 320/421-width 200% Dynamic Type acceptance remain held.
- Manual Entry Validation Focus v1 keeps the authored manual form and modal
  ownership when **Review execution** synchronously fails existing preparation
  validation. Review/save remains unavailable, the unchanged field-specific
  message stays in the existing inline alert, and visible programmatic focus
  moves to that alert after it is centered inside the scrolling sheet. The
  sheet still creates one submission ID on open; validation focus creates or
  rotates no additional identity and performs no commit, store, or network
  work. Correction resumes the unchanged normalization, validation,
  preparation, review, persistence, and recovery path, while every exact
  dismissal trigger retains its prior return target. Production Chromium covers
  values, ownership, focus, narrow reflow, storage/request neutrality,
  correction, and dismissal. The slice is presentation-only and adds no schema,
  store command, archive, digest, report, formula, route, preference,
  dependency, or native source. Native VoiceOver, hardware and onscreen
  keyboards, safe areas, lifecycle, and 320/421-width 200% Dynamic Type remain
  held.
- CSV Preview Feedback Focus v1 makes every explicit **Preview CSV** outcome
  visibly own its feedback focus. Missing, over-5-MiB, unreadable, or
  synchronously rejected files clear stale preview/commit state, retain
  authored account/time-zone/currency and selected-file ownership when
  present, keep existing copy, and focus the status. Ready and invalid
  previews focus their exact title; invalid mapping/issues remain open with no
  commit, while ready counts/mapping/commit and remapping focus targets remain
  unchanged. A monotonic generation plus selected-file identity ignores late
  read resolves/rejections after options or file ownership changes, so stale
  work cannot replace current content or focus. Production Chromium covers
  early errors at 320px/200% text; ready/invalid outcomes and mapping completion
  at 320/421/568px with 200% text; delayed reads at the 390x844 default scale;
  and retained inputs/file plus storage/request/import-history neutrality. The
  slice is presentation-only and adds no schema, store command, receipt, archive,
  digest, report, formula, route, preference, dependency, or native source.
  Native VoiceOver, hardware keyboard, safe areas, lifecycle, multi-scene,
  SQLite observation, and Dynamic Type remain held.
- Import Receipt Reconciliation v1 projects every immutable import receipt into
  source, accepted, rejected, skipped, new-or-restored, already-present, and
  warning counts with fail-closed conservation. A native disclosure exposes the
  equations, fictional demo receipts offer no rollback, and successful local
  rollback returns focus to the exact rebuilt receipt. Production Chromium
  proves overlap/deduplication, keyboard disclosure, 320px/200% layout, focus,
  and storage/network neutrality. The slice is presentation-only and adds no
  schema, store command, receipt fact, archive, digest, report, formula, route,
  preference, dependency, or native source.
- Daily Reflection Rhythm v1 classifies canonical trading-session dates from
  current daily heads as completed, draft, or missing, shows the latest seven
  oldest-to-newest, and computes the maximal completed suffix ending at the
  latest session. No-trade reflections stay separate. The projection ignores
  P&L, trade count/outcome, trade-review state, note content, tags, emotion, and
  process score. Production Chromium proves demo and local edit continuation,
  320/421px at 200% text, read-only demo behavior, and storage/network
  neutrality. The slice is presentation-only and adds no schema, store command,
  archive, digest, report, formula, route, preference, dependency, or native
  source.
- Guided Account Overview v1 adds a derived-only Dashboard path from every
  retained account to its exact all-activity Trade Browser scope. Cards expose
  only the stable-order label and current derived-trade count, retain honest
  zero-trade accounts, and identify actions by stable ledger ID. Each action
  resets dates, selected day, search, and card facets before routing, then
  focuses and announces the exact scope. Stale or tampered identity fails
  visibly without changing route or scope. Fictional-demo guidance is
  explicitly read-only. Production Chromium proves keyboard continuation,
  prior-filter reset, exact evidence count, focus/announcement, stale-ID
  failure, storage/network neutrality, and 320px/200% reflow. Separate
  five-participant manual and generic-CSV first-use cohorts remain NOT RUN. No account mutation,
  account-level financial field, activation preference, schema, store command,
  archive, digest, governed report, formula, dependency, native source, or
  network path changed.
- Manual Capture Review Continuation v1 uses a known manual result's immutable
  execution ID and outcome for visible guidance while retaining the existing
  submission acknowledgement token only until the exact destination is
  visible. It reloads the current private projection,
  and resolves exact allocation identity to one current trade or both exact
  subjects bearing an AUTO reversal's immutable fragments in one account. A
  later execution may have closed the entry-side subject without invalidating
  recovery. It resets the full Trade Browser to
  that all-activity account, focuses a dedicated guide after the scope summary,
  and exposes state-qualified exact-subject review actions without auto-opening
  a sheet. Guide-origin review saves retain and rebuild the guide while an
  ordinary trade-card review returns normal screen focus; a new capture,
  scope/filter change, or workspace-mode change clears it. An ordinary
  acknowledged guide clears on document reload; an unacknowledged known save
  remains recoverable and reopens only after exact reconciliation.
  Missing, ambiguous, cross-account, stale, detached, or tampered identity
  fails closed. Once save is known, reload/reconciliation/render failure offers
  only continuation retry and never resubmits the execution. Production
  Chromium proves single- and two-target paths, draft continuation, conflicting
  filter reset, ordinary-card focus return, focus/dismissal, tamper rejection,
  an injected destination-render failure after a known commit with
  continuation-only retry and zero second commit reads, storage/network
  neutrality,
  and 320px/200% reflow. Separate moderated manual/CSV cohorts remain NOT RUN.
  No schema, store command,
  archive/digest/export shape, governed report, financial formula, preference,
  dependency, native source, or network path changed; the same four
  write-capable exceptions remain.
- Generic CSV Receipt Review Continuation v1 adds a derived-only active-receipt
  path in More. One coherent read-only store operation returns the exact
  committed receipt, accepted-row occurrence execution IDs, and current ledger;
  the application conserves receipt and occurrence counts before deduplicating
  executions and reusing the shared exact allocation resolver. Linked current
  subjects are ordered against the canonical all-activity account scope and
  displayed ten at a time without changing Trade Browser filters or opening a
  review automatically. State-qualified actions retain the exact page/action
  through guide-origin saves. New CSV selection clears the transient guide;
  rollback supersedes in-flight review and preserves immutable history; active
  history can reopen it. Demo and rolled-back receipts are non-actionable.
  Confirmed post-commit failure names file/account/time from the committed
  ledger, hides capture, cannot be dismissed, and retries without rereading,
  preparing, or recommitting the file. History-review failure remains distinct
  and dismissible. Generic CSV remains stock-only; relaunch persistence and
  both moderated cohorts remain NOT RUN. No schema, receipt fact,
  archive/digest/export shape, governed report/formula, preference, dependency,
  native source, or network path changed. A separate SQLite exact-replay parity
  correction adds source name and committed/unambiguous predicates to match the
  existing Session revision contract; it is correctness hardening, not another
  product increment or write-capable product exception.
- Daily Reflection Rhythm Continuation v1 makes only exact local missing and
  draft rows actionable through the existing Daily Journal editor. A pure
  resolver requires one canonical non-future latest-seven session and reconciles
  missing status to zero heads or draft/completed status to one exact frozen
  entry-version identity. Activation rechecks the unique section, row, displayed
  status, action kind, and saved-head attributes before opening a dialog or
  touching randomness, inert state, or persistence. Completed, future, empty,
  and fictional-demo rows remain read-only. The selected trading-session date is
  locked; cancel returns to the surviving action; confirmed save/retry/refresh
  focuses the rebuilt exact row without repeating the write. Existing Daily
  Journal versioning, optimistic conflict, exact-command recovery, schema,
  archive, reports, preferences, dependencies, native source, and network
  boundaries are unchanged. Because the new missing-row control can create a
  first day-review head, this is the fifth write-capable product exception.
- Exact Playbook Scope v1 adds a ninth ephemeral Trade Browser facet and a
  derived-only Journal continuation. Playbook options come only from exact
  current `TradePreview.playbook` assignments under the saved-label contract.
  Journal cards must reconcile one-to-one with current options and completed
  assignment counts before **Open completed reviews** builds the empty browser
  state plus completed review state and that exact playbook. This clears
  conflicting account/date/day/search and the other eight facets. A retained or
  draft-only playbook with no completed match remains selected and honestly
  shows zero cards. Missing, duplicated, stale, detached, case/count-mismatched,
  or tampered evidence fails visibly without changing the prior tab or browser
  state. Playbook names remain immutable identity for this slice; CRUD still
  requires stable durable IDs, migration, and archive/export decisions. No
  schema, persistence, store command, archive, digest, report, formula,
  preference, dependency, native source, or network path changes.
- Exact Playbook Draft Scope v1 adds one separately reconciled current-draft
  action without changing the ninth facet or completed playbook metrics. Each
  library card derives a draft count only from exact current draft assignments;
  **Open draft reviews** renders only above zero. Activation rechecks the unique
  section/card/action kind, name, position, completed/draft counts, current
  option, and exact draft subjects, then builds empty browser state plus draft
  review state and that exact playbook. Account/date/day/search and the other
  eight facets are cleared, and no editor opens automatically. A disappearing
  last draft, duplicate, detached, stale, count-mismatched, tampered, or invalid
  destination fails visibly and restores the prior tab and exact browser state.
  No schema, persistence, store command, preference, archive/digest/export
  shape, governed report/formula, dependency, native source, or network path
  changes.
- Compact Trades Filters v1 puts only those nine exact controls and their
  error region in a native disclosure. Zero exact facets render collapsed; any
  fixed, dynamic, or retained stale facet renders open; the summary count
  derives from four fixed and five current-review values and updates from zero
  through nine without counting query or account/date/day
  scope. Search-only clear stays visible outside the disclosure. Resetting the
  final facet or using the combined clear action collapses and focuses the
  summary. Production Chromium proves pointer, Enter, Space, sequential Tab,
  stale refresh, report/storage neutrality, 44-point controls, and no overflow
  at 320 and 421 CSS pixels with 200% text. No disclosure state is persisted.
- Reports Navigator v1 exposes thirteen semantic targets: Performance Summary,
  Journal Curve, Evidence-Linked Weekly Review, Review Session Coverage,
  Account Review Coverage, Direction Mix, Symbol Breakdown, Opening Weekday Mix,
  Plan Check, Mistake Patterns, Emotion Patterns, Tag Patterns, and Setup
  Breakdown in DOM order.
  Dashboard enters Review Session Coverage or Plan Check directly, every
  section returns to the menu, and jumps preserve
  opened disclosures while moving focus below measured chrome without animation. At
  480 CSS pixels or narrower the top bar scrolls with content, leaving the
  fixed primary tabs and enough visible height for bounded report controls at
  200% text. Production Chromium proves keyboard and pointer activation, direct
  Dashboard entry, return navigation, fully unobscured focus for menu links,
  targets, and existing report summaries, 44-point controls, no horizontal or
  internal overflow, no external request, no local-preference write, stable DOM
  identity, and unchanged governed metric/curve/metadata/group/evidence
  fingerprints. This adds no schema, store, archive, digest input, formula,
  checksum, cohort, evidence-order, or pagination change.
- Report Trade Continuation v1 opens the existing exact trade review/detail
  sheet in place from every Direction Mix, Symbol Breakdown, Opening Weekday
  Mix, Evidence-Linked Weekly Review, Review Session Coverage, Plan Check,
  Mistake Patterns, Emotion Patterns, Tag Patterns, and Setup Breakdown
  contributor. Stable
  subject IDs are
  validated at render and activation; asset
  class, account, and session disambiguate duplicate symbols; a replaceable
  delegated listener
  covers progressively appended rows and groups. A missing or duplicate
  render-time match aborts an incoherent report; activation-time invalid
  identity/source data shows a focused error without inert state or a store
  call. The nine non-Symbol sources now bind every original action to its
  section, group, list, row, ordinal, and current source-specific governed
  identity. Only its captured app-owned pagination control may register the
  exact next bounded page of up to 25 rows or five groups; copied or
  cross-control suffixes and moved, replaced, duplicated, stripped, retagged,
  or cardinality-mismatched evidence fail closed. Symbol Breakdown keeps its
  separately tested specialized validator. Close returns to the exact row,
  while a save or reconciliation refresh that rebuilds the report returns to
  the allowlisted source heading.
  Production Chromium proves offline demo inspection, exact-ID-over-label
  behavior, conflicting retained Trade Browser scope/search/facets, all-nine
  alternate-valid-ID rejection, exact app-owned group/evidence paging,
  copied-suffix and replaced-control rejection, action cardinality, semantic
  and DOM-node tamper rejection, disclosure/DOM/scroll/report/storage
  continuity, dynamic post-bind activation, fail-closed unknown identity,
  44-point controls, focus trapping, and no overflow at 320 and 421 CSS pixels
  with 200% text. This is integrity hardening, not another Slice D increment.
  No route,
  browser-state, schema, store, archive, formula, checksum, cohort definition
  or eligibility rule, order, or pagination change.
- Dashboard Recent Trade Continuation v1 keeps the existing four-row
  full-workspace Dashboard cohort and newest-projection order, but gives every
  semantic row an **Open trade** action backed only by its stable subject ID.
  Asset class, account, and full session context distinguish duplicate symbols.
  The demo is read-only and ordinary close restores the exact trigger; a local
  save uses the existing review command, redraws Dashboard, announces the
  result, and focuses the stable screen. Production Chromium proves exact
  QQQ/META/SPY/AMD demo order, distinct duplicate-symbol targeting, focused
  tamper failure before inert state, preference and network neutrality,
  keyboard activation, 44-by-48 CSS-pixel targets, and unobscured no-overflow
  reflow at 320 and 421 CSS pixels with 200% text. No report-source context,
  route, Trade Browser state, schema, store contract, archive, digest, metric,
  formula, checksum, cohort, or financial definition changed.
- Real SQL.js schema/repository tests plus browser import/rollback coverage. The
  2026-07-13 Slice B Linux gate passed 248 Vitest tests and 19 Playwright
  journeys.
- The 2026-07-13 Slice C-A Linux gate passed a locked install, 271 Vitest tests
  across 26 files, 21 Playwright journeys, the production build, Capacitor sync,
  dependency audit, native/lock drift check, and whitespace check.

Still required in Phase 1:

- Verify native encryption, Keychain loss/reinstall behavior, backup behavior,
  CocoaPods lock resolution, kill/relaunch persistence, and migrations on a Mac
  and physical iPhone.
- Inject native factory-open, initial-ledger-read, and teardown failures. Verify
  VoiceOver announces the startup recovery surface, no replacement/fallback
  journal opens, clean retry reopens the same data, and unconfirmed teardown
  requires a full app relaunch at 320 CSS pixels and 200% Dynamic Type.
- Deepen the delivered Trades review detail and scope with saved presets,
  optional persistent/report scope, fuller account and vocabulary management,
  user-authored reflection templates, and the remaining reconciled report
  families. Stable-ID Playbook CRUD itself is delivered.
- Add a human-gated generic-CSV asset-class contract before claiming ETF/
  options/futures/crypto file coverage; the current generic CSV adapter
  intentionally records rows as stock.
- Prove native export and restore Files/share/cancel/save/reopen behavior on a
  Mac and iPhone, including empty-state preview rollback, atomic commit, exact
  response-loss retry, asynchronous file replacement, continued Daily Journal
  writes, interruption, relaunch, low storage, and near-limit memory behavior.
- Repeat Daily Journal exact-command recovery against native SQLite with lost
  bridge responses before and after commit, repeated unknown results, a later
  head from a second scene, refresh failure after proven commit,
  background/foreground, force quit/relaunch, and device accessibility. Never
  accept readable-ledger content or matching authored text as receipt proof.
- After native restore acceptance, add verified Delete All Data with database,
  Keychain, attachment, interruption, response-loss, and receipt behavior.

Exit gate: manual/CSV input → normalized trade → journal metadata → dashboard/
report → export/restore works in airplane mode, survives kill/relaunch, and
passes duplicate, corruption, currency, fee, partial-fill, and long/short tests.

### Phase 2 — journal depth and release-quality workflows

- Add prioritized broker-specific CSV adapters behind the generic mapping core.
- Add options/futures contract fields and commission-aware calculations.
- Add attachments/screenshots with quota, export, deletion, and orphan cleanup.
- Add user-authored reflection templates, reminders, and saved view presets only
  after their explicit-application and protected-preference contracts; add fuller
  vocabulary management, drawdown/time-of-day/comparison reports, deeper setup
  comparisons, and explainable report drill-down.
- Add app-local privacy policy, help, disclaimers, and a complete data-management surface.
- Add optional local or user-funded intelligence only after privacy and cost review.

Exit gate: reports reconcile against fixtures/source records, every stored field
exports and deletes correctly, and failures remain visible and recoverable.

### Phase 3 — iOS beta and App Store submission

- Replace generated Capacitor icon/splash placeholders with cleared, original assets.
- Run Xcode 26+, Simulator, physical iPhone, VoiceOver, Dynamic Type, reduced
  motion, keyboard, orientation, migration, interruption, and offline relaunch tests.
- Confirm final name/bundle ID, signing, privacy manifest, SDK behavior, and archive.
- Publish support/privacy URLs and complete privacy nutrition labels, age rating,
  category, screenshots, description, keywords, review notes, and disclaimer.
- After explicit owner approval, configure the selected paid-app tier under the
  Paid Apps Agreement. Select from the $19.99/$29.99/$39.99 research cells only
  after evidence and human approval; $29.99 is primary, not configured. Do not
  create a subscription or in-app lifetime unlock.
- Distribute through TestFlight before human-reviewed submission.

Exit gate: signed archive, device matrix, TestFlight evidence, final privacy/
legal/product review, and human App Store submission approval are complete.

### Phase 4 — Android parity

- Add the Capacitor Android target after iOS contracts freeze.
- Reuse the TypeScript domain, fixtures, responsive UI, and import/export format.
- Implement Android Keystore/storage lifecycle, document picker/share sheet,
  backup behavior, back navigation, and edge-to-edge safe areas.
- Complete Play Data Safety, content rating, signing, closed testing, and the
  local-currency one-time paid price.

Parity means behavioral and data-contract parity, not pixel imitation of iOS.

## Competitive evidence

Verified against official materials on 2026-07-17:

- [TradeZella current pricing help](https://help.tradezella.com/en/articles/8911582-our-pricing)
- [Generic CSV import](https://help.tradezella.com/en/articles/8239862-how-to-import-trades-from-unsupported-broker-into-tradezella-via-generic-csv-file-upload)
- [Tags and cross-analysis](https://help.tradezella.com/en/articles/11595729-reports-tags)
- [Strategies and rules](https://help.tradezella.com/en/articles/7020769-getting-started-with-strategies)
- [TradeZella capability benchmark and Hermes parity roadmap](tradezella-parity/report.html)

Public TradeZella pricing surfaces have disagreed on tiers and entitlements.
Hermes uses the current help article for the dated price observation and
benchmarks the documented product-wide capability set, not an unstable
tier-by-tier claim. Reverify before public comparative positioning.

## Launch blockers outside Linux implementation

1. A Mac with the current App Store-required Xcode and an enrolled Apple Developer account.
2. Final brand/name/trademark/domain and bundle-identifier clearance.
3. Final icon, screenshots, support URL, privacy URL, and App Store copy.
4. Human review of financial, privacy, and comparative claims.
5. Written rights review before any broker sync, market-data, chart, replay, or backtest integration.

Durable trade/day annotations, Trade Browser Scope v1, Structured Trades Facets
v1, Dynamic Review Facets v1, Reports Navigator v1, Report Trade Continuation
v1, Mistake Patterns v1, Emotion Patterns v1, Tag Patterns v1, Direction Mix
v1, Symbol Breakdown v1, Opening Weekday Mix v1, Review Session Coverage v1,
Evidence-Linked Weekly Review v1, Account Review Coverage v1, Dashboard Recent
Trade Continuation v1, Exact Setup
Facet v1, Review Queue Focus v1, Calendar-Day
Reflection Continuation v1, Daily Reflection Return Focus v1, Compact Trades
Filters v1, Exact Scoped Activity-Day Stepper v1, Dashboard Review Return
Focus v1, Manual Entry Validation Focus v1, CSV Preview Feedback Focus v1,
Import Receipt Reconciliation v1, Daily Reflection Rhythm v1, Guided Account
Overview v1, Manual Capture Review Continuation v1, Generic CSV Receipt Review
Continuation v1, Daily Reflection Rhythm Continuation v1, Exact Playbook Scope
v1, Exact Playbook Draft Scope v1, Quick Review Continuation v1, Dashboard
Import Continuation v1, Review-Clear Plan Check Continuation v1,
matching-runtime local restore, and all eleven governed reports are implemented.
Thirty-eight bounded Slice D increments are implemented in total; thirty-two
remain derived-only. Reports exposes thirteen semantic targets.
Durable Daily Journal, Report Trade Continuation, Dashboard Recent Trade
Continuation, Quick Review Continuation, Calendar-Day Reflection Continuation,
and Daily Reflection Rhythm Continuation are the six write-capable exceptions.
The Report, Dashboard, and Quick Review continuations reuse the existing
versioned trade-review path; the calendar-day and rhythm continuations reuse the
existing Daily Journal path without changing either persistence contract. Exact
Playbook Scope and Draft Scope add no durable state.
Local Playbook Library V1 is a separate Core product increment outside that
historical tally. Schema v5 adds exactly five durable tables for stable IDs,
immutable lifecycle versions, ordered rules, deterministic heads, and exact
review-definition snapshots; checksum
`52ab663289a86a97bab754ccacf58b9f111fa87a55c166162d343fb0ae115e52`.
Reflection-Aware Session Closeout v1 is also implemented as a separate derived
Core hardening increment outside the preserved 38/32/6 tally. It requires the
latest visible nonfuture session reflection to be completed before the contextual
Review Clear action advances to Plan Check, while leaving direct Reports access,
schema v5, archive payloads, report definitions, and persistence contracts
unchanged.
Evidence-Linked Weekly Review v1 is likewise outside the historical tally. It
adds one governed, checksum-pinned 5-plus-5 recorded-session workflow report
without adding durable state or a financial definition. P&L delta and other
financial comparisons remain deferred pending an explicitly approved contract.

The native archive payload is v2 and the browser payload is v5. Legacy native
v1/schema v4 and browser v2-v4 restore only after original
state/report/summary verification, then migrate with explicit null recovery
bindings rather than inferred proof. Current restore
preserves full history, continued writes, and exact re-export. Explicit Apply
stores the selected revision; ad hoc text stays null-linked and legacy names are
never guessed. User-authored reflection templates remain open.

Startup Recovery v1 and the Linux-to-Mac evidence boundary harden application
initialization and CI handoff without changing a schema, migration, financial
definition, or native readiness claim.
Daily Journal Exact-Command Recovery v1 closes the browser unknown-save gap
without strengthening any native claim.
Single-Trade Review Exact-Command Recovery v1 closes only the individual
review-sheet unknown-save gap. Individual Trade Review Stale-Head Recovery v1
now closes its deterministic browser conflict/consent gap without changing
schema or strengthening any native claim. Atomic batch ambiguous recovery
remains a human-gated HIGH pending a durable batch-receipt design; the narrower
Batch Tag Known-Commit Refresh-Only Recovery v1 now prevents resolved saves
from being submitted again after redraw failure.
Native v4→v5 retained-data/interruption migration, playbook history and exact
review-link persistence, SQLCipher/Keychain, Files, WKWebView/lifecycle,
VoiceOver, Dynamic Type, physical-device and restore acceptance, verified
Delete All Data, account CRUD/broker identity, user-authored reflection
templates, financial account comparisons, remaining report families, and later
attachment round-trip remain NOT RUN or open—not broker connectivity, hosted
sync, Android, recurring AI, or legacy cockpit extraction.
