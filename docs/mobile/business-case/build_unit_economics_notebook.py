"""Build and execute the Hermes Journal unit-economics notebook.

Run from the repository root with an environment containing nbformat, nbclient,
and ipykernel. The notebook uses only Python's standard library plus IPython for
reader-facing Markdown output.
"""

from __future__ import annotations

from pathlib import Path
from textwrap import dedent

import nbformat
from nbclient import NotebookClient


REPO_ROOT = Path(__file__).resolve().parents[3]
OUTPUT_PATH = Path(__file__).with_name("hermes-unit-economics.ipynb")


def markdown(source: str):
    return nbformat.v4.new_markdown_cell(dedent(source).strip())


def code(source: str):
    return nbformat.v4.new_code_cell(dedent(source).strip())


cells = [
    markdown(
        """
        # Hermes Journal owner unit economics

        ## tl;dr

        This is an illustrative contribution model, not a revenue forecast or
        permission to configure App Store pricing.

        - At an approved 15% Small Business commission, a **$9.99** one-time
          Core needs **1,425 annual sales** to produce $12,000 after the $99
          membership fee but before taxes, refunds, support, marketing, and
          development. A **$29.99** cell needs **475**, and a **$39.99** cell
          needs **356**.
        - At the standard 30% paid-app commission, the same cells need
          **1,731**, **577**, and **433** annual sales.
        - A hypothetical **$5.99/month** Connect plan needs **2,377
          subscriber-months** (198.1 average active subscribers) at 15%, before
          churn, provider costs, support, taxes, and refunds.
        - The arithmetic makes `$9.99` a volume choice, not a moat. Demand and
          willingness-to-pay remain unmeasured.
        """
    ),
    markdown(
        """
        ## Context & Methods

        The model asks how many paid units are required to reach an annual
        contribution target after Apple's annual developer-program fee and an
        illustrative App Store commission. It does not estimate market demand.

        ### Key Assumptions

        - Analysis date: 2026-07-30.
        - U.S. Apple Developer Program fee: $99 per membership year.
        - Commission sensitivities: 15% only after Small Business approval and
          30% as the ordinary paid-app rate.
        - One-time Core price cells: $9.99, $19.99, $29.99, $39.99, and $49.99.
        - Primary comparison target: $12,000 annual contribution after the
          membership fee.
        - Excluded: applicable taxes and adjustments, refunds, payment timing,
          support, marketing, development, hardware, legal work, insurance,
          currency effects, and owner income tax.
        - Price cells are research hypotheses. No public price, purchase, or
          App Store action is authorized by this notebook.

        Formula:

        `required units = ceiling((annual contribution target + annual fixed fee) / (price × (1 - commission rate)))`

        Official sources:

        - [Apple Developer Program pricing and fees](https://developer.apple.com/programs/whats-included/)
        - [App Store Small Business Program](https://developer.apple.com/app-store/small-business-program/)
        - [Auto-renewable subscription proceeds](https://developer.apple.com/help/app-store-connect/manage-subscriptions/offer-auto-renewable-subscriptions/)
        """
    ),
    code(
        """
        from decimal import Decimal, ROUND_CEILING, ROUND_HALF_UP
        from pathlib import Path
        import json

        from IPython.display import Markdown, display


        ANALYSIS_DATE = "2026-07-30"
        ANNUAL_PROGRAM_FEE = Decimal("99")
        ANNUAL_CONTRIBUTION_TARGET = Decimal("12000")
        CORE_PRICE_CELLS = [
            Decimal("9.99"),
            Decimal("19.99"),
            Decimal("29.99"),
            Decimal("39.99"),
            Decimal("49.99"),
        ]
        COMMISSION_SCENARIOS = [
            ("Approved Small Business (15%)", Decimal("0.15")),
            ("Standard paid-app rate (30%)", Decimal("0.30")),
        ]


        def required_units(
            price: Decimal,
            commission_rate: Decimal,
            annual_target: Decimal,
        ) -> int:
            per_unit_proceeds = price * (Decimal("1") - commission_rate)
            return int(
                ((annual_target + ANNUAL_PROGRAM_FEE) / per_unit_proceeds)
                .to_integral_value(rounding=ROUND_CEILING)
            )


        def one_decimal_ratio(numerator: int, denominator: int) -> float:
            return float(
                (Decimal(numerator) / Decimal(denominator)).quantize(
                    Decimal("0.1"),
                    rounding=ROUND_HALF_UP,
                )
            )


        def locate_repo_root() -> Path:
            current = Path.cwd().resolve()
            for candidate in (current, *current.parents):
                if (candidate / "docs/mobile/PRODUCT_BLUEPRINT.md").is_file():
                    return candidate
            raise RuntimeError("Run from the Hermes repository or a descendant.")


        price_scenarios = []
        for price in CORE_PRICE_CELLS:
            for commission_label, commission_rate in COMMISSION_SCENARIOS:
                per_unit_proceeds = price * (Decimal("1") - commission_rate)
                annual_units = required_units(
                    price,
                    commission_rate,
                    ANNUAL_CONTRIBUTION_TARGET,
                )
                price_scenarios.append(
                    {
                        "price_order": int(price),
                        "price_label": f"${price:.2f}",
                        "price_usd": float(price),
                        "commission_scenario": commission_label,
                        "commission_rate_pct": int(commission_rate * 100),
                        "per_unit_proceeds_usd": float(
                            per_unit_proceeds.quantize(Decimal("0.0001"))
                        ),
                        "annual_contribution_target_usd": int(
                            ANNUAL_CONTRIBUTION_TARGET
                        ),
                        "annual_units_required": annual_units,
                        "monthly_units_required": one_decimal_ratio(
                            annual_units,
                            12,
                        ),
                        "annual_gross_billings_usd": float(
                            (price * annual_units).quantize(Decimal("0.01"))
                        ),
                    }
                )

        target_scenarios = []
        primary_price = Decimal("29.99")
        for annual_target in (
            Decimal("6000"),
            Decimal("12000"),
            Decimal("24000"),
        ):
            for commission_label, commission_rate in COMMISSION_SCENARIOS:
                annual_units = required_units(
                    primary_price,
                    commission_rate,
                    annual_target,
                )
                target_scenarios.append(
                    {
                        "sort_order": int(annual_target)
                        + int(commission_rate * 100),
                        "price_label": "$29.99",
                        "commission_scenario": commission_label,
                        "monthly_contribution_target_usd": int(
                            annual_target / 12
                        ),
                        "annual_contribution_target_usd": int(annual_target),
                        "annual_units_required": annual_units,
                        "monthly_units_required": one_decimal_ratio(
                            annual_units,
                            12,
                        ),
                    }
                )

        connect_price = Decimal("5.99")
        connect_scenarios = []
        for commission_label, commission_rate in COMMISSION_SCENARIOS:
            subscriber_months = required_units(
                connect_price,
                commission_rate,
                ANNUAL_CONTRIBUTION_TARGET,
            )
            connect_scenarios.append(
                {
                    "price_label": "$5.99/month",
                    "commission_scenario": commission_label,
                    "annual_contribution_target_usd": int(
                        ANNUAL_CONTRIBUTION_TARGET
                    ),
                    "subscriber_months_required": subscriber_months,
                    "average_active_subscribers": one_decimal_ratio(
                        subscriber_months,
                        12,
                    ),
                }
            )

        analysis_output = {
            "analysis_date": ANALYSIS_DATE,
            "parameters": {
                "annual_program_fee_usd": int(ANNUAL_PROGRAM_FEE),
                "annual_contribution_target_usd": int(
                    ANNUAL_CONTRIBUTION_TARGET
                ),
                "excluded_costs": [
                    "taxes and adjustments",
                    "refunds",
                    "support",
                    "marketing",
                    "development",
                    "hardware",
                    "legal and insurance",
                    "currency effects",
                    "owner income tax",
                ],
            },
            "price_scenarios": price_scenarios,
            "target_scenarios": target_scenarios,
            "connect_scenarios": connect_scenarios,
        }

        repo_root = locate_repo_root()
        output_path = (
            repo_root / "docs/mobile/business-case/unit-economics.json"
        )
        output_path.write_text(
            json.dumps(analysis_output, indent=2) + "\\n",
            encoding="utf-8",
        )
        print(f"Wrote {output_path.relative_to(repo_root)}")
        """
    ),
    markdown(
        """
        ## Results

        The table below keeps both commission scenarios visible. The 15% case is
        conditional on approval and enrollment; the 30% case prevents that
        approval from being silently assumed.
        """
    ),
    code(
        """
        def markdown_table(rows, columns):
            header = "| " + " | ".join(label for _, label in columns) + " |"
            rule = "| " + " | ".join("---" for _ in columns) + " |"
            body = [
                "| "
                + " | ".join(str(row[field]) for field, _ in columns)
                + " |"
                for row in rows
            ]
            return "\\n".join([header, rule, *body])


        display(
            Markdown(
                markdown_table(
                    price_scenarios,
                    [
                        ("price_label", "Core price"),
                        ("commission_scenario", "Commission scenario"),
                        ("per_unit_proceeds_usd", "Per-unit proceeds"),
                        ("annual_units_required", "Annual units"),
                        ("monthly_units_required", "Monthly units"),
                        ("annual_gross_billings_usd", "Gross billings"),
                    ],
                )
            )
        )
        """
    ),
    code(
        """
        display(
            Markdown(
                markdown_table(
                    target_scenarios,
                    [
                        (
                            "monthly_contribution_target_usd",
                            "Monthly contribution target",
                        ),
                        ("commission_scenario", "Commission scenario"),
                        ("annual_units_required", "Annual $29.99 units"),
                        ("monthly_units_required", "Monthly units"),
                    ],
                )
            )
        )

        display(
            Markdown(
                markdown_table(
                    connect_scenarios,
                    [
                        ("price_label", "Connect price"),
                        ("commission_scenario", "Commission scenario"),
                        (
                            "subscriber_months_required",
                            "Subscriber-months",
                        ),
                        (
                            "average_active_subscribers",
                            "Average active subscribers",
                        ),
                    ],
                )
            )
        )
        """
    ),
    code(
        """
        expected_units = {
            ("$9.99", 15): 1425,
            ("$19.99", 15): 713,
            ("$29.99", 15): 475,
            ("$39.99", 15): 356,
            ("$49.99", 15): 285,
            ("$9.99", 30): 1731,
            ("$19.99", 30): 865,
            ("$29.99", 30): 577,
            ("$39.99", 30): 433,
            ("$49.99", 30): 346,
        }
        observed_units = {
            (
                row["price_label"],
                row["commission_rate_pct"],
            ): row["annual_units_required"]
            for row in price_scenarios
        }
        assert observed_units == expected_units
        assert [row["annual_units_required"] for row in target_scenarios] == [
            240,
            291,
            475,
            577,
            946,
            1148,
        ]
        assert [
            row["subscriber_months_required"] for row in connect_scenarios
        ] == [2377, 2886]
        assert all(
            row["annual_units_required"] * row["per_unit_proceeds_usd"]
            >= ANNUAL_CONTRIBUTION_TARGET + ANNUAL_PROGRAM_FEE
            for row in price_scenarios
        )
        print(
            "Reconciliation checks passed: 10 Core price scenarios, "
            "6 contribution targets, and 2 Connect sensitivities."
        )
        """
    ),
    markdown(
        """
        ## Takeaways

        1. **Do not position `$9.99` as the moat.** At the conditional 15% rate,
           it needs three times the annual unit volume of `$29.99` for the same
           modeled contribution target.
        2. **Test a range before choosing.** `$19.99`, `$29.99`, and `$39.99`
           are useful interview or landing-page cells; they are not approved
           prices and this small beta cannot estimate a demand curve.
        3. **Keep Core one-time during validation.** Apple commission does not
           make a subscription intrinsically better for an approved Small
           Business participant. Recurring billing needs recurring value.
        4. **Treat Connect as a later business.** Even the simple $5.99 model
           requires about 198 average active subscribers at 15%, before churn
           and recurring provider/support costs.
        5. **Do not call this profit.** The model is contribution after one
           platform fee only. It omits the costs most likely to determine
           whether Hermes becomes sustainable.
        """
    ),
    markdown(
        """
        ## Caveats & Next Steps

        - Confirm Apple Developer enrollment, associated accounts, Small
          Business eligibility, tax treatment, and the current paid-app
          agreement before using a commission rate.
        - Recruit the defined stock/ETF cohort and measure activation,
          day-22–28 review retention, support time, and willingness to pay.
        - Keep `$9.99`, `$5.99/month`, and `$49/year` out of public-facing
          promises until the owner records a decision. They are already visible
          in the public source repository, which should be corrected as a
          separate approved documentation change.
        - Rebuild this notebook with actual conversion, refund, support, and
          provider-cost observations before any paid-launch decision.
        """
    ),
]


notebook = nbformat.v4.new_notebook(
    cells=cells,
    metadata={
        "kernelspec": {
            "display_name": "Python 3",
            "language": "python",
            "name": "python3",
        },
        "language_info": {
            "name": "python",
            "version": "3.12",
        },
    },
)

nbformat.write(notebook, OUTPUT_PATH)
executed = NotebookClient(
    notebook,
    timeout=120,
    kernel_name="python3",
    resources={"metadata": {"path": str(REPO_ROOT)}},
).execute()
nbformat.write(executed, OUTPUT_PATH)
print(f"Executed {OUTPUT_PATH.relative_to(REPO_ROOT)}")
