# Hermes Journal production game plan

Status: proposed for owner approval · 2026-07-30

This plan turns the current mobile vertical slice into a production iPhone
product and a testable business. It is intentionally narrower than literal
TradeZella parity. Pricing, licensing, destructive deletion semantics, financial
claims, App Store submission, and public release remain human decisions.

## Executive decision

**Proceed, but hold paid launch and freeze new report families.**

Hermes already has a strong deterministic core: immutable executions, exact
decimals, FIFO trade projection, stock/ETF manual and generic-CSV capture,
versioned trade and daily reviews, a versioned Local Playbook Library,
evidence-linked reports, export/empty-journal restore, and unusually deep
browser tests. The product is not production-ready because its most important
claims have not been proved on iPhone and the paid Core still lacks complete
data ownership, native activation, release packaging, and market validation.

The launch position should not be “TradeZella, but cheaper.” Native, local,
private, and inexpensive trading journals already exist. Hermes should own a
narrower promise:

> **Your private trading process, with receipts.** Every observation links back
> to the fills, reviews, rules, and playbook version that produced it.

The product loop is:

```text
plan
  → immutable execution evidence
  → reconciled import receipt
  → one-thumb trade review
  → session reflection
  → evidence-linked weekly review
  → explicit playbook revision
```

Privacy and lower cost support this loop; they are not the moat.

## Authoritative current state

| Area | Evidence on 2026-07-30 | Decision |
|---|---|---|
| GitHub release state | `origin/main` is `f7e29292161676605ef151d0ef066fba4c720c37`; hosted CI run `30183302962` passed. There are no releases, tags, or open issues. | Treat `main` as shipped source, not as a released app. |
| Pending reviewed work | Local branch `codex/hermes-beta-readiness` adds `6b22526` (reflection-aware closeout) and `7cf19fa` (process-only Weekly Review), 4,984 insertions across 32 files. It is not on GitHub. | Preserve it, but do not call it shipped. Reconcile it only after scope and bundle review. |
| Linux/browser verification | At `7cf19fa`: TypeScript passed; boundary 2/2; integrity 130/130; unit 986/986; Playwright 150/150; production dependency audit clean; iOS copy verifier 8/8. | Strong deterministic/browser evidence. |
| CI and dependency posture | The comment-triggered OpenCode workflow permits the job to request a GitHub OIDC JWT and passes an API key to a mutable `@latest` action. It has no trusted-caller check. The full developer-tool audit also has fixable high/moderate transitive findings even though the production-only audit is clean. | Release blocker; change the secret boundary only with explicit owner approval. |
| Bundle | Largest pending app chunk is 486,612 of the 500,000-byte contract. | Restore headroom before more feature UI. |
| Native iOS | CocoaPods lock/workspace, Xcode build, Simulator, physical iPhone, SQLCipher/Keychain runtime, Files, lifecycle, VoiceOver, Dynamic Type, and native restore are NOT RUN. | Primary release blocker. |
| Data ownership and recovery | Export is unencrypted JSON; restore is empty-journal-only; attachment catalog is empty; Delete All Data is unavailable. CSV commit/rollback paths do not yet prove every response-loss retry. Manual safe recovery can also convert a deterministic changed-command conflict into duplicate success because its recovery evidence is not revision-bound. | Paid-Core promise is incomplete; resolve the response-loss defects in M0 and the ownership surface before native beta. |
| Native dependency surface | The pinned SQLite plugin exposes an unused native HTTP download bridge and database-path output. | Remove, wrap, or explicitly accept only after binary/device evidence. |
| Release package | Working name and bundle ID are provisional; icons are generated; app privacy file, reviewed Pod lock/workspace, support/privacy URLs, App Store metadata, and TestFlight evidence are absent. | App Store blocker. |
| Business | The repository is public and MIT licensed. The proposed one-time Core and `$9.99` amount are unapproved hypotheses. | Owner must decide the IP and revenue model before commercial launch. |

The current readiness rating remains approximately **5/10**: the application
logic is unusually mature for its age, while native, product, and business
evidence remain early.

## Product boundary

### Paid Core target

