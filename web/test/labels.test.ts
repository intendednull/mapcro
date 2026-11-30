// Spec §4b: hover text and aria-labels are tags (1–3 words naming the thing), not sentences. A
// TypeScript Compiler AST walk over every JSX `data-tip`, `title` and `aria-label` in web/src:
// string literals (including multiline), parenthesized/typed expressions, every branch of
// conditional expressions and logical fallbacks, and template literals (treating dynamic
// interpolations as one placeholder word so sentences in static text are caught without false
// positives on dynamic values). A key hint in parentheses ("Play / Pause (Space)") doesn't count,
// and a value tag after a comma is allowed.
// TD-46 also guards that no intrinsic HTML element (or `<Dynamic>`) uses native `title=`: chrome
// hover tips go through `data-tip` + `<ChromeTip />`.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "../src");
const SKIP_DIRS = new Set(["gen", "wasm", "wasm-replay"]);

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return SKIP_DIRS.has(f) ? [] : sourceFiles(p);
    return p.endsWith(".tsx") || p.endsWith(".ts") ? [p] : [];
  });

const MAX_BRANCHES = 64;
const STRING_TRANSFORMS = new Set(["trim", "trimStart", "trimEnd", "replace", "replaceAll", "toLowerCase", "toUpperCase", "slice"]);
const LABEL_ATTRS = new Set(["title", "attr:title", "prop:title", "data-tip", "aria-label"]);
const HTML_TITLE_ATTRS = new Set(["title", "attr:title", "prop:title"]);
const ALLOW_MARKER = "labels-allow";
const ALLOW_TITLE_MARKER = "labels-allow-title";

type Expanded = { values: string[]; hasDynamic: boolean };

function dedupe(list: string[]): string[] {
  return [...new Set(list)].slice(0, MAX_BRANCHES);
}

/** Expand a TS expression into every static string value (and template skeleton with `${}` for
 * dynamic spans) that the expression can produce. Condition operands of ternaries and LHS of `&&`
 * are never treated as label values. */
function expandExpr(node: ts.Expression): Expanded {
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    return expandExpr(node.expression);
  }
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return { values: [node.text], hasDynamic: false };
  }
  if (ts.isConditionalExpression(node)) {
    const t = expandExpr(node.whenTrue);
    const f = expandExpr(node.whenFalse);
    return { values: dedupe([...t.values, ...f.values]), hasDynamic: t.hasDynamic || f.hasDynamic };
  }
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
      const l = expandExpr(node.left);
      const r = expandExpr(node.right);
      return { values: dedupe([...l.values, ...r.values]), hasDynamic: l.hasDynamic || r.hasDynamic };
    }
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) {
      return expandExpr(node.right);
    }
    if (op === ts.SyntaxKind.PlusToken) {
      const l = expandExpr(node.left);
      const r = expandExpr(node.right);
      const ls = dedupe([...l.values, ...(l.hasDynamic || !l.values.length ? ["${}"] : [])]);
      const rs = dedupe([...r.values, ...(r.hasDynamic || !r.values.length ? ["${}"] : [])]);
      const combined = ls.flatMap((a) => rs.map((b) => a + b));
      return { values: dedupe(combined), hasDynamic: false };
    }
    return { values: [], hasDynamic: true };
  }
  if (ts.isTemplateExpression(node)) {
    let acc = [node.head.text];
    for (const span of node.templateSpans) {
      const sub = expandExpr(span.expression);
      const choices = dedupe([...sub.values, ...(sub.hasDynamic || !sub.values.length ? ["${}"] : [])]);
      acc = dedupe(acc.flatMap((prefix) => choices.map((c) => prefix + c + span.literal.text)));
    }
    return { values: acc, hasDynamic: false };
  }
  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    STRING_TRANSFORMS.has(node.expression.name.text)
  ) {
    return expandExpr(node.expression.expression);
  }
  return { values: [], hasDynamic: true };
}

