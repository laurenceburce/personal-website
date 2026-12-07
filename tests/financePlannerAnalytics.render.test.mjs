import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as planner from "../app/lib/financePlanner.mjs";
import { getLivePlannerAnalytics } from "../app/lib/financeLivePlanner.mjs";

const require = createRequire(import.meta.url);
const { transformSync } = require("next/dist/build/swc");
const source = new URL("../app/finance/FinancePlannerAnalytics.js", import.meta.url);
const { code } = transformSync(await readFile(source, "utf8"), {
  filename: fileURLToPath(source), jsc: { parser: { syntax: "ecmascript", jsx: true }, transform: { react: { runtime: "automatic" } }, target: "es2022" }, module: { type: "commonjs" },
});
const module = { exports: {} };
new Function("require", "module", "exports", code)((specifier) => specifier.endsWith(".css") ? {} : specifier === "../lib/financePlanner.mjs" ? planner : require(specifier), module, module.exports);
const Component = module.exports.default;
const today = "2026-11-18";
const accounts = [{ id: 1, name: "Checking", type: "checking", currency: "USD", nativeCurrentBalance: 1000 },
  { id: 2, name: "Credit card", type: "credit", currency: "USD", nativeCurrentBalance: 300 }];
const makeAnalytics = (extra = {}) => getLivePlannerAnalytics({ accounts, today, range: { startDate: today, endDate: "2027-01-01" },
  rows: [{ id: "bill", date: "2026-12-01", source: "bill", kind: "expense", amount: 100,
    accountMovements: [{ accountId: 1, currency: "USD", amount: -100, balanceDelta: -100 }] }], ...extra });
const render = (analytics, props = {}) => renderToStaticMarkup(createElement(Component, { analytics, ...props }));

test("balance analytics compare native current/projected values, show debt separately, and expose account details", () => {
  const html = render(makeAnalytics());
  assert.match(html, /Current balance/);
  assert.match(html, /Projected balance/);
  assert.match(html, /\$1,000\.00/);
  assert.match(html, /\$900\.00/);
  assert.match(html, /Card &amp; loan balances/);
  assert.match(html, /Balances by account/);
  assert.match(html, /USD account balance projection/);
  assert.doesNotMatch(html, /\$700\.00/);
});

test("loading preserves live current amounts while hiding incomplete projections and trends", () => {
  const html = render(makeAnalytics(), { loading: true });
  assert.match(html, /Current balance<\/dt><dd>\$1,000\.00/);
  assert.match(html, /Projected balance<\/dt><dd class="">—/);
  assert.match(html, /Updating projection/);
  assert.doesNotMatch(html, /role="img"/);
  assert.doesNotMatch(html, /\$900\.00/);
});

test("a historical window shows current live balances and an explicit absence of a future projection", () => {
  const html = render(makeAnalytics({ range: { startDate: "2026-10-01", endDate: "2026-10-31" } }));
  assert.match(html, /Viewing past transactions/);
  assert.match(html, /Current balances remain live/);
  assert.match(html, /no future balance projection/);
  assert.doesNotMatch(html, /role="img"/);
});

test("available funds use bank holds once in comparisons while preserving posted balances and card debt", () => {
  const nativeAccounts = [
    { id: 1, name: "US Bank checking", type: "checking", currency: "USD", isLinked: true, nativeCurrentBalance: 2527.90, nativeAvailableBalance: 308.26 },
    { id: 2, name: "Annual savings", type: "savings", currency: "USD", isLinked: true, nativeCurrentBalance: 186.06, nativeAvailableBalance: 186.06 },
    { id: 3, name: "Smartly savings", type: "savings", currency: "USD", isLinked: true, nativeCurrentBalance: 250, nativeAvailableBalance: 250 },
    { id: 32, name: "Venture X", type: "credit", currency: "USD", isLinked: true, nativeCurrentBalance: 1075.39, nativeAvailableBalance: 12000 },
  ];
  const analytics = makeAnalytics({ accounts: nativeAccounts, today: "2026-12-07", range: { startDate: "2026-12-07", endDate: "2026-12-08" }, rows: [{
    id: "all-holds", date: "2026-12-07", source: "bankPending", kind: "expense", amount: 2219.64, currency: "USD", bankPending: true,
    accountMovements: [{ accountId: 1, amount: -2219.64, currency: "USD" }],
  }] });
  const before = structuredClone(analytics);
  const html = render(analytics);
  assert.match(html, /Available now<\/dt><dd>\$744\.32<small>Posted balance \$2,963\.96/);
  assert.match(html, /Projected balance<\/dt><dd class="">\$744\.32/);
  assert.match(html, /Projected change<\/span><strong>\$0\.00/);
  assert.doesNotMatch(html, /Projected change<\/span><strong>-\$2,219\.64/);
  assert.match(html, /Available funds reflect bank holds/);
  assert.match(html, /US Bank checking[\s\S]*?Available now<\/dt><dd>\$308\.26<small>Posted balance \$2,527\.90/);
  assert.match(html, /Venture X[\s\S]*?Current<\/dt><dd>\$1,075\.39/);
  assert.doesNotMatch(html, /\$12,000\.00/);
  const trend = html.match(/<path d="([^"]+)" class="fpla-trend-line"/)?.[1];
  assert.ok(trend);
  assert.equal(new Set([...trend.matchAll(/,([\d.]+)/g)].map((match) => match[1])).size, 1,
    "equal available and projected funds show a flat trend rather than subtracting holds again");
  const loading = render(analytics, { loading: true });
  assert.match(loading, /Available now<\/dt><dd>\$744\.32/);
  assert.doesNotMatch(loading, /role="img"/);
  assert.deepEqual(analytics, before);
});
