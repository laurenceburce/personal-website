import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as planner from "../app/lib/financePlanner.mjs";
import * as livePlanner from "../app/lib/financeLivePlanner.mjs";

const require = createRequire(import.meta.url);
const { transformSync } = require("next/dist/build/swc");
const filename = fileURLToPath(new URL("../app/finance/FinancePlannerRange.js", import.meta.url));
const { code } = transformSync(readFileSync(filename, "utf8"), { filename,
  jsc: { parser: { syntax: "ecmascript", jsx: true }, transform: { react: { runtime: "automatic" } }, target: "es2022" },
  module: { type: "commonjs" } });
function load(react) {
  const module = { exports: {} };
  new Function("require", "module", "exports", code)((specifier) => {
    if (specifier === "react" && react) return react;
    if (specifier === "../lib/financePlanner.mjs") return planner;
    if (specifier === "../lib/financeLivePlanner.mjs") return livePlanner;
    return require(specifier);
  }, module, module.exports);
  return module.exports.default;
}
const Range = load();
const today = "2026-11-18";
const initial = { startDate: "2026-11-04", endDate: "2027-02-16" };
const plain = (value) => value.replace(/<[^>]*>/g, "");
function find(node, predicate) {
  if (Array.isArray(node)) return node.map((child) => find(child, predicate)).find(Boolean);
  if (node && typeof node === "object") return predicate(node) ? node : find(node.props?.children, predicate);
}
const input = (tree, label) => find(find(tree, (node) => node.type === "label" && node.props.children?.[0]?.props?.children === label),
  (node) => node.type === "input");
const button = (tree, label) => find(tree, (node) => node.type === "button" && node.props.children === label);
function harness() {
  const slots = [];
  let cursor = 0;
  let effects = [];
  const calls = [];
  let props = { range: initial, today, onChange: (value) => calls.push(value) };
  const Component = load({ ...require("react"),
    useState(initialValue) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initialValue === "function" ? initialValue() : initialValue;
      return [slots[index], (value) => { slots[index] = typeof value === "function" ? value(slots[index]) : value; }];
    },
    useEffect(callback, dependencies) {
      const index = cursor++;
      if (!slots[index] || dependencies.some((value, i) => value !== slots[index][i])) effects.push(callback);
      slots[index] = dependencies;
    },
  });
  return { calls, render(next = {}) {
    props = { ...props, ...next }; cursor = 0; effects = [];
    const tree = Component(props); effects.forEach((effect) => effect()); return tree;
  } };
}

test("date range presents the viewing window with simple past and future presets", () => {
  const html = renderToStaticMarkup(createElement(Range, { range: initial, today, onChange() {} }));
  for (const label of ["Your timeline", "Past &amp; upcoming", "Past 30 days", "Next 30 days", "Next 90 days", "Apply dates"])
    assert.ok(html.includes(label));
  assert.match(html, /value="2026-11-04"/);
  assert.match(html, /value="2027-02-16"/);
  assert.match(plain(html), /Changes the view. Your saved transactions stay in place./);
});

test("editing date drafts leaves the range untouched until Apply dates", () => {
  const before = structuredClone(initial);
  const form = harness();
  let tree = form.render();
  input(tree, "From").props.onChange({ target: { value: "2026-11-01" } });
  tree = form.render();
  input(tree, "Through").props.onChange({ target: { value: "2026-12-31" } });
  tree = form.render();
  assert.deepEqual(form.calls, []);
  find(tree, (node) => node.type === "form").props.onSubmit({ preventDefault() {} });
  assert.deepEqual(form.calls, [{ startDate: "2026-11-01", endDate: "2026-12-31" }]);
  assert.deepEqual(initial, before);
});

