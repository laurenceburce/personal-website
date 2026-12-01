import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PLANNER_FILTERS, filterPlannerTransactions, getPlannerFilterCount,
  getPlannerRowAccountIds, getPlannerRowAccountNames, plannerRowIsRecurring } from "../app/lib/financePlannerFilters.mjs";

const today = "2026-12-01";
const accounts = [{ id: 1, name: "Daily checking", mask: "1234", currency: "USD" },
  { id: 2, name: "Peso savings", currency: "PHP" }, { id: 3, name: "Credit card", currency: "USD" }];
const row = (extra = {}) => ({ id: "internet", date: today, source: "bill", kind: "expense", description: "Internet",
  accountId: 1, currency: "USD", amount: 25, usd: -25, php: 0, projectedBalanceUsd: 975, ...extra });
const filter = (rows, filters, context = {}) => filterPlannerTransactions(rows, filters, { today, accounts, ...context });

test("default filters preserve original rows, chronology, and balances", () => {
  assert.ok(Object.isFrozen(DEFAULT_PLANNER_FILTERS));
  const rows = [row({ id: "a", date: "2026-12-02" }), row({ id: "b", date: today })];
  const original = structuredClone(rows);
  assert.deepEqual(filter(rows, {}), rows);
  const result = filter(rows, { search: "internet" });
  assert.equal(result[0], rows[0]);
  assert.equal(result[1], rows[1]);
  assert.deepEqual(rows, original);
  assert.equal(result[0].projectedBalanceUsd, 975);
});

test("account IDs cover both transfer legs, grouped receipts, and movements without matching balance snapshots", () => {
  const transfer = row({ kind: "transfer", accountId: null, fromAccountId: "1", toAccountId: 2,
    accountMovements: [], postedTransferAccountIds: ["2", 1],
    recordedTransactions: [{ accountId: 1, transferAccountId: "2" }, { accountId: 2 }],
    accountBalanceSnapshot: [{ accountId: 3 }], accountBalances: { 3: 90 } });
  assert.deepEqual(getPlannerRowAccountIds(transfer), ["1", "2"]);
  assert.equal(filter([transfer], { account: "2" })[0], transfer);
  assert.deepEqual(filter([transfer], { account: "3" }), []);
  assert.deepEqual(getPlannerRowAccountIds(row({ accountId: null, source: "manual",
    accountMovements: [{ accountId: 2 }], toAccountId: 0, sourceAccountId: "", creditAccountId: -1 })), ["2"]);
});

test("card payments match funding, card, and used annual reserve accounts", () => {
  const due = row({ source: "creditCardDue", accountId: null, creditAccountId: 3,
    annualBillCoverage: [{ reserveAccountId: 2, reserveUsed: 5 }, { reserveAccountId: 4, reserveUsed: 0 }] });
  const plan = { accountLinks: { availableUsdAccountId: 1 } };
  assert.deepEqual(getPlannerRowAccountIds(due, plan), ["3", "1", "2"]);
  assert.deepEqual(getPlannerRowAccountIds(row({ source: "transaction", accountId: 1, creditCardPaymentFor: 3 })), ["1", "3"]);
  assert.equal(filter([due], { account: "1" }, { plan })[0], due);
});

test("legacy account names resolve uniquely without guessing duplicate names or overriding explicit IDs", () => {
  const legacy = row({ source: "transaction", accountId: null, accountName: "Daily checking · •1234" });
  assert.deepEqual(getPlannerRowAccountIds(legacy, {}, accounts), ["1"]);
  assert.deepEqual(filter([legacy], { account: "1" }), [legacy]);
  assert.deepEqual(filter([legacy], { account: "unassigned" }), []);
  const grouped = row({ source: "transaction", accountId: 1, recordedTransactions: [{ accountName: "Peso savings" }] });
  assert.deepEqual(filter([grouped], { account: "2" }), [grouped]);
  const explicit = row({ source: "transaction", accountId: 1, accountName: "Peso savings" });
  assert.deepEqual(filter([explicit], { account: "2" }), []);
  const duplicates = [...accounts, { id: 4, name: "Daily checking", mask: "5678", currency: "USD" }];
  const ambiguous = row({ source: "transaction", accountId: null, accountName: "Daily checking" });
  assert.deepEqual(filter([ambiguous], { account: "1" }, { accounts: duplicates }), []);
  assert.deepEqual(filter([ambiguous], { account: "unassigned" }, { accounts: duplicates }), [ambiguous]);
});

