"""Build the portable Hermes Journal owner decision-report artifact."""

from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo


REPO_ROOT = Path(__file__).resolve().parents[3]
OUTPUT_DIR = Path(__file__).resolve().parent
ECONOMICS_PATH = OUTPUT_DIR / "unit-economics.json"
SQL_PATH = OUTPUT_DIR / "unit-economics.sql"
ARTIFACT_PATH = OUTPUT_DIR / "artifact.json"


def load_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


economics = load_json(ECONOMICS_PATH)
price_scenarios = economics["price_scenarios"]
target_scenarios = economics["target_scenarios"]
connect_scenarios = economics["connect_scenarios"]
generated_at = datetime.now(ZoneInfo("America/New_York")).isoformat(
    timespec="seconds"
)


def select_price(price_label: str, commission_pct: int):
    return next(
        row
        for row in price_scenarios
        if row["price_label"] == price_label
        and row["commission_rate_pct"] == commission_pct
    )


headline = {
    "units_999_15": select_price("$9.99", 15)["annual_units_required"],
    "units_2999_15": select_price("$29.99", 15)["annual_units_required"],
    "units_3999_15": select_price("$39.99", 15)["annual_units_required"],
    "connect_avg_active_15": next(
        row["average_active_subscribers"]
        for row in connect_scenarios
        if row["commission_scenario"] == "Approved Small Business (15%)"
    ),
}

decision_rows = [
    {
        "decision_order": 0,
        "decision": "0 · M0",
        "recommended_default": (
            "Proceed with the reversible M0 packet, but start no Stage 0 work "
            "until D5 records remove or retain."
        ),
        "owner_action": "Proceed or hold M0.",
        "reason": (
            "M0 repairs known response-loss, bundle, dependency, and CI truth "
            "gaps without authorizing native release or commerce; its exact "
            "execution packet requires the OpenCode disposition up front."
        ),
    },
    {
        "decision_order": 1,
        "decision": "1 · D1 — source/license",
        "recommended_default": (
            "Keep existing MIT history intact and use public-MIT paid App "
            "Store distribution through beta. Set any future proprietary "
            "cutoff only after IP counsel verifies rights."
        ),
        "owner_action": (
            "Choose public MIT for beta or request counsel-led future "
            "proprietary planning."
        ),
        "reason": (
            "The public grant is broad, the notice names “The Hermes "
            "Authors,” and repository evidence does not establish sole "
            "ownership or contributor assignment."
        ),
    },
    {
        "decision_order": 2,
        "decision": "2 · D2 — revenue/price",
        "recommended_default": (
            "Validate a one-time complete Core. Test $19.99, $29.99, and "
            "$39.99 research cells, with $29.99 as the primary economics "
            "cell; configure and promise no price yet."
        ),
        "owner_action": (
            "Approve the one-time validation model and research cells, or "
            "supply a different range."
        ),
        "reason": (
            "$9.99 is direct-market parity, not differentiation, and needs "
            "1,425 annual sales for the modeled $12,000 contribution at 15%."
        ),
    },
    {
        "decision_order": 3,
        "decision": "3 · D3 — beta cohort",
        "recommended_default": (
            "Recruit 25 qualified prospects to land 20 activated stock/ETF "
            "testers; run separate five-person manual and CSV first-use "
            "cohorts before the remaining independent activations."
        ),
        "owner_action": (
            "Approve the cohort and identify reachable recruiting channels."
        ),
        "reason": (
            "Actual participant broker exports should determine the first "
            "two or three parser packs; market-share guesses should not."
        ),
    },
    {
        "decision_order": 4,
        "decision": "4 · D4 — native resources",
        "recommended_default": (
            "Hold M1 until a compatible Mac/Xcode 26 host, supported physical "
            "iPhone, Apple Account, and Developer Program status are named."
        ),
        "owner_action": (
            "Confirm what already exists; authorize no hardware or service "
            "spend by implication."
        ),
        "reason": (
            "Apple requires current Xcode/SDK tooling, and no macOS host is "
            "verified in the current fleet."
        ),
    },
    {
        "decision_order": 5,
        "decision": "5 · D5 — OpenCode workflow",
        "recommended_default": (
            "Remove the comment-triggered OpenCode workflow from the default "
            "branch. If it must remain, stop and commission a separate "
            "fail-closed security design."
        ),
        "owner_action": "Approve removal or explicitly choose secure retention.",
        "reason": (
            "The current mutable third-party action, secret, OIDC permission, "
            "and missing trusted-caller check create an unevidenced boundary."
        ),
    },
]

