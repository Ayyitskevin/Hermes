# Hermes Journal strategy review

Status: independent review snapshot · 2026-08-21

This document records an external review of the repository and the trading-journal
market, plus a proposed sequence to a shippable v1. It is a recommendation, not a
decision. Nothing here approves a price, a name, a bundle identifier, or an App
Store action; every commercial gate in
[the product blueprint](PRODUCT_BLUEPRINT.md) still applies.

Where this document conflicts with [`AGENTS.md`](../../AGENTS.md) or the blueprint,
those files win until a human decides otherwise.

## Method and its limits

- The repository was read, installed, built, and executed. `npm test` was run:
  **82 files / 953 tests pass in 10.55s**. The app was launched at a 390x844
  viewport and all five destinations were walked and measured.
- Sixteen agents audited the code along four axes and researched the market along
  five, with an adversarial fact-checking pass over every market claim.
- **Network limitation:** the review environment's egress policy blocked every
  host except GitHub. No vendor pricing page, App Store listing, Reddit thread, or
  review site could be opened. Market claims below are labelled by how they were
  obtained. The adversarial pass found the researchers labelling search snippets
  as first-party reads; those labels have been corrected here.
- Consequently: **GitHub-sourced market findings are verified. Everything else is
  search-summary evidence and must be re-verified from an unrestricted network
  before it is used in public comparison or App Store metadata.**

## Bottom line

The ledger is genuinely strong and sits directly on top of the only market pain
that survived adversarial review: trading journals silently produce wrong numbers.
Three things block that from becoming a product.

1. The app has never been built for iOS. There is no `Podfile.lock`, no
   `App.xcworkspace`, no `Pods/`, and no recorded device evidence. The store
   implementation that ships to users has never executed anywhere.
2. The interface explains its own correctness instead of showing the user their
   trading.
3. Two ledger defects currently falsify the exact claim the product should be
   sold on.

## Verified defects

Both were confirmed by executing the code, not by reading it.

### Forex silently enters the ledger as stock — blocker

`mobile/src/core/instrument-support.ts` promises in its own docstring that rows
which are not supported equities "must fail closed with an explicit issue code
rather than enter the ledger as equities and poison P&L." It blocks OCC options,
futures month codes, and crypto pairs. It has no forex branch.

Evaluating the actual regex at `instrument-support.ts:109`
(`/^[A-Z0-9][A-Z0-9._:\/-]{0,31}$/`): `EURUSD`, `EUR/USD`, `EUR-USD`, `GBPJPY`
and `XAUUSD` all match `EQUITY_SYMBOL` and are accepted as stock at multiplier 1.
The string `forex` does not appear in the file, and
`fixtures/journal-integrity/unsupported-instruments.csv` has no FX row.

Because executions are immutable source facts, a forex CSV permanently poisons
the journal with silently wrong quantities and P&L, with no error shown.

### The headline P&L is the one number not computed exactly — blocker

Blueprint invariant 3 states that money never crosses a floating-point boundary.
The governed reports honour it. `calculatePerformance` does not:

- `performance.ts:23` — `realized.reduce((sum, trade) => sum + (trade.resultPnl ?? 0), 0)`
- `performance.ts:28-33` — `grossProfit` / `grossLoss`, and therefore `profitFactor`
- `types.ts:200` — `equityCurve: readonly number[]`

`types.ts:37-38` carries both `resultPnl: number | null` and
`resultPnlExact: string | null`. The exact string is unused. `netR`, computed on
the adjacent line, correctly uses `sumSignedDecimals`.

The `?? 0` is a second issue: in a ledger whose stated culture is to refuse
visibly when it cannot be certain, the most-viewed number quietly rounds an
unknown P&L to zero.

### Cyrillic homoglyph in the currency set — low

`instrument-support.ts:45` contains `"USDС"` whose final character is
CYRILLIC CAPITAL LETTER ES (U+0421), a dead duplicate of the `USDC` entry one
position earlier. Add a non-ASCII source-literal lint.

## Measured interface findings

Measured in a production build at 390x844.