- Adult, phone-first stock and ETF traders.
- Manual fills plus a small number of excellent broker CSV packs.
- Immutable fill provenance, exact reconciliation, rollback, and explainable
  duplicate handling.
- Multi-account trade review, daily reflections, versioned playbooks, and
  deterministic reports with evidence links.
- Offline encrypted journal, user-controlled backup/restore/deletion, and
  bounded screenshots.
- No account, broker credentials, advertising, tracking, order placement,
  market prediction, or investment recommendation.

### Not in the first paid release

- Hundreds of broker connections or credentialed auto-sync.
- Options, futures, forex, or crypto without explicit contract and fixture work.
- Tick replay, licensed market history, or generalized backtesting.
- Hosted multi-device sync.
- Generic AI chat, recurring AI credits, public leaderboards, mentors, or
  community moderation.
- Android before iOS contracts and release behavior are stable.
- Additional report families that do not close a measured beta need.

## Owner decisions required before implementation expands

### D1 — commercial source and license

The public MIT repository lets others copy, modify, and commercially sell the
code. That can be an intentional open-source distribution strategy, but it is
not an application-code moat.

Recommended default: keep the current history intact while the owner obtains
legal advice and chooses one of:

1. public MIT with the moat in brand, distribution, trust, and optional hosted
   services;
2. private/proprietary mobile development from a clearly chosen future point;
3. a reviewed dual-license or source-available model.

Do not remove rights from already published MIT revisions or change repository
visibility/licensing by assumption.

### D2 — revenue model

The current one-time paid Core is a paid utility, not recurring SaaS. It can be
the right trust-preserving launch model, but the price must cover Apple fees,
taxes, refunds, maintenance, support, and annual program costs.

Recommended default:

- validate a one-time complete local Core;
- do not configure or promise `$9.99` yet;
- test willingness to pay through interviews and landing-page cells approved by
  the owner;
- consider Connect only after retention and paid demand prove that recurring
  backup/sync or read-only aggregation can fund its continuing costs.

Apple currently advertises a 15% commission for qualifying Small Business
Program participants; eligibility and enrollment must be confirmed rather than
assumed.

### D3 — first cohort and broker formats

Choose one tightly defined beta cohort and its first two or three stock/ETF
broker exports. Generic mapping remains the fallback. Do not choose broker packs
from market-share guesses; recruit testers first and use anonymized,
rights-cleared fixtures.

### D4 — native and release resources

Confirm access to:

- a Mac capable of current Xcode;
- Xcode 26 or later and the iOS 26 SDK required for current App Store uploads;
- an enrolled Apple Developer account and physical supported iPhone;
- a cleared product name, domain, bundle ID, icon, support URL, and privacy URL.

No App Store record or build upload should use the provisional identity.

### D5 — CI secret and supply-chain remediation

The existing comment-triggered workflow combines a mutable third-party action,
an API secret, permission to request a GitHub OIDC JWT, and no trusted-caller
check. The OIDC permission is not itself cloud-resource write authority; the
external token-exchange trust policy is not evidenced here. Changing this
boundary is security-sensitive. The owner must explicitly approve a narrowly
scoped disposition of `remove from the default branch` or `retain for a separate
security design`. Ordinary CI action pins and a lockfile-only developer-audit
repair remain normal, reversible M0 maintenance. Do not rotate, revoke, or
expose any credential in repository output.

## Delivery sequence

