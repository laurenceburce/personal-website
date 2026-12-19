import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as planner from "../app/lib/financePlanner.mjs";
import * as presentation from "../app/lib/financePlanPresentation.mjs";
import * as filters from "../app/lib/financePlannerFilters.mjs";

const require = createRequire(import.meta.url);
const { transformSync } = require("next/dist/build/swc");
const file = fileURLToPath(new URL("../app/finance/FinancePlannerTable.js", import.meta.url));
function load(filename, react, document = Object.assign(new EventTarget(), { documentElement: {} })) {
  const module = { exports: {} };
  const { code } = transformSync(readFileSync(filename, "utf8"), {
    filename,
    jsc: { parser: { syntax: "ecmascript", jsx: true }, transform: { react: { runtime: "automatic" } }, target: "es2022" },
    module: { type: "commonjs" },
  });
  new Function("require", "module", "exports", "document", code)((specifier) => {
    if (specifier === "react" && react) return react;
    if (specifier.endsWith(".css")) return {};
    if (specifier === "../lib/financePlanner.mjs") return planner;
    if (specifier === "../lib/financePlanPresentation.mjs") return presentation;
    if (specifier === "../lib/financePlannerFilters.mjs") return filters;
    if (specifier.startsWith("./")) return load(resolve(dirname(filename), `${specifier}.js`), react, document);
    return require(specifier);
  }, module, module.exports, document);
  return module.exports;
}
const { default: Table, selectCurrentPlannerRow } = load(file);
const today = "2026-11-18";
const plan = { id: "live", startDate: "2026-11-01", endDate: "2027-01-01", balanceMode: "live", entries: [
  { id: "coffee", description: "Coffee", date: today, kind: "expense", amount: 5, currency: "USD", accountId: 1 },
] };
const accounts = [
  { id: 1, name: "Daily checking", mask: "1234", type: "checking", currency: "USD" },
  { id: 34, name: "Peso savings", type: "savings", currency: "PHP" },
  { id: 37, name: "RCBC JCB", type: "credit", currency: "PHP" },
];
const row = (extra = {}) => ({ id: "bill:internet:2026-11-20", date: "2026-11-20", description: "Internet", kind: "expense",
  source: "bill", amount: 25, currency: "USD", accountId: 1, usd: -25, php: 0, balanceUsd: 175, balancePhp: 2000,
  accountBalanceSnapshotKind: "projected", accountBalanceSnapshot: [
    { accountId: 1, currency: "USD", balance: extra.balanceUsd ?? 175 },
    { accountId: 34, currency: "PHP", balance: extra.balancePhp ?? 2000 },
    { accountId: 37, currency: "PHP", balance: 600, isDebt: true },
  ],
  ...extra });