function hasAllowComment(sf: ts.SourceFile, node: ts.Node, marker = ALLOW_MARKER): boolean {
  const full = sf.getFullText();
  const attrStart = node.getStart(sf);
  const attrStartLine = sf.getLineAndCharacterOfPosition(attrStart).line;
  const attrEndLine = sf.getLineAndCharacterOfPosition(node.getEnd()).line;
  // Comments on their own line(s) before the attribute (after any preceding token's newline).
  const leading = ts.getLeadingCommentRanges(full, node.getFullStart()) ?? [];
  // Inline same-line comments immediately before `node` (TS attaches same-line trivia after a
  // preceding token to `getTrailingCommentRanges(full, node.getFullStart())`).
  const inlineBefore = (ts.getTrailingCommentRanges(full, node.getFullStart()) ?? []).filter((r) => r.end <= attrStart);
  const trailing = ts.getTrailingCommentRanges(full, node.getEnd()) ?? [];
  const markerRe = new RegExp(`(?<![\\w-])${marker}(?![\\w-])`);
  const hasAdjacentLeading = leading.some((r) => {
    if (!markerRe.test(full.slice(r.pos, r.end))) return false;
    const endLine = sf.getLineAndCharacterOfPosition(r.end).line;
    return endLine === attrStartLine || endLine === attrStartLine - 1;
  });
  const hasInlineBefore = inlineBefore.some((r) => {
    if (!markerRe.test(full.slice(r.pos, r.end))) return false;
    return sf.getLineAndCharacterOfPosition(r.end).line === attrStartLine;
  });
  const hasSameLineTrailing = trailing.some((r) => {
    if (!markerRe.test(full.slice(r.pos, r.end))) return false;
    return sf.getLineAndCharacterOfPosition(r.pos).line === attrEndLine;
  });
  return hasAdjacentLeading || hasInlineBefore || hasSameLineTrailing;
}

function attrName(name: ts.JsxAttributeName): string {
  return ts.isIdentifier(name) ? name.text : `${name.namespace.text}:${name.name.text}`;
}

function tagNameOf(node: ts.JsxOpeningLikeElement): string {
  return node.tagName.getText();
}