| Tab | Scroll height | Screens | Explanatory prose |
|---|---|---|---|
| Reports | 12,704px | 15.1x | 2,377 words, 48 paragraphs of 15+ words |
| Trades | 4,910px | 5.8x | 257 words (52% of visible words) |
| Dashboard | 3,541px | 4.2x | 166 words (43%) |
| Journal | 3,225px | 3.8x | 225 words (59%) |
| More | 1,598px | 1.9x | 177 words |

Every invariant the engineering is proud of has become a paragraph on screen. The
Trades tab opens with three stacked explanatory cards before a single trade
appears. The trade review sheet shows raw ISO timestamps in UTC, the phrase
`immutable allocation demo-subject`, and a result-R box captioned
`result-r-v1 · 12 digits`. A 64-character SHA-256 definition digest is rendered
on eleven report surfaces.

Ten analytics reports contain zero data visualisation. The app has one chart, a
100x100 polyline whose x-axis is trade index rather than calendar time.

## Ship-blockers absent from the code

| Core scope contract promise | Actual state |
|---|---|
| Delete All Data | Absent at every layer; also why restore is unusable (empty-journal gate, no way to empty) |
| Screenshots / attachments | Absent; archive parser hard-rejects archives containing them |
| App icon and splash | Stock Capacitor placeholders |
| Privacy policy, help, legal, support, version | None present; all are submission requirements |
| Roadmap language in production UI | Onboarding page 3 states "Delete All Data remains under recovery work" |
| Biometric lock, notifications, camera, Share Sheet | Absent; biometrics explicitly configured off |
| 60-second review for a new user | Quick-choice chips derive from the user's own prior reviews; a new user gets bare text inputs |
| Charts | Absent |

Additionally: the Dashboard's primary review CTA passes
`"dashboard-review-progress"` and therefore renders the nine-control long form,
routing users away from the app's own fast path.

## Structural code findings

- **Ten report modules are one report, cloned.** After substituting the domain
  noun, `mistake-patterns-report.ts` and `tag-patterns-report.ts` (304 lines each)
  differ in four lines; their views differ in six of 265. There is no report
  registry, which is why `report-review-action-integrity.ts` is 1,146 lines of an
  eight-case switch. The abstraction already leaks: that file's type is
  `Exclude<TradeReviewReportSource, "symbol-breakdown">`.
- **The per-report SHA-256 layer proves nothing.** It pins a hash over a
  hand-written English `DEFINITION` object; the test asserts that hashing the
  constant yields the pinned constant. It cannot detect a behaviour change, and
  the definitions have already drifted apart while the code agreed. Contrast the
  migration checksums, which are computed over real SQL — those are substance.
- **The browser store is tested; the phone store has never run.** `main.ts`
  branches on `Capacitor.isNativePlatform()`. All 142 Playwright journeys exercise
  `SessionJournalStore`, which ships to nobody. No test imports both stores. A
  store-parity test is the highest-value missing test in the repository.
- **`app.ts` is growing against its own rule.** 2,012 to 2,569 lines across the
  last eight commits that touched it; `viewFor`'s parameter list went 8 to 12.
  The rule in `AGENTS.md` is unenforceable because nothing in CI measures it.
- **Documentation outweighs its own value.** 16,601 lines of non-legacy markdown
  against 41,682 lines of product TypeScript, across six parallel narratives.
- **The privacy claim needs narrowing.** `@capacitor-community/sqlite` registers a
  `getFromHTTPRequest` bridge backed by `URLSession` and compiles into the binary.
  A WebView CSP cannot restrict a native bridge, and `mobile-boundary.test.ts`
  globs first-party source only, never `node_modules`.

## Market read

Confidence labels are load-bearing. Only GitHub was reachable.