const render = (rows, extra = {}) => renderToStaticMarkup(createElement(Table, { plan, rows, accounts, today, ...extra }));
const plain = (html) => html.replace(/<[^>]*>/g, "");
const amountCells = (html) => [...html.matchAll(/<td class="fpt-amount [^"]*">(.*?)<\/td>/g)].map((match) => match[1]);

test("reconstructed pending history keeps numeric balances and labels estimates visibly", () => {
  const estimated = row({ accountBalanceSnapshot: [
    { accountId: 1, currency: "USD", balance: 1532.9, estimated: true },
    { accountId: 34, currency: "PHP", balance: 21040 },
    { accountId: 37, currency: "PHP", balance: 100, isDebt: true },
  ] });
  const html = renderExpanded([estimated]);
  assert.match(plain(accountCell(html, 1)), /≈ \$1,532\.90/);
  assert.match(accountCell(html, 1), /aria-label="Estimated"/);
  assert.doesNotMatch(accountCell(html, 34), /aria-label="Estimated"/);
  assert.match(plain(html), /≈ marks estimated historical balances while bank transactions finish updating/);
});

test("statement adjustments show a distinct balance label without edit or delete actions", () => {
  const html = render([row({ id: "transaction:40", transactionId: 40, source: "transaction", date: today,
    kind: "income", amount: 4655.73, currency: "PHP", accountId: 37, completed: true,
    description: "Statement balance adjustment", statementReconciliation: { operationId: "statement-fix", statementDate: today } })]);
  assert.match(html, /Balance adjustment/);
  assert.match(html, /fpt-category-adjustment/);
  assert.doesNotMatch(html, /Edit Statement balance adjustment|Delete Statement balance adjustment/);
});

test("a received card payment distinguishes its posted credit from the committed bank withdrawal", () => {
  const payment = row({ id: "bank-payment:32:2026-12-05", date: "2026-12-07", source: "bankPayment", kind: "transfer",
    bankPaymentInTransit: true, fundingDebitPending: true, cardPaymentPostedDate: "2026-12-05",
    description: "Venture X · payment received; bank withdrawal pending", currency: "USD", amount: 1658.16, usd: -1658.16,
    accountId: null, fromAccountId: 1, toAccountId: 32, creditAccountId: 32,
    completed: true, planGenerated: true, entryId: "coffee", editable: true, isOverride: true,
    accountMovements: [{ accountId: 1, amount: -1658.16, currency: "USD", kind: "bankPaymentFunding" }],
    accountBalanceSnapshotKind: "projected", projectedBalanceUsd: 474.74, projectedBalancePhp: 0,
    accountBalanceSnapshot: [{ accountId: 1, currency: "USD", balance: 474.74 },
      { accountId: 32, currency: "USD", balance: 1075.39, isDebt: true }],
  });
  const paymentAccounts = [{ id: 1, name: "US Bank checking", type: "checking", currency: "USD", nativeCurrentBalance: 2132.90 },
    { id: 32, name: "Venture X", type: "credit", currency: "USD", nativeCurrentBalance: 1075.39 }];
  for (const renderTable of [render, renderExpanded]) {
    const html = renderTable([payment], { accounts: paymentAccounts, today: "2026-12-07",
      onRecord() {}, onToggleComplete() {}, onEdit() {}, onEditOccurrence() {}, onDelete() {}, onResetOccurrence() {}, onMoveRow() {} });
    const body = renderedRow(html, payment.id);
    assert.match(body, /Funding pending/);
    assert.match(plain(body), /Payment posted to Venture X.*on Dec 5/);
    assert.match(plain(body), /Withdrawal from US Bank checking.*has not posted yet/);
    assert.match(plain(body), /\$1,658\.16 remains committed in the planner/);
    assert.doesNotMatch(body, /fpt-status-done|fpt-status-overdue|>Done<|>Past due<|Record payment|Mark done|>Reopen<|>Edit<|>Delete<|Restore default/);
    assert.equal(amountCells(body)[0], "-$1,658.16");
    if (renderTable === renderExpanded) {
      assert.deepEqual(changeTags(body, 1), ["-1,658.16"]);
      assert.match(accountCell(body, 1), /Withdrawal pending/);
      assert.deepEqual(changeTags(body, 32), [], "the already reflected card credit is not shown as another card movement");
      assert.match(accountCell(body, 32), /Payment posted/);
      assert.match(plain(accountCell(body, 32)), /\$1,075\.39/);
    }
  }
});

test("a bill matched with a different bank amount shows its estimate and the actual charge", () => {
  for (const pending of [false, true]) {
    const charge = row({ id: "transaction:45", date: "2026-11-17", source: pending ? "bill" : "transaction",
      description: "Railway (webapp)", amount: 10.84, usd: -10.84,
      scheduledAmount: 10, amountDifference: 0.84, completed: !pending, bankPending: pending,
      pendingTransactions: pending ? [{ merchant: "Railway", amount: 10.84 }] : [] });
    const html = render([charge]);
    assert.match(plain(html), /Bill estimate \$10\.00 · Bank amount \$10\.84/);
    assert.match(plain(html), pending ? /Pending at bank/ : /Done/);
    assert.equal(amountCells(html)[0], "-$10.84");
  }
  assert.doesNotMatch(plain(render([row()])), /Bill estimate/);
});

test("a settled custom card purchase explains its saved estimate using the final bank amount", () => {
  const charge = row({ id: "transaction:98213", source: "transaction", scheduledSource: "manual", date: "2026-12-09",
    description: "Cebu Air Inc", amount: 660.68, usd: -660.68, scheduledAmount: 660.86, amountDifference: -0.18, completed: true });
  const html = render([charge], { today: "2026-12-12" });
  assert.match(plain(html), /Planned amount \$660\.86 · Bank amount \$660\.68/);
  assert.match(plain(html), /Done/);
  assert.doesNotMatch(html, /Past due|Bill estimate/);
  assert.equal(amountCells(html)[0], "-$660.68");
});

test("stale pending bank details explain reconciliation without claiming another cash deduction", () => {
  const reconciliation = { accountId: 1, currentBalance: 308.26, availableBalance: 166.43,
    pendingAmount: 2219.64, amount: 141.83, asOf: "2026-12-08" };
  for (const cardPayment of [false, true]) {
    const pending = row({ id: "stale-pending", source: cardPayment ? "bankPayment" : "manual",
      date: "2026-12-08", kind: cardPayment ? "transfer" : "expense", amount: 1658.16, usd: -1658.16,
      bankPending: true, pendingBankFunding: [], accountMovements: [], bankPendingReconciliation: reconciliation,
      ...(cardPayment ? { bankPaymentInTransit: true, fundingDebitPending: true,
        fromAccountId: 1, toAccountId: 37, creditAccountId: 37, cardPaymentPostedDate: "2026-12-05" } : {}) });
    for (const renderTable of [render, renderExpanded]) {
      const html = renderTable([pending], { today: "2026-12-08", onRecord() {}, onToggleComplete() {} });
      const body = renderedRow(html, pending.id);
      assert.match(plain(body), /Bank feed catching up/);
      assert.match(plain(body), /Projections use the bank’s available funds while transactions catch up/);
      assert.doesNotMatch(plain(body), /remains committed|has not posted yet|Funding pending|Withdrawal pending|Mark done|Record payment/);
      assert.equal(amountCells(body)[0], "-$1,658.16", "the bank transaction amount remains visible");
      if (renderTable === renderExpanded) assert.deepEqual(changeTags(body, 1), [], "stale evidence cannot claim a second account movement");
    }
  }
});

function find(node, predicate) {
  if (Array.isArray(node)) return node.map((child) => find(child, predicate)).find(Boolean);
  if (node && typeof node === "object") return predicate(node) ? node : find(node.props?.children, predicate);
}
function harness(props) {
  const states = [];
  let cursor = 0;
  const Component = load(file, { ...require("react"), useState(initial) {
    const index = cursor++;
    if (!(index in states)) states[index] = typeof initial === "function" ? initial() : initial;
    return [states[index], (value) => { states[index] = typeof value === "function" ? value(states[index]) : value; }];
  }, useEffect() {}, useRef(initial) {
    const index = cursor++;
    if (!(index in states)) states[index] = { current: initial };
    return states[index];
  } }).default;
  return () => { cursor = 0; return Component({ plan, accounts, today, ...props }); };
}
const button = (tree, text) => find(tree, (node) => node.type === "button" && node.props.children === text);
const accountTypeCheckbox = (tree, label) => {
  const wrapper = find(tree, (node) => node.type === "label" && plain(renderToStaticMarkup(node)).trim() === label);
  assert.ok(wrapper, `Missing account column control: ${label}`);
  return find(wrapper, (node) => node.type === "input" && node.props.type === "checkbox");
};
const accountColumns = (html) => [...new Set([...html.matchAll(/<th\b[^>]*data-account-id="([^"]+)"/g)].map((match) => match[1]))];
const control = (tree, label) => find(tree, (node) => node.props?.["aria-label"] === label);
const selectStatus = (tree, value) => control(tree, "Filter by status").props.onChange({ target: { value } });
const transactionAccountLabel = (value) => value === "unassigned" ? "Unassigned transaction accounts"
  : `Include transactions for ${{ "1": "Daily checking · ••1234", "34": "Peso savings", "37": "RCBC JCB" }[value] || `account #${value}`}`;
const includeTransactionAccount = (get, value, checked = true) => control(get(), transactionAccountLabel(value))
  .props.onChange({ target: { checked } });
const selectTransactionAccount = (get, value) => {
  control(get(), "All transaction accounts").props.onChange({ target: { checked: true } });
  if (value !== "all") includeTransactionAccount(get, value);
};
const filterTab = (tree, label) => find(tree, (node) => node.props?.role === "tab" && node.props.children === label);
const filterPanel = (tree, label) => find(tree, (node) => node.props?.role === "tabpanel" && node.props.id === filterTab(tree, label)?.props["aria-controls"]);
const visibleRowIds = (tree) => [...renderToStaticMarkup(tree).matchAll(/data-row-id="([^"]+)"/g)].map((match) => match[1]);
const accountCell = (html, id) => html.match(new RegExp(`<td\\b[^>]*data-account-id="${id}"[^>]*>([\\s\\S]*?)<\\/td>`))?.[1];
const changeTags = (html, id) => [...accountCell(html, id).matchAll(/<span class="[^"]*fpt-change-tag[^"]*"[^>]*>(.*?)<\/span>/g)].map((match) => match[1]);
const runningValues = (html, label) => {
  const section = html.match(new RegExp(`<dl\\b[^>]*aria-label="${label}"[^>]*>([\\s\\S]*?)<\\/dl>`))?.[1];
  assert.ok(section, `Missing ${label} running balances`);
  return Object.fromEntries([...section.matchAll(/<dt>(USD|PHP)<\/dt><dd\b[^>]*>([\s\S]*?)<\/dd>/g)]
    .map(([, currency, value]) => [currency, plain(value)]));
};
const renderExpanded = (rows, extra = {}) => {
  const get = harness({ rows, ...extra });
  button(get(), "Expand accounts").props.onClick();
  return renderToStaticMarkup(get());
};

test("floating planner filters and expanded account columns persist across full screen", () => {
  const get = harness({ rows: [row({ description: "Internet" }), row({ id: "other", description: "Coffee" })] });
  let tree = get();
  button(tree, "Expand accounts").props.onClick();
  find(get(), (node) => node.type === "input" && node.props.type === "search")
    .props.onChange({ target: { value: "Internet" } });
  tree = get();
  find(tree, (node) => node.type === "button" && node.props.className === "fpt-fullscreen-toggle")
    .props.onClick();
  tree = get();
  assert.equal(tree.props.role, "dialog");
  assert.equal(tree.props["aria-modal"], true);
  const tools = (tree) => find(tree, (node) => node.type?.name === "FinancePlannerToolbar");
  assert.equal(tools(tree).props.filtersOpen, false);
  assert.deepEqual(accountColumns(renderToStaticMarkup(tree)), ["1", "34", "37"]);
  tools(tree).props.onToggleFilters();
  tree = get();
  assert.equal(tools(tree).props.filtersOpen, true);
  button(tree, "Exit full screen").props.onClick();
  tree = get();
  assert.equal(tree.props.role, undefined);
  assert.equal(tools(tree).props.filtersOpen, true);
  assert.equal(tools(tree).props.filterCount, 1);
  assert.equal(find(tree, (node) => node.type === "input" && node.props.type === "search").props.value, "Internet");
  assert.deepEqual(accountColumns(renderToStaticMarkup(tree)), ["1", "34", "37"]);
  const body = renderToStaticMarkup(tree).match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1];
  assert.match(body, /Internet/);
  assert.doesNotMatch(body, /Coffee/);
});

test("inline timeline controls appear once above the table and move into the full-screen Timeline panel", () => {
  const timeline = createElement("input", { type: "date", "aria-label": "Visible timeline dates", defaultValue: "2026-11-01" });
  const get = harness({ rows: [row()], children: timeline, inlineTimeline: true });
  let tree = get();
  let html = renderToStaticMarkup(tree);
  assert.equal((html.match(/aria-label="Visible timeline dates"/g) || []).length, 1);
  assert.ok(html.indexOf('aria-label="Visible timeline dates"') < html.indexOf('class="fpt-table-actions"'));
  assert.equal(control(filterPanel(tree, "Timeline"), "Visible timeline dates"), undefined);
  find(tree, (node) => node.type === "button" && node.props.className === "fpt-fullscreen-toggle").props.onClick();
  tree = get();
  html = renderToStaticMarkup(tree);
  assert.equal((html.match(/aria-label="Visible timeline dates"/g) || []).length, 1);
  assert.doesNotMatch(html, /class="fpt-inline-timeline"/);
  assert.equal(control(filterPanel(tree, "Timeline"), "Visible timeline dates"), timeline);
  button(tree, "Exit full screen").props.onClick();
  tree = get();
  assert.equal(control(find(tree, (node) => node.props?.className === "fpt-inline-timeline"), "Visible timeline dates"), timeline);
});

test("Choose dates closes the filter popup and focuses the visible timeline controls", () => {
  const get = harness({ rows: [row()], inlineTimeline: true,
    children: createElement("input", { type: "date", "aria-label": "Visible timeline dates" }) });
  const tools = (tree) => find(tree, (node) => node.type?.name === "FinancePlannerToolbar");
  tools(get()).props.onToggleFilters();
  filterTab(get(), "Timeline").props.onClick();
  let focused = 0;
  const scrolls = [];
  get().props.ref.current = { querySelector(selector) {
    assert.equal(selector, ".fpt-inline-timeline");
    return { scrollIntoView(options) { scrolls.push(options); }, querySelector(controlSelector) {
      assert.equal(controlSelector, "button, select, input, summary");
      return { focus() { focused++; } };
    } };
  } };
  assert.equal(tools(get()).props.filtersOpen, true);
  button(get(), "Choose dates").props.onClick();
  assert.equal(tools(get()).props.filtersOpen, false);
  assert.deepEqual(scrolls, [{ block: "nearest", behavior: "smooth" }]);
  assert.equal(focused, 1);
});

test("organized filter sections retain transaction, column and timeline state when switching or reopening", () => {
  const timeline = createElement("input", { type: "date", "aria-label": "Timeline draft", defaultValue: "2026-11-01" });
  const rows = [row({ id: "usd" }), row({ id: "php", currency: "PHP", accountId: 34, usd: 0, php: -25 })];
  const before = structuredClone(rows);
  const get = harness({ rows, children: timeline });
  const labels = ["Transactions", "Columns", "Timeline"];
  for (const label of labels) {
    const tab = filterTab(get(), label);
    assert.ok(tab, `Missing filter section ${label}`);
    assert.equal(tab.props["aria-selected"], label === "Transactions");
    assert.equal(tab.props.tabIndex, label === "Transactions" ? 0 : -1);
    assert.equal(filterPanel(get(), label).props.hidden, label !== "Transactions");
    assert.equal(filterPanel(get(), label).props["aria-labelledby"], tab.props.id);
  }
  control(get(), "Filter by currency").props.onChange({ target: { value: "USD" } });
  filterTab(get(), "Columns").props.onClick();
  control(get(), "Show USD balance columns").props.onChange({ target: { checked: false } });
  control(get(), "Find accounts in column picker").props.onChange({ target: { value: "peso" } });
  assert.equal(filterPanel(get(), "Transactions").props.hidden, true);
  assert.equal(filterPanel(get(), "Columns").props.hidden, false);
  assert.deepEqual(visibleRowIds(get()), ["usd"]);
  assert.deepEqual(accountColumns(renderToStaticMarkup(get())), ["34", "37"]);
  filterTab(get(), "Timeline").props.onClick();
  assert.equal(filterPanel(get(), "Timeline").props.hidden, false);
  assert.equal(control(get(), "Timeline draft"), timeline, "timeline editor remains mounted rather than recreated");
  const tools = () => find(get(), (node) => node.type?.name === "FinancePlannerToolbar");
  tools().props.onToggleFilters();
  assert.equal(tools().props.filtersOpen, true);
  tools().props.onCloseFilters();
  tools().props.onToggleFilters();
  assert.equal(filterTab(get(), "Timeline").props["aria-selected"], true);
  filterTab(get(), "Transactions").props.onClick();
  assert.equal(control(get(), "Filter by currency").props.value, "USD");
  assert.equal(control(get(), "Show USD balance columns").props.checked, false);
  assert.equal(control(get(), "Find accounts in column picker").props.value, "peso");
  button(get(), "Clear filters").props.onClick();
  assert.deepEqual(visibleRowIds(get()), ["usd", "php"]);
  assert.equal(control(get(), "Show USD balance columns").props.checked, false);
  assert.deepEqual(rows, before);
});

test("filter section keyboard navigation wraps and supports Home and End with matching focus", () => {
  const get = harness({ rows: [row()] });
  const labels = ["Transactions", "Columns", "Timeline"];
  let focused = -1;
  const scrolls = [];
  const targets = labels.map((label, index) => ({ focus() { focused = index; } }));
  const navigate = (key, expected) => {
    const navigation = find(get(), (node) => node.props?.className === "fpt-filter-navigation");
    const event = { key, currentTarget: { querySelectorAll(selector) {
      assert.equal(selector, '[role="tab"]'); return targets;
    }, closest(selector) {
      assert.equal(selector, ".fpt-tools-panel-body");
      return { scrollTo(options) { scrolls.push(options); } };
    } }, preventDefault() { this.prevented = true; } };
    navigation.props.onKeyDown(event);
    assert.equal(event.prevented, true);
    assert.equal(focused, labels.indexOf(expected));
    assert.deepEqual(scrolls.at(-1), { top: 0, behavior: "instant" });
    assert.equal(filterTab(get(), expected).props["aria-selected"], true);
    for (const label of labels) assert.equal(filterPanel(get(), label).props.hidden, label !== expected);
  };
  navigate("ArrowLeft", "Timeline");
  navigate("ArrowRight", "Transactions");
  navigate("End", "Timeline");
  navigate("Home", "Transactions");
  navigate("ArrowRight", "Columns");
});

test("full-screen table zoom starts smaller and leaves normal table sizing and financial rows intact", () => {
  const rows = [row({ description: "Internet" })];
  const original = structuredClone(rows);
  const get = harness({ rows });
  const table = (tree) => find(tree, (node) => node.type === "table");
  const zoomButton = (tree, label) => find(tree, (node) => node.type === "button" && node.props["aria-label"] === label);
  const enter = () => find(get(), (node) => node.type === "button" && node.props.className === "fpt-fullscreen-toggle").props.onClick();
  assert.equal(table(get()).props.style, undefined);
  enter();
  let tree = get();
  assert.equal(table(tree).props.style.zoom, .75);
  zoomButton(tree, "Zoom in").props.onClick();
  tree = get();
  assert.equal(table(tree).props.style.zoom, .85);
  find(tree, (node) => node.type === "input" && node.props.type === "range")
    .props.onChange({ target: { value: "25" } });
  tree = get();
  assert.equal(table(tree).props.style.zoom, .25);
  assert.equal(zoomButton(tree, "Zoom out").props.disabled, true);
  zoomButton(tree, "Reset table zoom").props.onClick();
  tree = get();
  assert.equal(table(tree).props.style.zoom, .75);
  button(tree, "Expand accounts").props.onClick();
  tree = get();
  assert.equal(table(tree).props.style.zoom, .75);
  assert.deepEqual(accountColumns(renderToStaticMarkup(tree)), ["1", "34", "37"]);
  zoomButton(tree, "Zoom in").props.onClick();
  button(get(), "Exit full screen").props.onClick();
  assert.equal(table(get()).props.style.zoom, undefined);
  enter();
  assert.equal(table(get()).props.style.zoom, .85);
  assert.deepEqual(rows, original);
});

test("shared dates span consecutive visible rows while current activity stays on its transaction", () => {
  const get = harness({ rows: [
    row({ id: "first", date: today, description: "Salary" }),
    row({ id: "second", date: today, description: "Rent" }),
    row({ id: "current", date: today, description: "Savings" }),
    row({ id: "future", date: "2026-11-20", description: "Insurance" }),
  ] });
  const html = renderToStaticMarkup(get());
  assert.equal((html.match(/class="fpt-date"/g) || []).length, 2);
  assert.match(html, /class="fpt-date" rowSpan="3"/);
  const current = html.match(/<tr\b[^>]*data-row-id="current"[^>]*>([\s\S]*?)<\/tr>/)?.[1];
  assert.doesNotMatch(current, /class="fpt-date"/);
  assert.match(current, /<strong>Savings<\/strong>/);
  assert.match(current, /class="fpt-today-tag">Latest today/);
  assert.equal((current.match(/<td\b/g) || []).length, 4);

  find(get(), (node) => node.type === "input" && node.props.type === "search")
    .props.onChange({ target: { value: "Savings" } });
  const filtered = renderToStaticMarkup(get());
  assert.match(filtered, /class="fpt-date" rowSpan="1"/);
  assert.match(filtered, /dateTime="2026-11-18"/);
  assert.match(filtered, /aria-current="true"/);
});

test("row menus move same-day transactions while protecting date boundaries and opening balances", () => {
  const rows = [
    row({ id: "opening", date: today, description: "Starting balances", isOpeningBalance: true, completed: true, completionSource: "transaction" }),
    row({ id: "first", date: today, description: "First" }),
    row({ id: "second", date: today, description: "Second", source: "transaction", completionSource: "transaction", completed: true }),
    row({ id: "tomorrow", description: "Next date", date: "2026-11-19" }),
  ];
  const before = structuredClone(rows);
  const calls = [];
  const get = harness({ rows, onMoveRow: (...args) => calls.push(args) });
  const transaction = (id) => find(get(), (node) => node.type === "tr" && node.props["data-row-id"] === id);
  assert.equal(button(transaction("first"), "Move up").props.disabled, true);
  assert.equal(button(transaction("first"), "Move down").props.disabled, false);
  assert.equal(button(transaction("second"), "Move up").props.disabled, false);
  assert.equal(button(transaction("second"), "Move down").props.disabled, true);
  assert.equal(button(transaction("opening"), "Move down"), undefined);
  assert.equal(button(transaction("tomorrow"), "Move up"), undefined);
  button(transaction("first"), "Move up").props.onClick();
  button(transaction("second"), "Move down").props.onClick();
  assert.deepEqual(calls, []);
  button(transaction("first"), "Move down").props.onClick();
  button(transaction("second"), "Move up").props.onClick();
  assert.deepEqual(calls, [[rows[1], 1], [rows[2], -1]]);
  assert.deepEqual(rows, before);
});

test("row ordering waits for unfiltered ready rows and works with expanded account columns", () => {
  const rows = [row({ id: "first", date: today, description: "First" }), row({ id: "second", date: today, description: "Second" })];
  const calls = [];
  for (const state of [{ busy: true }, { loading: true }]) {
    const get = harness({ rows, ...state, onMoveRow: (...args) => calls.push(args) });
    const down = button(get(), "Move down");
    assert.equal(down.props.disabled, true);
    down.props.onClick();
  }
  assert.deepEqual(calls, []);
  const get = harness({ rows, onMoveRow: (...args) => calls.push(args) });
  button(get(), "Expand accounts").props.onClick();
  assert.match(renderToStaticMarkup(get()), /fpt-accounts-expanded/);
  find(get(), (node) => node.type === "input" && node.props.type === "search").props.onChange({ target: { value: "First" } });
  assert.equal(button(get(), "Move down").props.disabled, true);
  button(get(), "Move down").props.onClick();
  assert.match(renderToStaticMarkup(get()), /Clear filters to reorder/);
  assert.deepEqual(calls, []);
  find(get(), (node) => node.type === "input" && node.props.type === "search").props.onChange({ target: { value: "" } });
  selectTransactionAccount(get, "1");
  assert.equal(button(get(), "Move down").props.disabled, true, "account filters also prevent reordering even when every row matches");
  button(get(), "Move down").props.onClick();
  assert.deepEqual(calls, []);
  button(get(), "Clear filters").props.onClick();
  assert.equal(button(get(), "Move down").props.disabled, false);
  button(get(), "Move down").props.onClick();
  assert.deepEqual(calls, [[rows[0], 1]]);
});

test("planner table defaults to its compact summary and expands accounts into horizontal columns", () => {
  const html = render([row()]);
  assert.equal((html.match(/<th\b/g) || []).length, 5);
  assert.deepEqual(accountColumns(html), []);
  assert.match(html, /Running balance/);
  assert.match(html, /Expand accounts/);
  assert.match(html, /<th[^>]*class="fpt-projection-heading"[^>]*>[\s\S]*?<button[^>]*aria-expanded="false"[^>]*>Expand accounts<\/button>/);
  assert.match(html, /\$175\.00/);
  assert.match(html, /₱2,000\.00/);
  assert.doesNotMatch(html, /fpt-accounts-expanded|fpt-balances-row/);
  const get = harness({ rows: [row()] });
  const expand = button(get(), "Expand accounts");
  assert.equal(expand.props["aria-expanded"], false);
  expand.props.onClick();
  const expanded = renderToStaticMarkup(get());
  assert.equal((expanded.match(/<th\b/g) || []).length, 5 + accounts.length + 2);
  assert.match(expanded, /fpt-accounts-expanded/);
  assert.match(expanded, /fpt-account-balance-heading/);
  assert.match(expanded, /Activity in Daily checking/);
  for (const label of ["Date", "Description", "USD", "PHP", "Scheduled bill", "Balance owed"]) assert.ok(expanded.includes(label));
  assert.deepEqual(accountColumns(expanded), ["1", "34", "37"]);
  assert.match(expanded, /<strong>Daily checking \(US\)<\/strong>/);
  assert.match(expanded, /-\$25\.00/);
  assert.match(accountCell(expanded, 1), /\$175\.00/);
  assert.match(accountCell(expanded, 34), /₱2,000\.00/);
  assert.match(accountCell(expanded, 37), /₱600\.00/);
  assert.doesNotMatch(expanded, /Details for Internet|fpt-details|fpt-account-list/);
  assert.doesNotMatch(expanded, /Starting balances|Show columns|fpt-balances-row/);
  const collapse = button(get(), "Collapse accounts");
  assert.equal(collapse.props["aria-expanded"], true);
  collapse.props.onClick();
  const restored = renderToStaticMarkup(get());
  assert.deepEqual(accountColumns(restored), []);
  assert.equal((restored.match(/<th\b/g) || []).length, 5);
  assert.match(restored, /Running balance/);
  assert.match(restored, /\$175\.00/);
});

test("checking, savings and credit card column toggles remain independent without changing transactions or totals", () => {
  const bank = [
    { id: 1, name: "Dollar checking", type: "checking", currency: "USD" },
    { id: 2, name: "Peso checking", account_type: "checking", currency: "PHP" },
    { id: 3, name: "Dollar savings", type: "savings", currency: "USD" },
    { id: 4, name: "Peso savings", account_type: "savings", currency: "PHP" },
    { id: 5, name: "Dollar card", account_type: "credit", currency: "USD" },
    { id: 6, name: "Peso card", type: "credit", currency: "PHP" },
  ];
  const snapshot = bank.map((account) => ({ accountId: account.id, currency: account.currency, balance: account.id * 100 }));
  const rows = [row({ id: "checking-expense", projectedBalanceUsd: 400, projectedBalancePhp: 600, accountBalanceSnapshot: snapshot }),
    row({ id: "card-payment", description: "Card payment", kind: "transfer", amount: 10, currency: "PHP", source: "manual",
      usd: 0, php: 0, accountId: null, fromAccountId: 4, toAccountId: 6, projectedBalanceUsd: 400, projectedBalancePhp: 590,
      accountBalanceSnapshot: snapshot.map((account) => ({ ...account, balance: account.balance - (account.accountId === 4 || account.accountId === 6 ? 10 : 0) })) })];
  const props = { rows, accounts: bank };
  const before = structuredClone(props);
  const get = harness(props);
  assert.equal(filterPanel(get(), "Columns").props.hidden, true);
  assert.ok(accountTypeCheckbox(get(), "Checking"), "column controls remain mounted in compact mode");
  button(get(), "Expand accounts").props.onClick();
  const initial = renderToStaticMarkup(get());
  assert.ok(accountTypeCheckbox(get(), "Checking"));
  for (const label of ["Checking", "Savings", "Credit cards"]) assert.equal(accountTypeCheckbox(get(), label).props.checked, true);
  const rowIds = (html) => [...html.matchAll(/<tr\b[^>]*data-row-id="([^"]+)"/g)].map((match) => match[1]);
  const totals = (html) => [...html.matchAll(/<td class="fpt-projection"[^>]*>([\s\S]*?)<\/td>/g)].map((match) => match[1]);
  const check = (expected, groups) => {
    const html = renderToStaticMarkup(get());
    assert.deepEqual(accountColumns(html), expected);
    assert.deepEqual(rowIds(html), rowIds(initial));
    assert.deepEqual(amountCells(html), amountCells(initial));
    assert.deepEqual(totals(html), totals(initial), "hiding columns cannot hide account funds or credit card totals");
    assert.deepEqual([...html.matchAll(/scope="colgroup" class="fpt-currency-heading" colSpan="(\d+)" data-currency="([^"]+)"/g)]
      .map((match) => [match[2], Number(match[1])]), groups);
    const colgroups = [...html.matchAll(/<colgroup>([\s\S]*?)<\/colgroup>/g)].map((match) => (match[1].match(/<col\b/g) || []).length);
    assert.deepEqual(colgroups, [4, ...groups.map(([, count]) => count), 1]);
    for (const [, body] of html.matchAll(/<tr\b[^>]*data-row-id="[^"]+"[^>]*>([\s\S]*?)<\/tr>/g)) {
      const cells = [...body.matchAll(/<td\b([^>]*)>/g)];
      assert.match(cells.at(-1)[1], /fpt-projection/, "running balances remain after all visible account columns");
    }
    assert.doesNotMatch(html, /colSpan="0"|<tr><\/tr>/);
    assert.deepEqual(props, before);
    return html;
  };
  const toggle = (label, checked) => accountTypeCheckbox(get(), label).props.onChange({ target: { checked } });
  check(["1", "3", "5", "2", "4", "6"], [["USD", 3], ["PHP", 3]]);
  toggle("Checking", false);
  check(["3", "5", "4", "6"], [["USD", 2], ["PHP", 2]]);
  toggle("Savings", false);
  check(["5", "6"], [["USD", 1], ["PHP", 1]]);
  toggle("Checking", true);
  assert.equal(accountTypeCheckbox(get(), "Savings").props.checked, false);
  check(["1", "5", "2", "6"], [["USD", 2], ["PHP", 2]]);
  toggle("Credit cards", false);
  check(["1", "2"], [["USD", 1], ["PHP", 1]]);
  toggle("Checking", false);
  const hidden = check([], []);
  assert.equal((hidden.match(/<th\b/g) || []).length, 5);
  assert.doesNotMatch(hidden.match(/<thead>([\s\S]*?)<\/thead>/)[1], /rowSpan="2"|fpt-currency-heading/);
  assert.ok(button(get(), "Collapse accounts"), "users can collapse or restore columns even when every type is hidden");
  for (const label of ["Checking", "Savings", "Credit cards"]) assert.equal(accountTypeCheckbox(get(), label).props.checked, false);
  toggle("Savings", true);
  check(["3", "4"], [["USD", 1], ["PHP", 1]]);
});

test("account type visibility leaves cash and loan columns available", () => {
  const get = harness({ rows: [row()], accounts: [...accounts,
    { id: 7, name: "Cash", type: "cash", currency: "USD" }, { id: 8, name: "Loan", type: "loan", currency: "PHP" }] });
  button(get(), "Expand accounts").props.onClick();
  for (const label of ["Checking", "Savings", "Credit cards"])
    accountTypeCheckbox(get(), label).props.onChange({ target: { checked: false } });
  const html = renderToStaticMarkup(get());
  assert.deepEqual(accountColumns(html), ["7", "8"]);
  assert.deepEqual(runningValues(html, "Credit cards"), { USD: "$0.00", PHP: "₱600.00" });
});

test("balance column currencies combine with transaction filters without changing rows, amounts or running totals", () => {
  const rows = [row({ id: "usd", projectedBalanceUsd: 175, projectedBalancePhp: 2000 }),
    row({ id: "php", currency: "PHP", accountId: 34, usd: 0, php: -25, projectedBalanceUsd: 175, projectedBalancePhp: 1975 })];
  const before = structuredClone(rows);
  const get = harness({ rows });
  const toggle = (currency, checked) => control(get(), `Show ${currency} balance columns`).props.onChange({ target: { checked } });
  button(get(), "Expand accounts").props.onClick();
  const initial = renderToStaticMarkup(get());
  toggle("USD", false);
  let html = renderToStaticMarkup(get());
  assert.deepEqual(accountColumns(html), ["34", "37"]);
  assert.deepEqual(visibleRowIds(get()), ["usd", "php"]);
  assert.deepEqual(amountCells(html), amountCells(initial));
  for (const label of ["Account funds", "Credit cards"]) assert.deepEqual(runningValues(html, label), runningValues(initial, label));
  control(get(), "Filter by currency").props.onChange({ target: { value: "USD" } });
  assert.deepEqual(visibleRowIds(get()), ["usd"]);
  assert.deepEqual(accountColumns(renderToStaticMarkup(get())), ["34", "37"]);
  button(get(), "Clear filters").props.onClick();
  assert.deepEqual(visibleRowIds(get()), ["usd", "php"]);
  assert.equal(control(get(), "Show USD balance columns").props.checked, false);
  find(get(), (node) => node.type === "button" && node.props.className === "fpt-fullscreen-toggle").props.onClick();
  assert.deepEqual(accountColumns(renderToStaticMarkup(get())), ["34", "37"]);
  toggle("PHP", false);
  html = renderToStaticMarkup(get());
  assert.deepEqual(accountColumns(html), []);
  assert.match(html, /fpt-accounts-expanded/);
  assert.doesNotMatch(html.match(/<thead>([\s\S]*?)<\/thead>/)[1], /colSpan="0"|rowSpan="2"/);
  assert.deepEqual(visibleRowIds(get()), ["usd", "php"]);
  toggle("USD", true);
  assert.deepEqual(accountColumns(renderToStaticMarkup(get())), ["1"]);
  assert.deepEqual(rows, before);
});

test("individual column selection restores its currency and type while Show all accounts resets every column control", () => {
  const get = harness({ rows: [row()] });
  button(get(), "Expand accounts").props.onClick();
  control(get(), "Show RCBC JCB balance column").props.onChange({ target: { checked: false } });
  accountTypeCheckbox(get(), "Checking").props.onChange({ target: { checked: false } });
  control(get(), "Show USD balance columns").props.onChange({ target: { checked: false } });
  assert.deepEqual(accountColumns(renderToStaticMarkup(get())), ["34"]);
  assert.equal(control(get(), "Show Daily checking · ••1234 balance column").props.checked, false);
  control(get(), "Show Daily checking · ••1234 balance column").props.onChange({ target: { checked: true } });
  assert.equal(control(get(), "Show USD balance columns").props.checked, true);
  assert.equal(accountTypeCheckbox(get(), "Checking").props.checked, true);
  assert.deepEqual(accountColumns(renderToStaticMarkup(get())), ["1", "34"]);
  control(get(), "Show PHP balance columns").props.onChange({ target: { checked: false } });
  accountTypeCheckbox(get(), "Credit cards").props.onChange({ target: { checked: false } });
  control(get(), "Find accounts in column picker").props.onChange({ target: { value: "RCBC" } });
  button(get(), "Show all accounts").props.onClick();
  assert.deepEqual(accountColumns(renderToStaticMarkup(get())), ["1", "34", "37"]);
  assert.equal(control(get(), "Find accounts in column picker").props.value, "");
  for (const currency of ["USD", "PHP"]) assert.equal(control(get(), `Show ${currency} balance columns`).props.checked, true);
  for (const type of ["Checking", "Savings", "Credit cards"]) assert.equal(accountTypeCheckbox(get(), type).props.checked, true);
});

test("account search narrows the column chooser by account, currency and readable type without hiding selected columns or transactions", () => {
  const get = harness({ rows: [row()] });
  button(get(), "Expand accounts").props.onClick();
  control(get(), "Find accounts in column picker").props.onChange({ target: { value: "rcbc php credit cards" } });
  assert.ok(control(get(), "Show RCBC JCB balance column"));
  assert.equal(control(get(), "Show Daily checking · ••1234 balance column"), undefined);
  assert.equal(control(get(), "Show Peso savings balance column"), undefined);
  assert.deepEqual(accountColumns(renderToStaticMarkup(get())), ["1", "34", "37"]);
  assert.deepEqual(visibleRowIds(get()), ["bill:internet:2026-11-20"]);
  control(get(), "Find accounts in column picker").props.onChange({ target: { value: "no matching account" } });
  assert.match(renderToStaticMarkup(get()), /No accounts match your search/);
  assert.deepEqual(accountColumns(renderToStaticMarkup(get())), ["1", "34", "37"]);
});

test("running balance visibility removes its whole column and preserves rows, account choices and full-screen filters", () => {
  const rows = [row({ id: "internet" }), row({ id: "coffee", description: "Coffee", usd: -5 })];
  const before = structuredClone(rows);
  const get = harness({ rows });
  const toggle = (checked) => control(get(), "Show running balance column").props.onChange({ target: { checked } });
  const colgroups = (html) => [...html.matchAll(/<colgroup>([\s\S]*?)<\/colgroup>/g)]
    .map((match) => (match[1].match(/<col\b/g) || []).length);
  const tableWidth = () => parseFloat(find(get(), (node) => node.type === "table").props.style.width);
  const assertHidden = (html) => {
    assert.doesNotMatch(html, /<(?:th|td)\b[^>]*class="[^"]*\bfpt-projection(?:-heading)?\b/);
    assert.doesNotMatch(html, /<dl\b[^>]*aria-label="(?:Account funds|Credit cards)"/);
  };
  assert.equal(control(get(), "Show running balance column").props.checked, true);
  const initial = renderToStaticMarkup(get());
  assert.deepEqual(colgroups(initial), [4, 1]);
  toggle(false);
  let html = renderToStaticMarkup(get());
  assertHidden(html);
  assert.deepEqual(colgroups(html), [4], "compact layout leaves no empty balance colgroup");
  assert.deepEqual(amountCells(html), amountCells(initial));
  assert.deepEqual(visibleRowIds(get()), ["internet", "coffee"]);

  button(get(), "Expand accounts").props.onClick();
  html = renderToStaticMarkup(get());
  assertHidden(html);
  assert.deepEqual(accountColumns(html), ["1", "34", "37"]);
  assert.deepEqual(colgroups(html), [4, 1, 2]);
  const hiddenWidth = tableWidth();
  const accountValues = accounts.map((account) => accountCell(html, account.id));
  toggle(true);
  html = renderToStaticMarkup(get());
  assert.equal(tableWidth() - hiddenWidth, 290, "hiding the totals reclaims its full expanded width");
  assert.deepEqual(colgroups(html), [4, 1, 2, 1]);
  assert.deepEqual(accounts.map((account) => accountCell(html, account.id)), accountValues);
  assert.deepEqual(runningValues(html, "Account funds"), runningValues(initial, "Account funds"));
  toggle(false);
  control(get(), "Show USD balance columns").props.onChange({ target: { checked: false } });
  control(get(), "Search transactions").props.onChange({ target: { value: "Internet" } });
  find(get(), (node) => node.type === "button" && node.props.className === "fpt-fullscreen-toggle").props.onClick();
  html = renderToStaticMarkup(get());
  assertHidden(html);
  assert.deepEqual(visibleRowIds(get()), ["internet"]);
  assert.deepEqual(accountColumns(html), ["34", "37"]);
  button(get(), "Exit full screen").props.onClick();
  button(get(), "Clear filters").props.onClick();
  button(get(), "Show all accounts").props.onClick();
  assert.equal(control(get(), "Show running balance column").props.checked, false,
    "showing all individual accounts does not reset the independent totals preference");
  assertHidden(renderToStaticMarkup(get()));
  toggle(true);
  assert.deepEqual(visibleRowIds(get()), ["internet", "coffee"]);
  assert.deepEqual(runningValues(renderToStaticMarkup(get()), "Credit cards"), runningValues(initial, "Credit cards"));
  assert.deepEqual(rows, before);
});

test("running balance preferences use safe legacy defaults and persist false across other column changes and remounts", () => {
  const key = "finance:planner:account-columns:v1";
  const values = new Map(), writes = [];
  const originalWindow = globalThis.window;
  globalThis.window = { localStorage: { getItem: (name) => values.get(name) ?? null,
    setItem(name, value) { writes.push(name); values.set(name, value); } } };
  try {
    for (const value of [undefined, "false", null, 0]) {
      values.set(key, JSON.stringify({ checking: false, currencies: { USD: false }, runningBalance: value }));
      const get = effectHarness({ rows: [row()] });
      get.render(); get.render();
      assert.equal(control(get.render(), "Show running balance column").props.checked, true,
        "legacy missing settings and non-boolean values keep running balances visible");
    }
    assert.deepEqual(writes, [], "mounting legacy settings cannot overwrite them");
    values.set(key, JSON.stringify({ checking: true, savings: true, credit: true,
      currencies: { USD: true, PHP: true }, runningBalance: false }));
    const get = effectHarness({ rows: [row()] });
    get.render(); get.render();
    assert.equal(control(get.render(), "Show running balance column").props.checked, false);
    assert.doesNotMatch(renderToStaticMarkup(get.render()), /<td class="fpt-projection"/);
    control(get.render(), "Show PHP balance columns").props.onChange({ target: { checked: false } });
    get.render();
    assert.equal(JSON.parse(values.get(key)).runningBalance, false);
    accountTypeCheckbox(get.render(), "Checking").props.onChange({ target: { checked: false } });
    get.render();
    assert.equal(JSON.parse(values.get(key)).runningBalance, false);
    button(get.render(), "Show all accounts").props.onClick();
    get.render();
    assert.equal(JSON.parse(values.get(key)).runningBalance, false);
    const remount = effectHarness({ rows: [row()] });
    remount.render(); remount.render();
    assert.equal(control(remount.render(), "Show running balance column").props.checked, false);
    control(remount.render(), "Show running balance column").props.onChange({ target: { checked: true } });
    remount.render();
    assert.equal(JSON.parse(values.get(key)).runningBalance, true);
    assert.match(renderToStaticMarkup(remount.render()), /<td class="fpt-projection"/);
  } finally { globalThis.window = originalWindow; }
});

test("currency column preferences persist with type choices and restore safely from partial saved settings", () => {
  const key = "finance:planner:account-columns:v1";
  const initial = JSON.stringify({ checking: false, savings: true, credit: true, currencies: { USD: false, PHP: "false" } });
  const values = new Map([[key, initial]]), writes = [];
  const originalWindow = globalThis.window;
  globalThis.window = { localStorage: { getItem: (name) => values.get(name) ?? null,
    setItem(name, value) { writes.push(name); values.set(name, value); } } };
  try {
    const get = effectHarness({ rows: [row()] });
    get.render(); get.render();
    assert.deepEqual(writes, []);
    assert.equal(control(get.render(), "Show USD balance columns").props.checked, false);
    assert.equal(control(get.render(), "Show PHP balance columns").props.checked, true, "Invalid saved values use a visible default");
    assert.deepEqual(accountColumns(renderToStaticMarkup(get.render())), ["34", "37"]);
    control(get.render(), "Show PHP balance columns").props.onChange({ target: { checked: false } });
    get.render();
    assert.deepEqual(JSON.parse(values.get(key)), { checking: false, savings: true, credit: true,
      currencies: { USD: false, PHP: false }, runningBalance: true, hiddenAccountIds: [], accountsExpanded: true });
    const remount = effectHarness({ rows: [row()] });
    remount.render(); remount.render();
    for (const currency of ["USD", "PHP"]) assert.equal(control(remount.render(), `Show ${currency} balance columns`).props.checked, false);
    button(remount.render(), "Show all accounts").props.onClick();
    remount.render();
    assert.deepEqual(JSON.parse(values.get(key)), { checking: true, savings: true, credit: true,
      currencies: { USD: true, PHP: true }, runningBalance: true, hiddenAccountIds: [], accountsExpanded: true });
  } finally { globalThis.window = originalWindow; }
});

test("saved account column preferences load without being overwritten and survive a new table mount", () => {
  const key = "finance:planner:account-columns:v1";
  const initial = JSON.stringify({ checking: false, savings: true, credit: true });
  const values = new Map([[key, initial]]);
  const writes = [];
  const originalWindow = globalThis.window;
  globalThis.window = { localStorage: { getItem: (name) => values.get(name) ?? null,
    setItem(name, value) { writes.push(name); values.set(name, value); } } };
  const rows = [row()];
  const before = structuredClone(rows);
  try {
    const get = effectHarness({ rows });
    get.render();
    let tree = get.render();
    assert.equal(values.get(key), initial);
    assert.deepEqual(writes, [], "mounting cannot overwrite preferences with initial defaults");
    assert.equal(accountTypeCheckbox(tree, "Checking").props.checked, false);
    assert.deepEqual(accountColumns(renderToStaticMarkup(tree)), ["34", "37"]);
    accountTypeCheckbox(tree, "Savings").props.onChange({ target: { checked: false } });
    tree = get.render();
    assert.deepEqual(writes, [key]);
    assert.deepEqual(accountColumns(renderToStaticMarkup(tree)), ["37"]);
    const remount = effectHarness({ rows });
    remount.render();
    tree = remount.render();
    assert.deepEqual(accountColumns(renderToStaticMarkup(tree)), ["37"]);
    assert.equal(accountTypeCheckbox(tree, "Checking").props.checked, false);
    assert.equal(accountTypeCheckbox(tree, "Savings").props.checked, false);
    assert.equal(accountTypeCheckbox(tree, "Credit cards").props.checked, true);
    assert.deepEqual(runningValues(renderToStaticMarkup(tree), "Credit cards"), { USD: "$0.00", PHP: "₱600.00" });
    assert.deepEqual(rows, before);
  } finally { globalThis.window = originalWindow; }
});

test("individual account columns and the complete selected view survive a page remount", () => {
  const key = "finance:planner:account-columns:v1";
  const values = new Map();
  const originalWindow = globalThis.window;
  globalThis.window = { localStorage: { getItem: (name) => values.get(name) ?? null,
    setItem(name, value) { values.set(name, value); } } };
  const rows = [row()];
  const before = structuredClone({ rows, accounts });
  try {
    const get = effectHarness({ rows });
    get.render(); get.render();
    button(get.render(), "Expand accounts").props.onClick();
    get.render();
    control(get.render(), "Show Daily checking · ••1234 balance column").props.onChange({ target: { checked: false } });
    get.render();
    control(get.render(), "Show RCBC JCB balance column").props.onChange({ target: { checked: false } });
    get.render();
    control(get.render(), "Show USD balance columns").props.onChange({ target: { checked: false } });
    get.render();
    control(get.render(), "Show running balance column").props.onChange({ target: { checked: false } });
    get.render();
    assert.deepEqual(JSON.parse(values.get(key)).hiddenAccountIds, ["1", "37"]);
    const remount = effectHarness({ rows });
    remount.render();
    const restored = remount.render();
    assert.deepEqual(accountColumns(renderToStaticMarkup(restored)), ["34"]);
    assert.ok(button(restored, "Collapse accounts"));
    assert.equal(control(restored, "Show USD balance columns").props.checked, false);
    assert.equal(control(restored, "Show running balance column").props.checked, false);
    assert.doesNotMatch(renderToStaticMarkup(restored), /<td class="fpt-projection"/);
    assert.deepEqual({ rows, accounts }, before, "column preferences cannot change finance data");
    button(restored, "Show all accounts").props.onClick();
    remount.render();
    assert.deepEqual(JSON.parse(values.get(key)).hiddenAccountIds, []);
    const reset = effectHarness({ rows });
    reset.render();
    assert.deepEqual(accountColumns(renderToStaticMarkup(reset.render())), ["1", "34", "37"]);
  } finally { globalThis.window = originalWindow; }
});

test("expanding and collapsing the running-balance default persist independently of account filters", () => {
  const key = "finance:planner:account-columns:v1";
  const values = new Map();
  const originalWindow = globalThis.window;
  globalThis.window = { localStorage: { getItem: (name) => values.get(name) ?? null,
    setItem(name, value) { values.set(name, value); } } };
  try {
    const get = effectHarness({ rows: [row()] });
    get.render();
    let tree = get.render();
    assert.deepEqual(accountColumns(renderToStaticMarkup(tree)), []);
    assert.equal(control(tree, "Show running balance column").props.checked, true);
    assert.equal(values.has(key), false, "a fresh browser uses the compact default without overwriting storage");
    button(tree, "Expand accounts").props.onClick();
    const expanded = effectHarness({ rows: [row()] });
    expanded.render();
    tree = expanded.render();
    assert.deepEqual(accountColumns(renderToStaticMarkup(tree)), ["1", "34", "37"]);
    button(tree, "Collapse accounts").props.onClick();
    const collapsed = effectHarness({ rows: [row()] });
    collapsed.render();
    tree = collapsed.render();
    assert.deepEqual(accountColumns(renderToStaticMarkup(tree)), []);
    assert.equal(control(tree, "Show running balance column").props.checked, true);
    assert.deepEqual(runningValues(renderToStaticMarkup(tree), "Account funds"), { USD: "$175.00", PHP: "₱2,000.00" });
  } finally { globalThis.window = originalWindow; }
});

test("restored individual columns validate saved identifiers and ignore removed accounts", () => {
  const key = "finance:planner:account-columns:v1";
  const originalWindow = globalThis.window;
  globalThis.window = { localStorage: { getItem(name) { assert.equal(name, key); return JSON.stringify({
    accountsExpanded: true, hiddenAccountIds: [1, "1", "37", "999", "bad", "0", -1, {}, true, "9007199254740992"],
  }); }, setItem() { throw new Error("Mount must not rewrite saved preferences"); } } };
  try {
    const get = effectHarness({ rows: [row()] });
    get.render();
    const tree = get.render();
    assert.deepEqual(accountColumns(renderToStaticMarkup(tree)), ["34"]);
    assert.equal(control(tree, "Show running balance column").props.checked, true);
    assert.equal(control(tree, "Show Daily checking · ••1234 balance column").props.checked, false);
    assert.doesNotMatch(renderToStaticMarkup(tree), /data-account-id="999"/);
  } finally { globalThis.window = originalWindow; }
});

test("empty or obsolete saved filters use the compact running-balance default", () => {
  const originalWindow = globalThis.window;
  try {
    for (const value of [null, {}, { hiddenAccountIds: ["999"] }, { accountsExpanded: "true", hiddenAccountIds: ["bad", -1] }]) {
      globalThis.window = { localStorage: { getItem: () => JSON.stringify(value), setItem() {} } };
      const get = effectHarness({ rows: [row()] });
      get.render();
      const tree = get.render();
      assert.deepEqual(accountColumns(renderToStaticMarkup(tree)), [], JSON.stringify(value));
      assert.equal(control(tree, "Show running balance column").props.checked, true);
      assert.ok(button(tree, "Expand accounts"));
    }
  } finally { globalThis.window = originalWindow; }
});

test("invalid or unavailable preference storage keeps account visibility controls usable", () => {
  const key = "finance:planner:account-columns:v1";
  const originalWindow = globalThis.window;
  try {
    for (const mode of ["invalid JSON", "array", "partial booleans", "blocked"]) {
      let writes = 0;
      globalThis.window = { localStorage: {
        getItem(name) {
          assert.equal(name, key);
          if (mode === "blocked") throw new Error("Storage unavailable");
          return mode === "invalid JSON" ? "{" : mode === "array" ? "[]"
            : JSON.stringify({ checking: "false", savings: false, credit: null });
        },
        setItem(name) { assert.equal(name, key); writes++; if (mode === "blocked") throw new Error("Storage unavailable"); },
      } };
      const get = effectHarness({ rows: [row()] });
      get.render();
      let tree = get.render();
      assert.equal(writes, 0, "reading corrupt or blocked storage cannot write defaults");
      const expand = button(tree, "Expand accounts");
      if (expand) expand.props.onClick();
      tree = get.render();
      assert.equal(accountTypeCheckbox(tree, "Checking").props.checked, true, mode);
      assert.equal(accountTypeCheckbox(tree, "Savings").props.checked, mode !== "partial booleans", mode);
      assert.equal(accountTypeCheckbox(tree, "Credit cards").props.checked, true, mode);
      accountTypeCheckbox(tree, "Credit cards").props.onChange({ target: { checked: false } });
      tree = get.render();
      assert.equal(accountTypeCheckbox(tree, "Credit cards").props.checked, false, mode);
      assert.deepEqual(accountColumns(renderToStaticMarkup(tree)), mode === "partial booleans" ? ["1"] : ["1", "34"]);
      assert.deepEqual(runningValues(renderToStaticMarkup(tree), "Credit cards"), { USD: "$0.00", PHP: "₱600.00" });
    }
  } finally { globalThis.window = originalWindow; }
});

test("running balances stay numeric while reserves and explanations remain in the notes disclosure", () => {
  const html = render([row({ reserveUsd: 551.99, reservePhp: 0, savingsUsd: 50, savingsPhp: 0,
    accountMovements: [{ accountId: 1, accountName: "Daily checking", amount: -25, currency: "USD" }],
  })]);
  const projection = html.match(/<td class="fpt-projection"[^>]*>([\s\S]*?)<\/td>/)?.[1];
  assert.match(projection, /fpt-running-totals/);
  assert.match(projection, /<dt>USD<\/dt><dd[^>]*>\$175\.00/);
  assert.match(projection, /<dt>PHP<\/dt><dd[^>]*>₱2,000\.00/);
  assert.doesNotMatch(projection, /fpt-info-tag|Annual reserve|Savings|Scheduled bill|Account movements/);
  const notes = html.match(/<details class="fpt-notes">([\s\S]*)<\/details>/)?.[1];
  assert.match(notes, /Reserves &amp; planning notes/);
  assert.match(notes, /Annual reserve · USD/);
  assert.match(notes, /\$551\.99/);
  assert.match(notes, /Scheduled bill/);
  assert.match(notes, /Account movements/);
  assert.doesNotMatch(html, /<details class="fpt-notes" open/);
});

test("compact running balances keep account funds separate from signed credit card totals", () => {
  const bank = [
    { id: 1, type: "checking", currency: "USD", nativeCurrentBalance: 99999 },
    { id: 2, type: "credit", currency: "USD", nativeCurrentBalance: 9000 },
    { id: 3, account_type: "credit", currency: "USD", nativeCurrentBalance: 8000 },
    { id: 4, type: "credit", currency: "PHP", nativeCurrentBalance: 7000 },
    { id: 5, type: "loan", currency: "USD", nativeCurrentBalance: 6000 },
  ];
  const rows = [row({ projectedBalanceUsd: 175, projectedBalancePhp: 2000, accountBalanceSnapshot: [
    { accountId: 1, currency: "USD", balance: 175 },
    { accountId: 2, currency: "USD", balance: 1.99 },
    { accountId: 3, currency: "USD", balance: 1658.16 },
    { accountId: 4, currency: "PHP", balance: -125 },
    { accountId: 5, currency: "USD", balance: 500 },
  ] })];
  const before = structuredClone({ bank, rows });
  for (const html of [render(rows, { accounts: bank }), renderExpanded(rows, { accounts: bank })]) {
    assert.deepEqual(runningValues(html, "Account funds"), { USD: "$175.00", PHP: "₱2,000.00" });
    assert.deepEqual(runningValues(html, "Credit cards"), { USD: "$1,660.15", PHP: "-₱125.00" });
    assert.match(html, /<dd\b[^>]*title="Balance owed"[^>]*>\$1,660\.15/);
    assert.match(html, /<dd\b[^>]*title="Credit balance"[^>]*>-₱125\.00/);
    assert.doesNotMatch(html, /\$99,999\.00|\$9,000\.00|\$8,000\.00|₱7,000\.00|\$6,000\.00/);
  }
  assert.deepEqual({ bank, rows }, before);
});

test("credit card totals count unique active cards and exclude loans and inactive accounts", () => {
  const bank = [
    { id: 1, type: "checking", currency: "USD" },
    { id: 2, type: "credit", currency: "USD" },
    { id: "2", type: "credit", currency: "USD", name: "Duplicate account" },
    { id: 3, account_type: "credit", currency: "PHP" },
    { id: 4, type: "credit", currency: "USD", isSyncExcluded: true },
    { id: 5, type: "credit", currency: "USD", is_sync_excluded: 1 },
    { id: 6, type: "credit", currency: "USD", is_archived: 1 },
    { id: 7, type: "credit", currency: "PHP", mergedIntoAccountId: 3 },
    { id: 8, type: "loan", currency: "USD" },
    { id: 9, type: "credit", currency: "EUR" },
  ];
  const rows = [row({ accountBalanceSnapshot: [
    { accountId: 1, currency: "USD", balance: 175 },
    { accountId: 2, currency: "USD", balance: 12.25 },
    { accountId: 3, currency: "PHP", balance: 0 },
    ...bank.filter((account) => account.id >= 4).map((account) => ({
      accountId: account.id, currency: account.currency, balance: 999,
    })),
  ] })];
  const html = renderExpanded(rows, { accounts: bank });
  assert.deepEqual(runningValues(html, "Credit cards"), { USD: "$12.25", PHP: "₱0.00" });
  assert.deepEqual(accountColumns(html).sort(), ["1", "2", "3", "8"]);
  assert.equal((html.match(/<th\b[^>]*data-account-id="2"/g) || []).length, 1);
});

test("unknown card snapshots never use a partial sum or fall back to current account balances", () => {
  const bank = [
    { id: 2, type: "credit", currency: "USD", nativeCurrentBalance: 9000 },
    { id: 3, type: "credit", currency: "USD", currentBalance: 8000 },
    { id: 4, type: "credit", currency: "PHP", nativeCurrentBalance: 7000 },
  ];
  const snapshot = [
    { accountId: 2, currency: "USD", balance: 10 },
    { accountId: 3, currency: "USD", balance: 20 },
    { accountId: 4, currency: "PHP", balance: 40 },
  ];
  for (const missing of [null, NaN, Infinity, "missing", "wrong currency"]) {
    const values = snapshot.flatMap((item) => item.accountId !== 3 ? [item]
      : missing === "missing" ? [] : missing === "wrong currency" ? [{ ...item, currency: "PHP" }]
        : [{ ...item, balance: missing }]);
    const html = render([row({ accountBalanceSnapshot: values })], { accounts: bank });
    const totals = runningValues(html, "Credit cards");
    assert.match(totals.USD, /^(?:Unavailable|—)$/);
    assert.equal(totals.PHP, "₱40.00", "one unknown currency does not hide another known currency");
    assert.doesNotMatch(html, /\$9,000\.00|\$8,000\.00|₱7,000\.00/);
  }
  for (const change of [{ accountBalanceSnapshotKind: "unavailable", accountBalanceSnapshot: snapshot },
    { accountBalanceSnapshot: undefined }]) {
    const totals = runningValues(render([row(change)], { accounts: bank }), "Credit cards");
    assert.match(totals.USD, /^(?:Unavailable|—)$/);
    assert.match(totals.PHP, /^(?:Unavailable|—)$/);
  }
});

test("currencies without active credit cards show zero while legacy account funds remain visible", () => {
  for (const bank of [[], [{ id: 1, type: "checking", currency: "USD" },
    { id: 2, type: "loan", currency: "USD" },
    { id: 3, type: "credit", currency: "PHP", isArchived: true }]]) {
    const html = render([row({ accountBalanceSnapshot: undefined })], { accounts: bank });
    assert.deepEqual(runningValues(html, "Credit cards"), { USD: "$0.00", PHP: "₱0.00" });
    assert.deepEqual(runningValues(html, "Account funds"), { USD: "$175.00", PHP: "₱2,000.00" });
  }
});

test("card expenses display their native amount without changing projected cash or running balances", () => {
  const rows = planner.buildPlanRows({ ...plan, endDate: "2026-11-30", balanceMode: "snapshot", openingUsd: 175, openingPhp: 2000,
    includeIncome: false, includeAllocations: false, includeAnnualReserve: false, entries: [],
  }, { salary: {}, allocations: [], bills: [
    { id: "fill", name: "Fill", cadence: "monthly", amount: 10457.95, currency: "PHP", dueDay: 20, accountId: 37 },
  ] }, 63, { accounts, today });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].cardCreditActivity, true);
  assert.equal(rows[0].php, 0);
  assert.equal(rows[0].balancePhp, 2000);
  const before = structuredClone(rows);
  for (const html of [render(rows), renderExpanded(rows)]) {
    assert.deepEqual(amountCells(html), ["$0.00", "-₱10,457.95"]);
    assert.match(html, /class="fpt-amount fpt-flow-out">-₱10,457\.95/);
    assert.match(html, /<dt>PHP<\/dt><dd[^>]*>₱2,000\.00/);
  }
  assert.deepEqual(rows, before);
});

