# Hermes M0 execution packet

Status: review-ready · owner-gated · 2026-07-30

This packet translates
[the production game plan](PRODUCTION_GAME_PLAN.md) into the smallest ordered
implementation milestone that can produce a truthful native-beta candidate.
It is written for the current Stage 0 lane (`kimi` or `claude-code`), followed
by one risk-scaled Codex cross-agent review and human sign-off for any RED
boundary. It does not authorize a push, merge, security boundary change, price,
license change, deletion feature, App Store action, or public release.

## M0 decision

M0 is a **correctness and maintainability milestone**, not a feature milestone.
The candidate keeps the two unpublished habit-loop commits, freezes new report
families, repairs one manual revision-proof defect and two CSV response-loss
gaps, restores bundle headroom without weakening offline behavior, and closes
the reversible developer-tool and ordinary-action pinning gaps. D5 separately
decides the OpenCode workflow's security boundary.

Success is one exact candidate SHA with:

- a changed manual command never reconciles as duplicate success, while
  CSV-import and CSV-rollback response loss never becomes false success or
  false failure;
- every emitted JavaScript chunk at or below 300,000 raw bytes;
- first-use Reports still working after the browser goes offline;
- production and full developer dependency audits passing;
- ordinary GitHub Actions pinned by full commit SHA;
- the OpenCode workflow removed, or still held behind a separately approved
  design that runs no mutable code with secrets;
- the full Linux/browser/iOS-copy gate and hosted CI green at the same SHA; and
- a structured handoff to Codex, with human sign-off for any RED item.

Passing M0 proves serialized TypeScript/SQL.js and browser behavior. It does
**not** prove a native bridge, two scenes, CocoaPods, Xcode, SQLCipher, Keychain,
lifecycle, accessibility, Files, restore, or physical-iPhone behavior.

## Frozen baselines

| Item | Exact baseline | Treatment |
|---|---|---|
| Public GitHub `main` | `f7e29292161676605ef151d0ef066fba4c720c37` | Truth for published source; do not call it an app release. |
| Pending habit-loop candidate | `7cf19fa210321cee2927e4e0a9291f96534067fb` | Local only; contains the two commits below. |
| Reflection-aware closeout | `6b22526` | Retain. It closes the plan → reflection → review loop. |
| Evidence-linked Weekly Review | `7cf19fa` | Retain its deterministic evidence model; freeze further report families. Dashboard readiness belongs to M4 validation. |
| Browser evidence at pending head | TypeScript passed; boundary 2/2; integrity 130/130; unit 986/986; Playwright 150/150; bundle verifier 6/6; iOS sync verifier 8/8. | Claims to re-run after every M0 slice; not native evidence. |
| Largest current chunk | 486,612 / 500,000 raw bytes | Replace the ceiling with a 300,000-byte per-chunk contract. |
| Full dependency audit | 2 high and 1 moderate development-tool findings | Fix in the lockfile and gate the full tree. Production-only audit already passes. |

The pending worktree must be clean before Stage 0 copies or cherry-picks
anything. Unrelated dirty Hermes clones are out of scope and must remain
untouched.

## Owner gates

M0 may be discussed and reviewed now. Implementation starts only after the
owner explicitly says to proceed.

| Gate | Needed for M0? | Default while unanswered |
|---|---|---|
| D1 — future source/license | No code decision in M0 | Keep public MIT history and repository visibility unchanged. |
| D2 — revenue model/price | No code decision in M0 | Keep `$9.99` and one-time Core as unapproved hypotheses; configure no commerce. |
| D3 — first cohort/brokers | Only for the later activation backlog | Add no broker-specific parser or unsupported asset class. |
| D4 — Mac, Xcode, developer account, device, identity | Required for M1, not Linux M0 | Record missing resources; create no App Store record or provisional public identity. |
| D5 — OpenCode secret/OIDC/App boundary | Only for C3 | Record exactly `remove from default branch` or `retain for separate design`. Ordinary lock refresh and action pins are reversible M0 maintenance. |

If D5 selects retention, stop C3 and write a separate security design. An outer
action SHA alone is not an acceptable exit.