| Product | Price | Native iOS | Confidence |
|---|---|---|---|
| TradeZella | $35/$59/$99 monthly; repriced 2026-07-14, Ultra tier added | None found | search-only |
| TraderSync | $29.95+ monthly | Yes, since 2017; ~3.0 stars / ~46 reviews | search-only |
| TradesViz | Free / ~$18 monthly | Yes; iOS ~3.3 stars, Android 2.90 / 52 ratings; account required | search-only |
| Tradervue | Free / $29.95+ monthly | No | search-only |
| Edgewonk | ~$197 per 16 months | No; **dropped its one-time licence in Feb 2024** | search-only |
| Trading Journal — Track Trades | $20 one-time | Yes; markets itself as the most private/local journal; reviews report data loss | search-only |
| Sereo | One-time | "Coming soon"; explicitly private/no-subscription, offline-first | search-only |
| TradeTally | Free self-host + paid SaaS | Yes | **verified** — 325 stars, updated 2026-08-20 |

`COMPETITIVE_ANALYSIS.md` should be updated: it omits TradeTally entirely, and its
Tradely entry (App Store ID 6767981980) could not be corroborated.

### The one finding that survived adversarial review

Claims about user sentiment collapsed under fact-checking. The most-cited
pro-mobile statistic ("traders spend 80% of their time on mobile") traces to the
marketing blog of a company selling mobile journals.