test("card statements disclose their exact remaining amount and original payment and due dates", () => {
  const statement = row({ source: "creditCardDue", id: "creditCardDue:37:2026-11-20", accountId: null,
    creditAccountId: 37, sourceAccountId: 1, description: "U.S. Bank Credit Card · automatic payment",
    date: today, scheduledPaymentDate: "2026-11-13", dueDate: "2026-11-20", autopayEnabled: true,
    statementBalance: 500, confirmedPaidAmount: 125, paidAmount: 125, amount: 375, usd: -375,
    carriedPayment: true, missedPayment: true, paymentOverdue: false, statementStatus: "stale" });
  const bank = [accounts[0], { ...accounts[2], name: "U.S. Bank Credit Card", currency: "USD" }];
  const html = render([statement], { accounts: bank, onRecord() {}, onToggleComplete() {} });
  const body = html.match(/<tbody>([\s\S]*?)<\/tbody>/)[1];
  assert.match(plain(body), /Last known statement · Scheduled Nov 13 · Due Nov 20/);
  assert.match(plain(body), /Statement \$500\.00 · Paid \$125\.00 · Remaining \$375\.00/);
  assert.match(body, /fpt-status-review/);
  assert.doesNotMatch(body, /fpt-row-overdue|>Past due<|>Mark done<|>Done</);
  assert.match(body, /Record payment/);
  assert.deepEqual(amountCells(html), ["-\$375.00", "₱0.00"]);
});