## Branch and commit disposition

M0 is long-running and contains correctness plus security-sensitive work, so a
temporary isolated branch is justified even though Hermes normally ships
verified work directly to `main`.

1. In the chosen Stage 0 agent's own clone, fetch and verify
   `origin/main == f7e29292161676605ef151d0ef066fba4c720c37`.
2. Create `kimi/hermes-m0` or `claude-code/hermes-m0` from that exact commit.
3. Fetch the local reviewed source and cherry-pick `6b22526`, then `7cf19fa`,
   preserving their order and messages:

   ```bash
   git fetch /home/kevin-lee/ai-workspace/codex/hermes-beta-readiness \
     codex/hermes-beta-readiness:refs/remotes/codex/hermes-beta-readiness
   git cherry-pick 6b22526 7cf19fa
   ```

4. Confirm the resulting tree matches local candidate `7cf19fa` before editing:

   ```bash
   git diff --exit-code 7cf19fa --
   git status --short
   ```

5. Make the following new commits independently reviewable:

   ```text
   fix: bind manual recovery to the prepared revision
   fix: reconcile csv commit and rollback after response loss
   build: split mobile chunks by ownership
   chore: close mobile toolchain audit findings
   ci: pin ordinary actions
   ci: remove unapproved opencode workflow               # D5: remove
   docs: freeze the native beta scope and backlog
   ```

Do not squash the two retained product commits into the recovery fixes. Do not
push the branch until its local acceptance gate is green. A pull request is
optional; the isolated branch, exact-SHA Codex review, and any required human
sign-off are the actual gates.

## Execution order

```text
owner authorizes M0 and records D5 as remove or retain
  → reconcile the two pending commits
  → manual exact-revision recovery
  → CSV commit exact-revision recovery
  → CSV rollback idempotence
  → eager ownership-based bundle split
  → dependency repair and ordinary action pins
  → D5 OpenCode disposition
  → beta-scope and issue drafts
  → full local gate
  → hosted CI at exact SHA
  → Codex cross-agent review
  → human sign-off for any RED/security item
```

Do not parallel-edit `journal-store.ts`, either store adapter, or `app.ts`.
Those files intersect the recovery slices and must be sequenced.

## Work packet A — exact operation recovery

### A1. Manual entry: never turn a changed command into success

#### Reproduced defect

`PreparedManualExecution.revision` binds the submission ID and canonical
command. SQLite compares that revision correctly, but the application's current
recovery surface is the revision-free `UnacknowledgedManualExecution` startup
summary. `commitManualSafely` catches every error and later accepts any matching
submission ID.

The following currently returns `duplicate` even though the second command is
different:

```text
commit submission S at price 100
commit submission S at price 101 → execution_changed
commitManualSafely(S at price 101) → false duplicate success for price 100
```

#### Required contract

- A `JournalManualExecutionError` is deterministic and escapes immediately; it
  is never retried or converted to success.
- Unknown transport/bridge failure may retry the **same prepared command** once.
- Add a separate store exact-evidence operation that accepts and reverifies the
  full frozen `PreparedManualExecution`; keep the revision-free startup summary
  DTO and its known-committed continuation semantics unchanged.
- Reconciled success requires both `submissionId` and `revision` to match the
  frozen prepared command.
- A legacy record without revision is not proof for reconciling that specific
  prepared command. Return typed uncertain status for that save; do not
  invalidate separate proof that an execution is already ledger-owned.
- Session-store exact evidence persists across its portable payload with
  explicit backward-compatibility behavior; never derive a missing revision
  from display fields.
- The ledger remains unchanged after a changed-command conflict.

#### Expected file set

- `mobile/src/application/journal-application.ts`
- `mobile/src/application/journal-store.ts`
- `mobile/src/adapters/session-journal-store.ts`
- `mobile/src/adapters/sqlite/sqlite-journal-store.ts`
- `mobile/src/adapters/session-journal-restore.ts` and its payload compatibility
  tests
- the corresponding application, session-adapter, SQLite-adapter, restore, and
  browser tests