market_rows = [
    {
        "market_order": 1,
        "product": "TradeZella",
        "price": "$35/$59/$99 monthly; $315/$531/$891 annually",
        "model": "Hosted premium suite",
        "implication": "Premium ceiling, not Hermes's direct price anchor.",
        "source_url": (
            "https://help.tradezella.com/en/articles/8911582-our-pricing"
        ),
    },
    {
        "market_order": 2,
        "product": "Kyra",
        "price": "Free Core; $4.99/month or $39.99/year Premium",
        "model": "Native/local with optional subscription",
        "implication": "Hermes competes with a capable $0 entry tier.",
        "source_url": (
            "https://apps.apple.com/us/app/kyra-trading-journal-pnl/"
            "id6762421856"
        ),
    },
    {
        "market_order": 3,
        "product": "TradingEdge Mobile",
        "price": "14-day trial; $9.99 one-time",
        "model": "Native/local one-time purchase",
        "implication": "$9.99 private/native is exact market parity.",
        "source_url": (
            "https://apps.apple.com/us/app/tradingedge-mobile/id6757163482"
        ),
    },
    {
        "market_order": 4,
        "product": "Trading Journal: Vault",
        "price": "$3.99 one-time",
        "model": "Native/local paid download",
        "implication": "Low-price privacy is already crowded.",
        "source_url": (
            "https://apps.apple.com/us/app/trading-journal-vault/id6761550736"
        ),
    },
    {
        "market_order": 5,
        "product": "Trade Buddy",
        "price": (
            "Free Core; $4.99/month, $24.99/year, or $99.99 lifetime"
        ),
        "model": "Native/local freemium",
        "implication": "Lifetime and recurring choices already coexist.",
        "source_url": (
            "https://apps.apple.com/us/app/trade-buddy-trade-journal/"
            "id6608968624"
        ),
    },
]

for market_row in market_rows:
    market_row["positioning"] = (
        f"{market_row['model']}. {market_row['implication']}"
    )


def sqlite_literal(value):
    if isinstance(value, (int, float)):
        return str(value)
    if value is None:
        return "NULL"
    return "'" + str(value).replace("'", "''") + "'"


def values_query(rows, columns, cte_name, order_by):
    values = ",\n      ".join(
        "("
        + ", ".join(sqlite_literal(row[column]) for column in columns)
        + ")"
        for row in rows
    )
    return (
        f"WITH {cte_name}({', '.join(columns)}) AS (\n"
        f"  VALUES\n      {values}\n"
        ")\n"
        f"SELECT {', '.join(columns)}\n"
        f"FROM {cte_name}\n"
        f"ORDER BY {order_by};"
    )


unit_economics_source = {
    "id": "unit-economics-query",
    "label": "Hermes Core unit-economics query",
    "path": "docs/mobile/business-case/unit-economics.sql",
    "query": {
        "engine": "sqlite",
        "language": "sql",
        "executed_at": generated_at,
        "description": (
            "Calculates paid Core units needed for a $12,000 annual "
            "contribution after the $99 program fee across price and "
            "commission scenarios."
        ),
        "sql": SQL_PATH.read_text(encoding="utf-8").strip(),
        "tables_used": [
            "parameters (CTE)",
            "prices (CTE)",
            "commissions (CTE)",
        ],
        "filters": [
            "Five illustrative one-time Core price cells.",
            "15% approved Small Business and 30% standard commission.",
            "No demand, conversion, refund, tax, support, or cost data.",
        ],
        "metric_definitions": [
            (
                "Annual units required = ceiling((annual contribution "
                "target + annual program fee) / per-unit proceeds)."
            ),
            (
                "Per-unit proceeds = U.S. price cell × "
                "(1 − commission rate), before taxes and adjustments."
            ),
        ],
    },
}