test("carried overdue statements use the bank due date in status filters even on today's timeline", () => {
  const get = harness({ rows: [row({ id: "overdue-card", source: "creditCardDue", date: today, dueDate: "2026-11-17",
    scheduledPaymentDate: "2026-11-10", carriedPayment: true, missedPayment: true, paymentOverdue: true,
    statementBalance: 25, paidAmount: 0 })] });
  assert.match(renderToStaticMarkup(get()), /fpt-row-overdue/);
  selectStatus(get(), "overdue");
  assert.match(renderToStaticMarkup(get()), /data-row-id="overdue-card"/);
  selectStatus(get(), "upcoming");
  assert.doesNotMatch(renderToStaticMarkup(get()), /data-row-id="overdue-card"/);
});

test("estimated cycle payments and locally recorded payments cannot claim confirmed bank statements or payments", () => {
  const pending = render([row({ source: "creditCardDue", date: today, statementBalance: 500,
    confirmedPaidAmount: 0, committedPaymentAmount: 500, paidAmount: 500, amount: 0, usd: 0,
    completed: true, awaitingBankSync: true, completionSource: "transaction" })]);
  const pendingBody = plain(pending.match(/<tbody>([\s\S]*?)<\/tbody>/)[1]);
  assert.match(pendingBody, /Recorded/);
  assert.match(pendingBody, /Awaiting bank match \$500\.00/);
  assert.doesNotMatch(pendingBody, /Paid \$500\.00/);
  const estimated = render([row({ source: "creditCardDue", statementBalance: null, estimated: true,
    projectedCycle: true, estimatedBalance: 75, amount: 75, dueDate: "2026-12-20", date: "2026-12-13",
    scheduledPaymentDate: "2026-12-13", estimateDateIsReported: false, autopayEnabled: true })]);
  const estimatedBody = plain(estimated.match(/<tbody>([\s\S]*?)<\/tbody>/)[1]);
  assert.match(estimatedBody, /Estimated payment · Scheduled Dec 13 · Estimated due Dec 20/);
  assert.match(estimatedBody, /Estimated amount \$75\.00/);
  assert.doesNotMatch(estimatedBody, /Issued statement|Statement \$0\.00/);
});