The SQLite `manual_execution_submissions` record already stores
`revision_sha256` and `command_json`; no SQLite migration is expected. The
session payload must preserve new exact evidence across export/restore without
changing `UnacknowledgedManualExecution`. If its strict format requires a
payload-version change, make that compatibility patch explicit and stop for
review rather than weakening session/SQLite parity.

#### Acceptance cases

Mutation-test every field in `ManualExecutionRevisionInput`, including
submission ID, account, time zone, currency, symbol, asset class, side,
position effect, quantity, price, fee, `feeMinor`, `minorUnit`, `enteredAt`,
`executedAt`, and `occurredAtUs`:

1. exact committed command plus lost response reconciles to one execution;
2. same submission ID with any changed canonical field rejects;
3. a deterministic conflict makes exactly one store call;
4. pre-commit unknown failure retries the frozen command once;
5. two unknown outcomes plus no exact evidence return typed uncertain status;
6. session and SQLite adapters produce the same result; and
7. `mobile/e2e/manual-execution.spec.ts` proves the form cannot capture a fresh
   command while the prior command is uncertain.

### A2. CSV commit: prove the receipt or stay uncertain

#### Reproduced defect

Both stores make an exact import replay idempotent, but
`JournalApplication.commitCsv` is one-shot. A native transaction can commit and
then lose its response. The UI treats that as ordinary failure and re-enables
capture, even though the ledger already contains one receipt and execution.

#### Required contract

- Add a `commitCsvSafely` application path that holds one frozen
  `PreparedCsvImport`.
- A deterministic `JournalImportError` escapes without retry.
- Unknown failure retries the exact frozen command once.
- A read-only store operation accepts and reverifies the full frozen
  `PreparedCsvImport`. SQLite derives identity from account, source, raw-input
  hash, parser, mapping, time zone, and currency because it does not persist the
  prepared revision directly.
- The evidence read returns exactly one coherent active match or fails closed;
  zero or multiple matches do not prove success.
- Exact evidence returns `duplicate`; absent or changed-revision evidence never
  proves success.
- An exact historical receipt that is already rolled back returns typed
  `rolled-back` evidence, never an active `duplicate` continuation. A renamed
  source is a changed identity.
- If two attempts and read-only reconciliation cannot prove status, return a
  typed uncertain result. Pending uncertain state must survive rerender and
  route-away/back; the import UI stays locked to exact retry/status checking and
  may not read, map, or prepare a new file.

A minimal store boundary accepts the complete command and returns:

```text
verified prepared identity + receipt + coherent ledger
```

The adapter owns that atomic/coherent read; the UI must not infer it by scanning
display receipts.

#### Expected file set

- `mobile/src/application/journal-application.ts`
- `mobile/src/application/journal-store.ts`
- `mobile/src/adapters/session-journal-store.ts`
- `mobile/src/adapters/sqlite/sqlite-journal-store.ts`
- `mobile/src/ui/import-tool.ts`
- `mobile/src/ui/app.ts`
- `mobile/src/ui/dashboard-import-continuation.ts`
- `mobile/src/application/journal-application.test.ts`
- both adapter suites
- `mobile/e2e/dashboard-import-continuation.spec.ts`
- `mobile/e2e/import-receipt-detail.spec.ts`

#### Acceptance cases

1. post-commit response loss proves one receipt and one execution;
2. pre-commit unknown failure retries once and commits once;
3. deterministic preview/revision conflict is not retried;
4. changed revision cannot claim the earlier receipt;
5. repeated unknown status performs no second `File.text()`, picker read,
   application-level `prepareCsv`, or remapping; store-boundary reverification
   of the frozen raw input remains mandatory;
6. fresh capture is disabled until proof or explicit non-commit is known; and
7. route-away/back and rerender cannot expose fresh capture while uncertain;
8. zero/multiple matches, an already-rolled-back receipt, and a renamed source
   follow their fail-closed typed outcomes; and
9. session/SQLite results and receipt cardinality match.

### A3. CSV rollback: make the terminal operation idempotent

#### Reproduced defect

