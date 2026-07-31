import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import { join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";

export const MAX_JAVASCRIPT_CHUNK_BYTES = 300_000;
const HTML_WHITESPACE = /[ \t\n\f\r]/u;

function fail(message) {
  throw new Error("Mobile bundle verification failed: " + message);
}

function listJavaScriptChunks(root, prefix = "") {
  if (!existsSync(root)) {
    fail("missing production bundle directory " + root);
  }
  const rootStatus = lstatSync(root);
  if (rootStatus.isSymbolicLink()) {
    fail("production bundle directory is a symbolic link at " + (prefix || root));
  }
  if (!rootStatus.isDirectory()) fail("production bundle path is not a directory " + root);
  return readdirSync(root, { withFileTypes: true })
    .flatMap((entry) => {
      const relativePath = prefix.length === 0
        ? entry.name
        : prefix + "/" + entry.name;
      const absolutePath = join(root, entry.name);
      if (entry.isSymbolicLink()) {
        fail("production bundle contains a symbolic link at " + relativePath);
      }
      if (entry.isDirectory()) {
        return listJavaScriptChunks(absolutePath, relativePath);
      }
      if (!entry.isFile() || !/\.(?:c|m)?js$/u.test(entry.name)) return [];
      return [{ relativePath, bytes: statSync(absolutePath).size }];
    });
}

function parseScriptAttributes(tag) {
  const opening = /^<script(?:[ \t\n\f\r/>]|$)/iu.exec(tag);
  if (opening === null) fail("index.html contains an invalid script tag");
  const attributes = new Map();
  let cursor = "<script".length;
  while (cursor < tag.length) {
    while (HTML_WHITESPACE.test(tag[cursor] ?? "")) cursor += 1;
    const character = tag[cursor];
    if (character === undefined || character === ">") break;
    if (character === "/") {
      cursor += 1;
      continue;
    }

    const nameStart = cursor;
    while (
      cursor < tag.length
      && !/[ \t\n\f\r=>/]/u.test(tag[cursor] ?? "")
    ) cursor += 1;
    if (cursor === nameStart) fail("index.html contains an invalid script attribute");
    const name = tag.slice(nameStart, cursor).toLowerCase();
    while (HTML_WHITESPACE.test(tag[cursor] ?? "")) cursor += 1;

    let value = null;
    if (tag[cursor] === "=") {
      cursor += 1;
      while (HTML_WHITESPACE.test(tag[cursor] ?? "")) cursor += 1;
      const quote = tag[cursor];
      if (quote === '"' || quote === "'") {
        cursor += 1;
        const valueStart = cursor;
        while (cursor < tag.length && tag[cursor] !== quote) cursor += 1;
        if (cursor >= tag.length) fail("index.html contains an unterminated script attribute");
        value = tag.slice(valueStart, cursor);
        cursor += 1;
      } else {
        const valueStart = cursor;
        while (
          cursor < tag.length
          && !/[ \t\n\f\r>]/u.test(tag[cursor] ?? "")
        ) cursor += 1;
        value = tag.slice(valueStart, cursor);
      }
    }
    if (attributes.has(name)) {
      fail("index.html contains a duplicate script attribute " + name);
    }
    attributes.set(name, value);
  }
  return attributes;
}

function findTagEnd(html, start) {
  let quote = null;
  let awaitingValue = false;
  let unquotedValue = false;
  let tagName = true;
  let cursor = start + 1;
  if (html[cursor] === "/") cursor += 1;
  for (; cursor < html.length; cursor += 1) {
    const character = html[cursor];
    if (tagName) {
      if (character === ">") return cursor + 1;
      if (HTML_WHITESPACE.test(character ?? "") || character === "/") {
        tagName = false;
      }
      continue;
    }
    if (quote !== null) {
      if (character === "<") {
        fail("index.html contains markup inside a quoted attribute");
      }
      if (character === quote) quote = null;
      continue;
    }
    if (unquotedValue) {
      if (character === ">") return cursor + 1;
      if (HTML_WHITESPACE.test(character ?? "")) unquotedValue = false;
      continue;
    }
    if (awaitingValue) {
      if (HTML_WHITESPACE.test(character ?? "")) continue;
      awaitingValue = false;
      if (character === '"' || character === "'") {
        quote = character;
      } else if (character === ">") {
        return cursor + 1;
      } else {
        unquotedValue = true;
      }
      continue;
    }
    if (character === "=") {
      awaitingValue = true;
    } else if (character === ">") {
      return cursor + 1;
    }
  }
  fail("index.html contains an unterminated tag");
}

function commentEnd(html, start) {
  if (html[start + 4] === ">") return start + 5;
  if (html.startsWith("->", start + 4)) return start + 6;
  const conventional = html.indexOf("-->", start + 4);
  const bang = html.indexOf("--!>", start + 4);
  if (conventional === -1 && bang === -1) return html.length;
  if (conventional === -1) return bang + 4;
  if (bang === -1) return conventional + 3;
  return conventional < bang ? conventional + 3 : bang + 4;
}

function tagIdentity(tag) {
  const match = /^<(\/?)([A-Za-z][A-Za-z0-9:-]*)(?=[ \t\n\f\r/>])/u.exec(tag);
  if (match === null) return null;
  return {
    closing: match[1] === "/",
    name: (match[2] ?? "").toLowerCase(),
  };
}

function rawTextEnd(html, tagName, start) {
  const closing = new RegExp(
    "</" + tagName + "(?=[ \\t\\n\\f\\r/>])",
    "igu",
  );
  closing.lastIndex = start;
  const match = closing.exec(html);
  return match === null ? html.length : findTagEnd(html, match.index);
}

function executableScriptTags(html) {
  const tags = [];
  const rawTextElements = new Set([
    "iframe",
    "noembed",
    "noframes",
    "noscript",
    "style",
    "textarea",
    "title",
    "xmp",
  ]);
  let cursor = 0;
  let templateDepth = 0;
  while (cursor < html.length) {
    const opening = html.indexOf("<", cursor);
    if (opening === -1) break;
    cursor = opening;
    if (html.startsWith("<!--", cursor)) {
      cursor = commentEnd(html, cursor);
      continue;
    }
    const doctype = /^<!doctype[ \t\n\f\r]+html[ \t\n\f\r]*>/iu.exec(
      html.slice(cursor),
    );
    if (doctype !== null) {
      cursor += doctype[0].length;
      continue;
    }
    const end = findTagEnd(html, cursor);
    const tag = html.slice(cursor, end);
    const identity = tagIdentity(tag);
    if (identity === null) {
      fail("index.html contains unsupported markup around executable scripts");
    }
    if (
      !identity.closing
      && templateDepth === 0
      && (identity.name === "svg" || identity.name === "math")
    ) {
      fail(
        "index.html contains unsupported executable foreign content "
          + identity.name,
      );
    }
    if (identity.closing) {
      if (identity.name === "template" && templateDepth > 0) templateDepth -= 1;
      cursor = end;
      continue;
    }
    if (identity.name === "template") {
      templateDepth += 1;
      cursor = end;
      continue;
    }
    if (identity.name === "plaintext") break;
    if (identity.name === "script") {
      if (templateDepth === 0) tags.push(tag);
      cursor = rawTextEnd(html, "script", end);
      continue;
    }
    if (rawTextElements.has(identity.name)) {
      cursor = rawTextEnd(html, identity.name, end);
      continue;
    }
    cursor = end;
  }
  return tags;
}

function stripQueryAndFragment(value) {
  return value.replaceAll("\\", "/").split(/[?#]/u, 1)[0] ?? "";
}

function resolveBundleReference(importerPath, specifier) {
  const cleanSpecifier = stripQueryAndFragment(specifier);
  if (cleanSpecifier.length === 0) return null;
  if (/%[0-9A-Fa-f]{2}/u.test(cleanSpecifier)) {
    fail("JavaScript chunk reference contains non-canonical percent encoding " + specifier);
  }
  let resolvedPath;
  if (cleanSpecifier.startsWith("/")) {
    resolvedPath = posix.normalize(cleanSpecifier.slice(1));
  } else if (cleanSpecifier.startsWith(".")) {
    resolvedPath = posix.normalize(posix.join(posix.dirname(importerPath), cleanSpecifier));
  } else {
    return null;
  }
  if (resolvedPath === ".." || resolvedPath.startsWith("../")) return null;
  return resolvedPath.replace(/^\.\//u, "");
}

function findEntryChunk(webDir, chunksByPath) {
  const indexPath = join(webDir, "index.html");
  if (!existsSync(indexPath)) fail("production bundle is missing index.html");
  const indexStatus = lstatSync(indexPath);
  if (indexStatus.isSymbolicLink()) fail("production bundle index.html is a symbolic link");
  if (!indexStatus.isFile()) fail("production bundle index.html is not a file");

  const scripts = executableScriptTags(readFileSync(indexPath, "utf8"))
    .map((tag) => parseScriptAttributes(tag));
  const moduleScripts = scripts.filter((attributes) => {
      const type = attributes.get("type");
      const source = attributes.get("src");
      if (
        (typeof type === "string" && type.includes("&"))
        || (typeof source === "string" && source.includes("&"))
      ) {
        fail("index.html module entry contains an ambiguous character reference");
      }
      return type?.toLowerCase() === "module";
    });
  if (
    scripts.length !== 1
    || moduleScripts.length !== 1
    || typeof moduleScripts[0]?.get("src") !== "string"
    || moduleScripts[0]?.get("src")?.length === 0
  ) {
    fail("index.html must reference exactly one JavaScript module entry");
  }
  const entryPath = resolveBundleReference("index.html", moduleScripts[0].get("src"));
  if (entryPath === null || !chunksByPath.has(entryPath)) {
    fail("index.html module entry does not resolve to an emitted JavaScript chunk");
  }
  return entryPath;
}

function findOwnedChunk(chunks, owner) {
  const pattern = new RegExp(
    "(?:^|/)" + owner + "-[^/]+\\.(?:c|m)?js$",
    "u",
  );
  const matches = chunks.filter((chunk) => pattern.test(chunk.relativePath));
  if (matches.length !== 1) {
    fail("expected exactly one hashed " + owner + " JavaScript chunk; found " + matches.length);
  }
  return matches[0].relativePath;
}

function literalModuleSpecifier(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return null;
}

function readModuleReferences(webDir, chunkPath, chunksByPath) {
  const source = readFileSync(join(webDir, chunkPath), "utf8");
  const sourceFile = ts.createSourceFile(
    chunkPath,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const diagnostics = sourceFile.parseDiagnostics ?? [];
  if (diagnostics.length > 0) {
    fail(
      "could not parse "
        + chunkPath
        + ": "
        + ts.flattenDiagnosticMessageText(diagnostics[0].messageText, " "),
    );
  }

  const staticReferences = new Set();
  const dynamicReferences = new Set();
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (
        (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly === true)
        || (ts.isExportDeclaration(node) && node.isTypeOnly)
        || (
          ts.isImportDeclaration(node)
          && node.importClause?.namedBindings !== undefined
          && ts.isNamedImports(node.importClause.namedBindings)
          && node.importClause.namedBindings.elements.some((element) => element.isTypeOnly)
        )
        || (
          ts.isExportDeclaration(node)
          && node.exportClause !== undefined
          && ts.isNamedExports(node.exportClause)
          && node.exportClause.elements.some((element) => element.isTypeOnly)
        )
      ) {
        fail("JavaScript chunk " + chunkPath + " contains type-only module syntax");
      }
      if (node.moduleSpecifier !== undefined) {
        const specifier = literalModuleSpecifier(node.moduleSpecifier);
        if (specifier !== null) staticReferences.add(specifier);
      }
    } else if (
      ts.isCallExpression(node)
      && node.expression.kind === ts.SyntaxKind.ImportKeyword
    ) {
      if (node.arguments.length < 1 || node.arguments.length > 2) {
        fail("JavaScript chunk " + chunkPath + " contains an invalid dynamic import");
      }
      const argument = node.arguments[0];
      if (argument !== undefined) {
        const specifier = literalModuleSpecifier(argument);
        if (specifier === null) {
          fail("JavaScript chunk " + chunkPath + " contains a non-literal dynamic import");
        }
        dynamicReferences.add(specifier);
      }
    } else if (
      ts.isCallExpression(node)
      && ts.isIdentifier(node.expression)
      && node.expression.text === "require"
    ) {
      fail("JavaScript chunk " + chunkPath + " contains a direct require call");
    } else if (
      ts.isIdentifier(node)
      && node.text === "require"
      && !(
        ts.isCallExpression(node.parent)
        && node.parent.expression === node
      )
    ) {
      fail("JavaScript chunk " + chunkPath + " contains an indirect require reference");
    } else if (
      ts.isPropertyAccessExpression(node)
      && node.name.text === "require"
    ) {
      fail("JavaScript chunk " + chunkPath + " contains a member require reference");
    } else if (
      ts.isElementAccessExpression(node)
      && literalModuleSpecifier(node.argumentExpression) === "require"
    ) {
      fail("JavaScript chunk " + chunkPath + " contains a member require reference");
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  const resolveReferences = (references) => new Set(
    Array.from(references).flatMap((specifier) => {
      const resolvedPath = resolveBundleReference(chunkPath, specifier);
      const cleanSpecifier = stripQueryAndFragment(specifier);
      const local = cleanSpecifier.startsWith(".") || cleanSpecifier.startsWith("/");
      if (!local) {
        fail("JavaScript chunk " + chunkPath + " contains a bare or external module reference "
          + specifier);
      }
      if (resolvedPath === null || !chunksByPath.has(resolvedPath)) {
        fail(
          "JavaScript chunk "
            + chunkPath
            + " references missing local module "
            + specifier,
        );
      }
      return [resolvedPath];
    }),
  );
  return {
    staticReferences: resolveReferences(staticReferences),
    dynamicReferences: resolveReferences(dynamicReferences),
  };
}

function reachableChunks(graph, start, edgeKinds) {
  const reached = new Set();
  const pending = [...edgeKinds.flatMap((edgeKind) => (
    Array.from(graph.get(start)?.[edgeKind] ?? [])
  ))];
  while (pending.length > 0) {
    const chunk = pending.pop();
    if (chunk === undefined || reached.has(chunk)) continue;
    reached.add(chunk);
    const references = graph.get(chunk);
    if (references === undefined) continue;
    for (const edgeKind of edgeKinds) {
      pending.push(...references[edgeKind]);
    }
  }
  return reached;
}

function verifyChunkTopology(webDir, chunks) {
  const chunksByPath = new Map(chunks.map((chunk) => [chunk.relativePath, chunk]));
  const entryChunk = findOwnedChunk(chunks, "index");
  const uiChunk = findOwnedChunk(chunks, "ui");
  const reportsChunk = findOwnedChunk(chunks, "reports");
  const indexedEntryChunk = findEntryChunk(webDir, chunksByPath);
  if (indexedEntryChunk !== entryChunk) {
    fail("index.html module entry does not resolve to the hashed entry chunk " + entryChunk);
  }
  const graph = new Map(chunks.map((chunk) => [
    chunk.relativePath,
    readModuleReferences(webDir, chunk.relativePath, chunksByPath),
  ]));
  const entryReferences = graph.get(entryChunk);
  const uiReferences = graph.get(uiChunk);
  if (entryReferences === undefined || uiReferences === undefined) {
    fail("bundle topology is missing an owned JavaScript chunk");
  }

  if (entryReferences.staticReferences.has(uiChunk)) {
    fail("entry chunk " + entryChunk + " statically imports UI chunk " + uiChunk);
  }
  if (entryReferences.staticReferences.has(reportsChunk)) {
    fail("entry chunk " + entryChunk + " statically imports Reports chunk " + reportsChunk);
  }
  if (!entryReferences.dynamicReferences.has(uiChunk)) {
    fail("entry chunk " + entryChunk + " does not dynamically import UI chunk " + uiChunk);
  }
  if (entryReferences.dynamicReferences.has(reportsChunk)) {
    fail("entry chunk " + entryChunk + " directly dynamically imports Reports chunk "
      + reportsChunk);
  }
  if (!uiReferences.staticReferences.has(reportsChunk)) {
    fail("UI chunk " + uiChunk + " does not statically import Reports chunk " + reportsChunk);
  }
  const graphWithoutDirectUi = new Map(graph);
  graphWithoutDirectUi.set(entryChunk, {
    staticReferences: new Set(
      Array.from(entryReferences.staticReferences).filter((chunk) => chunk !== uiChunk),
    ),
    dynamicReferences: new Set(
      Array.from(entryReferences.dynamicReferences).filter((chunk) => chunk !== uiChunk),
    ),
  });
  const alternateEntryClosure = reachableChunks(
    graphWithoutDirectUi,
    entryChunk,
    ["staticReferences", "dynamicReferences"],
  );
  if (alternateEntryClosure.has(uiChunk) || alternateEntryClosure.has(reportsChunk)) {
    fail("entry chunk dependency graph reaches UI or Reports outside the direct UI edge");
  }
  const entryStaticClosure = reachableChunks(graph, entryChunk, ["staticReferences"]);
  if (entryStaticClosure.has(uiChunk) || entryStaticClosure.has(reportsChunk)) {
    fail("entry chunk static dependency closure reaches an owned UI or Reports chunk");
  }
  const uiClosure = reachableChunks(
    graph,
    uiChunk,
    ["staticReferences", "dynamicReferences"],
  );
  if (uiClosure.has(entryChunk)) {
    fail("UI chunk dependency closure reaches the entry chunk");
  }
  const reportsClosure = reachableChunks(
    graph,
    reportsChunk,
    ["staticReferences", "dynamicReferences"],
  );
  if (reportsClosure.has(entryChunk) || reportsClosure.has(uiChunk)) {
    fail("Reports chunk dependency closure reaches the entry or UI chunk");
  }

  return {
    entryChunk,
    uiChunk,
    reportsChunk,
  };
}

export function verifyMobileBundle({
  webDir,
  maxChunkBytes = MAX_JAVASCRIPT_CHUNK_BYTES,
}) {
  if (!Number.isSafeInteger(maxChunkBytes) || maxChunkBytes <= 0) {
    fail("maxChunkBytes must be a positive safe integer");
  }
  const chunks = listJavaScriptChunks(webDir)
    .sort((left, right) => left.relativePath.localeCompare(right.relativePath));
  if (chunks.length === 0) fail("production bundle contains no JavaScript chunks");
  const oversized = chunks.filter((chunk) => chunk.bytes > maxChunkBytes);
  if (oversized.length > 0) {
    fail("JavaScript chunks exceed " + maxChunkBytes + " bytes: "
      + oversized.map((chunk) => chunk.relativePath + " (" + chunk.bytes + ")").join(", "));
  }
  const largest = chunks.reduce((current, candidate) => (
    candidate.bytes > current.bytes ? candidate : current
  ));
  const topology = verifyChunkTopology(webDir, chunks);
  return {
    chunkCount: chunks.length,
    totalJavaScriptBytes: chunks.reduce((total, chunk) => total + chunk.bytes, 0),
    largestChunk: largest.relativePath,
    largestChunkBytes: largest.bytes,
    maxChunkBytes,
    topology,
  };
}

function main() {
  const evidence = verifyMobileBundle({
    webDir: resolve(process.cwd(), "dist-mobile"),
  });
  process.stdout.write(
    "Mobile bundle verification passed: "
      + evidence.chunkCount
      + " JavaScript chunks totaling "
      + evidence.totalJavaScriptBytes
      + " bytes; largest "
      + evidence.largestChunk
      + " ("
      + evidence.largestChunkBytes
      + "/"
      + evidence.maxChunkBytes
      + " bytes); topology "
      + evidence.topology.entryChunk
      + " dynamically imports "
      + evidence.topology.uiChunk
      + ", which statically imports "
      + evidence.topology.reportsChunk
      + ".\n",
  );
}

const invokedPath = process.argv[1] === undefined ? "" : resolve(process.argv[1]);
if (invokedPath === fileURLToPath(import.meta.url)) {
  main();
}