/** Find native HTML `title=` attributes on intrinsic lowercase tags or `<Dynamic>`. */
function findHtmlTitleAttrs(text: string, fileName = "input.tsx"): string[] {
  const kind = fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind);
  const out: string[] = [];

  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = tagNameOf(node);
      const isHtml = /^[a-z]/.test(tag) || tag === "Dynamic";
      if (isHtml) {
        for (const prop of node.attributes.properties) {
          if (ts.isJsxAttribute(prop)) {
            const name = attrName(prop.name);
            if (HTML_TITLE_ATTRS.has(name) && !hasAllowComment(sf, prop, ALLOW_TITLE_MARKER)) {
              const line = sf.getLineAndCharacterOfPosition(prop.getStart(sf)).line + 1;
              out.push(`<${tag} ${name}=...> (line ${line})`);
            }
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** Walk the TypeScript AST and extract every static/template `title` and `aria-label` string. */
function extractLabels(text: string, fileName = "input.tsx"): string[] {
  const kind = fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind);
  const out: string[] = [];

  const visit = (node: ts.Node) => {
    if (ts.isJsxAttribute(node) && LABEL_ATTRS.has(attrName(node.name)) && !hasAllowComment(sf, node)) {
      const init = node.initializer;
      if (init) {
        if (ts.isStringLiteral(init)) {
          out.push(init.text);
        } else if (ts.isJsxExpression(init) && init.expression) {
          out.push(...expandExpr(init.expression).values);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

const words = (label: string) =>
  label
    .replace(/\([^)]*\)/g, " ") // parenthesized key hints
    .replace(/\[[^\]]*\]/g, " ") // bracketed key hints
    .replace(/\$\{[^}]*\}/g, "X") // a value: one word
    .split(",")[0]! // a value tag after a comma
    .split(/\s+/)
    .filter((w) => /\w/.test(w)).length;

const isLong = (label: string) => words(label) > 4;
const isProse = (label: string) => /\.\s|\.$|:\s+(?:0\s+)?[A-Za-z]+\s+[A-Za-z]+/.test(label.replace(/\$\{[^}]*\}/g, "0"));

function checkSource(text: string, fileName = "input.tsx") {
  const found = extractLabels(text, fileName);
  return {
    found,
    long: found.filter(isLong),
    prose: found.filter(isProse),
  };
}

describe("labels AST linter (TD-23)", () => {
  it("catches multiline title and aria-label string literals and expression containers", () => {
    const multilineAttr = checkSource(`
      const A = () => <button title="Click this button to
        open the full hero build panel" />;
    `);
    expect(multilineAttr.long).toHaveLength(1);

    const multilineExpr = checkSource(`
      const B = () => (
        <button
          aria-label={
            (
              "Opens the detailed match summary view."
            )
          }
        />
      );
    `);
    expect(multilineExpr.long).toHaveLength(1);
    expect(multilineExpr.prose).toHaveLength(1);
  });

  it("checks every branch of nested ternaries and logical fallbacks without flagging conditions", () => {
    const nested = checkSource(`
      const C = (a: string, b: boolean) => (
        <button
          title={
            a === "a long condition string that is never shown."
              ? "Short"
              : b
                ? "Also ok"
                : "This deeply nested branch explains too much."
          }
        />
      );
    `);
    expect(nested.found).toEqual(["Short", "Also ok", "This deeply nested branch explains too much."]);
    expect(nested.long).toEqual(["This deeply nested branch explains too much."]);
    expect(nested.prose).toEqual(["This deeply nested branch explains too much."]);

    const fallback = checkSource(`
      const D = (name?: string) => <span title={name ?? "No player name was recorded here."} />;
    `);
    expect(fallback.long).toEqual(["No player name was recorded here."]);
    expect(fallback.prose).toEqual(["No player name was recorded here."]);
  });

  it("catches template-literal sentences while allowing short dynamic interpolations", () => {
    const bad = checkSource(`
      const E = (hero: { name: string }) => (
        <>
          <button title={\`Click \${hero.name} to inspect their full build.\`} />
          <span aria-label={\`Status: \${hero.name} is currently dead\`} />
        </>
      );
    `);
    expect(bad.long).toHaveLength(2);
    expect(bad.prose).toHaveLength(2);

    const good = checkSource(`
      const F = (hero: { name: string }, has: () => boolean) => (
        <>
          <button title={\`\${has() ? "Inspect" : "Show"} \${hero.name}\`} />
          <span aria-label={\`\${hero.name} health, 80%\`} />
          <button title="Close (Esc)" />
        </>
      );
    `);
    expect(good.long).toEqual([]);
    expect(good.prose).toEqual([]);
  });

  it("respects line-adjacent labels-allow comments and rejects blank-line-separated orphans", () => {
    const allowed = checkSource(`
      const G = () => (
        <>
          <span
            /* labels-allow: intentional map timer hover */
            title="Respawns in 1:23 at the northern mid camp."
          />
          <span /* labels-allow: inline */ aria-label="Respawns in 1:23 at the northern mid camp." />
        </>
      );
    `);
    expect(allowed.found).toEqual([]);

    const orphaned = checkSource(`
      const H = () => (
        <span
          /* labels-allow: orphaned comment above a blank line */

          title="This attribute below a blank line is still caught."
        />
      );
    `);
    expect(orphaned.long).toEqual(["This attribute below a blank line is still caught."]);
    expect(orphaned.prose).toEqual(["This attribute below a blank line is still caught."]);
  });

  it("traverses nested JSX inside title/aria-label expression containers", () => {
    const nestedJsx = checkSource(`
      const I = () => (
        <Panel
          title={
            <button title="Click this button to open the full hero build panel.">
              <span aria-label="Also explains way too much inside nested JSX." />
            </button>
          }
        />
      );
    `);
    expect(nestedJsx.long).toEqual([
      "Click this button to open the full hero build panel.",
      "Also explains way too much inside nested JSX.",
    ]);
    expect(nestedJsx.prose).toEqual([
      "Click this button to open the full hero build panel.",
      "Also explains way too much inside nested JSX.",
    ]);
  });
  it("checks data-tip with the same spec §4b rules and flags native HTML title= attributes (TD-46)", () => {
    const tipCheck = checkSource(`
      const J = (playing: boolean) => (
        <>
          <button data-tip={playing ? "Pause (Space)" : "Click here to start playing the replay."} />
          <span data-tip="Short tag [V]" />
          <select data-tip="Vision [1 2 3]" />
          <button data-tip="Select next hero [1 2 3]" />
          <span attr:title="This attribute explains far too much detail." />
          <span prop:title="This property also explains far too much detail." />
          <iframe /* labels-allow-title: intentional */ title="This sentence still fails spec length checks." />
        </>
      );
    `);
    expect(tipCheck.long).toEqual([
      "Click here to start playing the replay.",
      "This attribute explains far too much detail.",
      "This property also explains far too much detail.",
      "This sentence still fails spec length checks.",
    ]);
    expect(tipCheck.prose).toEqual([
      "Click here to start playing the replay.",
      "This attribute explains far too much detail.",
      "This property also explains far too much detail.",
      "This sentence still fails spec length checks.",
    ]);
    expect(words("Vision [1 2 3]")).toBe(1);

    const htmlTitles = findHtmlTitleAttrs(`
      const K = () => (
        <>
          <Dialog title="Allowed component prop" />
          <button title="Disallowed native title" />
          <span attr:title="Disallowed attr title" />
          <span prop:title="Disallowed prop title" />
          <Dynamic component="span" title="Disallowed dynamic title" />
          <iframe /* labels-allow-title: intentional */ title="Embedded frame" />
        </>
      );
    `);
    expect(htmlTitles).toEqual([
      "<button title=...> (line 5)",
      "<span attr:title=...> (line 6)",
      "<span prop:title=...> (line 7)",
      "<Dynamic title=...> (line 8)",
    ]);
  });
});

describe("labels are tags (spec §4b)", () => {
  it("no literal data-tip, title or aria-label in web/src runs past four words", () => {
    const long = sourceFiles(SRC).flatMap((f) =>
      extractLabels(readFileSync(f, "utf8"), f)
        .filter(isLong)
        .map((l) => `${f.slice(SRC.length + 1)}: ${l}`),
    );
    expect(long).toEqual([]);
  });
  it("none is a sentence: no full stop, no colon before more words", () => {
    const prose = sourceFiles(SRC).flatMap((f) =>
      extractLabels(readFileSync(f, "utf8"), f)
        .filter(isProse)
        .map((l) => `${f.slice(SRC.length + 1)}: ${l}`),
    );
    expect(prose).toEqual([]);
  });
  it("no intrinsic HTML element in web/src uses native title= (TD-46)", () => {
    const found = sourceFiles(SRC).flatMap((f) =>
      findHtmlTitleAttrs(readFileSync(f, "utf8"), f).map((hit) => `${f.slice(SRC.length + 1)}: ${hit}`),
    );
    expect(found).toEqual([]);
  });
  it("match-tier hover text carries no provenance prose (spec §4b)", () => {
    const player = readFileSync(join(SRC, "player/Player.tsx"), "utf8");
    expect(player).not.toMatch(/Parsed from the replay file/);
    expect(player).not.toMatch(/const OLDER_PARSE\b/);
  });
});