Rollback commits atomically, but both adapters reject the exact retry as
“missing or already rolled back.” If the first response is lost, the UI reports
failure even though the receipt is rolled back and its executions are gone.

#### Required contract

- Treat `receiptId` as the terminal operation's idempotency key.
- Define an `ImportRollbackResult` containing outcome
  (`rolled-back | already-rolled-back`), `receiptId`, and a coherent current
  ledger; the application maps that ledger to its workspace snapshot.
- The first rollback records the immutable reason and returns `rolled-back`.
- Any retry for the same receipt—including one with a different reason—returns
  `already-rolled-back` and preserves the first reason because reason is not
  part of operation identity.
- Replay never inserts another rollback audit record, void successor, or
  projection generation, and never changes the first reason.
- A nonexistent receipt remains a deterministic error.
- Unknown failure retries once, then uses read-only receipt-state evidence.
- While status is uncertain, review/rollback controls stay disabled. After
  proof, refresh and focus the rolled-back receipt state.

No SQLite migration is expected: the schema already enforces one rollback row
per receipt. The session adapter currently discards the reason; add explicit
session rollback state and versioned restore compatibility so adapter parity
does not silently weaken the immutable-reason contract.

#### Expected file set

- `mobile/src/application/journal-application.ts`
- `mobile/src/application/journal-store.ts`
- both store adapters
- `mobile/src/adapters/session-journal-restore.ts` and payload compatibility
  tests
- `mobile/src/ui/app.ts`
- application and adapter parity tests
- `mobile/e2e/import-receipt-detail.spec.ts`

#### Acceptance cases

1. lost first response plus retry succeeds as `already-rolled-back`;
2. SQLite retains exactly one `import_rollbacks` row;
3. a controlled fresh fixture adds exactly one new void successor per
   exclusively owned active execution;
4. replay adds zero rollback rows, void/head versions, projection generations,
   or active-count changes;
5. pre-commit failure leaves the receipt active and retryable;
6. a different second reason returns `already-rolled-back` without mutating the
   first;
7. concurrent double-tap and lost-response retries remain single-effect;
8. route-away/back cannot expose a stale active rollback action while status is
   uncertain; and
9. session and SQLite stores agree, including reason persistence.

## Work packet B — restore bundle headroom without weakening offline use

Do not runtime-lazy-load Reports in M0. A browser contract deliberately goes
offline before its first Reports navigation. A new first-use network chunk
would weaken that invariant, while native WebView asset behavior has not yet
been proved on device.

### Required implementation

In `mobile/vite.config.ts`, add a deterministic Rollup `manualChunks` function
using normalized module paths:

- `reports` owns `reports-view.ts` plus these ten subordinate views:
  `account-review-coverage-view.ts`, `direction-mix-view.ts`,
  `emotion-patterns-view.ts`, `evidence-linked-weekly-review-view.ts`,
  `mistake-patterns-view.ts`, `opening-weekday-mix-view.ts`,
  `review-session-coverage-view.ts`, `setup-performance-view.ts`,
  `symbol-breakdown-view.ts`, and `tag-patterns-view.ts`;
- `mobile/src/ui/startup.ts` returns `undefined` before the general UI rule so
  the synchronous startup/recovery surface stays in the entry rather than
  pulling application UI evaluation ahead of database creation;
- other `mobile/src/ui/` modules map to `ui`;
- `mobile/src/core/`, `mobile/src/application/`, and `mobile/src/data/` map to
  `domain`; and
- adapters and vendor modules remain under Vite/Rollup ownership.

In `mobile/scripts/verify-mobile-bundle.mjs`, change the hard limit from
500,000 to 300,000 raw bytes and update its unit tests.

A read-only build of that policy at `7cf19fa` measured:

| Chunk | Raw bytes | Gzip bytes |
|---|---:|---:|
| `domain` | 272,650 | 61,664 |
| `ui` | 223,464 | 56,364 |
| `reports` | 168,047 | 35,865 |
| entry | 74,422 | 20,997 |
| native SQLite store | 126,145 | 30,053 |