| Milestone | Goal | Exit gate |
|---|---|---|
| M0 — feature freeze and branch reconciliation | Establish one truthful beta scope, preserve pending work, restore maintainability, dependency trust, and bundle headroom. | Owner decisions recorded; pending commits explicitly merged, revised, or held; runtime and developer audits pass; CI actions and secret boundaries are approved and pinned; largest app-shell chunk has meaningful headroom; hosted CI is green; release backlog exists. |
| M1 — native truth | Prove the existing journal on current Apple tooling and hardware. | Reviewed CocoaPods lock/workspace; Xcode build; Simulator and physical-iPhone evidence; SQLCipher/Keychain, schema v4→v5, Files, lifecycle, accessibility, and dependency-surface gates pass. |
| M2 — complete local ownership | Make the paid Core’s privacy and recovery promise true. | Verified Delete All Data; backup/restore/continued-write; bounded attachments; exact cleanup; accurate backup and encryption copy. |
| M3 — activation and trusted import | Get a new target user to one trusted review quickly. | Native Files/Share Sheet; safe remembered defaults; chosen broker packs; first-review and import-reconciliation usability gates pass. |
| M4 — retention loop and beta evidence | Turn review into a measured habit without rewarding trading. | Weekly-review readiness, opt-in local reminders, content-free measurement receipt, and four-week retention evidence. |
| M5 — release package | Produce a reviewable TestFlight candidate. | Final brand/assets, privacy manifest/report, SDK inventory, privacy/support/legal surfaces, export-compliance decision, archive, screenshots, metadata, and support runbook. |
| M6 — paid release | Ship only after value, safety, and economics are evidenced. | Twenty representative activated testers, crash/data-integrity gates, retention and willingness-to-pay gates, owner-approved price/claims, and human App Store submission approval. |

## M0 — feature freeze and branch reconciliation

1. Stop adding derived reports until M1–M4 evidence identifies a real gap.
2. Review the two unpublished commits as product choices:
   - retain Reflection-Aware Session Closeout because it strengthens the core
     habit loop;
   - retain Weekly Review only if it becomes a clear, Dashboard-reachable
     process observation rather than another report the user must interpret.
3. Add an eager, route-oriented Rollup split so no emitted JavaScript chunk is
   pinned near the 500,000-byte ceiling. Preserve first-use offline Reports;
   runtime lazy loading waits for an explicit offline-cache design.
4. Reduce central ownership in `mobile/src/ui/app.ts` and
   `mobile/src/adapters/sqlite/sqlite-journal-store.ts` only along feature
   boundaries required by this work; do not rewrite the ledger or adopt a new UI
   framework.
5. Create a small GitHub milestone backlog from M1–M6. Each issue must name its
   owner decision, acceptance evidence, native/browser boundary, and dependencies.
6. Separate or clearly quarantine legacy Python/server configuration so a mobile
   contributor is not prompted for obsolete market-data or cloud-AI credentials.
7. Add dependency-update ownership and decide whether a repository ruleset
   should require the existing CI while preserving the fleet’s approved direct-
   main workflow.
8. Pin the ordinary CI actions and clear the fixable full developer-tool audit
   findings. For D5, remove the OpenCode lane from the default branch or hold it
   for a separate security design; its outer action pin is insufficient because
   the pinned composite still downloads mutable nested code.
9. Repair manual, CSV-commit, and CSV-rollback response-loss recovery against
   exact immutable operation identities before carrying those paths into the
   native candidate.

Exit criteria:

- no unexplained local Hermes branches or duplicate active handoffs;
- current beta scope lists every included and omitted paid-Core behavior;
- pending product code passes the full Linux gate and hosted CI at its exact SHA;
- production and developer-tool dependency audits pass, and the approved CI
  secret boundary is reproducible from pinned sources;
- every emitted JavaScript chunk is at most 300,000 raw bytes, while first-use
  offline Reports and the total eager-load behavior remain unchanged;
- no release claim depends on browser-only evidence.

## M1 — native truth

Use `MAC_HANDOFF.md` as the executable checklist, not as evidence by itself.

Required rows:

- `npm ci`, full TypeScript/unit/integrity/browser gate, bundle copy, and drift
  verification on the exact candidate SHA;
- CocoaPods resolution with reviewed `Podfile.lock`, `App.xcworkspace`, and
  generated phases;
- Xcode 26+ compile/test with iOS 26 SDK;
- Simulator and physical-iPhone install, cold launch, airplane-mode launch,
  background/foreground, interruption, force quit, restart, app update, and two
  scenes;
- SQLCipher encryption and integrity, random Keychain secret persistence,
  missing-Keychain failure, reinstall, backup behavior, and schema v4→v5
  retained-data/interrupted migration;
- VoiceOver order/announcements, Dynamic Type, hardware and software keyboards,
  orientation, safe areas, reduced motion, and 320/421-point layouts;
- native Files export, reopen, empty-device restore, continued write, and exact
  re-export digest equality;
- network and console inspection that resolves the SQLite HTTP bridge and path
  output before any “no native network capability” claim.

