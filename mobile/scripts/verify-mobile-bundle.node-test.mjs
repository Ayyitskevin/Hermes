import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import {
  MAX_JAVASCRIPT_CHUNK_BYTES,
  verifyMobileBundle,
} from "./verify-mobile-bundle.mjs";

const ENTRY_CHUNK = "assets/index-ENTRY.js";
const UI_CHUNK = "assets/ui-UIHASH.js";
const REPORTS_CHUNK = "assets/reports-REPORT.js";
const VITE_MAP_SOURCE = [
  "const __vite__mapDeps = (indexes, modules = [",
  '  "./ui-UIHASH.js",',
  '  "./reports-REPORT.js",',
  "]) => indexes.map((index) => modules[index]);",
].join("\n");
const DEFAULT_ENTRY_SOURCE = VITE_MAP_SOURCE
  + "\nvoid import(\x60./ui-UIHASH.js\x60);";
const DEFAULT_UI_SOURCE = [
  'import { report } from "./reports-REPORT.js";',
  "export { report };",
].join("\n");
const DEFAULT_REPORTS_SOURCE = "export const report = true;";

let root;

function write(relativePath, content) {
  const target = join(root, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
  return Buffer.byteLength(content);
}

function writeSizedJavaScript(relativePath, bytes) {
  assert.ok(Number.isSafeInteger(bytes) && bytes > 0);
  const source = bytes < 4
    ? ";".repeat(bytes)
    : "/*" + " ".repeat(bytes - 4) + "*/";
  assert.equal(Buffer.byteLength(source), bytes);
  write(relativePath, source);
}

function writeTopologyBundle({
  entrySource = DEFAULT_ENTRY_SOURCE,
  uiSource = DEFAULT_UI_SOURCE,
  reportsSource = DEFAULT_REPORTS_SOURCE,
  indexSource = '<script type="module" src="./assets/index-ENTRY.js"></script>',
} = {}) {
  write("index.html", indexSource);
  let totalJavaScriptBytes = write(ENTRY_CHUNK, entrySource);
  totalJavaScriptBytes += write(UI_CHUNK, uiSource);
  if (reportsSource !== null) {
    totalJavaScriptBytes += write(REPORTS_CHUNK, reportsSource);
  }
  return { totalJavaScriptBytes };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "hermes-mobile-bundle-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

test("accepts the hashed AST topology, backtick import, Vite map strings, and size limit", () => {
  const fixture = writeTopologyBundle();
  writeSizedJavaScript("assets/lazy/app.js", MAX_JAVASCRIPT_CHUNK_BYTES);

  assert.deepEqual(verifyMobileBundle({ webDir: root }), {
    chunkCount: 4,
    totalJavaScriptBytes: fixture.totalJavaScriptBytes + MAX_JAVASCRIPT_CHUNK_BYTES,
    largestChunk: "assets/lazy/app.js",
    largestChunkBytes: MAX_JAVASCRIPT_CHUNK_BYTES,
    maxChunkBytes: MAX_JAVASCRIPT_CHUNK_BYTES,
    topology: {
      entryChunk: ENTRY_CHUNK,
      uiChunk: UI_CHUNK,
      reportsChunk: REPORTS_CHUNK,
    },
  });
});

test("rejects an oversized JavaScript chunk with any emitted module extension", () => {
  writeTopologyBundle();
  writeSizedJavaScript(
    "assets/lazy/app.mjs",
    MAX_JAVASCRIPT_CHUNK_BYTES + 1,
  );
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /assets\/lazy\/app\.mjs \(300001\)/u,
  );
});

test("rejects a bundle with no JavaScript chunks", () => {
  write("index.html", "<main>Hermes</main>");
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /contains no JavaScript chunks/u,
  );
});

test("rejects symbolic links instead of traversing outside the bundle", () => {
  write("target.txt", "not JavaScript");
  symlinkSync(join(root, "target.txt"), join(root, "linked.js"));
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /symbolic link at linked\.js/u,
  );
});

test("rejects a symbolic link used as the bundle root", () => {
  write("real-bundle/entry.js", "export {};");
  const linkedRoot = join(root, "linked-bundle");
  symlinkSync(join(root, "real-bundle"), linkedRoot);
  assert.throws(
    () => verifyMobileBundle({ webDir: linkedRoot }),
    /bundle directory is a symbolic link/u,
  );
});