The largest chunk falls 44.0%, from 486,612 to 272,650 bytes. Total eager bytes
stay essentially flat, so M0 must not claim a startup-performance improvement.
This is an ownership and regression-headroom change.

### Acceptance

```bash
cd mobile
npm run typecheck
npm run test:bundle
npm run build
npm run verify:bundle
npm test -- src/ui/reports-view.test.ts \
  src/ui/review-clear-plan-check-continuation.test.ts
npm run test:e2e -- e2e/mobile-shell.spec.ts \
  e2e/reports-navigation.spec.ts \
  e2e/evidence-linked-weekly-review.spec.ts \
  e2e/review-clear-plan-check-continuation.spec.ts
npm run ios:copy
npm run verify:ios-sync
```

Require every emitted JavaScript chunk to be at most 300,000 raw bytes. Reports
must still open when offline before first navigation. Route announcements,
exact-target focus, continuation rollback, and report fingerprints must remain
unchanged. Add a bundle-topology assertion: the built entry dynamically imports
`ui` and statically imports neither `ui` nor `reports`; `ui` may statically
import `reports` to preserve first-use offline Reports after application
startup. `verify:ios-sync` must prove `ios/App/App/public` exactly matches the
new `dist-mobile`, includes every new chunk, and contains no stale superseded
chunk.

True runtime lazy loading is a later design. It requires extracting the
Dashboard plan-adherence card, decoupling the review-clear continuation,
deduplicating/resetting the async module promise, guarding stale navigation
completion, and establishing an explicit browser offline-cache strategy.

## Work packet C — supply-chain remediation

C1 and C2 are reversible developer maintenance covered by normal M0
authorization. C3 changes the OpenCode secret/OIDC/App boundary and requires D5
to record exactly `remove from default branch` or `retain for separate design`.

### C1. Lockfile-only developer-tool repair

The production audit is clean. The full audit currently reports:

| Package | Current | Severity | Fixed floor | Dependency path |
|---|---:|---|---:|---|
| `brace-expansion` | 5.0.7 | high | 5.0.8 | `@capacitor/cli` → `rimraf` → `glob` → `minimatch` |
| `postcss` | 8.5.16 | high | 8.5.18 | `vite` |
| `tar` | 7.5.19 | moderate | 7.5.21 | `@capacitor/cli` |

All fixed floors fit the current parent ranges. Do not add overrides or change
`mobile/package.json`. Run:

```bash
cd mobile
node --version
npm --version
npm audit fix --package-lock-only --ignore-scripts
npm ci
npm explain brace-expansion postcss tar
npm audit --audit-level=moderate
npm audit --omit=dev
git diff --exit-code HEAD -- package.json
```

At review time on 2026-07-30, the lock-only result selected
`brace-expansion@5.0.9`, `postcss@8.5.25`, `tar@7.5.22`, and compatible
`nanoid@3.3.16`. Review the live lock diff rather than assuming those selections
remain current. Only vulnerable nodes and necessary compatible collateral may
move.

Replace the CI production-only audit with
`npm audit --audit-level=moderate`; optionally retain the production-only audit
as a separately named evidence row.

### C2. Pin ordinary CI actions

Use full immutable commits with readable version comments:

```text
actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1       # v7.0.1
actions/setup-python@ece7cb06caefa5fff74198d8649806c4678c61a1  # v6
actions/setup-node@820762786026740c76f36085b0efc47a31fe5020    # v7
```

For any retained OpenCode workflow, its checkout pin is:

```text
actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803      # v6
```

### C3. OpenCode workflow: remove by default

Recommended D5 disposition: remove `.github/workflows/opencode.yml` from the
default branch. The lane is not required by M0, and the current workflow:

- can be triggered by comment text without a trusted-caller condition;
- exposes `OPENCODE_API_KEY` to the action step;
- permits that job to request a GitHub OIDC JWT; and
- uses `anomalyco/opencode/github@latest`.

Pinning the outer action to
`77fc88c8ade8e5a620ebbe1197f3a572d29ae91a` is still insufficient. That pinned
composite invokes `actions/cache@v4`, fetches the current OpenCode release, and
runs `curl https://opencode.ai/install | bash`. It executes mutable downloaded
code before its later actor-permission check. GitHub documents a full commit SHA
as the only immutable action reference.

