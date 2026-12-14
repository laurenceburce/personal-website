import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as planner from "../app/lib/financePlanner.mjs";

const require = createRequire(import.meta.url);
const { transformSync } = require("next/dist/build/swc");
const modules = new Map();
function load(filename, reactOverride) {
  if (!reactOverride && modules.has(filename))
    return modules.get(filename).exports;
  const module = { exports: {} };
  if (!reactOverride) modules.set(filename, module);
  const { code } = transformSync(readFileSync(filename, "utf8"), {
    filename,
    jsc: {
      parser: { syntax: "ecmascript", jsx: true },
      transform: { react: { runtime: "automatic" } },
      target: "es2022",
    },
    module: { type: "commonjs" },
  });
  new Function("require", "module", "exports", code)(
    (specifier) => {
      if (specifier === "react" && reactOverride) return reactOverride;
      if (specifier === "../lib/financePlanner.mjs") return planner;
      if (specifier.startsWith("./"))
        return load(resolve(dirname(filename), `${specifier}.js`));
      return require(specifier);
    },
    module,
    module.exports,
  );
  return module.exports;
}
const filename = fileURLToPath(
  new URL("../app/finance/FinancePlanOccurrenceForm.js", import.meta.url),
);
const Form = load(filename).default;
const row = {
  id: "allocation:saving:2026-11-06",
  source: "allocation",
  allocationKind: "savings",
  description: "Savings · Savings",
  date: "2026-11-06",
  amount: 500,
  currency: "USD",
  originalDate: "2026-11-06",
  originalDescription: "Savings · Savings",
  originalAmount: 500,
};
const plan = {
  name: "November",
  startDate: "2026-11-06",
  endDate: "2026-11-30",
};
function find(node, predicate) {
  if (Array.isArray(node))
    return node.map((child) => find(child, predicate)).find(Boolean);
  if (node && typeof node === "object")
    return predicate(node) ? node : find(node.props?.children, predicate);
}

test("occurrence editor explains its limited scope and shows gross annual payment amount", () => {
  const html = renderToStaticMarkup(
    createElement(Form, {
      row: { ...row, annualPayment: true, amount: 295, grossAmount: 395 },
      plan,
      onSave() {},
    }),
  );
  assert.ok(html.includes("Changes apply only to this occurrence"));
  assert.ok(html.includes("recurring"));
  assert.ok(html.includes('value="395"'));
  assert.ok(html.includes("Full payment amount before using annual reserves."));
  assert.ok(html.includes('inputMode="decimal"'));
  assert.ok(!html.includes('type="number"'));
  assert.ok(!html.includes("Restore recurring default"));
});

test("editing and refreshing an occurrence preserves partial text and saves only its stable exception", () => {
  const state = [];
  let cursor = 0,
    saved;
  const Component = load(filename, {
    ...require("react"),
    useState(initial) {
      const index = cursor++;
      if (!(index in state))
        state[index] = typeof initial === "function" ? initial() : initial;
      return [state[index], (next) => {
        state[index] = typeof next === "function" ? next(state[index]) : next;
      }];
    },
  }).default;
  const render = (currentRow = row) => {
    cursor = 0;
    return Component({ row: currentRow, plan, onSave(value) { saved = value; } });
  };
  let tree = render();
  find(tree, (node) => node.type?.name === "FinanceNumberInput")
    .props.onChange({ target: { value: "275." } });
  find(tree, (node) => node.type === "input" && node.props.type === "date")
    .props.onChange({ target: { value: "2026-11-07" } });
  find(tree, (node) => node.type === "input" && node.props.maxLength === 160)
    .props.onChange({ target: { value: " November savings " } });
  tree = render({ ...row, amount: 600 });
  assert.equal(find(tree, (node) => node.type?.name === "FinanceNumberInput").props.value, "275.");
  tree.props.onSubmit({ preventDefault() {} });
  assert.deepEqual(saved, {
    rowId: "allocation:saving:2026-11-06",
    date: "2026-11-07",
    description: "November savings",
    amount: 275,
  });
});

test("restore button returns the overridden occurrence and respects saving state", () => {
  let reset;
  const Component = load(filename, { ...require("react"), useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}] }).default;
  const overridden = { ...row, amount: 250, isOverride: true };
  const tree = Component({ row: overridden, plan, onSave() {}, onReset(value) { reset = value; }, busy: true });
  const button = find(tree, (node) => node.type === "button" && node.props.type === "button");
  assert.equal(button.props.disabled, true);
  button.props.onClick();
  assert.equal(reset, overridden);
});