test("rejects invalid custom limits", () => {
  writeTopologyBundle();
  for (const maxChunkBytes of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(
      () => verifyMobileBundle({ webDir: root, maxChunkBytes }),
      /positive safe integer/u,
    );
  }
});

test("requires a real dynamic entry-to-UI edge instead of Vite map strings", () => {
  writeTopologyBundle({
    entrySource: VITE_MAP_SOURCE + '\nconst uiChunk = "./ui-UIHASH.js";',
  });
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /does not dynamically import UI chunk/u,
  );
});

test("rejects a static entry-to-UI edge even when the dynamic edge exists", () => {
  writeTopologyBundle({
    entrySource: [
      'import "./ui-UIHASH.js";',
      'void import("./ui-UIHASH.js");',
    ].join("\n"),
  });
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /statically imports UI chunk/u,
  );
});

test("rejects a static entry-to-Reports edge", () => {
  writeTopologyBundle({
    entrySource: [
      'import "./reports-REPORT.js";',
      'void import("./ui-UIHASH.js");',
    ].join("\n"),
  });
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /statically imports Reports chunk/u,
  );
});

test("rejects a direct dynamic entry-to-Reports edge", () => {
  writeTopologyBundle({
    entrySource: [
      'void import("./ui-UIHASH.js");',
      'void import("./reports-REPORT.js");',
    ].join("\n"),
  });
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /directly dynamically imports Reports chunk/u,
  );
});

test("rejects a transitive static entry-to-UI edge", () => {
  writeTopologyBundle({
    entrySource: [
      'import "./bridge-BRIDGE.js";',
      'void import("./ui-UIHASH.js");',
    ].join("\n"),
  });
  write("assets/bridge-BRIDGE.js", 'import "./ui-UIHASH.js";');
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /dependency graph reaches UI or Reports outside the direct UI edge/u,
  );
});

test("rejects mixed bridge paths from the entry to Reports", () => {
  writeTopologyBundle({
    entrySource: [
      'import "./bridge-BRIDGE.js";',
      'void import("./ui-UIHASH.js");',
    ].join("\n"),
  });
  write("assets/bridge-BRIDGE.js", 'void import("./reports-REPORT.js");');
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /reaches UI or Reports outside the direct UI edge/u,
  );

  rmSync(root, { recursive: true, force: true });
  root = mkdtempSync(join(tmpdir(), "hermes-mobile-bundle-"));
  writeTopologyBundle({
    entrySource: [
      'void import("./bridge-BRIDGE.js");',
      'void import("./ui-UIHASH.js");',
    ].join("\n"),
  });
  write("assets/bridge-BRIDGE.js", 'import "./reports-REPORT.js";');
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /reaches UI or Reports outside the direct UI edge/u,
  );
});

test("rejects owned reverse dependency cycles", () => {
  writeTopologyBundle({
    uiSource: [
      'import "./reports-REPORT.js";',
      'import "./index-ENTRY.js";',
    ].join("\n"),
  });
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /UI chunk dependency closure reaches the entry chunk/u,
  );

  rmSync(root, { recursive: true, force: true });
  root = mkdtempSync(join(tmpdir(), "hermes-mobile-bundle-"));
  writeTopologyBundle({
    reportsSource: 'import "./ui-UIHASH.js";',
  });
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /Reports chunk dependency closure reaches the entry or UI chunk/u,
  );
});

test("rejects direct CommonJS loading and bare module references", () => {
  writeTopologyBundle({
    reportsSource: 'require("./missing-MODULE.cjs");',
  });
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /contains a direct require call/u,
  );

  rmSync(root, { recursive: true, force: true });
  root = mkdtempSync(join(tmpdir(), "hermes-mobile-bundle-"));
  writeTopologyBundle({
    reportsSource: 'import "reports";',
  });
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /contains a bare or external module reference reports/u,
  );
});

test("does not accept CommonJS require as the runtime UI-to-Reports edge", () => {
  writeTopologyBundle({
    uiSource: 'require("./reports-REPORT.js");',
  });
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /contains a direct require call/u,
  );
});