Deleting the file on an isolated M0 branch does not disable the workflow on
public `main`; it remains triggerable until that deletion lands on the default
branch. Removal does not authorize credential rotation, revocation, environment
changes, App installation/removal, or repository-setting changes. Those
external states remain unchanged until the owner performs or separately
authorizes them.

If the owner requires OpenCode retention, stop M0-C3 and design a fail-closed
replacement with:

- an authorization job with no configured/API secret, no `id-token: write`, no
  checkout, and no vendor code; it may use only a job-scoped read-only
  `GITHUB_TOKEN` when needed to resolve the pull-request head;
- exact `/oc` or `/opencode` token matching;
- owner-only default authorization and same-repository PR-head enforcement;
- a protected environment secret with required review;
- explicit `share: false`, trusted-default-branch checkout, timeout, and least
  permissions;
- a human choice between GitHub-token mode and vendor-App OIDC mode; and
- a vendored or upstream-fixed wrapper that pins every nested action and CLI
  artifact with integrity verification.

Do not activate the vendor App or API secret without separate human security
approval. The current OpenCode Agent App advertises write permissions for
contents, workflows, issues, pull requests, repository secrets, and organization
secrets. Vendor-App mode remains held until the installation is scoped to this
repository and the external exchange proves audience, repository, workflow, and
environment claim validation. `id-token: write` only permits requesting a JWT;
the external token exchange determines resulting authority.

### C4. Security acceptance

```bash
node --input-type=module <<'NODE'
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = ".github/workflows";
for (const name of readdirSync(root)) {
  if (!/\.ya?ml$/u.test(name)) continue;
  const path = join(root, name);
  for (const [index, line] of readFileSync(path, "utf8").split("\n").entries()) {
    const match = line.match(/^\s*uses:\s*["']?([^"'#\s]+)["']?/u);
    if (match === null || match[1].startsWith("./")) continue;
    const ref = match[1].slice(match[1].lastIndexOf("@") + 1);
    if (!/^[0-9a-f]{40}$/u.test(ref)) {
      throw new Error(`${path}:${index + 1} is not pinned: ${match[1]}`);
    }
  }
}
NODE

git diff --check
```

For the removal path, also require:

```bash
test ! -e .github/workflows/opencode.yml
! rg -n 'anomalyco/opencode|OPENCODE_API_KEY' .github/workflows
```

This top-level scan cannot prove a retained composite immutable. Retention needs
recursive nested-action and CLI-artifact evidence. If retained, manually prove
before its secret-bearing job:

1. outsider `/oc` is denied;
2. owner `/occult` is denied;
3. owner `/oc` on a fork pull request is denied; and
4. owner `/oc` on a same-repository pull request reaches only the protected
   environment gate.

Sources:

- [GitHub Secure use reference](https://docs.github.com/en/actions/reference/security/secure-use)
- [GitHub OIDC reference](https://docs.github.com/en/actions/reference/security/oidc)
- [Pinned OpenCode composite](https://github.com/anomalyco/opencode/blob/77fc88c8ade8e5a620ebbe1197f3a572d29ae91a/github/action.yml#L44-L61)

## Work packet D — scope, backlog, and handoff

### Beta scope document

Update the existing product docs once, after code stabilizes. The candidate
must say plainly:

- included: manual stock/ETF fills, generic CSV, reconciled receipts and
  rollback, trade/day reviews, versioned playbooks, deterministic evidence
  reports, unencrypted JSON export, and empty-journal restore;
- held: broker packs, additional assets, attachments, complete restore,
  Delete All Data, hosted sync, market data, AI, subscriptions, and App Store
  release; and
- browser-proved versus Mac/iPhone-unproved behavior.

Do not promise encrypted exports, native no-network behavior, arbitrary restore,
or deletion until later gates prove them.

### Issue-ready backlog

Draft these locally first. Creating GitHub milestones/issues is an external
write and waits for owner approval.

| ID | Title | Milestone | Depends on | Required evidence |
|---|---|---|---|---|
| H-101 | Prove CocoaPods/Xcode candidate at exact SHA | M1 | D4, M0 | Lock/workspace, Xcode 26+ build/test |
| H-102 | Prove SQLCipher, Keychain, migration, and lifecycle | M1 | H-101 | Simulator and physical-device matrix |
| H-103 | Prove native Files export/restore and dependency network surface | M1 | H-101 | Digest equality, network/console inspection |
| H-201 | Design and implement verified Delete All Data | M2 | human destructive-design approval | DB/Keychain/file cleanup receipt and interruption tests |
| H-202 | Complete backup/restore/continued-write ownership | M2 | H-102, H-103 | Full archive parity and post-restore write |
| H-203 | Bound screenshot attachment lifecycle | M2 | H-202 | quota/type/orphan/export/restore/delete evidence |
| H-301 | Recruit target cohort and select broker fixtures | M3 | D3 | rights-cleared fixtures and named testers |
| H-302 | Ship Files/Share Sheet activation and first review | M3 | H-301 | 4/5 task success and timing gates |
| H-401 | Add Weekly Review readiness and local beta receipt | M4 | M3 cohort | privacy-negative tests and reproducible denominators |
| H-501 | Build privacy/legal/support/TestFlight package | M5 | D1, D2, D4, M1–M4 | privacy report, archive, metadata, runbook |
| H-601 | Decide paid release | M6 | all prior gates | retention, demand, integrity, economics, human approval |

Every created issue must include its owner gate, exact source SHA, browser/native
boundary, dependencies, acceptance commands, and expected evidence artifact.

### Stage handoff

Stage 0 writes one structured handoff:

```text
task:        Hermes M0 correctness and maintainability candidate
stage:       kimi | claude-code
lane:        fleet-handoff
produced:    exact commit SHA and changed paths
verified:    every command below plus observed exit/result
assumptions: D1–D5 answers and any unproved external state
open:        native gates, skipped rows, unresolved security settings
```

Codex spot-checks at minimum:

- one changed-command manual recovery case;
- one post-commit CSV response-loss case;
- one post-rollback response-loss case;
- the 300,000-byte bundle contract and first-use offline Reports;
- the package-lock diff and full audit;
- every workflow action reference and OpenCode disposition; and
- exact-head hosted CI.

Codex performs the one required cross-agent coherence review. M1 does not start
until the M0 handoff is complete, Codex's open items are closed or explicitly
accepted, and every RED/security item has human sign-off.

## Full local acceptance gate

Run from the exact candidate with a clean worktree after committing:

```bash
git status --short
git diff --check f7e29292161676605ef151d0ef066fba4c720c37..HEAD

python -m pytest -v
ruff check src tests

cd mobile
npm ci
npm audit --audit-level=moderate
npm audit --omit=dev
npm run typecheck
npm run test:boundary
npm run test:integrity
npm test
npm run test:bundle
npm run test:ios-sync
npm run test:e2e
npm run ios:copy
npm run verify:bundle
npm run verify:ios-sync

cd ..
git status --short
```

Record observed counts and the largest chunk; do not copy the baseline counts
forward. Then push only the approved isolated branch, require hosted CI at that
same SHA, and hand it to Codex. A green browser/Linux run is a **pragmatic
partial** until M1 supplies native evidence.

## Stop conditions

Return upstream rather than improvising if:

- a response-loss fix requires a SQLite migration or changes financial
  calculations;
- session payload exact-evidence or rollback-reason changes lack explicit
  backward-compatibility and restore tests;
- recovery evidence cannot be read atomically/coherently;
- a legacy receipt lacks enough identity to prove the exact command;
- Reports first-use offline behavior regresses;
- the lock refresh changes direct manifest versions or unrelated packages;
- OpenCode is retained without immutable nested code and a reviewed auth model;
- hosted CI differs from the reviewed local SHA; or
- any work crosses pricing, license, deletion, secrets, App Store, or public
  release authority.

The honest M0 close is either **full coherence for the Linux candidate** or
**hold + clarify**. It is never “production ready.”
