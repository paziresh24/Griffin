// Static scope check across web, timeline, server and broker sources: catches undeclared
// identifiers (e.g. `ReferenceError: nova is not defined`) in JS and JSX before build/merge.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { transformWithOxc, parseAst } from "vite";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const SOURCE_DIRS = ["apps/web/src", "packages/timeline/src", "apps/server/src", "apps/broker/src"];

const BROWSER_GLOBALS = new Set([
  ...Object.getOwnPropertyNames(globalThis),
  "window", "document", "navigator", "location", "history", "localStorage", "sessionStorage",
  "fetch", "Request", "Response", "Headers", "AbortController", "AbortSignal", "FormData", "Blob", "File", "FileReader",
  "URL", "URLSearchParams", "WebSocket", "EventSource", "Event", "CustomEvent", "MessageChannel", "MessagePort",
  "HTMLElement", "SVGElement", "Element", "Node", "NodeFilter", "TreeWalker", "DOMParser", "XMLSerializer",
  "DOMRect", "DOMMatrixReadOnly", "Selection", "Range", "Highlight",
  "IntersectionObserver", "ResizeObserver", "MutationObserver", "PerformanceObserver",
  "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle", "matchMedia", "performance", "crypto", "TextEncoder", "TextDecoder",
  "setTimeout", "clearTimeout", "setInterval", "clearInterval", "queueMicrotask", "structuredClone", "atob", "btoa",
  "alert", "confirm", "prompt", "console", "process", "Buffer", "global", "globalThis",
  "Image", "Audio", "Video", "Option", "ClipboardItem", "Notification", "BroadcastChannel", "Worker",
  "createImageBitmap", "OffscreenCanvas", "XMLHttpRequest", "AudioContext", "OfflineAudioContext", "MediaRecorder",
  "KeyboardEvent", "MouseEvent", "ClipboardEvent", "StorageEvent", "DragEvent", "FocusEvent", "PointerEvent", "WheelEvent",
  "CSS", "FontFace", "ReadableStream", "WritableStream", "TransformStream", "CompressionStream", "DecompressionStream",
  "PublicKeyCredential", "AuthenticatorAssertionResponse", "AuthenticatorAttestationResponse", "EventTarget",
]);

function walkFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "dist") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkFiles(p));
    else if (/\.(js|jsx|mjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

function collectPatternNames(pat, out = []) {
  if (!pat) return out;
  switch (pat.type) {
    case "Identifier": out.push(pat.name); break;
    case "ObjectPattern":
      for (const p of pat.properties) collectPatternNames(p.type === "RestElement" ? p.argument : p.value, out);
      break;
    case "ArrayPattern":
      for (const el of pat.elements) collectPatternNames(el, out);
      break;
    case "AssignmentPattern":
      collectPatternNames(pat.left, out);
      break;
    case "RestElement":
      collectPatternNames(pat.argument, out);
      break;
  }
  return out;
}

function collectHoisted(node, set, isRoot = false) {
  if (!node || typeof node !== "object") return;
  if (!isRoot && (node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression")) {
    if (node.type === "FunctionDeclaration" && node.id) set.add(node.id.name);
    return;
  }
  if (node.type === "VariableDeclaration" && node.kind === "var") {
    for (const d of node.declarations) for (const n of collectPatternNames(d.id)) set.add(n);
  }
  if (node.type === "ClassDeclaration" && node.id && isRoot) set.add(node.id.name);
  for (const k of Object.keys(node)) {
    const v = node[k];
    if (Array.isArray(v)) {
      for (const item of v) collectHoisted(item, set, false);
    } else if (v && typeof v.type === "string") {
      collectHoisted(v, set, false);
    }
  }
}

function collectBlockDeclared(stmts, set) {
  for (const s of stmts || []) {
    if (!s) continue;
    if (s.type === "ImportDeclaration") {
      for (const sp of s.specifiers) if (sp.local) set.add(sp.local.name);
    } else if (s.type === "ExportNamedDeclaration" || s.type === "ExportDefaultDeclaration") {
      if (!s.source && s.declaration) collectBlockDeclared([s.declaration], set);
    } else if (s.type === "VariableDeclaration" && s.kind !== "var") {
      for (const d of s.declarations) for (const n of collectPatternNames(d.id)) set.add(n);
    } else if ((s.type === "FunctionDeclaration" || s.type === "ClassDeclaration") && s.id) {
      set.add(s.id.name);
    }
  }
}

function lineColAt(code, offset) {
  const head = code.slice(0, offset);
  const lines = head.split("\n");
  return { line: lines.length, col: lines[lines.length - 1].length + 1 };
}

export async function findUndefinedIdentifiers(code, filename = "file.jsx", { jsx = true } = {}) {
  const tr = jsx ? await transformWithOxc(code, filename, { jsx: { runtime: "automatic" } }) : { code };
  const ast = parseAst(tr.code);
  const errors = [];
  const rootScope = new Set(BROWSER_GLOBALS);
  collectHoisted(ast, rootScope, true);
  collectBlockDeclared(ast.body, rootScope);

  function bindPattern(pat, scope) {
    if (!pat) return;
    switch (pat.type) {
      case "Identifier": scope.add(pat.name); break;
      case "AssignmentPattern": visit(pat.right, scope); bindPattern(pat.left, scope); break;
      case "ObjectPattern":
        for (const p of pat.properties) {
          if (p.type === "Property") {
            if (p.computed) visit(p.key, scope);
            bindPattern(p.value, scope);
          } else {
            bindPattern(p.argument, scope);
          }
        }
        break;
      case "ArrayPattern":
        for (const el of pat.elements) bindPattern(el, scope);
        break;
      case "RestElement":
        bindPattern(pat.argument, scope);
        break;
    }
  }

  function visit(node, scope) {
    if (!node || typeof node !== "object") return;
    switch (node.type) {
      case "Identifier":
        if (!scope.has(node.name)) {
          const pos = lineColAt(tr.code, node.start);
          errors.push({ name: node.name, ...pos });
        }
        return;
      case "BlockStatement": {
        const s = new Set(scope);
        collectBlockDeclared(node.body, s);
        for (const st of node.body) visit(st, s);
        return;
      }
      case "SwitchStatement": {
        visit(node.discriminant, scope);
        const s = new Set(scope);
        for (const c of node.cases) collectBlockDeclared(c.consequent, s);
        for (const c of node.cases) {
          if (c.test) visit(c.test, s);
          for (const st of c.consequent) visit(st, s);
        }
        return;
      }
      case "ForStatement":
      case "ForInStatement":
      case "ForOfStatement": {
        const s = new Set(scope);
        if (node.init?.type === "VariableDeclaration" && node.init.kind !== "var") {
          for (const d of node.init.declarations) for (const n of collectPatternNames(d.id)) s.add(n);
        }
        if (node.left?.type === "VariableDeclaration" && node.left.kind !== "var") {
          for (const d of node.left.declarations) for (const n of collectPatternNames(d.id)) s.add(n);
        }
        visit(node.init, s);
        visit(node.left, s);
        visit(node.right, s);
        visit(node.test, s);
        visit(node.update, s);
        visit(node.body, s);
        return;
      }
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression": {
        const s = new Set(scope);
        if (node.id) s.add(node.id.name);
        s.add("arguments");
        for (const p of node.params) bindPattern(p, s);
        collectHoisted(node.body, s, true);
        if (node.body.type === "BlockStatement") {
          collectBlockDeclared(node.body.body, s);
          for (const st of node.body.body) visit(st, s);
        } else {
          visit(node.body, s);
        }
        return;
      }
      case "CatchClause": {
        const s = new Set(scope);
        if (node.param) bindPattern(node.param, s);
        if (node.body) {
          collectBlockDeclared(node.body.body, s);
          for (const st of node.body.body) visit(st, s);
        }
        return;
      }
      case "ClassDeclaration":
      case "ClassExpression": {
        const s = new Set(scope);
        if (node.id) s.add(node.id.name);
        if (node.superClass) visit(node.superClass, scope);
        visit(node.body, s);
        return;
      }
      case "MemberExpression":
        visit(node.object, scope);
        if (node.computed) visit(node.property, scope);
        return;
      case "Property":
        if (node.computed) visit(node.key, scope);
        visit(node.value, scope);
        return;
      case "MethodDefinition":
      case "PropertyDefinition":
        if (node.computed) visit(node.key, scope);
        visit(node.value, scope);
        return;
      case "VariableDeclarator":
        bindPattern(node.id, new Set(scope));
        if (node.init) visit(node.init, scope);
        return;
      case "ExportNamedDeclaration":
        if (node.source) return;
        if (node.declaration) visit(node.declaration, scope);
        for (const sp of node.specifiers || []) visit(sp.local, scope);
        return;
      case "ImportDeclaration":
      case "ExportAllDeclaration":
      case "MetaProperty":
      case "BreakStatement":
      case "ContinueStatement":
        return;
      case "LabeledStatement":
        visit(node.body, scope);
        return;
      case "UnaryExpression":
        if (node.operator === "typeof" && node.argument?.type === "Identifier") return;
        visit(node.argument, scope);
        return;
      default:
        for (const k of Object.keys(node)) {
          if (k === "type" || k === "start" || k === "end") continue;
          const v = node[k];
          if (Array.isArray(v)) {
            for (const item of v) if (item && typeof item.type === "string") visit(item, scope);
          } else if (v && typeof v.type === "string") {
            visit(v, scope);
          }
        }
    }
  }

  for (const st of ast.body) visit(st, rootScope);
  return errors;
}

test("no-undef checker catches undeclared JSX identifier like missing nova", async () => {
  const broken = `import { useState } from "react";
export function Demo({ group }) {
  const [open] = useState(false);
  return <div>{group && open ? (nova ? <span>a</span> : <span>b</span>) : null}</div>;
}`;
  const errs = await findUndefinedIdentifiers(broken, "Demo.jsx", { jsx: true });
  assert.deepEqual(errs.map((e) => e.name), ["nova"]);
});

test("no-undef checker allows scoped declarations, hoisted fns, defaults and globals", async () => {
  const clean = `import { useState } from "react";
export function Demo({ a, b = a + 1 }) {
  const [x] = useState(typeof window !== "undefined");
  return <div title={hoisted(b)}>{x ? 1 : 0}</div>;
  function hoisted(v) { return v; }
}`;
  const errs = await findUndefinedIdentifiers(clean, "Clean.jsx", { jsx: true });
  assert.deepEqual(errs, []);
});

test("no source file in web, timeline, server or broker uses an undeclared identifier", async () => {
  const hits = [];
  for (const relDir of SOURCE_DIRS) {
    const absDir = path.join(ROOT, relDir);
    if (!fs.existsSync(absDir)) continue;
    for (const file of walkFiles(absDir)) {
      const code = fs.readFileSync(file, "utf8");
      const errs = await findUndefinedIdentifiers(code, file, { jsx: file.endsWith(".jsx") || relDir.startsWith("apps/web") });
      for (const e of errs) {
        hits.push(`${path.relative(ROOT, file)}:${e.line}:${e.col} ${e.name}`);
      }
    }
  }
  assert.deepEqual(hits, []);
});