test("rejects indirect and member CommonJS loading surfaces", () => {
  for (const [index, reportsSource] of [
    'const load = require; load("./missing-MODULE.cjs");',
    'module.require("./missing-MODULE.cjs");',
    'globalThis["require"]("./missing-MODULE.cjs");',
  ].entries()) {
    if (index > 0) {
      rmSync(root, { recursive: true, force: true });
      root = mkdtempSync(join(tmpdir(), "hermes-mobile-bundle-"));
    }
    writeTopologyBundle({ reportsSource });
    assert.throws(
      () => verifyMobileBundle({ webDir: root }),
      /(?:indirect|member) require reference/u,
    );
  }
});

test("rejects unresolved local JavaScript imports anywhere in the emitted graph", () => {
  writeTopologyBundle({
    reportsSource: 'import "./missing-MODULE.js";',
  });
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /references missing local module \.\/missing-MODULE\.js/u,
  );
});

test("normalizes backslashes before checking forbidden static edges", () => {
  writeTopologyBundle({
    entrySource: [
      'import ".\\\\ui-UIHASH.js";',
      'void import("./ui-UIHASH.js");',
    ].join("\n"),
  });
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /statically imports UI chunk/u,
  );
});

test("requires a real static UI-to-Reports edge instead of a filename string", () => {
  writeTopologyBundle({
    uiSource: 'export const reportPath = "./reports-REPORT.js";',
  });
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /does not statically import Reports chunk/u,
  );
});

test("does not accept type-only syntax as a runtime UI-to-Reports edge", () => {
  const typeOnlySources = [
    'export type { report } from "./reports-REPORT.js";',
    'import { type report } from "./reports-REPORT.js";',
    'export { type report } from "./reports-REPORT.js";',
  ];
  for (const [index, uiSource] of typeOnlySources.entries()) {
    if (index > 0) {
      rmSync(root, { recursive: true, force: true });
      root = mkdtempSync(join(tmpdir(), "hermes-mobile-bundle-"));
    }
    writeTopologyBundle({ uiSource });
    assert.throws(
      () => verifyMobileBundle({ webDir: root }),
      /contains type-only module syntax/u,
    );
  }
});

test("resolves query-stripped entry, dynamic UI, and static Reports references", () => {
  writeTopologyBundle({
    indexSource: "<script src='./assets/index-ENTRY.js?build=1' type='module'></script>",
    entrySource: 'void import("./ui-UIHASH.js?preload=1", { with: { type: "javascript" } });',
    uiSource: 'export { report } from "./reports-REPORT.js#owned";',
  });
  assert.deepEqual(verifyMobileBundle({ webDir: root }).topology, {
    entryChunk: ENTRY_CHUNK,
    uiChunk: UI_CHUNK,
    reportsChunk: REPORTS_CHUNK,
  });
});

test("requires exactly one external module script including inline and unquoted forms", () => {
  writeTopologyBundle({
    indexSource: [
      '<script type="module" src="./assets/index-ENTRY.js"></script>',
      '<script type="module">void import("./assets/ui-UIHASH.js")</script>',
    ].join("\n"),
  });
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /must reference exactly one JavaScript module entry/u,
  );

  rmSync(root, { recursive: true, force: true });
  root = mkdtempSync(join(tmpdir(), "hermes-mobile-bundle-"));
  writeTopologyBundle({
    indexSource: [
      '<script type="module" src="./assets/index-ENTRY.js"></script>',
      "<script type=module src=./assets/index-ENTRY.js></script>",
    ].join("\n"),
  });
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /must reference exactly one JavaScript module entry/u,
  );
});

test("rejects additional classic and import-map script execution surfaces", () => {
  writeTopologyBundle({
    indexSource: [
      '<script type="module" src="./assets/index-ENTRY.js"></script>',
      '<script src="./assets/legacy-LEGACY.js"></script>',
    ].join("\n"),
  });
  write("assets/legacy-LEGACY.js", "globalThis.legacy = true;");
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /must reference exactly one JavaScript module entry/u,
  );

  rmSync(root, { recursive: true, force: true });
  root = mkdtempSync(join(tmpdir(), "hermes-mobile-bundle-"));
  writeTopologyBundle({
    indexSource: [
      '<script type="importmap">{"imports":{"reports":"./assets/reports-REPORT.js"}}</script>',
      '<script type="module" src="./assets/index-ENTRY.js"></script>',
    ].join("\n"),
  });
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /must reference exactly one JavaScript module entry/u,
  );
});