headline_rows = [headline]
headline_columns = [
    "units_999_15",
    "units_2999_15",
    "units_3999_15",
    "connect_avg_active_15",
]
headline_source = {
    "id": "economics-headline-query",
    "label": "Hermes owner economics headline query",
    "path": "docs/mobile/business-case/unit-economics.json",
    "query": {
        "engine": "sqlite",
        "language": "sql",
        "executed_at": generated_at,
        "description": (
            "Selects the three 15% Core unit requirements and the 15% "
            "Connect active-subscriber sensitivity shown in the headline."
        ),
        "sql": values_query(
            headline_rows,
            headline_columns,
            "economics_headline",
            "units_999_15",
        ),
        "tables_used": ["economics_headline (CTE)"],
        "filters": [
            "$12,000 annual contribution target after the $99 program fee.",
            "15% commission scenario only; approval is not assumed.",
        ],
        "metric_definitions": [
            (
                "Core annual units = ceiling(($12,000 target + $99 fee) / "
                "(price × 85%))."
            ),
            (
                "Connect average active subscribers = required $5.99 "
                "subscriber-months / 12 at a 15% commission."
            ),
        ],
    },
}

target_columns = [
    "sort_order",
    "price_label",
    "commission_scenario",
    "monthly_contribution_target_usd",
    "annual_contribution_target_usd",
    "annual_units_required",
    "monthly_units_required",
]
target_source = {
    "id": "target-scenarios-query",
    "label": "$29.99 Core contribution-target query",
    "path": "docs/mobile/business-case/unit-economics.json",
    "query": {
        "engine": "sqlite",
        "language": "sql",
        "executed_at": generated_at,
        "description": (
            "Returns the exact $29.99 paid-unit requirements for three "
            "contribution targets and both commission sensitivities."
        ),
        "sql": values_query(
            target_scenarios,
            target_columns,
            "target_scenarios",
            "sort_order",
        ),
        "tables_used": ["target_scenarios (CTE)"],
        "filters": [
            "$29.99 one-time Core research cell.",
            "$500, $1,000, and $2,000 monthly contribution targets.",
            "15% and 30% commission scenarios.",
        ],
        "metric_definitions": [
            (
                "Annual units required = ceiling((annual contribution "
                "target + $99 program fee) / $29.99 proceeds after "
                "commission)."
            )
        ],
    },
}

market_columns = [
    "market_order",
    "product",
    "price",
    "model",
    "implication",
    "positioning",
    "source_url",
]
market_source = {
    "id": "market-review-query",
    "label": "Official mobile-journal pricing observations",
    "query": {
        "engine": "sqlite",
        "language": "sql",
        "executed_at": generated_at,
        "description": (
            "Returns the reviewed U.S. public prices and product models "
            "observed from official vendor and App Store sources."
        ),
        "sql": values_query(
            market_rows,
            market_columns,
            "market_observations",
            "market_order",
        ),
        "tables_used": ["market_observations (CTE)"],
        "filters": [
            "U.S. public prices observed 2026-07-30.",
            "Official vendor or U.S. App Store sources only.",
            "No adoption, quality, conversion, or causal-effect inference.",
        ],
        "metric_definitions": [
            (
                "Observed price = public U.S. offer displayed by the named "
                "official source on 2026-07-30."
            )
        ],
    },
}

decision_columns = [
    "decision_order",
    "decision",
    "recommended_default",
    "owner_action",
    "reason",
]
decision_source = {
    "id": "owner-decision-query",
    "label": "Hermes owner decision recommendations",
    "path": "docs/mobile/PRODUCTION_GAME_PLAN.md",
    "query": {
        "engine": "sqlite",
        "language": "sql",
        "executed_at": generated_at,
        "description": (
            "Returns the ordered advisory M0 and D1–D5 recommendations "
            "derived from the production plan and this review."
        ),
        "sql": values_query(
            decision_rows,
            decision_columns,
            "owner_decisions",
            "decision_order",
        ),
        "tables_used": ["owner_decisions (CTE)"],
        "filters": [
            "M0 and D1–D5 only.",
            "All rows remain advisory human-gated decisions.",
        ],
        "metric_definitions": [
            (
                "Decision order is a reading order, not a priority score or "
                "measured rank."
            )
        ],
    },
}

title = "Hermes Journal owner decision brief"