test("income, refunds and funded expenses retain their full native value when cash flows differ", () => {
  for (const [activity, expected] of [
    [{ currency: "USD", amount: 42, kind: "income", cardCreditActivity: true, usd: 0 }, ["$42.00", "₱0.00"]],
    [{ currency: "PHP", amount: 1500, kind: "income", linkedPocketActivity: true, php: 0 }, ["$0.00", "₱1,500.00"]],
    [{ currency: "USD", amount: 99, source: "transaction", linkedPocketActivity: true, usd: 0 }, ["-$99.00", "₱0.00"]],
    [{ currency: "USD", amount: 120, grossAmount: 120, annualPayment: true, reserveUsed: 120, usd: 0 }, ["-$120.00", "₱0.00"]],
    [{ currency: "USD", amount: 120, grossAmount: 120, annualPayment: true, reserveUsed: 50, usd: -70 }, ["-$120.00", "₱0.00"]],
    [{ currency: "PHP", amount: 0, source: "creditCardDue", completed: true, usd: 0, php: 0 }, ["$0.00", "₱0.00"]],
  ]) {
    assert.deepEqual(amountCells(render([row(activity)])), expected);
  }
});

test("conversions, transfers, reserve flows and legacy rows retain their currency flows", () => {
  for (const [activity, expected] of [
    [{ kind: "conversion", amount: 100, usd: -100, php: 6300 }, ["-$100.00", "₱6,300.00"]],
    [{ kind: "transfer", currency: "PHP", amount: 300, usd: 0, php: -300 }, ["$0.00", "-₱300.00"]],
    [{ kind: "reserve", source: "reserve", amount: 80, usd: -80 }, ["-$80.00", "₱0.00"]],
    [{ amount: undefined, usd: -25 }, ["-$25.00", "₱0.00"]],
  ]) {
    assert.deepEqual(amountCells(render([row(activity)])), expected);
  }
});

test("planner keeps the compact balance summary when no supported active accounts can expand", () => {
  for (const inactive of [[], [
    { id: 90, name: "Archived", currency: "USD", type: "checking", isArchived: true },
    { id: 91, name: "Merged", currency: "PHP", type: "savings", mergedIntoAccountId: 34 },
    { id: 92, name: "Other currency", currency: "EUR", type: "checking" },
  ]]) {
    const get = harness({ accounts: inactive, rows: [row()] });
    const expand = button(get(), "Expand accounts");
    assert.equal(expand.props.disabled, true);
    assert.equal(expand.props["aria-expanded"], false);
    const html = renderToStaticMarkup(get());
    assert.equal((html.match(/<th\b/g) || []).length, 5);
    assert.deepEqual(accountColumns(html), []);
    assert.match(html, /Running balance/);
    assert.match(html, /\$175\.00/);
    assert.doesNotMatch(html, /colSpan="0"|Collapse accounts/);
  }
});

test("horizontal account columns retain row count and put movement tags only on involved accounts", () => {
  const transfer = row({ fromAccountId: 1, toAccountId: 34, accountId: null, kind: "conversion",
    accountMovements: [{ accountId: 1, amount: -25, currency: "USD" },
      { accountId: 34, amount: 1400, currency: "PHP" }], recurring: true });
  const compact = render([transfer]);
  const expanded = renderExpanded([transfer]);
  assert.equal((expanded.match(/<tr\b[^>]*data-row-id=/g) || []).length, (compact.match(/<tr\b[^>]*data-row-id=/g) || []).length);
  assert.equal((expanded.match(/<td\b/g) || []).length, 5 + accounts.length);
  assert.match(expanded, /<table class="fpt-table" style="width:\d+px;min-width:100%"/);
  assert.deepEqual(changeTags(expanded, 1), ["-25.00"]);
  assert.deepEqual(changeTags(expanded, 34), ["+1,400.00"]);
  assert.match(accountCell(expanded, 1), /fpt-change-negative/);
  assert.match(accountCell(expanded, 34), /fpt-change-positive/);
  assert.doesNotMatch(accountCell(expanded, 37), /fpt-account-tags|Repeats/);
  assert.doesNotMatch(expanded, /fpt-details|Details for|fpt-account-list/);
});

test("completed transactions get Done tags while only unfinished past rows are marked overdue", () => {
  const rows = [row({ id: "missed", date: "2026-11-17" }),
    row({ id: "completed", date: "2026-11-17", completed: true }),
    row({ id: "recorded", date: "2026-11-17", recordedInAccounts: true }),
    row({ id: "today", date: today }), row({ id: "future" })];
  const html = render(rows);
  const markup = (id) => html.match(new RegExp(`<tr\\b[^>]*data-row-id="${id}"[^>]*>[\\s\\S]*?<\\/tr>`))?.[0];
  assert.match(markup("missed"), /fpt-row-overdue/);
  assert.match(markup("missed"), />Past due</);
  for (const id of ["completed", "recorded"]) {
    assert.match(markup(id), /fpt-status-done">Done/);
    assert.doesNotMatch(markup(id), /fpt-row-overdue|>Past due</);
  }
  for (const id of ["today", "future"]) assert.doesNotMatch(markup(id), /fpt-row-overdue|fpt-status-done/);
});

test("a bank-pending match stays pending without Done, overdue or recording controls", () => {
  const pendingTransaction = { id: 901, date: "2026-11-17", accountId: 1, kind: "expense", amount: 20,
    currency: "USD", merchant: "OPENAI", provider: "plaid", pending: true };
  for (const source of ["manual", "bill"]) {
    const pendingRow = row({ id: "entry:openai", entryId: "openai", description: "OpenAI", date: "2026-11-17", source,
      amount: 20, usd: -20, completed: false, bankPending: true,
      pendingTransactionIds: [901], pendingTransactions: [pendingTransaction] });
    const before = structuredClone(pendingRow);
    const markup = render([pendingRow], { plan: { ...plan, entries: [{ id: "openai", description: "OpenAI" }] },
      onRecord() { assert.fail("a pending bank match cannot be recorded again"); },
      onToggleComplete() { assert.fail("a pending bank match cannot be marked done"); } });
    const body = markup.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1];
    assert.match(body, />Pending</);
    assert.match(body, /OPENAI/);
    assert.match(body, /\$20\.00/);
    assert.doesNotMatch(body, /fpt-row-overdue|fpt-row-recorded|fpt-status-done|>Done<|>Past due<|Record payment|Mark done|Reopen/);
    assert.deepEqual(pendingRow, before);
  }
});

test("pending bank matches have their own filter and join recorded activity only after settlement", () => {
  const pendingRow = row({ id: "entry:pending", description: "Pending OpenAI", date: "2026-11-17", bankPending: true,
    completed: false, pendingTransactionIds: [901], pendingTransactions: [{ id: 901, date: "2026-11-17",
      accountId: 1, kind: "expense", amount: 20, currency: "USD", merchant: "OPENAI", provider: "plaid", pending: true }] });
  const rows = [pendingRow, row({ id: "missed", date: "2026-11-17", description: "Missed rent" }),
    row({ id: "posted", date: today, description: "Posted coffee", completed: true, recordedInAccounts: true })];
  const before = structuredClone(rows);
  const get = harness({ rows });
  selectStatus(get(), "pending");
  let html = renderToStaticMarkup(get());
  assert.match(html, /Pending OpenAI/);
  assert.doesNotMatch(html, /Missed rent|Posted coffee/);
  assert.match(html, /1 of 3 transaction/);
  selectStatus(get(), "recorded");
  html = renderToStaticMarkup(get());
  assert.match(html, /Posted coffee/);
  assert.doesNotMatch(html, /Pending OpenAI|Missed rent/);
  selectStatus(get(), "overdue");
  html = renderToStaticMarkup(get());
  assert.match(html, /Missed rent/);
  assert.doesNotMatch(html, /Pending OpenAI|Posted coffee/);
  assert.deepEqual(rows, before);
  const settled = harness({ rows: [{ ...pendingRow, bankPending: false, pendingTransactionIds: [], pendingTransactions: [],
    completed: true, recordedInAccounts: true, completionSource: "transaction", transactionId: 901 }] });
  selectStatus(settled(), "pending");
  assert.match(renderToStaticMarkup(settled()), /No transactions match/);
  selectStatus(settled(), "recorded");
  const settledBody = renderToStaticMarkup(settled()).match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1];
  assert.match(settledBody, /fpt-status-done">Done/);
  assert.doesNotMatch(settledBody, />Pending<|>Past due</);
});

test("a removed pending bank charge asks for review without becoming Done, overdue or another recorded payment", () => {
  const removed = row({ id: "entry:removed", entryId: "removed", source: "manual", description: "Removed bank charge",
    date: "2026-11-17", completed: false, bankPendingRemoved: true });
  const html = render([removed], { plan: { ...plan, entries: [{ id: "removed", description: "Removed bank charge" }] },
    onRecord() {}, onToggleComplete() {} });
  const body = html.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1];
  assert.match(body, />Review</);
  assert.match(body, /The bank removed its pending charge/);
  assert.doesNotMatch(body, /fpt-status-done|fpt-row-overdue|>Done<|>Past due<|>Pending<|Record payment|Mark done/);
});

test("transfer rows show source and card destination rather than a misleading zero cash amount", () => {
  const html = renderExpanded([row({ id: "entry:card", source: "manual", kind: "transfer", currency: "PHP", amount: 300,
    fromAccountId: 34, toAccountId: 37, accountId: null, creditCardPaymentFor: 37, usd: 0, php: -300 })]);
  assert.match(plain(html), /Peso savings/);
  assert.match(plain(html), /RCBC JCB/);
  assert.deepEqual(changeTags(html, 34), ["-300.00"]);
  assert.deepEqual(changeTags(html, 37), ["-300.00"]);
  assert.match(html, /-₱300\.00/);
  assert.match(html, /credit card payment/);
});

test("recorded history displays its per-account balances and retains financial details", () => {
  const html = renderExpanded([row({ date: today, source: "transaction", completed: true, completionSource: "plan", planGenerated: true,
    entryId: "coffee", recordedInAccounts: true, awaitingBankSync: true, reserveUsd: 75, savingsPhp: 300,
    accountBalanceSnapshotKind: "recorded", accountBalanceSnapshotNote: "Reconstructed after recorded payment.",
    cardCreditActivity: true, recordedTransactions: [{ id: 3, date: today, kind: "expense", amount: 25,
      currency: "USD", description: "Bank receipt", accountName: "Daily checking" }] })], { onToggleComplete() {}, onEdit() {}, onDelete() {} });
  assert.match(accountCell(html, 1), /\$175\.00/);
  assert.match(html, /Awaiting bank match/);
  assert.match(html, /Bank receipt/);
  assert.match(html, /Annual reserve · USD/);
  assert.match(html, /Savings · PHP/);
  assert.doesNotMatch(accountCell(html, 1), /Annual reserve|Savings · PHP/);
  assert.match(html, /aria-label="Reopen Internet"/);

});

test("completed transfers show balances and an awaiting bank match tag with account columns collapsed or expanded", () => {
  const transfer = row({ id: "reserve:USD:2026-11-18", date: today, source: "reserve", description: "Annual bills",
    completed: true, completionSource: "plan", recordedInAccounts: true, awaitingBankSync: true,
    kind: "expense", amount: 25, currency: "USD", accountBalanceSnapshotKind: "recorded",
    projectedBalanceUsd: 175, projectedBalancePhp: 2000 });
  for (const renderTable of [render, renderExpanded]) {
    const html = renderTable([transfer]);
    const body = html.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1];
    const description = body.match(/<td class="fpt-transaction">([\s\S]*?)<\/td>/)?.[1];
    assert.match(description, /fpt-bank-match-tag[^>]*>Awaiting bank match</);
    assert.match(description, />Done</);
    assert.deepEqual(runningValues(body, "Account funds"), { USD: "$175.00", PHP: "₱2,000.00" });
    assert.doesNotMatch(body, /Marked done · no account record|Included in current balance/);
  }
  const matched = render([ { ...transfer, awaitingBankSync: false, completionSource: "transaction" } ]);
  assert.doesNotMatch(matched, /fpt-bank-match-tag|Awaiting bank match/);
  for (const pending of [{ bankPending: true }, { bankPendingRemoved: true }]) {
    assert.doesNotMatch(render([{ ...transfer, ...pending }]), /fpt-bank-match-tag/);
  }
});

test("explicit account IDs keep activity and receipts out of same-name accounts", () => {
  const duplicateAccounts = [
    { id: 1, name: "Checking", currency: "USD", type: "checking" },
    { id: 2, name: "Checking", currency: "USD", type: "checking" },
  ];
  const html = renderExpanded([row({ completed: true, date: today, accountNames: ["Checking"],
    accountMovements: [], reflectedInRecordedTransactions: true,
    recordedTransactions: [{ id: 5, accountId: 1, accountName: "Checking", date: today,
      kind: "expense", amount: 25, currency: "USD", description: "Internet receipt" }],
  })], { accounts: duplicateAccounts });
  assert.match(accountCell(html, 1), /Internet receipt/);
  assert.deepEqual(changeTags(html, 1), ["-25.00"]);
  assert.match(html, /Matched bank movement included here once/);
  assert.doesNotMatch(accountCell(html, 1), /Cash movement shown in matched recorded transactions|<details/);
  assert.doesNotMatch(accountCell(html, 2), /fpt-account-tags|Internet receipt|Scheduled bill/);
});

test("legacy names require a unique account and accept either mask format", () => {
  const duplicateAccounts = [
    { id: 1, name: "Checking", mask: "1234", currency: "USD", type: "checking" },
    { id: 2, name: "Checking", mask: "5678", currency: "USD", type: "checking" },
  ];
  const legacy = row({ accountId: null, accountNames: ["Checking"], accountMovements: [] });
  const ambiguous = renderExpanded([legacy], { accounts: duplicateAccounts });
  for (const id of [1, 2]) assert.doesNotMatch(accountCell(ambiguous, id), /fpt-account-tags/);
  const masked = renderExpanded([{ ...legacy, accountNames: ["Checking · •1234"] }], { accounts: duplicateAccounts });
  assert.match(accountCell(masked, 1), /fpt-account-tags/);
  assert.doesNotMatch(accountCell(masked, 2), /fpt-account-tags/);
});

test("completed expense and transfer tags retain their native signs without projected movements", () => {
  const expense = renderExpanded([row({ completed: true, accountMovements: [] })]);
  assert.deepEqual(changeTags(expense, 1), ["-25.00"]);
  const transfer = renderExpanded([row({ kind: "transfer", accountId: null, fromAccountId: 1, toAccountId: 2,
    completed: true, amount: 100, accountMovements: [] })], { accounts: [accounts[0],
    { id: 2, name: "Savings", currency: "USD", type: "savings" }] });
  assert.deepEqual(changeTags(transfer, 1), ["-100.00"]);
  assert.deepEqual(changeTags(transfer, 2), ["+100.00"]);
});

