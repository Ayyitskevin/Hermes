#!/usr/bin/env node

/**
 * Deliver the Hermes decision report through the official Data Analytics
 * builder, static-chart extractor, and verifier while applying two local CSS
 * corrections to each builder pass.
 *
 * The 0.2.8 reader's sticky chrome uses 100vw plus viewport-centering margins.
 * On Chromium with a reserved vertical-scrollbar gutter, that makes the header
 * eight pixels wider than documentElement.clientWidth and fails the official
 * horizontal-overflow check. At 320 CSS pixels, the dynamic Recharts legend
 * also expands to its unwrapped content width. Content blocks and table scroll
 * regions are already contained. Injecting the corrections through
 * deliverPortableArtifact's documented build dependency preserves its chart
 * extraction, source-dialog exercise, viewport checks, and atomic publish
 * behavior without modifying the cached plugin.
 */

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const arguments_ = process.argv.slice(2);


function option(name) {
  const index = arguments_.indexOf(`--${name}`);
  if (index === -1 || !arguments_[index + 1]) {
    throw new Error(
      "Usage: node deliver_portable_report.mjs "
      + "--plugin-root <data-analytics-plugin> "
      + "--input <artifact.json> --output <report.html>",
    );
  }
  return arguments_[index + 1];
}


function withHermesViewportFixes(html) {
  const marker = "</head>";
  const patchId = "hermes-portable-viewport-fixes";
  const patch = [
    `<style id="${patchId}">`,
    ".analytics-top-bar,.portable-page-header{",
    "width:100%!important;",
    "margin-right:0!important;",
    "margin-left:0!important;",
    "}",
    "@media screen and (max-width:480px){",
    ".recharts-legend-wrapper{",
    "left:0!important;",
    "width:100%!important;",
    "max-width:100%!important;",
    "}",
    "ul.recharts-default-legend.chart-legend{",
    "display:flex!important;",
    "flex-wrap:wrap!important;",
    "justify-content:center!important;",
    "width:100%!important;",
    "max-width:100%!important;",
    "margin:0!important;",
    "padding:0!important;",
    "}",
    "ul.recharts-default-legend.chart-legend>li{",
    "min-width:0!important;",
    "max-width:100%!important;",
    "margin-right:8px!important;",
    "}",
    "ul.recharts-default-legend.chart-legend button{",
    "max-width:100%!important;",
    "white-space:normal!important;",
    "overflow-wrap:anywhere!important;",
    "}",
    "}",
    "</style>",
  ].join("");

  if (html.includes(`id="${patchId}"`)) return html;
  if (!html.includes(marker)) {
    throw new Error(`Could not find ${marker} in builder output.`);
  }
  return html.replace(marker, `${patch}${marker}`);
}


try {
  const pluginRoot = resolve(option("plugin-root"));
  const buildModuleUrl = pathToFileURL(
    resolve(
      pluginRoot,
      "skills/build-report/scripts/build_portable_artifact.mjs",
    ),
  ).href;
  const deliveryModuleUrl = pathToFileURL(
    resolve(
      pluginRoot,
      "skills/build-report/scripts/deliver_portable_artifact.mjs",
    ),
  ).href;
  const { buildPortableArtifact } = await import(buildModuleUrl);
  const { deliverPortableArtifact } = await import(deliveryModuleUrl);

  function buildWithHermesViewportFixes(input, options) {
    return withHermesViewportFixes(buildPortableArtifact(input, options));
  }

  const result = await deliverPortableArtifact(
    {
      inputPath: resolve(option("input")),
      outputPath: resolve(option("output")),
    },
    { build: buildWithHermesViewportFixes },
  );
  process.stdout.write(`${JSON.stringify(result)}\n`);
} catch (error) {
  const result = error?.deliveryResult ?? {
    ok: false,
    code: error?.code ?? "delivery_failed",
    error: error?.message ?? String(error),
  };
  process.stderr.write(`${JSON.stringify(result)}\n`);
  process.exitCode = 1;
}