What survived, verified against primary sources on GitHub, is a wall of
**import-correctness defects** across free and paid journals alike: phantom
positions from partial fills, intraday flips never detected as closed ("this leads
to wrong statistics for the trading day"), exports that cannot be re-imported into
their own product, importers dying on broker column-header changes, options
imports where "the results were never correct", duplicate imports, and open trades
showing $0.00. On the category's most active project, three of five open issues
are import defects.

That is the strongest evidence in the corpus and it points at what this repository
already built. The caveat is real: these are defect reports from open-source
projects. They prove the failure mode is endemic. They do not prove paying
customers churn over it.

### What the evidence does not support

- **Privacy is not the wedge.** Demonstrated demand for local-only journaling is
  narrow and technical. Keep local-first for the structural reason — no servers,
  no on-call, no breach exposure, no marginal cost per user — not as marketing.
- **Mobile is not empty whitespace**, and "native" is not a claim available to a
  Capacitor WebView. What is true is that incumbent iPhone apps are thin and
  poorly rated.
- **Prop firms should be skipped.** The rules-engine gap has largely been filled
  by competitors, and challenge-fee affiliate revenue means being paid when users
  fail.

## Proposed wedge

> The trading journal where every number traces to a fill you can see — and every
> import can be undone.

Not private, not cheap, not mobile; those are attributes. This is the only promise
where verified market pain, the existing architecture, and a real barrier to
imitation line up. It cannot be published over a float sum and a forex hole.

## Proposed sequence

Phases are gated. Nothing after Phase 2 is worth building until Phase 2 clears.

### Phase 1 — Make the claim true (week 1)

- **Reconcile a real broker CSV against a real broker statement, line by line.**
  This has never been done in 139 commits. It is the only test that determines
  whether the wedge is a product or a slogan. (1d)
- Fix the forex fall-through; add an FX fixture. (0.5d)
- Exact-decimal `netPnl` / `grossProfit` / `grossLoss` / `profitFactor` /
  `equityCurve`; make an unknown P&L refuse rather than round to zero. Requires a
  formula version and replay evidence per `AGENTS.md`. (2d)
- Strip roadmap language from onboarding page 3, the export card, the restore
  card. (0.5d)
- Acquire a Mac and enrol in the Apple Developer Program.

### Phase 2 — Get it onto a phone (weeks 2–7)

Proposed hard rule: no commit may touch `mobile/src/**/*.ts` until the app has
launched on a physical iPhone.

- First `pod install`, `xcodebuild`, Simulator run, device run. (5–10d)
- SQLCipher, Keychain, WKWebView lifecycle, and the v4→v5 migration meeting
  reality for the first time. (10–15d)
- Store-parity test across `SessionJournalStore` and `SqliteJournalStore`. (3d)
- Switch Playwright to WebKit; it currently runs Desktop Chrome at a phone
  viewport with touch disabled. (0.5d)
- Real icon, splash, launch screen. (2d)

This is the only phase where agent leverage is roughly 1.0 or worse. Budget six
weeks, not two.

### Phase 3 — TestFlight before more features (weeks 8–9)

- 15–25 real traders. Measure exactly two things: does a new user complete an
  import plus one review in their first session, and do they review on the phone
  or only capture on it? The second answer determines whether the current product
  shape survives.
- Seed the review vocabulary with a dozen defaults first. (0.5d)
- Route the Dashboard review CTA to quick-review mode. (0.5d)
- Delete roughly 3,000 words of interface copy; put scope/exclusion/rounding
  disclosures behind one disclosure per report; remove the on-screen SHA-256;
  render timestamps in the user's time zone. (4d)

### Phase 4 — Build what the cohort asked for (weeks 10–16)

Broker CSV packs (8–10d) · charts, one bar component and one time-axis equity
curve (6–8d) · Delete All Data and unblocked restore (4d) · privacy/help/legal/
support/version (2d) · light mode (2–3d) · replace twelve `window.alert`/`confirm`
dialogs (2d) · export delivery hardening (2d).

### Proposed cuts

- The report checksum layer and its on-screen digest (~1,100 lines).
- Seven of ten reports — delete rather than generalise. This removes the eight-way
  switch and the registry problem at once.
- Attachments from v1. The archive builds one canonical JSON string at a 64 MiB
  cap, so base64 gives a paying customer a few dozen screenshots before export
  runs out of memory in WKWebView. Decide the format now — blobs on disk addressed
  by hash, exported as a ZIP, never base64-in-JSON — and build in v1.1.
- The first Hermes: 15,127 lines of the abandoned regime cockpit remain in `src/`,
  `web/`, `deploy/`, `contracts/`, `config/`, and CI still runs a Python gate
  against them on every push.
- "Continuation / focus / recovery" as a work category.

## Pricing recommendation

Requires explicit owner approval; recorded here as a recommendation only.

**Ship free with a one-time non-consumable unlock, rather than paid-upfront.**
Apple provides no trial mechanism for paid apps. A journal demands hours of data
entry before it returns value, and roughly 4.6% of App Store apps require an
upfront purchase, a falling share. Free download also makes price a variable that
can be changed monthly rather than a decision locked at launch.

**Draw the paywall on the far side of the wedge.** Import correctness *is* the
wedge and must be experienced before purchase — it is the demo. Free: import
(generic plus broker packs), manual entry, the review loop, the daily journal, the
dashboard, and export always. Paid unlock: the charted report suite, multi-account,
and later attachments.

Suggested unlock $14.99–$19.99, treated as a month-three experiment. At the Small
Business Program's 15% rate, $19.99 nets $16.99 against a competitive anchor of
$315–$891 per year. Publish a paid-major-version policy at launch.

Name and bundle identifier remain uncleared blockers; Apple does not permit the
bundle ID to change after a build is uploaded.

## Delivery risk

All 139 commits fall between 2026-07-04 and 2026-07-25. The first three days built
a different application ("Hermes V1: regime-following decision-support dashboard"),
which was reoriented on 2026-07-09 without deletion. The second product ran
sixteen days; its final act was shipping a feature rather than running the app on
a phone. The repository has been dormant for 27 days.

Four agent harnesses appear in the merged branch names (`claude/`, `codex/`,
`grok/`, `sol/`), and 40 commits are authored by an agent directly. When code is
nearly free to produce, starting becomes nearly free and finishing is the only
expensive thing left — and finishing is where agent leverage is lowest. That is
also the most economical explanation for the cloned reports, the test volume
distributed inversely to risk, the six parallel documentation narratives, and the
checksum ceremony.

Three suggested commitments, worth more than the plan itself:

1. Write a dated kill criterion into the README.
2. Delete the first Hermes.
3. Name 25 people who would install a TestFlight build. If that requires thinking,
   distribution is a larger problem than the product.

## Open questions for an unrestricted network

1. TradeZella's actual current pricing and whether it has shipped a native app.
2. App Store ratings and review counts for the native competitors.
3. App Store keyword volume for "trading journal" before the app name is fixed.
4. Whether TraderSync's iOS app is gated to its highest tier.