Apple requires App Store uploads to be built with Xcode 26 or later using the
iOS 26 SDK as of April 28, 2026.

## M2 — complete local ownership

Deletion is destructive and requires a separately approved design before
implementation.

Required contracts:

- Delete All Data covers the SQLite database, Keychain secret, attachments,
  beta metrics, temporary/export artifacts owned by the app, interrupted
  deletion, response loss, relaunch, and a verification receipt.
- CSV commit and rollback return durable operation receipts so an exact-command
  retry after response loss proves the prior outcome without duplicating or
  misclassifying data.
- Attachment capture has explicit quota, type/size validation, cancellation,
  duplicate/orphan behavior, export, restore, and deletion.
- Export UI continues to disclose that the portable JSON is unencrypted unless
  an approved encrypted archive format is added.
- Restore remains fail-closed and proves state/report digest equality, migration,
  continued writing, and exact retry behavior.
- More and Settings expose complete data management, privacy, help, disclaimer,
  version, and support surfaces.

Exit: every paid-Core field and file can be exported, restored, and deleted with
positive native evidence.

## M3 — activation and trusted import

First-launch choice:

1. Import a broker CSV.
2. Enter one fill.
3. Explore the fictional demo.

Implementation priorities:

- accept Files and Share Sheet handoff directly into the existing preview;
- explicitly confirm and safely reuse account, time zone, and currency defaults;
- shorten the common manual stock/ETF flow without weakening exact review or
  allowing binary floating-point values;
- ship the cohort’s first broker formats behind the generic mapping core;
- show the existing reconciliation receipt in plain language and route directly
  to the first exact review;
- keep rejected rows, duplicates, corrections, and rollback visible.

Usability gates:

- at least 4 of 5 manual-entry testers and 4 of 5 CSV testers reach an exact
  linked review without facilitator correction;
- median install/first-foreground to first saved review is under three minutes;
- median repeat review is under 60 seconds;
- at least 80% of tester-confirmed successful imports reconcile with execution
  count and cash P&L under the blueprint’s named denominator.

## M4 — retention loop and measurement

The loop should surface one useful process observation, not another dense menu:

- Dashboard announces **Weekly review ready** only when its fixed cohort is
  available.
- The review states sample size, date/session scope, exclusions, comparison,
  and exact contributing evidence.
- Insufficient history never asks the user to trade more.
- Local reminders are opt-in, content-free, user-scheduled, and about pending
  review/reflection or backup—not trading, profit, risk, or streak pressure.
- Any later AI can summarize deterministic evidence with citations; it never
  calculates metrics, predicts markets, or recommends a trade.

Before TestFlight cohort measurement, implement the blueprint’s opt-in,
content-free local beta receipt. It must exclude tickers, accounts, brokers,
prices, quantities, balances, P&L, filenames, screenshots, notes, tags,
playbooks, and journal content. MetricKit, interviews, and willingness-to-pay
evidence stay separate sources.

Exit:

- at least 50% of activated testers save a review during days 22–28;
- crash-free foreground sessions are at least 99.5%;
- there is no confirmed corruption or unexplained data loss;
- the beta receipt independently reproduces every reported product denominator.

## M5 — TestFlight release package

Complete:

- final cleared name, trademark/domain review, bundle ID, icon, splash, and
  original App Store assets;
- app-level `PrivacyInfo.xcprivacy`, Xcode privacy report, third-party SDK
  inventory/signatures, accurate App Store privacy answers, and public privacy
  URL;
- in-app privacy/help/disclaimer/support surfaces and support response runbook;
- SQLCipher export-compliance determination by the owner and appropriate expert;
- age rating, category, description, keywords, screenshots, review notes,
  version/build scheme, archive validation, crash-symbol handling, and TestFlight
  instructions;
- exact binary/network inspection that agrees with public privacy claims.

Apple requires privacy-practice information for the app and integrated
third-party code. Capacitor is on Apple’s list of SDKs requiring privacy
manifest/signature handling, so the Xcode-generated privacy report is a release
artifact, not optional paperwork.

## M6 — paid release and business gate

Do not infer demand from passing tests or TestFlight installs.

Paid-release evidence:

- at least 20 representative phone-first stock/ETF traders complete onboarding,
  a real manual/CSV session, and a saved review;
- day-22–28 review retention meets the M4 gate;
- at least 30% of interviewed active testers would be very disappointed to lose
  Hermes;
- willingness-to-pay evidence supports the owner-approved price test;
- no confirmed ledger corruption or unexplained data loss;
- support hours, refund assumptions, Apple proceeds, annual fixed costs, and
  update burden fit an owner-approved forecast;
- privacy, financial, comparative-marketing, license, and App Store decisions
  receive human approval.

Post-launch, measure product-page conversion, refunds, review retention, backup
success, crash-free sessions, and support burden. Do not measure or optimize user
returns.

## Competitive checkpoint

TradeZella remains the broad-suite benchmark at its July 2026 official price
points, but the direct mobile field is more relevant to Hermes:

- Kyra already markets native, no-account, on-device behavioral insights,
  iCloud, Face ID, CSV, Shortcuts, and Action Button support.
- AccuTrader, TradeJournalPro, Trading Journal Pro, Trade Buddy, and AlphaTrades
  already occupy inexpensive native/private/lifetime-price territory.
- TraderSync, TradesViz, SuperTrader, Tradervue, and Edgewonk supply broader
  analytics, integrations, replay, psychology, or coaching at higher recurring
  prices.

Therefore:

- do not headline “cheap,” “native,” or “private” as unique;
- lead with traceable process evidence, versioned playbook meaning, import
  reconciliation, and a fast session-closeout loop;
- reverify competitor prices, entitlements, ratings, and App Store availability
  immediately before comparative copy;
- never copy competitor trade dress, copy, assets, screenshots, or identity.

## Sources

Repository:

- [Product and technical blueprint](PRODUCT_BLUEPRINT.md)
- [iOS roadmap](IOS_ROADMAP.md)
- [Local ledger contract](LOCAL_LEDGER.md)
- [Mac/iPhone acceptance handoff](MAC_HANDOFF.md)
- [Competitive analysis](COMPETITIVE_ANALYSIS.md)
- [M0 execution packet](M0_EXECUTION_PACKET.md)

Current external requirements and market evidence:

- [Apple upcoming requirements](https://developer.apple.com/news/upcoming-requirements/)
- [Apple App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/)
- [Apple app privacy details](https://developer.apple.com/app-store/app-privacy-details/)
- [Apple App Store Connect privacy guidance](https://developer.apple.com/help/app-store-connect/manage-app-information/manage-app-privacy)
- [Apple third-party SDK requirements](https://developer.apple.com/support/third-party-SDK-requirements/)
- [Apple export-compliance overview](https://developer.apple.com/help/app-store-connect/manage-app-information/overview-of-export-compliance)
- [Apple Small Business Program](https://developer.apple.com/app-store/small-business-program/)
- [TradeZella pricing](https://www.tradezella.com/pricing)
- [TradeZella supported brokers and platforms](https://help.tradezella.com/en/articles/10055421-list-of-supported-brokers-and-platforms)
- [TraderSync pricing](https://tradersync.com/pricing/)
- [TradesViz pricing](https://www.tradesviz.com/pricing/)
- [Tradervue pricing](https://www.tradervue.com/site/pricing/)
- [Edgewonk pricing](https://edgewonk.com/pricing)
- [SuperTrader App Store listing](https://apps.apple.com/us/app/supertrader-trading-journal/id1601101836)
- [Kyra App Store listing](https://apps.apple.com/us/app/kyra-trading-journal-pnl/id6762421856)

## Immediate next action

Owner answers D1–D5. Then Stage 0 opens the M0 implementation slice:

1. reconcile the two pending habit-loop commits;
2. repair the three exact-command response-loss paths;
3. split the eager bundle by ownership without weakening first-use offline use;
4. apply the explicitly approved CI/dependency hardening;
5. publish the exact beta scope and M1–M6 GitHub backlog;
6. run the full Linux gate and exact-head hosted CI;
7. hand the result to Codex for the one risk-scaled cross-agent review, then
   obtain human sign-off for any RED item before starting M1 on a Mac.

No price, license, destructive deletion flow, App Store record, upload, or
public release is authorized by this plan.