test("reserve allocation IDs retain activity ownership without inventing a movement amount", () => {
  const html = renderExpanded([row({ source: "reserve", completed: true, accountId: null, accountMovements: [],
    amount: 100, reserveAllocations: [{ sourceAccountId: 1, reserveAccountId: 34, amount: 100 }] })]);
  for (const id of [1, 34]) assert.match(accountCell(html, id), /fpt-account-tags/);
  assert.doesNotMatch(accountCell(html, 37), /fpt-account-tags/);
  assert.doesNotMatch(accountCell(html, 34), /fpt-info-tag">-?₱100\.00/);
});

test("debt movement tags distinguish the transaction from its change to the amount owed", () => {
  const html = renderExpanded([row({ accountId: 37, currency: "PHP", amount: 120,
    accountMovements: [{ accountId: 37, amount: -120, balanceDelta: 120, currency: "PHP" }] })]);
  assert.match(accountCell(html, 37), /-₱120\.00/);
  assert.deepEqual(changeTags(html, 37), ["+120.00"]);
});

test("completed card payment receipts show the amount owed decreasing", () => {
  const html = renderExpanded([row({ completed: true, accountId: 37, currency: "PHP", amount: 300,
    accountMovements: [], recordedTransactions: [{ id: 5, accountId: 37, date: today,
      kind: "income", amount: 300, currency: "PHP", description: "Card payment" }] })]);
  assert.deepEqual(changeTags(html, 37), ["-300.00"]);
  assert.match(accountCell(html, 37), /fpt-change-positive/);
});

test("partly recorded transfers show each account's own change and avoid duplicate posted tags", () => {
  const html = renderExpanded([row({ accountId: null, kind: "conversion", fromAccountId: 1, toAccountId: 34,
    accountMovements: [{ accountId: 1, amount: -25, currency: "USD", transactionId: 5, kind: "recorded" },
      { accountId: 34, amount: 1400, currency: "PHP", kind: "conversion" }],
    recordedTransactions: [{ id: 5, accountId: 1, date: today, kind: "expense", amount: 25, currency: "USD" }],
  })]);
  assert.deepEqual(changeTags(html, 1), ["-25.00"]);
  assert.deepEqual(changeTags(html, 34), ["+1,400.00"]);
  assert.doesNotMatch(accountCell(html, 37), /fpt-change-tag/);
});

test("transaction menu and recording controls sit beside the description title", () => {
  const get = harness({ rows: [row()], onToggleComplete() {}, onRecord() {} });
  const title = find(get(), (node) => node.props?.className === "fpt-description-title");
  const menu = find(title, (node) => node.type?.name === "FinancePlannerRowActions");
  assert.ok(menu);
  assert.equal(menu.props.label, "Internet");
  assert.equal(menu.props.containerRef, get().props.ref, "actions mount outside the scrolling and zoomed table, inside the planner");
  assert.ok(find(menu, (node) => node.props?.["aria-label"] === "Record payment early: Internet"));
  assert.ok(button(menu, "Record early"));
  assert.ok(button(menu, "Mark done"));
  assert.equal(find(get(), (node) => node.props?.className === "fpt-actions"), undefined);
});

test("planner-owned manual receipts keep correction controls without offering an ineffective reopen", () => {
  const html = render([row({ id: "entry:coffee", entryId: "coffee", source: "manual", description: "Coffee", date: today,
    completed: true, completionSource: "plan", manualPlannerSource: true,
  })], { onEdit() {}, onDelete() {}, onToggleComplete() {} });
  assert.match(html, /fpt-status-done">Done/);
  assert.match(html, /aria-label="Edit Coffee"/);
  assert.match(html, /aria-label="Delete Coffee"/);
  assert.doesNotMatch(html, /aria-label="Reopen|>Reopen</);
  const partial = render([row({ date: today, completed: false, manualPlannerSource: true })], { onToggleComplete() {} });
  assert.match(partial, />Mark done</);
});

test("status and search filters preserve precomputed balances and source rows", () => {
  const rows = [row({ id: "old", date: "2026-11-17", description: "Overdue rent", balanceUsd: 500 }),
    row({ id: "recorded", date: today, description: "Paid coffee", completed: true, recordedInAccounts: true, balanceUsd: 450 }),
    row({ id: "future", description: "Future internet", balanceUsd: 425 })];
  const before = structuredClone(rows);
  const get = harness({ rows });
  selectStatus(get(), "upcoming");
  let html = renderToStaticMarkup(get());
  assert.match(html, /Future internet/);
  assert.doesNotMatch(html, /Overdue rent|Paid coffee/);
  assert.match(html, /\$425\.00/);
  selectStatus(get(), "recorded");
  html = renderToStaticMarkup(get());
  assert.match(html, /Paid coffee/);
  assert.doesNotMatch(html, /Future internet|Overdue rent/);
  selectStatus(get(), "overdue");
  assert.match(renderToStaticMarkup(get()), /Overdue rent/);
  selectStatus(get(), "all");
  find(get(), (node) => node.type === "input" && node.props.type === "search").props.onChange({ target: { value: "1234" } });
  assert.match(renderToStaticMarkup(get()), /3 of 3 transactions/);
  find(get(), (node) => node.type === "input" && node.props.type === "search").props.onChange({ target: { value: "missing" } });
  html = renderToStaticMarkup(get());
  assert.match(html, /No transactions match your filters/);
  button(get(), "Clear filters").props.onClick();
  assert.match(renderToStaticMarkup(get()), /3 transactions/);
  assert.deepEqual(rows, before);
});

test("transaction filters combine account, inclusive dates, name, category, currency and recurrence", () => {
  const rows = [
    row({ id: "earlier", date: "2026-11-19", description: "Office internet" }),
    row({ id: "target", description: "Office internet", balanceUsd: 425 }),
    row({ id: "later", date: "2026-11-21", description: "Office internet" }),
    row({ id: "other-account", accountId: 34, description: "Office internet", currency: "PHP", usd: 0, php: -25 }),
    row({ id: "other-category", source: "manual", description: "Office supplies", recurring: false }),
  ];
  const before = structuredClone(rows);
  const get = harness({ rows });
  selectTransactionAccount(get, "1");
  control(get(), "Transactions from date").props.onChange({ target: { value: "2026-11-20" } });
  control(get(), "Transactions through date").props.onChange({ target: { value: "2026-11-20" } });
  find(get(), (node) => node.type === "input" && node.props.type === "search").props.onChange({ target: { value: "office" } });
  control(get(), "Filter by category").props.onChange({ target: { value: "bill" } });
  control(get(), "Filter by currency").props.onChange({ target: { value: "USD" } });
  control(get(), "Filter by recurrence").props.onChange({ target: { value: "recurring" } });
  let tree = get();
  assert.deepEqual(visibleRowIds(tree), ["target"]);
  assert.match(renderToStaticMarkup(tree), /1 of 5 transaction/);
  assert.match(renderToStaticMarkup(tree), /\$425\.00/);
  control(tree, "Filter by recurrence").props.onChange({ target: { value: "once" } });
  tree = get();
  assert.deepEqual(visibleRowIds(tree), []);
  assert.match(renderToStaticMarkup(tree), /No transactions match your filters/);
  button(tree, "Clear filters").props.onClick();
  assert.deepEqual(visibleRowIds(get()), rows.map((entry) => entry.id));
  assert.equal(control(get(), "Transactions from date").props.value, "");
  assert.equal(control(get(), "Transactions through date").props.value, "");
  assert.equal(control(get(), "All transaction accounts").props.checked, true);
  assert.equal(control(get(), "Filter by category").props.value, "all");
  assert.equal(control(get(), "Filter by currency").props.value, "all");
  assert.equal(control(get(), "Filter by recurrence").props.value, "all");
  assert.deepEqual(rows, before);
});

test("account filtering includes either transfer side and offers unassigned rows without matching balance snapshots", () => {
  const rows = [
    row({ id: "checking-only" }),
    row({ id: "card-payment", source: "manual", kind: "transfer", accountId: null,
      fromAccountId: 34, toAccountId: 37, creditCardPaymentFor: 37, currency: "PHP", usd: 0, php: -25 }),
    row({ id: "unassigned", source: "manual", accountId: null }),
  ];
  const get = harness({ rows });
  const selectAccount = (value) => selectTransactionAccount(get, value);
  selectAccount("34");
  assert.deepEqual(visibleRowIds(get()), ["card-payment"]);
  selectAccount("37");
  assert.deepEqual(visibleRowIds(get()), ["card-payment"]);
  selectAccount("1");
  assert.deepEqual(visibleRowIds(get()), ["checking-only"]);
  selectAccount("unassigned");
  assert.deepEqual(visibleRowIds(get()), ["unassigned"]);
});

test("multiple transaction accounts match either transfer side once and stay independent from hidden running balances", () => {
  const rows = [row({ id: "checking" }),
    row({ id: "savings", accountId: 34, currency: "PHP", usd: 0, php: -25 }),
    row({ id: "transfer", source: "manual", kind: "transfer", accountId: null, fromAccountId: 34,
      toAccountId: 37, currency: "PHP", usd: 0, php: -25 }),
    row({ id: "card", accountId: 37, currency: "PHP", usd: 0, php: -25 }),
    row({ id: "unassigned", source: "manual", accountId: null }),
    row({ id: "unknown", accountId: 99 }),
  ];
  const before = structuredClone(rows);
  const get = harness({ rows });
  const toggleRunning = (checked) => control(get(), "Show running balance column").props.onChange({ target: { checked } });
  toggleRunning(false);
  includeTransactionAccount(get, "1");
  assert.deepEqual(visibleRowIds(get()), ["checking"]);
  includeTransactionAccount(get, "34");
  assert.deepEqual(visibleRowIds(get()), ["checking", "savings", "transfer"]);
  includeTransactionAccount(get, "37");
  assert.deepEqual(visibleRowIds(get()), ["checking", "savings", "transfer", "card"],
    "a transfer matching both selected accounts appears only once");
  assert.equal(control(get(), "All transaction accounts").props.checked, false);
  control(get(), "Find transaction accounts").props.onChange({ target: { value: "RCBC" } });
  assert.equal(control(get(), transactionAccountLabel("1")), undefined);
  assert.equal(control(get(), transactionAccountLabel("37")).props.checked, true);
  assert.deepEqual(visibleRowIds(get()), ["checking", "savings", "transfer", "card"],
    "searching account choices cannot drop previously selected accounts from the transaction filter");
  control(get(), "Find transaction accounts").props.onChange({ target: { value: "" } });
  includeTransactionAccount(get, "34", false);
  assert.deepEqual(visibleRowIds(get()), ["checking", "transfer", "card"]);
  find(get(), (node) => node.type === "button" && node.props.className === "fpt-fullscreen-toggle").props.onClick();
  assert.deepEqual(visibleRowIds(get()), ["checking", "transfer", "card"]);
  assert.equal(control(get(), "Show running balance column").props.checked, false);
  includeTransactionAccount(get, "37", false);
  includeTransactionAccount(get, "unassigned");
  includeTransactionAccount(get, "99");
  assert.deepEqual(visibleRowIds(get()), ["checking", "unassigned", "unknown"]);
  button(get(), "Clear filters").props.onClick();
  assert.equal(control(get(), "All transaction accounts").props.checked, true);
  assert.deepEqual(visibleRowIds(get()), rows.map((entry) => entry.id));
  assert.equal(control(get(), "Show running balance column").props.checked, false);
  includeTransactionAccount(get, "37");
  includeTransactionAccount(get, "37", false);
  assert.equal(control(get(), "All transaction accounts").props.checked, true, "unchecking the last account restores all activity");
  assert.deepEqual(visibleRowIds(get()), rows.map((entry) => entry.id));
  assert.deepEqual(rows, before);
});

test("column selection stays independent from row filters and survives clearing or jumping to current", () => {
  const rows = [row({ id: "checking" }), row({ id: "peso", accountId: 34, currency: "PHP", usd: 0, php: -25 })];
  const before = structuredClone(rows);
  const get = harness({ rows });
  control(get(), "Show RCBC JCB balance column").props.onChange({ target: { checked: false } });
  assert.deepEqual(accountColumns(renderToStaticMarkup(get())), ["1", "34"]);
  selectTransactionAccount(get, "34");
  assert.deepEqual(visibleRowIds(get()), ["peso"]);
  assert.deepEqual(accountColumns(renderToStaticMarkup(get())), ["1", "34"]);
  control(get(), "Transactions from date").props.onChange({ target: { value: "2026-11-21" } });
  assert.deepEqual(visibleRowIds(get()), []);
  button(get(), "Clear filters").props.onClick();
  assert.deepEqual(visibleRowIds(get()), ["checking", "peso"]);
  assert.deepEqual(accountColumns(renderToStaticMarkup(get())), ["1", "34"]);
  control(get(), "Filter by currency").props.onChange({ target: { value: "PHP" } });
  button(get(), "Jump to current").props.onClick();
  assert.deepEqual(visibleRowIds(get()), ["checking", "peso"]);
  assert.deepEqual(accountColumns(renderToStaticMarkup(get())), ["1", "34"]);
  control(get(), "Show Daily checking · ••1234 balance column").props.onChange({ target: { checked: false } });
  control(get(), "Show Peso savings balance column").props.onChange({ target: { checked: false } });
  assert.deepEqual(accountColumns(renderToStaticMarkup(get())), []);
  assert.match(renderToStaticMarkup(get()), /Running balance/);
  assert.deepEqual(visibleRowIds(get()), ["checking", "peso"]);
  assert.deepEqual(rows, before);
});

test("Done status finds completed planner rows separately from recorded account activity", () => {
  const get = harness({ rows: [
    row({ id: "done", completed: true }),
    row({ id: "recorded", completed: true, recordedInAccounts: true }),
    row({ id: "planned" }),
  ] });
  selectStatus(get(), "done");
  assert.deepEqual(visibleRowIds(get()), ["done"]);
  selectStatus(get(), "recorded");
  assert.deepEqual(visibleRowIds(get()), ["recorded"]);
});

test("transaction date filters are directly available and invalid ranges can be corrected or cleared", () => {
  const get = harness({ rows: [row()] });
  assert.equal(filterPanel(get(), "Transactions").props.hidden, false);
  assert.equal(find(get(), (node) => node.type === "details" && node.props.className === "fpt-column-picker"), undefined);
  control(get(), "Transactions from date").props.onChange({ target: { value: "2026-11-21" } });
  control(get(), "Transactions through date").props.onChange({ target: { value: "2026-11-20" } });
  assert.ok(find(get(), (node) => node.props?.role === "alert"));
  assert.deepEqual(visibleRowIds(get()), []);
  control(get(), "Transactions from date").props.onChange({ target: { value: "2026-11-20" } });
  assert.equal(find(get(), (node) => node.props?.role === "alert"), undefined);
  assert.deepEqual(visibleRowIds(get()), ["bill:internet:2026-11-20"]);
  assert.match(plain(renderToStaticMarkup(get())), /1 active filter/);
  button(get(), "Clear filters").props.onClick();
  assert.equal(control(get(), "Transactions from date").props.value, "");
  assert.equal(control(get(), "Transactions through date").props.value, "");
});

test("loading disables every transaction filter and account column checkbox", () => {
  const tree = harness({ rows: [row()], loading: true })();
  for (const label of ["Filter transactions by accounts", "All transaction accounts", "Unassigned transaction accounts", "Transactions from date", "Transactions through date",
    "Filter by category", "Filter by currency", "Filter by status", "Filter by recurrence", "Show USD balance columns", "Show PHP balance columns", "Show running balance column", "Find accounts in column picker"])
    assert.equal(control(tree, label)?.props.disabled, true, label);
  const columns = find(tree, (node) => node.type === "fieldset" &&
    find(node, (child) => child.props?.["aria-label"] === "Show RCBC JCB balance column"));
  assert.equal(columns.props.disabled, true, "column checkboxes inherit the disabled fieldset");
  assert.equal(button(tree, "Jump to current")?.props.disabled, true);
});

test("record and editable recurring actions pass the original row and entry without mutating finances", () => {
  const recurring = { ...plan.entries[0], recurrence: "monthly" };
  const planned = row({ id: "entry:coffee:2026-11-20", source: "manual", recurring: true, editable: true, entryId: "coffee" });
  const calls = [];
  const get = harness({ rows: [planned], plan: { ...plan, entries: [recurring] },
    onEdit: (value) => calls.push(["series", value]), onEditOccurrence: (value) => calls.push(["occurrence", value]),
    onDelete: (value) => calls.push(["delete", value]), onToggleComplete: (value) => calls.push(["done", value]) });
  find(get(), (node) => node.props?.["aria-label"] === "Edit this occurrence: Internet").props.onClick();
  button(get(), "Edit recurring entry").props.onClick();
  find(get(), (node) => node.props?.["aria-label"] === "Delete Internet").props.onClick();
  button(get(), "Mark done").props.onClick();
  assert.deepEqual(calls, [["occurrence", planned], ["series", recurring], ["delete", recurring], ["done", planned]]);
  const payCalls = [];
  const payment = row();
  const pay = harness({ rows: [payment], onRecord: (value) => payCalls.push(value) });
  find(pay(), (node) => node.props?.["aria-label"] === "Record payment early: Internet").props.onClick();
  assert.deepEqual(payCalls, [payment]);
});

test("future custom conversions and transfers offer recording early and overridden once entries edit their occurrence", () => {
  for (const kind of ["conversion", "transfer", "income", "expense"]) {
    const entry = { id: "custom", kind, description: "Scheduled custom", amount: 900, currency: "USD", date: "2026-11-20" };
    const planned = row({ id: "entry:custom", source: "manual", entryId: entry.id, kind, description: entry.description });
    let recorded, edited;
    const get = harness({ plan: { ...plan, entries: [entry] }, rows: [planned], onRecord(value) { recorded = value; } });
    const early = button(get(), "Record early");
    assert.ok(early, `${kind} can be recorded before its scheduled date`);
    early.props.onClick();
    assert.equal(recorded, planned);
    const overridden = { ...planned, date: today, editable: true, isOverride: true, completed: true,
      completionSource: "plan", originalDate: entry.date };
    const corrected = harness({ plan: { ...plan, entries: [entry] }, rows: [overridden],
      onEditOccurrence(value) { edited = value; } });
    find(corrected(), (node) => node.props?.["aria-label"] === "Edit this occurrence: Scheduled custom").props.onClick();
    assert.equal(edited, overridden, "editing a recorded once entry retains its actual-date override");
  }
});

test("editing a completed one-time conversion prefills its recorded received amount without changing the saved entry", () => {
  const entry = { id: "conversion", kind: "conversion", amount: 100, currency: "USD", date: today,
    description: "Conversion", fromAccountId: 1, toAccountId: 34, recurrence: "once" };
  const conversion = row({ id: "entry:conversion", entryId: entry.id, source: "manual", kind: "conversion", description: "Conversion",
    completed: true, completionSource: "plan", recordedConversionAmount: 5850, recordedConversionCurrency: "PHP" });
  let edited;
  const tree = harness({ rows: [conversion], plan: { ...plan, entries: [entry] }, onEdit(value) { edited = value; } })();
  find(tree, (node) => node.props?.["aria-label"] === "Edit Conversion").props.onClick();
  assert.deepEqual(edited, { ...entry, receivedAmount: 5850 });
  assert.equal(Object.hasOwn(entry, "receivedAmount"), false);
});

test("bank matched rows cannot reopen and busy financial controls cannot invoke handlers", () => {
  const calls = [];
  const actual = row({ source: "transaction", completed: true, completionSource: "transaction" });
  const get = harness({ rows: [actual], onToggleComplete: () => calls.push("toggle") });
  assert.equal(button(get(), "Reopen"), undefined);
  const busy = harness({ rows: [row()], busy: true, onRecord: () => calls.push("record"), onToggleComplete: () => calls.push("toggle") });
  const record = find(busy(), (node) => node.props?.["aria-label"] === "Record payment early: Internet");
  assert.equal(record.props.disabled, true);
  record.props.onClick();
  button(busy(), "Mark done").props.onClick();
  assert.deepEqual(calls, []);
});

test("empty date ranges and loading states remain useful without an oversized empty table", () => {
  assert.match(render([]), /No transactions in this date range/);
  const html = render([], { loading: true });
  assert.match(html, /Loading transactions/);
  assert.match(html, /aria-busy="true"/);
  assert.doesNotMatch(html, /<table/);
});

test("account columns use row snapshots instead of aggregate totals or current account fallbacks", () => {
  const html = renderExpanded([row({ balanceUsd: 9999, projectedBalanceUsd: 8888, projectedBalancePhp: 7777,
    accountBalanceSnapshot: [{ accountId: 37, balance: 600 }, { accountId: "1", balance: 0 }, { accountId: 34, balance: 42000 }] })],
    { plan: { ...plan, continuous: true } });
  assert.match(accountCell(html, 1), /\$0\.00/);
  assert.match(accountCell(html, 34), /₱42,000\.00/);
  assert.match(accountCell(html, 37), /₱600\.00/);
  assert.doesNotMatch(accountCell(html, 1), /\$9,999\.00|\$8,888\.00/);
});

const renderedRow = (html, id) => html.match(new RegExp(`<tr\\b[^>]*data-row-id="${id}"[^>]*>[\\s\\S]*?<\\/tr>`))?.[0];
const overdrawnCell = (html, id) => new RegExp(`<td\\b(?=[^>]*data-account-id="${id}")(?=[^>]*class="[^"]*\\bfpt-account-overdrawn\\b)[^>]*>`).test(html);
const belowMinimumCell = (html, id) => new RegExp(`<td\\b(?=[^>]*data-account-id="${id}")(?=[^>]*class="[^"]*\\bfpt-account-below-minimum\\b)[^>]*>`).test(html);

test("native minimum balances flag recorded, projected and opening snapshots strictly below the threshold", () => {
  const bank = accounts.map((account) => account.id === 34 ? { ...account, minimumBalance: 5000 } : account);
  const rows = [["below-recorded", "recorded", 4999.99], ["below-projected", "projected", 1646.06],
    ["at-minimum", "projected", 5000], ["above-minimum", "projected", 5000.01], ["negative", "projected", -0.01]]
    .map(([id, kind, balance]) => row({ id, accountBalanceSnapshotKind: kind,
      balanceUsd: 99999, balancePhp: 99999, projectedBalanceUsd: 99999, projectedBalancePhp: 99999,
      accountBalanceSnapshot: [{ accountId: 1, currency: "USD", balance: 1 },
        { accountId: 34, currency: "PHP", balance }, { accountId: 37, currency: "PHP", balance: 600, isDebt: true }] }));
  rows.push(row({ id: "opening-minimum", isOpeningBalance: true, accountBalanceSnapshotKind: "recorded",
    accountBalanceSnapshot: [{ accountId: 34, currency: "PHP", balance: 4999.99 }] }));
  const before = structuredClone({ bank, rows });
  const html = renderExpanded(rows, { accounts: bank });
  for (const id of ["below-recorded", "below-projected", "opening-minimum", "negative"]) {
    const body = renderedRow(html, id);
    assert.match(body, /fpt-row-below-minimum/);
    assert.equal(belowMinimumCell(body, 34), true);
    assert.equal(belowMinimumCell(body, 1), false, "other cash accounts do not inherit RCBC's minimum");
    assert.equal(belowMinimumCell(body, 37), false);
    assert.match(plain(body), /Peso savings \(PH\) below ₱5,000\.00 minimum/);
  }
  for (const id of ["at-minimum", "above-minimum"]) assert.doesNotMatch(renderedRow(html, id), /fpt-row-below-minimum|fpt-account-below-minimum|fpt-minimum-warning/);
  assert.match(renderedRow(html, "below-projected"), /Below the ₱5,000\.00 minimum balance by ₱3,353\.94/);
  assert.match(renderedRow(html, "negative"), /fpt-row-negative-balance/);
  assert.equal(overdrawnCell(renderedRow(html, "negative"), 34), true, "negative balance warning is retained");
  assert.deepEqual({ bank, rows }, before);
});

test("minimum warnings require an active deposit account and a known matching-currency row balance", () => {
  const bank = accounts.map((account) => ({ ...account, minimumBalance: 5000, nativeCurrentBalance: 1 }));
  bank.push({ id: 90, name: "Archived", type: "savings", currency: "PHP", minimumBalance: 5000, isArchived: true },
    { id: 91, name: "Merged", type: "savings", currency: "PHP", minimumBalance: 5000, mergedIntoAccountId: 34 },
    { id: 92, name: "Excluded", type: "savings", currency: "PHP", minimumBalance: 5000, isSyncExcluded: true });
  const safe = [{ accountId: 1, currency: "USD", balance: 5000 }, { accountId: 34, currency: "PHP", balance: 5000 }];
  const rows = [row({ id: "unavailable-minimum", accountBalanceSnapshotKind: "unavailable",
    accountBalanceSnapshot: [{ accountId: 34, currency: "PHP", balance: 1 }] }),
    row({ id: "missing-minimum", accountBalanceSnapshot: [] }),
    ...[null, undefined, NaN, Infinity, "100"].map((balance, index) => row({ id: `invalid-minimum-${index}`,
      accountBalanceSnapshot: [{ accountId: 34, currency: "PHP", balance }] })),
    row({ id: "wrong-currency-minimum", accountBalanceSnapshot: [{ accountId: 34, currency: "USD", balance: 1 }] }),
    row({ id: "debt-and-inactive-minimum", accountBalanceSnapshot: [...safe,
      { accountId: 37, currency: "PHP", balance: 1, isDebt: true },
      ...[90, 91, 92].map((accountId) => ({ accountId, currency: "PHP", balance: 1 }))] }),
    row({ id: "aggregate-minimum", balanceUsd: 1, balancePhp: 1, accountBalanceSnapshot: safe,
      accountMovements: [{ accountId: 34, currency: "PHP", amount: -9000 }] })];
  assert.doesNotMatch(renderExpanded(rows, { accounts: bank }), /fpt-row-below-minimum|fpt-account-below-minimum|fpt-minimum-warning/);
  for (const minimumBalance of [null, undefined, NaN, Infinity, -1, "5000"]) {
    assert.doesNotMatch(render([row({ balancePhp: 1 })], { accounts: [{ ...accounts[1], minimumBalance }] }), /fpt-row-below-minimum|fpt-minimum-warning/);
  }
  assert.doesNotMatch(render([row({ balancePhp: 0 })], { accounts: [{ ...accounts[1], minimumBalance: 0 }] }), /fpt-row-below-minimum|fpt-minimum-warning/);
});

test("minimum balance row warnings remain visible with collapsed or hidden account columns", () => {
  const bank = accounts.map((account) => account.id === 34 ? { ...account, minimumBalance: 5000 } : account);
  const rows = [row({ id: "minimum-hidden", balancePhp: 1646.06 })];
  const get = harness({ rows, accounts: bank });
  const assertFlagged = () => {
    const html = renderToStaticMarkup(get());
    assert.match(renderedRow(html, "minimum-hidden"), /fpt-row-below-minimum/);
    assert.match(plain(renderedRow(html, "minimum-hidden")), /Peso savings \(PH\) below ₱5,000\.00 minimum/);
    return html;
  };
  assert.deepEqual(accountColumns(assertFlagged()), []);
  button(get(), "Expand accounts").props.onClick();
  assert.equal(belowMinimumCell(assertFlagged(), 34), true);
  control(get(), "Show Peso savings balance column").props.onChange({ target: { checked: false } });
  assert.ok(!accountColumns(assertFlagged()).includes("34"));
  button(get(), "Show all accounts").props.onClick();
  control(get(), "Show PHP balance columns").props.onChange({ target: { checked: false } });
  assert.ok(!accountColumns(assertFlagged()).includes("34"));
  button(get(), "Collapse accounts").props.onClick();
  assert.deepEqual(accountColumns(assertFlagged()), []);
});

test("negative recorded and projected checking or savings snapshots flag their row and native account cell", () => {
  const bank = [...accounts, { id: 2, name: "Dollar savings", type: "savings", currency: "USD" },
    { id: 35, name: "Peso checking", account_type: "checking", currency: "PHP" }];
  const cases = [["recorded-usd-checking", "recorded", 1, -10], ["projected-usd-savings", "projected", 2, -0.01],
    ["projected-php-checking", "projected", 35, -50], ["recorded-php-savings", "recorded", 34, -2.50]];
  const rows = cases.map(([id, kind, negativeId, value]) => row({ id, balanceUsd: 500, balancePhp: 5000,
    projectedBalanceUsd: 500, projectedBalancePhp: 5000, accountBalanceSnapshotKind: kind,
    accountBalanceSnapshot: bank.map((account) => ({ accountId: account.id, currency: account.currency,
      balance: account.id === negativeId ? value : account.currency === "USD" ? 100 : 2000 })) }));
  const before = structuredClone({ bank, rows });
  const html = renderExpanded(rows, { accounts: bank });
  for (const [id, , negativeId] of cases) {
    const markup = renderedRow(html, id);
    assert.match(markup, /<tr\b[^>]*class="[^"]*\bfpt-row-negative-balance\b/, id);
    assert.match(markup, /Negative account balance/i, "the warning remains understandable without its color");
    for (const account of bank)
      assert.equal(overdrawnCell(markup, account.id), account.id === negativeId, `${id}: only the negative bank account is marked`);
  }
  assert.deepEqual({ bank, rows }, before, "highlighting cannot modify balances or account metadata");
});

test("negative-balance warnings ignore debt, unavailable history, invalid values and unrelated live balances", () => {
  const bank = [...accounts.map((account) => ({ ...account, nativeCurrentBalance: -999 })),
    { id: 2, name: "Cash", type: "cash", currency: "USD" },
    { id: 90, name: "Archived checking", type: "checking", currency: "USD", isArchived: true },
    { id: 91, name: "Merged savings", type: "savings", currency: "PHP", mergedIntoAccountId: 34 },
    { id: 92, name: "Euro checking", type: "checking", currency: "EUR" }];
  const valid = [{ accountId: 1, currency: "USD", balance: 0 }, { accountId: 34, currency: "PHP", balance: 2000 },
    { accountId: 37, currency: "PHP", balance: -600, isDebt: true }];
  const rows = [row({ id: "zero-and-credit", accountBalanceSnapshot: valid }),
    row({ id: "positive-card-debt", accountBalanceSnapshot: valid.map((snapshot) => snapshot.accountId === 37 ? { ...snapshot, balance: 600 } : snapshot) }),
    row({ id: "opening-anchor", isOpeningBalance: true, accountBalanceSnapshotKind: "recorded",
      accountBalanceSnapshot: [{ accountId: 1, currency: "USD", balance: -5 }] }),
    row({ id: "unavailable", accountBalanceSnapshotKind: "unavailable", accountBalanceSnapshot: [{ accountId: 1, currency: "USD", balance: -5 }] }),
    row({ id: "missing", accountBalanceSnapshotKind: "recorded", accountBalanceSnapshot: undefined }),
    ...[null, undefined, NaN, Infinity, -Infinity, "-10"].map((value, index) => row({ id: `invalid-${index}`,
      accountBalanceSnapshot: [{ accountId: 1, currency: "USD", balance: value }] })),
    row({ id: "wrong-currency", accountBalanceSnapshot: [{ accountId: 1, currency: "PHP", balance: -5 }] }),
    row({ id: "other-accounts", accountBalanceSnapshot: [
      { accountId: 2, currency: "USD", balance: -5 }, { accountId: 90, currency: "USD", balance: -5 },
      { accountId: 91, currency: "PHP", balance: -5 }, { accountId: 92, currency: "EUR", balance: -5 },
      { accountId: 999, currency: "USD", balance: -5 },
    ] }),
    row({ id: "negative-movement", projectedBalanceUsd: -999, balanceUsd: -999, accountBalanceSnapshot: valid,
      accountMovements: [{ accountId: 1, currency: "USD", amount: -999 }] }),
  ];
  const before = structuredClone({ bank, rows });
  const html = renderExpanded(rows, { accounts: bank });
  assert.doesNotMatch(html, /fpt-row-negative-balance|fpt-account-overdrawn|Negative account balance/i);
  assert.deepEqual({ bank, rows }, before);
});

test("a negative individual account keeps its row warning when columns are collapsed or filtered out", () => {
  const rows = [row({ id: "overdrawn", projectedBalanceUsd: 1000, projectedBalancePhp: 5000,
    accountBalanceSnapshot: [{ accountId: 1, currency: "USD", balance: 1000 },
      { accountId: 34, currency: "PHP", balance: -50 }, { accountId: 37, currency: "PHP", balance: 600, isDebt: true }] })];
  const before = structuredClone(rows);
  const get = harness({ rows });
  const assertFlagged = () => {
    const html = renderToStaticMarkup(get());
    assert.match(renderedRow(html, "overdrawn"), /fpt-row-negative-balance/);
    assert.match(renderedRow(html, "overdrawn"), /Negative account balance/i);
    return html;
  };
  assert.deepEqual(accountColumns(assertFlagged()), [], "compact totals can be positive while an individual account is negative");
  button(get(), "Expand accounts").props.onClick();
  assert.equal(overdrawnCell(assertFlagged(), 34), true);
  control(get(), "Show Peso savings balance column").props.onChange({ target: { checked: false } });
  assert.ok(!accountColumns(assertFlagged()).includes("34"));
  button(get(), "Show all accounts").props.onClick();
  control(get(), "Show PHP balance columns").props.onChange({ target: { checked: false } });
  assert.ok(!accountColumns(assertFlagged()).includes("34"));
  control(get(), "Show running balance column").props.onChange({ target: { checked: false } });
  assertFlagged();
  button(get(), "Collapse accounts").props.onClick();
  assert.deepEqual(accountColumns(assertFlagged()), []);
  assert.deepEqual(rows, before);
});

test("current row is the last transaction today, then nearest past or first upcoming activity", () => {
  const rows = [row({ id: "older", date: "2026-11-16" }), row({ id: "first-today", date: today }),
    row({ id: "latest-today", date: today }), row({ id: "future", date: "2026-11-20" })];
  assert.equal(selectCurrentPlannerRow(rows, today).id, "latest-today");
  assert.equal(selectCurrentPlannerRow(rows.filter((entry) => entry.date !== today), today).id, "older");
  assert.equal(selectCurrentPlannerRow([row({ id: "later", date: "2026-12-01" }), row({ id: "soon", date: "2026-11-20" })], today).id, "soon");
  assert.equal(selectCurrentPlannerRow([], today), null);
  const html = render(rows);
  assert.equal((html.match(/aria-current="true"/g) || []).length, 1);
  assert.equal((html.match(/fpt-row-today/g) || []).length, 2);
  assert.match(html, /Latest today/);
  assert.match(html, /Jump to current/);
  assert.match(html, /role="region" aria-label="Scrollable transaction table"/);
});

test("expanded account columns show zero, card credits and unavailable values without row panels", () => {
  const snapshot = [
    { accountId: 1, name: "Daily checking", mask: "1234", type: "checking", currency: "USD", balance: 0 },
    { accountId: 34, name: "Peso savings", type: "savings", currency: "PHP", balance: 12000 },
    { accountId: 37, name: "RCBC JCB", type: "credit", currency: "PHP", balance: -125, isDebt: true },
    { accountId: 50, name: "Unreported account", type: "checking", currency: "USD", balance: null },
  ];
  const rows = [row({ accountBalanceSnapshot: snapshot, accountBalanceSnapshotKind: "projected" })];
  const before = structuredClone(rows);
  const html = renderExpanded(rows, { accounts: [...accounts, { id: 50, name: "Unreported account", type: "checking", currency: "USD", nativeCurrentBalance: 99999 }] });
  assert.deepEqual(accountColumns(html), ["1", "50", "34", "37"]);
  for (const label of ["Daily checking (US)", "Peso savings (PH)", "RCBC JCB (PH)", "Unreported account (US)"]) assert.ok(html.includes(label));
  assert.match(accountCell(html, 1), /\$0\.00/);
  assert.match(accountCell(html, 34), /₱12,000\.00/);
  assert.match(accountCell(html, 37), /-₱125\.00/);
  assert.match(accountCell(html, 37), /Credit/);
  assert.match(accountCell(html, 50), /—/);
  assert.doesNotMatch(html, /\$99,999\.00|Hide account balances|fpt-balances-row/);
  assert.deepEqual(rows, before);
});

test("historical balance columns distinguish recorded snapshots from unavailable coverage", () => {
  for (const kind of ["recorded", "unavailable"]) {
    const html = renderExpanded([row({ date: "2026-11-17", accountBalanceSnapshotKind: kind,
      accountBalanceSnapshotNote: kind === "unavailable" ? "Later transaction history is incomplete." : "Balances after the recorded transaction.",
      accountBalanceSnapshot: kind === "recorded" ? [{ accountId: 1, name: "Checking", type: "checking", currency: "USD", balance: 175 }] : [],
    })], { accounts: accounts.map((account) => ({ ...account, nativeCurrentBalance: 99999 })) });
    assert.deepEqual(accountColumns(html), ["1", "34", "37"]);
    assert.match(accountCell(html, 1), kind === "recorded" ? /\$175\.00/ : /—/);
    if (kind === "unavailable") {
      assert.match(html, /Later transaction history is incomplete/);
      assert.doesNotMatch(accountCell(html, 1), /\$99,999\.00|\$175\.00/);
    }
  }
});

test("compact recorded rows show reconstructed running funds and manually done rows are not labeled past due", () => {
  const recorded = row({ date: "2026-11-17", completed: true, completionSource: "transaction",
    accountBalanceSnapshotKind: "recorded", projectedBalanceUsd: 321, projectedBalancePhp: 12500 });
  let html = render([recorded], { plan: { ...plan, continuous: true } });
  assert.match(html, /\$321\.00/);
  assert.match(html, /₱12,500\.00/);
  assert.doesNotMatch(html, /Included in current balance|Past due/);
  const manuallyDone = row({ date: "2026-11-17", completed: true, completionSource: "manual",
    accountBalanceSnapshotKind: "unavailable", accountBalanceSnapshot: [], projectedBalanceUsd: null, projectedBalancePhp: null });
  html = render([manuallyDone], { plan: { ...plan, continuous: true } });
  assert.match(html, /Marked done/);
  assert.doesNotMatch(html, /Past due|\$175\.00/);
});

test("account list order is stable through filters and excludes inactive or unsupported accounts", () => {
  const extra = [
    { id: 90, name: "Archived", currency: "USD", type: "checking", isArchived: true },
    { id: 91, name: "Merged", currency: "PHP", type: "savings", mergedIntoAccountId: 34 },
    { id: 92, name: "Other currency", currency: "EUR", type: "checking" },
  ];
  const get = harness({ accounts: [...accounts, ...extra], rows: [row({ id: "paid", date: today, completed: true, recordedInAccounts: true }), row()] });
  button(get(), "Expand accounts").props.onClick();
  const before = accountColumns(renderToStaticMarkup(get()));
  assert.deepEqual(before, ["1", "34", "37"]);
  selectStatus(get(), "upcoming");
  assert.deepEqual(accountColumns(renderToStaticMarkup(get())), before);
  selectStatus(get(), "recorded");
  assert.deepEqual(accountColumns(renderToStaticMarkup(get())), before);
});

test("account labels identify currency and automatic payments while raw names and masks remain searchable", () => {
  const bank = [
    { id: 1, name: "Checking", mask: "1234", type: "checking", currency: "USD" },
    { id: 2, name: "Annual Savings", mask: "5555", type: "savings", currency: "USD" },
    { id: 34, name: "Peso savings", mask: "2222", type: "savings", currency: "PHP" },
    { id: 37, name: "Credit Card", officialName: "RCBC Gold JCB", mask: "9876", type: "credit", currency: "PHP" },
    { id: 38, name: "Checking", mask: "5678", type: "checking", currency: "PHP" },
  ];
  const snapshot = [{ accountId: 1, currency: "USD", balance: 175 }, { accountId: 2, currency: "USD", balance: 50 },
    { accountId: 34, currency: "PHP", balance: 2000 }, { accountId: 37, currency: "PHP", balance: 600 },
    { accountId: 38, currency: "PHP", balance: 0 }];
  const rows = [
    row({ id: "coffee", description: "Coffee", projectedBalanceUsd: 225, accountBalanceSnapshot: snapshot }),
    row({ id: "transfer", description: "Annual transfer", source: "manual", kind: "transfer", amount: 10, accountId: null,
      fromAccountId: 1, toAccountId: 2, usd: 0, php: 0, projectedBalanceUsd: 225, accountBalanceSnapshot: snapshot }),
    row({ id: "autopay", description: "Credit Card · automatic payment", source: "creditCardDue", autopayEnabled: true,
      creditAccountId: 37, sourceAccountId: 34, accountId: null, currency: "PHP", amount: 100, usd: 0, php: -100,
      projectedBalanceUsd: 225, projectedBalancePhp: 1900, accountBalanceSnapshot: snapshot }),
  ];
  const props = { rows, accounts: bank };
  const before = structuredClone(props);
  const get = harness(props);
  button(get(), "Expand accounts").props.onClick();
  const html = renderToStaticMarkup(get());
  const labels = (markup) => Object.fromEntries([...markup.matchAll(/<th\b[^>]*data-account-id="([^"]+)"[^>]*>\s*<strong>(.*?)<\/strong>/g)]
    .map(([, id, label]) => [id, plain(label)]));
  assert.deepEqual(labels(html), { 1: "Checking (US)", 2: "Annual Savings (US)", 34: "Peso savings (PH)",
    37: "RCBC Gold JCB (PH)", 38: "Checking (PH)" });
  const automatic = html.match(/<tr\b[^>]*data-row-id="autopay"[^>]*>([\s\S]*?)<\/tr>/)[1];
  assert.match(automatic, /<strong>RCBC Gold JCB \(Automatic Payment\)<\/strong>/);
  assert.match(automatic, /<small class="fpt-transaction-accounts">Peso savings \(PH\) → RCBC Gold JCB \(PH\)<\/small>/);
  const transfer = html.match(/<tr\b[^>]*data-row-id="transfer"[^>]*>([\s\S]*?)<\/tr>/)[1];
  assert.match(transfer, /<small class="fpt-transaction-accounts">Checking \(US\) → Annual Savings \(US\)<\/small>/,
    "context follows account IDs even when Checking exists in both currencies");
  assert.deepEqual(amountCells(automatic), ["$0.00", "-₱100.00"]);
  for (const [query, ids] of [
    ["Credit Card", ["autopay"]], ["9876", ["autopay"]], ["RCBC Gold JCB (Automatic Payment)", ["autopay"]],
    ["RCBC Gold JCB (PH)", ["autopay"]], ["Annual Savings (US)", ["transfer"]],
    ["Checking (US)", ["coffee", "transfer"]], ["1234", ["coffee", "transfer"]],
  ]) {
    find(get(), (node) => node.type === "input" && node.props.type === "search").props.onChange({ target: { value: query } });
    assert.deepEqual([...renderToStaticMarkup(get()).matchAll(/<tr\b[^>]*data-row-id="([^"]+)"/g)].map((match) => match[1]), ids, query);
  }
  const duplicates = renderExpanded(rows, { accounts: [...bank,
    { id: 3, name: "Checking", mask: "4321", type: "checking", currency: "USD" }] });
  assert.equal(labels(duplicates)[1], "Checking (US) · ••1234");
  assert.equal(labels(duplicates)[3], "Checking (US) · ••4321");
  assert.equal(labels(duplicates)[38], "Checking (PH)", "a different currency already distinguishes an account name");
  assert.deepEqual(props, before);
});

test("account columns group USD then PHP with checking, savings and credit cards within each currency", () => {
  const bank = [
    { id: 1, name: "Peso card", type: "credit", currency: "PHP" },
    { id: 2, name: "Dollar savings", type: "savings", currency: "USD" },
    { id: 3, name: "Peso savings", type: "savings", currency: "PHP" },
    { id: 4, name: "Dollar card", type: "credit", currency: "USD" },
    { id: 5, name: "Dollar checking", type: "checking", currency: "USD" },
    { id: 6, name: "Peso checking", type: "checking", currency: "PHP" },
    { id: 7, name: "Second dollar checking", account_type: "checking", currency: "USD" },
    { id: 8, name: "Dollar cash", type: "cash", currency: "USD" },
  ];
  const before = structuredClone(bank);
  const html = renderExpanded([row({ accountBalanceSnapshot: bank.map((account) => ({
    accountId: account.id, currency: account.currency, balance: account.id * 100,
  })) })], { accounts: bank });
  const expected = ["5", "7", "2", "4", "8", "6", "3", "1"];
  assert.deepEqual(accountColumns(html), expected);
  assert.deepEqual([...html.matchAll(/<td\b[^>]*data-account-id="([^"]+)"/g)].map((match) => match[1]), expected);
  for (const account of bank) assert.ok(accountCell(html, account.id).includes(planner.money(account.id * 100, account.currency)));
  assert.deepEqual(bank, before);
});

test("expanded currency account groups precede the final running balance in headers and body", () => {
  for (const [bank, groups] of [
    [accounts, [["USD", 1], ["PHP", 2]]],
    [accounts.filter((account) => account.currency === "PHP"), [["PHP", 2]]],
    [accounts.filter((account) => account.currency === "USD"), [["USD", 1]]],
  ]) {
    const html = renderExpanded([row()], { accounts: bank });
    const head = html.match(/<thead>([\s\S]*?)<\/thead>/)[1];
    const headerRows = [...head.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map((match) => match[1]);
    assert.equal(headerRows.length, 2);
    assert.equal((headerRows[0].match(/scope="col" rowSpan="2"/g) || []).length, 5);
    const headings = [...headerRows[0].matchAll(/<th\b([^>]*)>([\s\S]*?)<\/th>/g)].map(([, attributes, content]) =>
      attributes.includes("fpt-projection-heading") ? "Running balance"
        : attributes.includes('scope="colgroup"') ? `${attributes.match(/data-currency="([^"]+)"/)[1]} accounts` : plain(content));
    assert.deepEqual(headings, ["Date", "Description", "USD", "PHP", ...groups.map(([currency]) => `${currency} accounts`), "Running balance"]);
    assert.deepEqual([...head.matchAll(/scope="colgroup" class="fpt-currency-heading" colSpan="(\d+)" data-currency="([^"]+)"/g)]
      .map((match) => [match[2], Number(match[1])]), groups);
    assert.deepEqual(accountColumns(headerRows[1]), accountColumns(html));
    const colgroups = [...html.matchAll(/<colgroup>([\s\S]*?)<\/colgroup>/g)].map((match) => (match[1].match(/<col\b/g) || []).length);
    assert.deepEqual(colgroups, [4, ...groups.map(([, count]) => count), 1]);
    const body = html.match(/<tr\b[^>]*data-row-id="[^"]+"[^>]*>([\s\S]*?)<\/tr>/)[1];
    const cells = [...body.matchAll(/<td\b([^>]*)>/g)].map(([, attributes], index) =>
      index < 4 ? ["Date", "Description", "USD", "PHP"][index]
        : attributes.includes("data-account-id") ? `account:${attributes.match(/data-account-id="([^"]+)"/)[1]}`
          : attributes.includes("fpt-projection") ? "Running balance" : "Unexpected cell");
    assert.deepEqual(cells, ["Date", "Description", "USD", "PHP", ...accountColumns(html).map((id) => `account:${id}`), "Running balance"]);
    const compact = render([row()], { accounts: bank });
    assert.doesNotMatch(compact, /fpt-currency-heading|scope="colgroup"|rowSpan="2"/);
    assert.equal((compact.match(/<th\b/g) || []).length, 5);
    assert.deepEqual(amountCells(html), amountCells(compact));
    assert.deepEqual(runningValues(html, "Account funds"), runningValues(compact, "Account funds"));
    assert.deepEqual(runningValues(html, "Credit cards"), runningValues(compact, "Credit cards"));
  }
});

function effectHarness(initialProps, geometry = {}) {
  const slots = [];
  let cursor = 0;
  let effects = [];
  let previousRows = [];
  let props = initialProps;
  let expanded = false;
  const useState = (initial) => {
    const index = cursor++;
    if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
    return [slots[index], (value) => { slots[index] = typeof value === "function" ? value(slots[index]) : value; }];
  };
  const Component = load(file, { ...require("react"), useState,
    useRef(initial) { return useState(() => ({ current: initial }))[0]; },
    useEffect(callback, dependencies) {
      const index = cursor++;
      if (!slots[index] || !dependencies || dependencies.some((value, i) => !Object.is(value, slots[index][i]))) effects.push(callback);
      slots[index] = dependencies;
    },
  }).default;
  const calls = [];
  const scroller = { scrollTop: 0, scrollLeft: 0,
    querySelector() { return { getBoundingClientRect: () => ({ height: geometry.headerHeight?.(expanded) ?? 40 }) }; },
    getBoundingClientRect() { return { top: 100 }; },
    scrollTo(value) { calls.push(value); this.scrollTop = value.top; if (value.left != null) this.scrollLeft = value.left; },
  };
  const all = (node, predicate) => Array.isArray(node) ? node.flatMap((child) => all(child, predicate))
    : node && typeof node === "object" ? [...(predicate(node) ? [node] : []), ...all(node.props?.children, predicate)] : [];
  return {
    calls, scroller,
    render(next = {}) {
      props = { ...props, ...next }; cursor = 0; effects = [];
      const tree = Component({ plan, accounts, today, ...props });
      expanded = tree.props.className.includes("fpt-accounts-expanded");
      for (const previous of previousRows) previous.props.ref(null);
      previousRows = all(tree, (node) => node.type === "tr" && node.props["data-row-id"]);
      const viewport = find(tree, (node) => node.props?.className === "fpt-table-wrap");
      if (viewport) viewport.props.ref.current = scroller;
      previousRows.forEach((node) => {
        const index = props.rows.findIndex((entry) => entry.id === node.props["data-row-id"]);
        node.props.ref({ getBoundingClientRect: () => geometry.rowRect?.({ index, expanded, scrollTop: scroller.scrollTop })
          ?? { top: 100 + index * 200 - scroller.scrollTop, bottom: 300 + index * 200 - scroller.scrollTop } });
      });
      for (const effect of effects) effect();
      return tree;
    },
  };
}

test("table scrolls its own viewport once per range and preserves manual position through column expansion and filters", () => {
  const rows = [row({ id: "old", date: "2026-11-17" }), row({ id: "today-one", date: today }),
    row({ id: "today-two", date: today }), row({ id: "future", date: "2026-11-20" })];
  const get = effectHarness({ rows, viewKey: "november" });
  let tree = get.render();
  assert.deepEqual(get.calls, [{ top: 344, left: 0, behavior: "auto" }]);
  get.scroller.scrollTop = 50;
  tree = get.render({ rows: rows.map((entry) => ({ ...entry })) });
  assert.equal(get.calls.length, 1, "refresh cannot override the user's scroll");
  button(tree, "Expand accounts").props.onClick();
  tree = get.render();
  assert.equal(get.calls.length, 2);
  assert.equal(get.calls.at(-1).top, 50, "expanding columns preserves the visible row rather than jumping to current");
  assert.equal(get.scroller.scrollTop, 50);
  assert.deepEqual(accountColumns(renderToStaticMarkup(tree)), ["1", "34", "37"]);
  tree = get.render({ rows: rows.map((entry) => ({ ...entry })) });
  assert.deepEqual(accountColumns(renderToStaticMarkup(tree)), ["1", "34", "37"], "refresh keeps expanded columns open");
  selectStatus(tree, "upcoming");
  tree = get.render();
  assert.equal(get.scroller.scrollTop, 50);
  assert.equal(get.calls.length, 2, "filtering account columns cannot re-anchor the table");
  assert.deepEqual(accountColumns(renderToStaticMarkup(tree)), ["1", "34", "37"]);
  button(tree, "Collapse accounts").props.onClick();
  tree = get.render();
  assert.equal(get.calls.length, 3);
  assert.equal(get.calls.at(-1).top, 50, "collapsing columns preserves the visible row rather than jumping to current");
  assert.equal(get.scroller.scrollTop, 50);
  assert.deepEqual(accountColumns(renderToStaticMarkup(tree)), []);
  get.scroller.scrollLeft = 380;
  button(tree, "Jump to current").props.onClick();
  tree = get.render();
  assert.equal(get.calls.length, 4);
  assert.equal(get.calls.at(-1).top, 344);
  assert.equal(get.scroller.scrollLeft, 0, "jumping back to current also brings the transaction description into view");
  assert.match(renderToStaticMarkup(tree), /4 transactions/);
  get.scroller.scrollTop = 25;
  get.render({ viewKey: "new-window" });
  assert.equal(get.calls.length, 5, "a new date window positions current activity again");
  assert.equal(get.calls.at(-1).top, 344);
});

test("changing column layouts preserves the first fully visible row rather than the clipped row above it", () => {
  const rows = [row({ id: "partly-visible", date: "2026-11-17" }), row({ id: "fully-visible", date: today })];
  const get = effectHarness({ rows }, {
    headerHeight: (expanded) => expanded ? 80 : 40,
    rowRect: ({ index, expanded, scrollTop }) => {
      const height = expanded ? 60 : 100;
      const top = 100 + (expanded ? 80 : 40) + index * height - scrollTop;
      return { top, bottom: top + height };
    },
  });
  let tree = get.render();
  get.scroller.scrollTop = 50;
  tree = get.render();
  button(tree, "Expand accounts").props.onClick();
  tree = get.render();
  assert.equal(get.scroller.scrollTop, 10,
    "the second row remains 50px below the expanded header; anchoring the clipped first row would leave scrollTop at 50");
  assert.deepEqual(get.calls.at(-1), { top: 10, left: 0 });
  button(tree, "Collapse accounts").props.onClick();
  get.render();
  assert.equal(get.scroller.scrollTop, 50, "collapsing restores that same fully visible row's offset");
});

test("a possible deposit explains the bank difference without a duplicate account change or a Done label", () => {
  const pay = row({ id: "salary:" + today, date: today, source: "salary", kind: "income", amount: 1200,
    description: "Salary", usd: 1200, accountMovements: [{ accountId: 1, currency: "USD", amount: 1200 }],
    bankIncomeReconciliation: { accountId: 1, increase: 1800 } });
  for (const renderTable of [render, renderExpanded]) {
    const body = renderedRow(renderTable([pay]), pay.id);
    assert.match(plain(body), /Bank feed catching up/);
    assert.match(plain(body), /bank reports \$1,800.00 more.*skips it in projections/);
    assert.doesNotMatch(body, /fpt-status-done/);
    if (renderTable === renderExpanded) assert.deepEqual(changeTags(body, 1), []);
  }
});
