WITH
  parameters(annual_contribution_target, annual_program_fee) AS (
    VALUES (12000.0, 99.0)
  ),
  prices(price_order, price_label, price_usd) AS (
    VALUES
      (9, '$9.99', 9.99),
      (19, '$19.99', 19.99),
      (29, '$29.99', 29.99),
      (39, '$39.99', 39.99),
      (49, '$49.99', 49.99)
  ),
  commissions(commission_scenario, commission_rate_pct, commission_rate) AS (
    VALUES
      ('Approved Small Business (15%)', 15, 0.15),
      ('Standard paid-app rate (30%)', 30, 0.30)
  ),
  modeled AS (
    SELECT
      p.price_order,
      p.price_label,
      p.price_usd,
      c.commission_scenario,
      c.commission_rate_pct,
      ROUND(p.price_usd * (1.0 - c.commission_rate), 4)
        AS per_unit_proceeds_usd,
      CAST(pr.annual_contribution_target AS INTEGER)
        AS annual_contribution_target_usd,
      (
        CAST(
          (pr.annual_contribution_target + pr.annual_program_fee)
          / (p.price_usd * (1.0 - c.commission_rate))
          AS INTEGER
        )
        + (
          (
            (pr.annual_contribution_target + pr.annual_program_fee)
            / (p.price_usd * (1.0 - c.commission_rate))
          )
          > CAST(
            (pr.annual_contribution_target + pr.annual_program_fee)
            / (p.price_usd * (1.0 - c.commission_rate))
            AS INTEGER
          )
        )
      ) AS annual_units_required
    FROM prices AS p
    CROSS JOIN commissions AS c
    CROSS JOIN parameters AS pr
  )
SELECT
  price_order,
  price_label,
  price_usd,
  commission_scenario,
  commission_rate_pct,
  per_unit_proceeds_usd,
  annual_contribution_target_usd,
  annual_units_required,
  ROUND(annual_units_required / 12.0, 1) AS monthly_units_required,
  ROUND(annual_units_required * price_usd, 2) AS annual_gross_billings_usd
FROM modeled
ORDER BY price_order, commission_rate_pct;