test("ordinary bill associations do not turn unrelated source or reserve accounts into transaction accounts", () => {
  assert.deepEqual(getPlannerRowAccountIds(row({ accountId: 3, sourceAccountId: 1, reserveAccountId: 2 })), ["3"]);
  assert.deepEqual(getPlannerRowAccountIds(row({ accountId: 3, annualPayment: true, reserveUsed: 15,
    sourceAccountId: 1, reserveAccountId: 2 })), ["3", "2"]);
  const reserve = row({ accountId: null, source: "reserve", reserveAllocations: [
    { sourceAccountId: 1, reserveAccountId: 2 }, { sourceAccountId: 1, reserveAccountId: 3 }] });
  assert.deepEqual(getPlannerRowAccountIds(reserve), ["1", "2", "3"]);
  assert.deepEqual(getPlannerRowAccountIds(row({ accountId: 2, source: "allocation", allocationKind: "savings",
    sourceAccountId: 1 })), ["2", "1"]);
  const expenseAllocation = row({ accountId: 2, source: "allocation", allocationKind: "expense", sourceAccountId: 1 });
  assert.deepEqual(getPlannerRowAccountIds(expenseAllocation), ["2"]);
  assert.deepEqual(filter([expenseAllocation], { account: "1" }), []);
  assert.deepEqual(getPlannerRowAccountIds({ ...expenseAllocation, accountId: null },
    { accountLinks: { availableUsdAccountId: 3 } }), ["3"]);
  const fullyFundedReserve = row({ accountId: null, source: "reserve", reserveAllocations: [
    { sourceAccountId: 1, reserveAccountId: 2, amount: 10 },
    { sourceAccountId: 1, reserveAccountId: 3, amount: 0 }] });
  assert.deepEqual(getPlannerRowAccountIds(fullyFundedReserve), ["1", "2"]);
  assert.deepEqual(filter([fullyFundedReserve], { account: "3" }), []);
});

test("unassigned accounts ignore balance snapshots and respect linked account fallbacks", () => {
  const unassigned = row({ source: "manual", accountId: null, accountBalanceSnapshot: [{ accountId: 1 }] });
  assert.deepEqual(filter([unassigned], { account: "unassigned" }), [unassigned]);
  const plan = { accountLinks: { availableUsdAccountId: 1 } };
  assert.deepEqual(filter([unassigned], { account: "unassigned" }, { plan }), []);
  assert.deepEqual(filter([unassigned], { account: 1 }, { plan }), [unassigned]);
  const unmatchedAccount = row({ source: "transaction", scheduledSource: "bill", accountId: null });
  assert.deepEqual(filter([unmatchedAccount], { account: "unassigned" }, { plan }), [unmatchedAccount]);
});

test("search matches names, account masks, categories, and grouped recorded descriptions case insensitively", () => {
  const item = row({ description: "Monthly payment", accountName: "Legacy account", accountNames: ["Old account"],
    accountMovements: [{ accountId: 1, accountName: "Movement account" }],
    recordedTransactions: [{ accountId: 2, accountName: "Receipt account", description: "Fiber subscription" }] });
  for (const search of ["MONTHLY", "checking", "1234", "peso", "bills", "legacy", "old account", "movement", "receipt", "fiber"])
    assert.deepEqual(filter([item], { search }), [item], search);
  assert.deepEqual(filter([item], { search: "unrelated" }), []);
  const names = getPlannerRowAccountNames(item, accounts);
  assert.ok(names.includes("Daily checking · ••1234"));
  assert.ok(names.includes("Peso savings"));
  assert.deepEqual(filter([row({ accountId: 3 })], { search: "checking" }), []);
});

test("inclusive dates combine with account, category, currency, and search", () => {
  const rows = [row({ id: "before", date: "2026-11-30" }), row({ id: "first" }),
    row({ id: "last", date: "2026-12-03" }), row({ id: "after", date: "2026-12-04" }),
    row({ id: "other-account", accountId: 2 }), row({ id: "income", source: "salary", kind: "income" })];
  assert.deepEqual(filter(rows, { fromDate: today, throughDate: "2026-12-03", account: "1", category: "bill",
    currency: "USD", search: "internet" }), [rows[1], rows[2]]);
  assert.deepEqual(filter(rows, { fromDate: "2026-12-04", throughDate: today }), []);
  assert.deepEqual(filter(rows, { fromDate: "2026-12-03" }), [rows[2], rows[3]]);
});

