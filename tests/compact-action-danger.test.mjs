import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = readFileSync(new URL("../src/components/ui/compact-action.tsx", import.meta.url), "utf8");

test("compact action danger tone uses theme-aware soft hover", () => {
  const tone = source.match(/^\s*danger: "([^"]+)"/m)?.[1];
  assert.equal(tone, "bg-danger-soft text-[color:var(--danger)] hover:bg-[color:var(--danger)]/15 hover:text-[color:var(--danger)]");
});

test("both compact action variants share tone resolution and retain pending semantics", () => {
  assert.equal((source.match(/className=\{classes\(tone, className\)\}/g) ?? []).length, 2);
  assert.match(source, /focus-visible:ring-4/);
  assert.match(source, /disabled=\{disabled \|\| waiting\}/);
  assert.match(source, /aria-busy=\{waiting \|\| undefined\}/);
  assert.match(source, /const waiting = isSubmit && pending/);
});