test("conversion occurrence editor prefills actual receipt and saves or clears only its received amount", () => {
  const states = [];
  let cursor = 0, saved;
  const Component = load(filename, { ...require("react"), useState(initial) {
    const index = cursor++;
    if (!(index in states)) states[index] = typeof initial === "function" ? initial() : initial;
    return [states[index], (next) => { states[index] = typeof next === "function" ? next(states[index]) : next; }];
  } }).default;
  const conversion = { ...row, id: "entry:exchange:2026-11-06", source: "manual", kind: "conversion", recurring: true,
    amount: 100, receivedAmount: 6000, recordedConversionAmount: 5850, recordedConversionCurrency: "PHP" };
  const render = () => { cursor = 0; return Component({ row: conversion, plan, onSave(value) { saved = value; } }); };
  const received = (tree) => find(tree, (node) => node.props?.label === "Amount received · PHP");
  const amountInput = (tree) => find(received(tree), (node) => node.type?.name === "FinanceNumberInput");
  let tree = render();
  assert.equal(amountInput(tree).props.value, "5850");
  amountInput(tree).props.onChange({ target: { value: "5875." } });
  tree = render();
  tree.props.onSubmit({ preventDefault() {} });
  assert.equal(saved.rowId, conversion.id);
  assert.equal(saved.receivedAmount, 5875);
  assert.equal(saved.amount, 100);
  for (const value of ["0", "-1", "Infinity", "1000000000"]) {
    saved = undefined;
    amountInput(tree).props.onChange({ target: { value } });
    tree = render(); tree.props.onSubmit({ preventDefault() {} });
    assert.equal(saved, undefined);
  }
  amountInput(tree).props.onChange({ target: { value: "" } });
  tree = render(); tree.props.onSubmit({ preventDefault() {} });
  assert.equal(saved.receivedAmount, null, "clearing an occurrence overrides a series amount with the reference estimate");
});

test("recording a conversion early keeps its scheduled identity and validates the actual transaction date", () => {
  const states = [];
  let cursor = 0, saved;
  const Component = load(filename, { ...require("react"), useState(initial) {
    const index = cursor++;
    if (!(index in states)) states[index] = typeof initial === "function" ? initial() : initial;
    return [states[index], (next) => { states[index] = typeof next === "function" ? next(states[index]) : next; }];
  } }).default;
  const scheduled = { ...row, id: "entry:convert:2026-12-18", source: "manual", kind: "conversion", recurring: true,
    date: "2026-12-18", originalDate: "2026-12-18", description: "Convertion", amount: 900, originalAmount: 400 };
  const before = structuredClone(scheduled);
  const render = () => { cursor = 0; return Component({ row: scheduled, plan: { ...plan, continuous: true },
    recording: true, today: "2026-12-14", onSave(value) { saved = value; } }); };
  let tree = render();
  const date = (tree) => find(tree, (node) => node.type === "input" && node.props.type === "date");
  assert.equal(date(tree).props.value, "2026-12-14");
  assert.equal(date(tree).props.max, "2026-12-14");
  assert.equal(find(tree, (node) => node.props?.label === "Transaction date").props.hint,
    "Scheduled for Dec 18, 2026. Other scheduled dates stay the same.");
  assert.equal(find(tree, (node) => node.props?.label === "Amount · USD").props.children.props.value, "900");
  date(tree).props.onChange({ target: { value: "2026-12-15" } });
  tree = render(); tree.props.onSubmit({ preventDefault() {} });
  assert.equal(saved, undefined);
  assert.ok(find(render(), (node) => node.props?.role === "alert"));
  date(tree).props.onChange({ target: { value: "2026-12-14" } });
  const received = find(tree, (node) => node.props?.label === "Amount received · PHP");
  received.props.children.props.onChange({ target: { value: "57563.10" } });
  tree = render(); tree.props.onSubmit({ preventDefault() {} });
  assert.deepEqual(saved, { rowId: scheduled.id, date: "2026-12-14", description: "Convertion", amount: 900,
    receivedAmount: 57563.1, recordNow: true });
  assert.deepEqual(scheduled, before);
});