test("status distinguishes recorded money, completed planner tasks, upcoming and overdue rows", () => {
  const rows = [row({ id: "overdue", date: "2026-11-30" }), row({ id: "today" }),
    row({ id: "future", date: "2026-12-02" }), row({ id: "done", date: "2026-11-30", completed: true }),
    row({ id: "bank", source: "transaction" }), row({ id: "plan", completed: true, completionSource: "plan" }),
    row({ id: "matched", completed: true, completionSource: "transaction" }),
    row({ id: "pending", source: "transaction", scheduled: true, date: "2026-12-02" })];
  assert.deepEqual(filter(rows, { status: "overdue" }).map((item) => item.id), ["overdue"]);
  assert.deepEqual(filter(rows, { status: "upcoming" }).map((item) => item.id), ["today", "future", "pending"]);
  assert.deepEqual(filter(rows, { status: "recorded" }).map((item) => item.id), ["bank", "plan", "matched"]);
  assert.deepEqual(filter(rows, { status: "done" }).map((item) => item.id), ["done"]);
});

test("pending bank matches and removed charges never become recorded, done, or overdue", () => {
  const pending = row({ id: "pending", date: "2026-11-28", bankPending: true, completed: true,
    recordedInAccounts: true, completionSource: "transaction", accountId: null,
    pendingTransactions: [{ accountId: 2, currency: "PHP", amount: 25, merchant: "BANK MERCHANT" }] });
  const removed = row({ id: "removed", date: "2026-11-28", bankPendingRemoved: true, completed: true,
    recordedInAccounts: true, completionSource: "plan" });
  const futureRemoved = { ...removed, id: "future-removed", date: "2026-12-03" };
  const missed = row({ id: "missed", date: "2026-11-28" });
  const rows = [pending, removed, futureRemoved, missed];
  const before = structuredClone(rows);
  assert.deepEqual(filter(rows, { status: "pending" }), [pending]);
  assert.deepEqual(filter(rows, { status: "removed" }), [removed, futureRemoved]);
  assert.deepEqual(filter(rows, { status: "upcoming" }), [pending]);
  assert.deepEqual(filter(rows, { status: "overdue" }), [missed]);
  assert.deepEqual(filter(rows, { status: "recorded" }), []);
  assert.deepEqual(filter(rows, { status: "done" }), []);
  assert.deepEqual(filter(rows, { status: "pending", account: "2", currency: "PHP", search: "bank merchant" }), [pending]);
  assert.deepEqual(rows, before);
});

test("card overdue status follows the payment flag and bank due date rather than the scheduled date", () => {
  const scheduledEarlier = row({ id: "early", source: "creditCardDue", date: "2026-11-28", dueDate: "2026-12-10" });
  const overdue = row({ id: "overdue", source: "creditCardDue", date: today, dueDate: "2026-11-30" });
  const flagged = row({ id: "flagged", source: "creditCardDue", date: today, dueDate: "2026-12-10", paymentOverdue: true });
  const explicitlyNotOverdue = { ...overdue, id: "current", paymentOverdue: false };
  const pending = { ...flagged, id: "pending", bankPending: true };
  const rows = [scheduledEarlier, overdue, flagged, explicitlyNotOverdue, pending];
  assert.deepEqual(filter(rows, { status: "overdue" }), [overdue, flagged]);
  assert.deepEqual(filter(rows, { status: "upcoming" }), [explicitlyNotOverdue, pending]);
});

test("opening balances remain in the default timeline without masquerading as a filtered transaction", () => {
  const opening = { id: "opening", source: "opening", kind: "opening", isOpeningBalance: true, date: today,
    description: "Starting balances", completed: true, completionSource: "transaction", currency: "USD", usd: 0, php: 0,
    accountBalanceSnapshot: [{ accountId: 1, currency: "USD", balance: 1000 }] };
  const transaction = row();
  assert.deepEqual(filter([opening, transaction], {}), [opening, transaction]);
  for (const filters of [{ search: "starting" }, { status: "recorded" }, { category: "expense" },
    { currency: "USD" }, { account: "unassigned" }, { fromDate: today }, { recurrence: "once" }])
    assert.ok(!filter([opening, transaction], filters).includes(opening), JSON.stringify(filters));
  assert.deepEqual(getPlannerRowAccountIds(opening, { accountLinks: { availableUsdAccountId: 1 } }), []);
  assert.deepEqual(getPlannerRowAccountNames(opening, accounts), []);
});