test("invalid dates and unsupported ranges keep drafts open without changing the view", () => {
  for (const [startDate, endDate] of [["", "2026-12-01"], ["2026-02-30", "2026-12-01"],
    ["2026-12-31", "2026-11-01"], ["2026-11-18", "2029-11-18"]]) {
    const form = harness();
    input(form.render(), "From").props.onChange({ target: { value: startDate } });
    input(form.render(), "Through").props.onChange({ target: { value: endDate } });
    find(form.render(), (node) => node.type === "form").props.onSubmit({ preventDefault() {} });
    const tree = form.render();
    assert.deepEqual(form.calls, []);
    assert.ok(find(tree, (node) => node.props?.role === "alert"));
    assert.equal(input(tree, "From").props.value, startDate);
    assert.equal(input(tree, "Through").props.value, endDate);
  }
});

test("presets reset an invalid draft and only call the viewing callback", () => {
  const form = harness();
  input(form.render(), "From").props.onChange({ target: { value: "bad" } });
  find(form.render(), (node) => node.type === "form").props.onSubmit({ preventDefault() {} });
  assert.ok(find(form.render(), (node) => node.props?.role === "alert"));
  const originalFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = () => { requests++; throw new Error("Date viewing must not save anything"); };
  try {
    button(form.render(), "Past & upcoming").props.onClick();
    assert.deepEqual(form.calls.at(-1), initial);
    assert.equal(find(form.render(), (node) => node.props?.role === "alert"), undefined);
    button(form.render(), "Past 30 days").props.onClick();
    assert.deepEqual(form.calls.at(-1), { startDate: "2026-10-20", endDate: today });
    button(form.render(), "Next 30 days").props.onClick();
    assert.deepEqual(form.calls.at(-1), { startDate: today, endDate: "2026-12-18" });
    button(form.render(), "Next 90 days").props.onClick();
    assert.deepEqual(form.calls.at(-1), { startDate: today, endDate: "2027-02-16" });
    assert.equal(requests, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("controlled range updates reset old draft errors and update preset selection", () => {
  const form = harness();
  input(form.render(), "From").props.onChange({ target: { value: "bad" } });
  find(form.render(), (node) => node.type === "form").props.onSubmit({ preventDefault() {} });
  const next = { startDate: today, endDate: "2026-12-18" };
  form.render({ range: next });
  const tree = form.render();
  assert.equal(input(tree, "From").props.value, today);
  assert.equal(input(tree, "Through").props.value, "2026-12-18");
  assert.equal(find(tree, (node) => node.props?.role === "alert"), undefined);
  assert.equal(button(tree, "Next 30 days").props["aria-pressed"], true);
  assert.deepEqual(form.calls, []);
});

test("loading feedback explains the timeline refresh while preserving the viewing controls", () => {
  const html = renderToStaticMarkup(createElement(Range, { range: initial, today, loading: true, onChange() {} }));
  assert.match(html, /role="status">Updating timeline/);
  assert.match(html, /Apply dates/);
});

test("calendar presets select complete inclusive months and years across January and leap years", () => {
  for (const [date, expected] of [
    ["2027-01-08", { "Current month": ["2027-01-01", "2027-01-31"], "Previous month": ["2026-12-01", "2026-12-31"],
      "Current year": ["2027-01-01", "2027-12-31"], "Previous year": ["2026-01-01", "2026-12-31"] }],
    ["2028-03-01", { "Current month": ["2028-03-01", "2028-03-31"], "Previous month": ["2028-02-01", "2028-02-29"],
      "Current year": ["2028-01-01", "2028-12-31"], "Previous year": ["2027-01-01", "2027-12-31"] }],
    ["2026-12-08", { "Current month": ["2026-12-01", "2026-12-31"], "Previous month": ["2026-11-01", "2026-11-30"],
      "Current year": ["2026-01-01", "2026-12-31"], "Previous year": ["2025-01-01", "2025-12-31"] }],
  ]) {
    const form = harness();
    for (const [label, [startDate, endDate]] of Object.entries(expected)) {
      button(form.render({ today: date }), label).props.onClick();
      assert.deepEqual(form.calls.at(-1), { startDate, endDate }, `${date}: ${label}`);
    }
  }
});

test("calendar presets respect the planner start without replacing unavailable periods with future dates", () => {
  const form = harness();
  const props = { today: "2026-12-08", minDate: "2026-12-05" };
  for (const label of ["Previous month", "Previous year"]) {
    const preset = button(form.render(props), label);
    assert.equal(preset.props.disabled, true);
    assert.equal(preset.props["aria-pressed"], false);
    assert.match(preset.props.title, /Earlier activity is in Transactions/);
    preset.props.onClick();
    assert.deepEqual(form.calls, []);
  }
  button(form.render(props), "Current month").props.onClick();
  assert.deepEqual(form.calls.at(-1), { startDate: "2026-12-05", endDate: "2026-12-31" });
  assert.match(button(form.render(props), "Current month").props.title, /planner start/);
  button(form.render(props), "Current year").props.onClick();
  assert.deepEqual(form.calls.at(-1), { startDate: "2026-12-05", endDate: "2026-12-31" });
  const future = form.render({ today: "2026-12-08", minDate: "2027-02-01" });
  assert.equal(button(future, "Current month").props.disabled, true);
});

test("compact dates keep calendar presets directly accessible while custom inputs start collapsed", () => {
  const form = harness();
  const tree = form.render({ compact: true, today: "2026-12-08" });
  const select = find(tree, (node) => node.type === "select" && node.props["aria-label"] === "Date range preset");
  assert.ok(select);
  assert.equal(select.props.value, "custom");
  assert.equal(find(tree, (node) => node.type === "details").props.open, false);
  select.props.onChange({ target: { value: "Current month" } });
  assert.deepEqual(form.calls.at(-1), { startDate: "2026-12-01", endDate: "2026-12-31" });
  const next = form.render({ range: form.calls.at(-1) });
  assert.equal(find(next, (node) => node.type === "select").props.value, "Current month");
  assert.match(plain(renderToStaticMarkup(next)), /inclusive/);
  find(next, (node) => node.type === "select").props.onChange({ target: { value: "custom" } });
  const custom = form.render();
  assert.equal(find(custom, (node) => node.type === "details").props.open, true);
  assert.equal(find(custom, (node) => node.type === "select").props.value, "custom");
  assert.equal(input(custom, "From").props.value, "2026-12-01");
  assert.equal(input(custom, "Through").props.value, "2026-12-31");
  assert.equal(form.calls.length, 1, "opening custom dates does not apply or save a range");
});

test("compact custom dates stay open while correcting an invalid range", () => {
  const form = harness();
  find(form.render({ compact: true }), (node) => node.type === "details").props.onToggle({ currentTarget: { open: true } });
  input(form.render(), "From").props.onChange({ target: { value: "2026-12-31" } });
  input(form.render(), "Through").props.onChange({ target: { value: "2026-11-01" } });
  find(form.render(), (node) => node.type === "form").props.onSubmit({ preventDefault() {} });
  assert.equal(find(form.render(), (node) => node.type === "details").props.open, true);
  assert.ok(find(form.render(), (node) => node.props?.role === "alert"));
  input(form.render(), "Through").props.onChange({ target: { value: "2027-01-01" } });
  const corrected = form.render();
  assert.equal(find(corrected, (node) => node.type === "details").props.open, true);
  assert.equal(find(corrected, (node) => node.props?.role === "alert"), undefined);
  find(corrected, (node) => node.type === "form").props.onSubmit({ preventDefault() {} });
  assert.deepEqual(form.calls.at(-1), { startDate: "2026-12-31", endDate: "2027-01-01" });
});

test("a custom period before the planner start reports an error and retains the current view", () => {
  const form = harness();
  input(form.render({ today: "2026-12-08", minDate: "2026-11-20", compact: true }), "From").props.onChange({ target: { value: "2026-10-01" } });
  input(form.render(), "Through").props.onChange({ target: { value: "2026-10-31" } });
  find(form.render(), (node) => node.type === "form").props.onSubmit({ preventDefault() {} });
  assert.deepEqual(form.calls, []);
  assert.match(find(form.render(), (node) => node.props?.role === "alert").props.children, /on or after the planner start/);
});