test("does not treat data attributes or HTML comments as executable module entries", () => {
  writeTopologyBundle({
    indexSource:
      '<script data-type="module" data-src="./assets/index-ENTRY.js"></script>',
  });
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /must reference exactly one JavaScript module entry/u,
  );

  rmSync(root, { recursive: true, force: true });
  root = mkdtempSync(join(tmpdir(), "hermes-mobile-bundle-"));
  writeTopologyBundle({
    indexSource:
      '<!-- <script type="module" src="./assets/index-ENTRY.js"></script> -->',
  });
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /must reference exactly one JavaScript module entry/u,
  );
});

test("ignores script-shaped text in inert HTML contexts", () => {
  const fakeModule = '<script type="module" src="./assets/index-ENTRY.js"></script>';
  const inertDocuments = [
    `<div data-entry='${fakeModule}'></div>`,
    `<textarea>${fakeModule}</textarea>`,
    `<template>${fakeModule}</template>`,
    `<!-- ${fakeModule}`,
    `<!-- ${fakeModule} --!>`,
    `<script>const fake = '<script type="module" src="./assets/index-ENTRY.js">';</script>`,
    '<script\u00a0type="module" src="./assets/index-ENTRY.js"></script>',
    '< script type="module" src="./assets/index-ENTRY.js"></script>',
  ];
  for (const [index, indexSource] of inertDocuments.entries()) {
    if (index > 0) {
      rmSync(root, { recursive: true, force: true });
      root = mkdtempSync(join(tmpdir(), "hermes-mobile-bundle-"));
    }
    writeTopologyBundle({ indexSource });
    assert.throws(
      () => verifyMobileBundle({ webDir: root }),
      /(?:markup inside a quoted attribute|unsupported markup|must reference exactly one JavaScript module entry)/u,
    );
  }
});

test("rejects bogus markup that can expose scripts hidden by quote-aware scanning", () => {
  const moduleEntry = '<script type="module" src="./assets/index-ENTRY.js"></script>';
  const executableScript = "<script>globalThis.evil = true;</script>";
  const documents = [
    `<!bogus a=">${executableScript}">${moduleEntry}`,
    `<?bogus a=">${executableScript}">${moduleEntry}`,
    `< a=">${executableScript}">${moduleEntry}`,
    `<a=">${executableScript}">${moduleEntry}`,
    `<a =">${executableScript}">${moduleEntry}`,
    `<a /=">${executableScript}">${moduleEntry}`,
    `<a b/=">${executableScript}">${moduleEntry}`,
  ];
  for (const [index, indexSource] of documents.entries()) {
    if (index > 0) {
      rmSync(root, { recursive: true, force: true });
      root = mkdtempSync(join(tmpdir(), "hermes-mobile-bundle-"));
    }
    writeTopologyBundle({ indexSource });
    assert.throws(
      () => verifyMobileBundle({ webDir: root }),
      /(?:markup inside a quoted attribute|unsupported markup around executable scripts)/u,
    );
  }
});

test("rejects executable foreign-content namespaces instead of applying HTML-only rules", () => {
  const moduleEntry = '<script type="module" src="./assets/index-ENTRY.js"></script>';
  const foreignDocuments = [
    `<svg><title><script type="module">globalThis.evil = true;</script></title></svg>${moduleEntry}`,
    `<svg><template><script type="module">globalThis.evil = true;</script></template></svg>${moduleEntry}`,
    `<math><mtext><script type="module">globalThis.evil = true;</script></mtext></math>${moduleEntry}`,
  ];
  for (const [index, indexSource] of foreignDocuments.entries()) {
    if (index > 0) {
      rmSync(root, { recursive: true, force: true });
      root = mkdtempSync(join(tmpdir(), "hermes-mobile-bundle-"));
    }
    writeTopologyBundle({ indexSource });
    assert.throws(
      () => verifyMobileBundle({ webDir: root }),
      /unsupported executable foreign content (?:svg|math)/u,
    );
  }
});