test("search includes the current transaction and account display labels", () => {
  const displayAccounts = [...accounts, { id: 4, name: "Credit card", officialName: "Citi Double Cash", type: "credit", currency: "USD" }];
  const automatic = row({ accountId: null, source: "creditCardDue", creditAccountId: 4, autopayEnabled: true,
    description: "Credit card automatic payment" });
  assert.deepEqual(filter([automatic], { search: "citi double cash (automatic payment)" }, { accounts: displayAccounts }), [automatic]);
  const checking = row();
  assert.deepEqual(filter([checking], { search: "daily checking (us)" }), [checking]);
  assert.ok(getPlannerRowAccountNames(automatic, displayAccounts).includes("Citi Double Cash (US)"));
});

test("currency filters include both conversion currencies without using balance snapshots", () => {
  const conversion = row({ id: "conversion", kind: "conversion", source: "manual", usd: -25, php: 1400,
    fromAccountId: 1, toAccountId: 2 });
  const pesoMovement = row({ id: "peso", currency: undefined, usd: 0, php: 0,
    accountMovements: [{ accountId: 2, currency: "PHP", amount: 20 }] });
  const usd = row({ accountBalanceSnapshot: [{ accountId: 2, currency: "PHP", balance: 600 }] });
  assert.deepEqual(filter([conversion, pesoMovement, usd], { currency: "PHP" }), [conversion, pesoMovement]);
  assert.deepEqual(filter([conversion, pesoMovement, usd], { currency: "USD" }), [conversion, usd]);
});

test("conversion fallback infers the debit currency instead of treating a peso receipt as the source", () => {
  const plan = { accountLinks: { availableUsdAccountId: 1, availablePhpAccountId: 2 } };
  const usdToPhp = row({ kind: "conversion", source: "manual", accountId: null, currency: undefined, usd: -25, php: 1400 });
  assert.deepEqual(getPlannerRowAccountIds(usdToPhp, plan), ["1", "2"]);
  const phpToUsd = { ...usdToPhp, usd: 25, php: -1400 };
  assert.deepEqual(getPlannerRowAccountIds(phpToUsd, plan), ["2", "1"]);
  const defaultUsd = { ...usdToPhp, usd: 0, php: 0 };
  assert.deepEqual(getPlannerRowAccountIds(defaultUsd, plan), ["1", "2"]);
});

test("recurrence covers scheduled sources and matched bank records while preserving one-time manual entries", () => {
  for (const source of ["salary", "bill", "allocation", "reserve", "reserveRelease", "creditCardDue"])
    assert.ok(plannerRowIsRecurring(row({ source })), source);
  assert.ok(plannerRowIsRecurring(row({ source: "manual", recurrence: "monthly" })));
  assert.ok(plannerRowIsRecurring(row({ source: "transaction", matchedForecast: { source: "manual", recurring: true } })));
  assert.ok(plannerRowIsRecurring(row({ source: "transaction", scheduledSource: "bill" })));
  const once = row({ source: "manual", recurrence: "once" });
  const repeated = row({ source: "manual", recurring: true });
  const bank = row({ source: "transaction" });
  assert.deepEqual(filter([once, repeated, bank], { recurrence: "once" }), [once, bank]);
  assert.deepEqual(filter([once, repeated, bank], { recurrence: "recurring" }), [repeated]);
});

test("active count treats inclusive date bounds as one criterion and ignores blank search", () => {
  assert.equal(getPlannerFilterCount(), 0);
  assert.equal(getPlannerFilterCount({ search: "  " }), 0);
  assert.equal(getPlannerFilterCount({ fromDate: today, throughDate: "2026-12-31" }), 1);
  assert.equal(getPlannerFilterCount({ search: "bill", status: "done", account: "unassigned", fromDate: today,
    throughDate: today, category: "bill", currency: "USD", recurrence: "recurring" }), 7);
});