manifest = {
    "version": 1,
    "surface": "report",
    "title": title,
    "description": (
        "Owner-ready launch economics, beta cohort, licensing, native-resource, "
        "and M0 decisions for Hermes Journal."
    ),
    "generatedAt": generated_at,
    "blocks": [
        {
            "id": "title",
            "type": "markdown",
            "body": f"# {title}",
        },
        {
            "id": "executive-summary",
            "type": "markdown",
            "body": """
## Executive Summary

**Recommendation: continue toward a representative beta, but keep native beta,
commerce, and paid launch on hold.** The reversible M0 packet is ready for a
Stage 0 lane once the owner says proceed and resolves the OpenCode disposition.
M1 cannot be evidenced until a compatible Mac/Xcode 26 lane and physical iPhone
are named.

- Keep the complete local Core as a one-time validation product. Do not build a recurring service to manufacture SaaS economics; Connect needs real recurring value, retention, and its own cost model.
- Stop treating `$9.99` or “private/native/no account” as differentiation. Direct iOS competitors already occupy those claims and prices. Hermes's narrower wedge is **trustworthy execution evidence with receipts, reconciliation, recovery, versioned meaning, and user-controlled restore**.
- Use `$19.99`, `$29.99`, and `$39.99` only as owner-approved research cells. At the conditional 15% commission, `$29.99` needs 475 annual unit sales for a $12,000 contribution after the $99 program fee; `$9.99` needs 1,425. This is contribution, not profit, and no demand data exists.
- Recruit 25 qualified prospects to land 20 activated phone-first stock/ETF testers. Run five manual-first and five CSV-first moderated sessions before the remaining independent activations; choose broker parsers from their rights-cleared formats.
- Keep current MIT history intact. The repository does not establish sole copyright ownership, and exact unapproved prices are already published on public `main`; fix that contradiction only through an approved forward documentation/licensing decision.
""".strip(),
        },
        {
            "id": "economics-metrics",
            "type": "metric-strip",
            "cardIds": ["economics-headline", "connect-headline"],
        },
        {
            "id": "economics-context",
            "type": "markdown",
            "body": """
## Unit economics

The model solves for paid units, not market demand. It subtracts only Apple's
$99 annual membership fee and the displayed commission scenario. Taxes,
adjustments, refunds, support, marketing, development, hardware, legal work,
insurance, currency effects, and owner income tax are excluded. The 15% case
depends on Small Business approval; the 30% case is retained as sensitivity.
""".strip(),
        },
        {
            "id": "unit-sales-chart",
            "type": "chart",
            "chartId": "annual-unit-sales",
            "layout": "full",
        },
        {
            "id": "economics-reading",
            "type": "markdown",
            "body": """
## What the model says

Under the conditional 15% scenario, moving from `$9.99` to `$29.99` reduces the
modeled annual unit requirement from **1,425 to 475**; `$39.99` reduces it to
**356**. At the standard 30% rate, `$29.99` requires **577** and `$39.99`
requires **433**. A hypothetical `$5.99/month` Connect needs **2,377
subscriber-months**, or **198.1 average active subscribers**, at 15% before
churn and recurring costs.

That does not prove a higher price will convert. It proves only that `$9.99`
commits the owner to a much higher acquisition and support-volume burden. Use
the three research cells in interviews/landing-page prototypes; do not infer a
demand curve from a 20-person beta or configure an App Store price.
""".strip(),
        },
        {
            "id": "target-table",
            "type": "table",
            "tableId": "primary-price-targets",
            "layout": "full",
        },
        {
            "id": "market",
            "type": "markdown",
            "body": """
## Direct-market reality

TradeZella's current $35/$59/$99 monthly suite is a premium hosted ceiling, not
the correct anchor for a local iPhone utility. The direct market is harsher:
[Kyra](https://apps.apple.com/us/app/kyra-trading-journal-pnl/id6762421856)
offers a free local Core and $4.99/month or $39.99/year Premium;
[TradingEdge Mobile](https://apps.apple.com/us/app/tradingedge-mobile/id6757163482)
offers $9.99 one-time access after trial;
[Trading Journal: Vault](https://apps.apple.com/us/app/trading-journal-vault/id6761550736)
is $3.99 one-time; and
[Trade Buddy](https://apps.apple.com/us/app/trade-buddy-trade-journal/id6608968624)
offers free, recurring, and $99.99 lifetime tiers.

Observed availability proves crowding, not adoption or quality: several direct
apps have very few ratings. Hermes should not claim superior outcomes. It
should prove a more trustworthy capture → reconcile → review → recover loop.
Prices and entitlements are U.S.-storefront observations as of 2026-07-30 and
must be reverified before external use.
""".strip(),
        },
        {
            "id": "market-table",
            "type": "table",
            "tableId": "direct-market-pricing",
            "layout": "full",
        },
        {
            "id": "decisions",
            "type": "markdown",
            "body": """
## Owner decisions

The defaults below are recommendations, not authorization. D1 is legal/IP
strategy; D2 is pricing; D4 may require spending and platform enrollment; D5 is
a security boundary. Each remains a human gate.
""".strip(),
        },
        {
            "id": "decision-table",
            "type": "table",
            "tableId": "owner-decisions",
            "layout": "full",
        },
        {
            "id": "beta-cohort",
            "type": "markdown",
            "body": """
## First beta cohort

**Recruit 25 prospects to land 20 activated testers.** Screen for self-directed,
phone-first U.S. stock/ETF traders who close roughly 5–50 positions per month,
currently use manual notes, a spreadsheet, or a generic journal, and will use
manual entry or a rights-cleared CSV without supplying broker credentials.
Options, futures, forex, crypto, tax workflows, signals, and order execution are
out of launch scope. Collect no protected-demographic data unless a later
research need is separately reviewed.

1. Run a fictional-data first-use session with five manual-first testers and five CSV-first testers. Each path passes only if at least four of five reach an exact linked saved review without facilitator correction.
2. Fix and reverify common failures. Then onboard the remaining ten testers independently on the stable beta build.
3. Count activation only after onboarding, one real manual/CSV session, and one saved review. The day-22–28 target is at least 50% of that activated denominator saving a review; the content-free receipt must reproduce it.
4. Record first-review time, repeat-review time, import reconciliation, support minutes, crash/data-loss observations, and structured willingness to pay. Keep journal content, tickers, accounts, brokers, P&L, notes, screenshots, and filenames out of telemetry.
5. Choose the first two or three named broker parsers only from the recruited cohort's anonymized, rights-cleared formats. Generic mapping remains the fallback.

Week-8 retention of at least 35% belongs to a later activated paid cohort; it is
not interchangeable with the day-22–28 beta gate.
""".strip(),
        },
        {
            "id": "native-gate",
            "type": "markdown",
            "body": """
## Native and App Store gate

Apple currently requires App Store Connect uploads to use
[Xcode 26 or later with the iOS 26 SDK or later](https://developer.apple.com/news/upcoming-requirements/).
The U.S. Developer Program costs
[$99 per membership year](https://developer.apple.com/programs/whats-included/).
No macOS/Xcode host is verified in the current review fleet, so M1 remains a
real resource hold—not a paperwork item.

The owner should name a compatible Mac, current Xcode installation, supported
physical iPhone, Apple Account/Developer Program status, and provisional-vs-
cleared product identity. If any must be acquired or rented, that is a separate
spend decision. No App Store record, certificate, purchase, or upload is
authorized by this brief.
""".strip(),
        },
        {
            "id": "license-and-public-copy",
            "type": "markdown",
            "body": """
## License and public-copy correction

The public repository's MIT license permits use, modification, distribution,
sublicensing, and sale when its notice is preserved. The notice names “The
Hermes Authors”; history includes more than one GitHub identity, and no CLA,
assignment, or sole-ownership evidence was found. Do not attempt retroactive
restriction. Keep public MIT through beta or ask qualified IP counsel to define
a forward-only proprietary/dual-license boundary.

The public README/blueprint already state `$9.99`, `$5.99/month`, and `$49/year`
while also calling them unapproved and “not a public promise.” Public source is
still public communication. After D2, Stage 0 should replace exact unapproved
figures on public `main` with the approved research language. This brief does
not change the license, visibility, or published history and is not legal
advice.
""".strip(),
        },
        {
            "id": "next-steps",
            "type": "markdown",
            "body": """
## Recommended next steps

1. Owner records `M0 proceed/hold` and D1–D5 choices.
2. Stage 0 starts the exact M0 packet in an isolated lane only after the owner records both `M0 proceed` and D5 as `remove` or `retain`. Retention stops C3 for a separate fail-closed security design; neither choice broadens M0 into native, commerce, or release work.
3. Codex reviews the M0 diff and reruns the packet's critical evidence.
4. M1 begins only after D4 names the native lane; native SQLCipher, Keychain, Files, lifecycle, accessibility, Simulator, and physical-device evidence remain required.
5. Recruitment may be prepared in parallel, but no compensation, paid price, public claim, App Store action, or privacy/legal commitment is implied.
""".strip(),
        },
        {
            "id": "caveats",
            "type": "markdown",
            "body": """
## Caveats and open questions

- No measured conversion, paid retention, refund rate, support load, provider cost, acquisition cost, or native-device reliability exists. “Highly profitable” and “passive income” are therefore unproved outcomes.
- Apple commission depends on current agreements, approval, associated accounts, taxes, and adjustments. The 15% model must not be assumed.
- Competitor claims are vendor-reported; App Store privacy disclosures are not verified by Apple. Availability and price do not establish product quality.
- Licensing and financial decisions require qualified human review. This report is decision support, not legal, tax, or investment advice.
- The product remains Linux/Chromium tested, not Mac/iPhone accepted. Paid launch stays held until the production plan's native, integrity, retention, privacy, support, and economics gates pass.
""".strip(),
        },
    ],
    "cards": [
        {
            "id": "economics-headline",
            "description": (
                "Illustrative 15% commission scenario for a $12,000 annual "
                "contribution target after the $99 membership fee."
            ),
            "dataset": "headline",
            "source": headline_source,
            "metrics": [
                {
                    "label": "$9.99 annual units",
                    "field": "units_999_15",
                    "format": "number",
                },
                {
                    "label": "$29.99 comparison",
                    "field": "units_2999_15",
                    "format": "number",
                },
                {
                    "label": "$39.99 comparison",
                    "field": "units_3999_15",
                    "format": "number",
                },
            ],
        },
        {
            "id": "connect-headline",
            "description": (
                "Illustrative average active subscribers needed for the same "
                "$12,000 annual contribution at $5.99/month and 15%, before "
                "churn and recurring costs."
            ),
            "dataset": "headline",
            "source": headline_source,
            "metrics": [
                {
                    "label": "$5.99 Connect avg. active",
                    "field": "connect_avg_active_15",
                    "format": "number",
                },
            ],
        }
    ],
    "charts": [
        {
            "id": "annual-unit-sales",
            "title": (
                "Annual Core unit sales required for $12,000 contribution"
            ),
            "subtitle": (
                "$9.99 requires three times the unit volume of $29.99 in the "
                "15% scenario; no demand assumption is implied."
            ),
            "headerMarkdown": (
                "Contribution is after the $99 program fee only and before "
                "taxes, refunds, support, marketing, development, and other "
                "costs."
            ),
            "type": "bar",
            "dataset": "price_scenarios",
            "source": unit_economics_source,
            "valueFormat": "number",
            "encodings": {
                "x": {
                    "field": "price_label",
                    "type": "nominal",
                    "label": "One-time Core price cell",
                },
                "y": {
                    "field": "annual_units_required",
                    "type": "quantitative",
                    "label": "Annual paid units",
                    "format": "number",
                },
                "color": {
                    "field": "commission_scenario",
                    "type": "nominal",
                    "label": "Apple commission scenario",
                },
                "tooltip": [
                    {
                        "field": "per_unit_proceeds_usd",
                        "type": "quantitative",
                        "label": "Per-unit proceeds",
                        "format": "currency",
                    },
                    {
                        "field": "monthly_units_required",
                        "type": "quantitative",
                        "label": "Monthly unit pace",
                        "format": "number",
                    },
                    {
                        "field": "annual_gross_billings_usd",
                        "type": "quantitative",
                        "label": "Annual gross billings",
                        "format": "currency",
                    },
                ],
            },
        }
    ],
    "tables": [
        {
            "id": "primary-price-targets",
            "title": "$29.99 Core contribution sensitivities",
            "subtitle": (
                "Paid units required after the $99 membership fee and before "
                "all other excluded costs."
            ),
            "dataset": "target_scenarios",
            "source": target_source,
            "defaultSort": {
                "field": "monthly_contribution_target_usd",
                "direction": "asc",
            },
            "columns": [
                {
                    "field": "monthly_contribution_target_usd",
                    "label": "Monthly contribution target",
                    "format": "currency",
                },
                {
                    "field": "commission_scenario",
                    "label": "Commission scenario",
                    "type": "text",
                },
                {
                    "field": "annual_units_required",
                    "label": "Annual units",
                    "format": "number",
                },
                {
                    "field": "monthly_units_required",
                    "label": "Monthly unit pace",
                    "format": "number",
                },
            ],
        },
        {
            "id": "direct-market-pricing",
            "title": "Direct and premium pricing observations",
            "subtitle": (
                "U.S. public prices observed 2026-07-30; availability does not "
                "establish adoption, quality, or willingness to pay."
            ),
            "dataset": "market_rows",
            "source": market_source,
            "defaultSort": {"field": "product", "direction": "asc"},
            "columns": [
                {"field": "product", "label": "Product", "type": "text"},
                {"field": "price", "label": "Observed price", "type": "text"},
                {
                    "field": "positioning",
                    "label": "Positioning",
                    "type": "text",
                },
            ],
        },
        {
            "id": "owner-decisions",
            "title": "Recommended owner decision record",
            "subtitle": (
                "Defaults are advisory and remain held until the owner records "
                "a choice."
            ),
            "dataset": "decision_rows",
            "source": decision_source,
            "defaultSort": {"field": "decision", "direction": "asc"},
            "columns": [
                {"field": "decision", "label": "Decision", "type": "text"},
                {
                    "field": "recommended_default",
                    "label": "Recommended default",
                    "type": "text",
                },
                {
                    "field": "owner_action",
                    "label": "Owner action",
                    "type": "text",
                },
            ],
        },
    ],
    "sources": [
        unit_economics_source,
        headline_source,
        target_source,
        market_source,
        decision_source,
        {
            "id": "unit-economics-notebook",
            "label": "Executed Hermes owner unit-economics notebook",
            "path": (
                "docs/mobile/business-case/hermes-unit-economics.ipynb"
            ),
        },
        {
            "id": "production-plan",
            "label": "Hermes Journal production game plan",
            "path": "docs/mobile/PRODUCTION_GAME_PLAN.md",
        },
        {
            "id": "product-blueprint",
            "label": "Hermes Journal product and technical blueprint",
            "path": "docs/mobile/PRODUCT_BLUEPRINT.md",
        },
        {
            "id": "public-license",
            "label": "Hermes MIT license at public main",
            "href": (
                "https://github.com/Ayyitskevin/Hermes/blob/"
                "f7e29292161676605ef151d0ef066fba4c720c37/LICENSE"
            ),
        },
        {
            "id": "osi-mit",
            "label": "Open Source Initiative MIT License text",
            "href": "https://opensource.org/license/mit",
        },
        {
            "id": "apple-program",
            "label": "Apple Developer Program pricing and fees",
            "href": "https://developer.apple.com/programs/whats-included/",
        },
        {
            "id": "apple-small-business",
            "label": "App Store Small Business Program",
            "href": (
                "https://developer.apple.com/app-store/"
                "small-business-program/"
            ),
        },
        {
            "id": "apple-subscriptions",
            "label": "Apple auto-renewable subscription proceeds",
            "href": (
                "https://developer.apple.com/help/app-store-connect/"
                "manage-subscriptions/offer-auto-renewable-subscriptions/"
            ),
        },
        {
            "id": "apple-requirements",
            "label": "Apple current App Store upload requirements",
            "href": (
                "https://developer.apple.com/news/upcoming-requirements/"
            ),
        },
        {
            "id": "market-review",
            "label": (
                "Official TradeZella, Kyra, TradingEdge Mobile, Trading "
                "Journal: Vault, and Trade Buddy pricing observations"
            ),
            "href": "https://www.tradezella.com/pricing",
        },
    ],
}

snapshot = {
    "version": 1,
    "status": "ready",
    "generatedAt": generated_at,
    "datasets": {
        "headline": [headline],
        "price_scenarios": price_scenarios,
        "target_scenarios": target_scenarios,
        "market_rows": market_rows,
        "decision_rows": decision_rows,
    },
}

artifact = {
    "surface": "report",
    "manifest": manifest,
    "snapshot": snapshot,
}

ARTIFACT_PATH.write_text(
    json.dumps(artifact, indent=2, ensure_ascii=False) + "\n",
    encoding="utf-8",
)
print(f"Wrote {ARTIFACT_PATH.relative_to(REPO_ROOT)}")