test("tracks abrupt comments, raw-text end tags, and quotes in unquoted attributes", () => {
  const moduleEntry = '<script type="module" src="./assets/index-ENTRY.js"></script>';
  const doubleEntryDocuments = [
    `${moduleEntry}<!-->${moduleEntry}`,
    `${moduleEntry}<!--->${moduleEntry}`,
    `${moduleEntry}<style>body{color:black}</style data-x>${moduleEntry}`,
    `${moduleEntry}<div data=x'y></div>${moduleEntry}`,
    `${moduleEntry}<div data-comment="<!--"></div>${moduleEntry}`,
  ];
  for (const [index, indexSource] of doubleEntryDocuments.entries()) {
    if (index > 0) {
      rmSync(root, { recursive: true, force: true });
      root = mkdtempSync(join(tmpdir(), "hermes-mobile-bundle-"));
    }
    writeTopologyBundle({ indexSource });
    assert.throws(
      () => verifyMobileBundle({ webDir: root }),
      /(?:markup inside a quoted attribute|must reference exactly one JavaScript module entry)/u,
    );
  }
});

test("fails closed on character-referenced module entry attributes", () => {
  writeTopologyBundle({
    indexSource: [
      '<script type="module" src="./assets/index-ENTRY.js"></script>',
      '<script type="m&#111;dule" src="./assets/index-ENTRY.js"></script>',
    ].join("\n"),
  });
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /ambiguous character reference/u,
  );
});

test("uses HTML rather than JavaScript whitespace for the module type", () => {
  writeTopologyBundle({
    indexSource:
      '<script type="module\u00a0" src="./assets/index-ENTRY.js"></script>',
  });
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /must reference exactly one JavaScript module entry/u,
  );
});

test("rejects non-literal dynamic imports and percent-encoded local paths", () => {
  writeTopologyBundle({
    entrySource: [
      'const path = "./ui-UIHASH.js";',
      "void import(path);",
      'void import("./ui-UIHASH.js");',
    ].join("\n"),
  });
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /contains a non-literal dynamic import/u,
  );

  rmSync(root, { recursive: true, force: true });
  root = mkdtempSync(join(tmpdir(), "hermes-mobile-bundle-"));
  writeTopologyBundle({
    entrySource: [
      'import "./%2e/ui-UIHASH.js";',
      'void import("./ui-UIHASH.js");',
    ].join("\n"),
  });
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /non-canonical percent encoding/u,
  );

  rmSync(root, { recursive: true, force: true });
  root = mkdtempSync(join(tmpdir(), "hermes-mobile-bundle-"));
  writeTopologyBundle({
    entrySource: [
      "void import();",
      'void import("./ui-UIHASH.js");',
    ].join("\n"),
  });
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /contains an invalid dynamic import/u,
  );
});

test("requires index.html to resolve exactly one hashed entry chunk", () => {
  writeTopologyBundle({
    indexSource: '<script type="module" src="./assets/entry-OTHER.js"></script>',
  });
  write("assets/entry-OTHER.js", 'void import("./ui-UIHASH.js");');
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /does not resolve to the hashed entry chunk/u,
  );

  rmSync(root, { recursive: true, force: true });
  root = mkdtempSync(join(tmpdir(), "hermes-mobile-bundle-"));
  writeTopologyBundle();
  write("assets/index-SECOND.js", 'void import("./ui-UIHASH.js");');
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /expected exactly one hashed index JavaScript chunk; found 2/u,
  );
});

test("rejects missing or duplicate hashed ownership chunks", () => {
  writeTopologyBundle({ reportsSource: null });
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /expected exactly one hashed reports JavaScript chunk; found 0/u,
  );

  rmSync(root, { recursive: true, force: true });
  root = mkdtempSync(join(tmpdir(), "hermes-mobile-bundle-"));
  writeTopologyBundle();
  write("assets/ui-SECOND.js", "export {};");
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /expected exactly one hashed ui JavaScript chunk; found 2/u,
  );
});

test("fails closed when a topology chunk is not valid JavaScript", () => {
  writeTopologyBundle({ entrySource: "\0" });
  assert.throws(
    () => verifyMobileBundle({ webDir: root }),
    /could not parse assets\/index-ENTRY\.js/u,
  );
});
