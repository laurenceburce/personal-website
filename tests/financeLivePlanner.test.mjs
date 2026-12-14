import test from "node:test";
import assert from "node:assert/strict";
import { filterLivePlannerRows, getLivePlannerAnalytics, getLivePlannerComputationRange, getLivePlannerRange, getLivePlannerOpeningRow, withLivePlannerBalances, withLivePlannerAccountSnapshots } from "../app/lib/financeLivePlanner.mjs";
import { buildAccountPlan } from "../app/lib/financeAccountPlan.mjs";
import { orderPlanRows } from "../app/lib/financePlanRowOrder.mjs";
import { buildPlanRows, getBankPaymentFundingRows } from "../app/lib/financePlanner.mjs";
import { financePlanPostingSpecs, financePlanTransactionMetadata } from "../app/lib/financePlanPostings.mjs";

const today = "2026-11-18";
const range = { startDate: today, endDate: "2027-01-01" };
const account = (id, type, balance, currency = "USD") => ({ id, name: `Account ${id}`, type, currency, nativeCurrentBalance: balance });
const movement = (accountId, amount, currency = "USD", extra = {}) => ({ accountId, amount, currency, ...extra });
const flow = (id, date, moves, extra = {}) => ({ id, date, source: "manual", kind: "expense", amount: 10, accountMovements: moves, ...extra });

test("unreported completed card purchases seed future debt once while recorded bank balances stay intact", () => {
  for (const currency of ["USD", "PHP"]) {
    const date = "2026-12-14";
    const accounts = [account(1, "checking", 5000, currency), { ...account(2, "credit", 1736.07, currency), isLinked: true }];
    const activity = { transactionId: 13, date: "2026-12-13", accountId: 2, currency, amount: -1022.49 };
    const history = [{ id: 9, date: "2026-12-09", accountId: 2, currency, kind: "expense", amount: 660.68, provider: "plaid" },
      { id: 13, date: activity.date, accountId: 2, currency, kind: "expense", amount: 1022.49, awaitingBankSync: true }];
    const rows = [{ id: "transaction:9", transactionId: 9, date: history[0].date, source: "transaction", completed: true,
      unreportedCardActivity: [activity] },
    { id: "transaction:13", transactionId: 13, date: activity.date, source: "transaction", completed: true, awaitingBankSync: true },
    flow("due", "2027-01-11", [movement(1, -2758.56, currency), movement(2, 2758.56, currency, { balanceDelta: -2758.56 })],
      { source: "creditCardDue", amount: 2758.56, creditAccountId: 2, currency, unreportedCardActivity: [activity] })];
    const input = { accounts, rows, today: date, historyTransactions: history,
      historyFrom: "2026-12-01", historyThrough: date, historyComplete: true };
    const before = structuredClone(input);
    const snapshots = withLivePlannerAccountSnapshots(input);
    assert.deepEqual(snapshots.map((row) => row.accountBalanceSnapshot.map((item) => item.balance)),
      [[5000, 1736.07], [5000, 2758.56], [2241.44, 0]]);
    assert.equal(snapshots[0].accountBalanceSnapshotKind, "recorded");
    assert.equal(snapshots[1].accountBalanceSnapshotKind, "projected");
    assert.equal(snapshots[1].completed, true);
    const summary = getLivePlannerAnalytics({ ...input, range: { startDate: date, endDate: "2027-01-31" } });
    assert.equal(summary.debt[currency].current, 1736.07);
    assert.equal(summary.debt[currency].projected, 0);
    assert.equal(summary.assets[currency].projected, 2241.44);
    const beforePayment = getLivePlannerAnalytics({ ...input, range: { startDate: date, endDate: "2027-01-01" } });
    assert.equal(beforePayment.debt[currency].projected, 2758.56);
    assert.equal(beforePayment.assets[currency].projected, 5000);
    assert.deepEqual(input, before);
  }
});

test("bank availability is shown separately while projections subtract pending holds from posted balances once", () => {
  const date = "2026-12-07";
  const accounts = [{ ...account(1, "checking", 2527.90), isLinked: true, nativeAvailableBalance: 308.26 },
    { ...account(2, "savings", 186.06), isLinked: true, nativeAvailableBalance: 186.06 },
    { ...account(28, "savings", 250), isLinked: true, nativeAvailableBalance: 250 },
    { ...account(32, "credit", 1075.39), isLinked: true, nativeAvailableBalance: 10000 }];
  const before = structuredClone(accounts);
  const hold = flow("pending-holds", date, [movement(1, -2219.64)], { bankPending: true, amount: 2219.64, currency: "USD" });
  const analytics = getLivePlannerAnalytics({ accounts, rows: [hold], today: date, range: { startDate: date, endDate: date } });
  assert.equal(analytics.assets.USD.current, 2963.96, "posted balances remain the calculation baseline");
  assert.equal(analytics.assets.USD.available, 744.32);
  assert.equal(analytics.assets.USD.projected, 744.32);
  assert.equal(analytics.assets.USD.availableChange, 0, "the comparison does not subtract the same holds twice");
  assert.equal(analytics.accounts.find((item) => item.id === 1).available, 308.26);
  assert.equal(analytics.debt.USD.current, 1075.39);
  assert.equal(analytics.debt.USD.available, undefined, "available card credit cannot become available cash");
  assert.deepEqual(accounts, before);
});

test("bank balance and pending-feed disagreement hides only affected historical account balances", () => {
  const date = "2026-12-08";
  const accounts = [{ ...account(1, "checking", 308.26), isLinked: true, nativeAvailableBalance: 166.43 },
    account(2, "savings", 50), account(3, "credit", 100, "PHP")];
  const pending = [{ id: 99, date: "2026-12-07", accountId: 1, kind: "expense", amount: 2219.64,
    currency: "USD", provider: "plaid", pending: true }];
  const history = [{ id: 1, date: "2026-12-07", accountId: 1, kind: "expense", amount: 20, currency: "USD" },
    { id: 2, date, accountId: 2, kind: "income", amount: 10, currency: "USD" }];
  const rows = [{ id: "transaction:1", date: history[0].date, source: "transaction", transactionId: 1, completed: true },
    flow("planned-today", date, [movement(1, -5)]),
    { id: "transaction:2", date, source: "transaction", transactionId: 2, completed: true },
    flow("future", "2026-12-09", [movement(1, -10)])];
  const input = { accounts, rows, today: date, historyTransactions: history, bankPendingTransactions: pending,
    historyFrom: "2026-12-01", historyThrough: date, historyComplete: true, includePlannedInRecordedSnapshots: true };
  const before = structuredClone(input);
  const snapshots = withLivePlannerAccountSnapshots(input);
  const balances = (index) => snapshots[index].accountBalanceSnapshot.map((row) => row.balance);
  assert.deepEqual(balances(0), [null, 40, 100]);
  assert.deepEqual(balances(1), [303.26, 40, 100], "today's prospective rows retain the known current checking anchor");
  assert.deepEqual(balances(2), [null, 50, 100]);
  assert.equal(snapshots[2].recordedAccountBalanceSnapshot[0].balance, null,
    "the recorded tooltip cannot retain an unsupported reconstructed checking balance");
  assert.equal(snapshots[0].projectedBalanceUsd, null);
  assert.match(snapshots[0].accountBalanceSnapshotNote, /Historical balances for Account 1 are unavailable/);
  assert.match(snapshots[0].accountBalanceSnapshotNote, /pending transactions reconcile/);
  assert.deepEqual(balances(3), [293.26, 50, 100], "future projections continue from the known current account values");
  const summary = getLivePlannerAnalytics({ accounts, rows, today: date, range: { startDate: date, endDate: "2026-12-09" } });
  assert.equal(summary.accounts.find((row) => row.id === 1).current, 308.26);
  assert.equal(summary.accounts.find((row) => row.id === 1).available, 166.43);
  assert.deepEqual(input, before);

  const historicalOnly = withLivePlannerAccountSnapshots({ ...input, rows: rows.slice(0, 1) });
  assert.equal(historicalOnly[0].accountBalanceSnapshot[0].balance, null,
    "a history-only view still recognizes disagreement from separately supplied pending evidence");
  const aligned = withLivePlannerAccountSnapshots({ ...input, accounts: [
    { ...accounts[0], nativeAvailableBalance: 308.26 }, ...accounts.slice(1),
  ], bankPendingTransactions: [] });
  assert.equal(aligned[0].accountBalanceSnapshot[0].balance, 308.26,
    "history becomes available again when the transaction feed catches up");
});

test("pending reconciliation row metadata protects history when the raw pending feed is outside the loaded history", () => {
  const date = "2026-12-08";
  const accounts = [{ ...account(1, "checking", 308.26), isLinked: true, nativeAvailableBalance: 166.43 }, account(2, "savings", 50)];
  const receipt = { id: 1, date: "2026-12-07", accountId: 2, kind: "income", amount: 10, currency: "USD" };
  const rows = [{ id: "transaction:1", date: receipt.date, source: "transaction", transactionId: 1, completed: true },
    flow("reconciled-hold", date, [movement(1, -141.83)], { bankPending: true,
      bankPendingBalanceReconciled: true, bankPendingReconciliation: { accountId: 1 } })];
  const snapshots = withLivePlannerAccountSnapshots({ accounts, rows, today: date, historyTransactions: [receipt],
    historyFrom: receipt.date, historyThrough: date, historyComplete: true });
  assert.deepEqual(snapshots[0].accountBalanceSnapshot.map((row) => row.balance), [null, 50]);
  assert.deepEqual(snapshots[1].accountBalanceSnapshot.map((row) => row.balance), [166.43, 50]);
  assert.match(snapshots[0].accountBalanceSnapshotNote, /Historical balances/);
  assert.doesNotMatch(snapshots[1].accountBalanceSnapshotNote, /Historical balances/);
});

test("today's prospective checking rows start from reported funds after reconciled holds despite later recorded activity", () => {
  const date = "2026-12-08";
  const accounts = [{ ...account(1, "checking", 308.26), isLinked: true, nativeAvailableBalance: 166.43 }, account(2, "savings", 50)];
  const receipt = { id: 1, date, accountId: 1, kind: "expense", amount: 20, currency: "USD" };
  const rows = [flow("reconciled-hold", date, [movement(1, -141.83)], { bankPending: true,
    bankPendingBalanceReconciled: true, bankPendingReconciliation: { accountId: 1 } }),
    flow("planned-today", date, [movement(1, -10)]),
    { id: "transaction:1", date, source: "transaction", transactionId: 1, completed: true },
    flow("planned-tomorrow", "2026-12-09", [movement(1, -5)])];
  const snapshots = withLivePlannerAccountSnapshots({ accounts, rows, today: date, historyTransactions: [receipt],
    historyFrom: date, historyThrough: date, historyComplete: true });
  assert.deepEqual(snapshots.map((row) => row.accountBalanceSnapshot[0].balance), [166.43, 156.43, null, 151.43]);
  assert.doesNotMatch(snapshots[1].accountBalanceSnapshotNote, /Historical balances/);
  assert.equal(snapshots[1].projectedBalanceUsd, 206.43);
});

test("provider payment metadata preserves historical card debt until its confirmed receiving date", () => {
  const today = "2026-12-07";
  const accounts = [account(1, "checking", 2132.90), { ...account(32, "credit", 1075.39), isLinked: true,
    creditCardDue: { lastStatementDate: "2026-11-23", dueDate: "2026-12-18", statementBalance: 1658.16,
      lastPaymentDate: "2026-12-05", lastPaymentAmount: 1658.16 } }];
  const history = [{ id: 1, date: "2026-11-21", accountId: 1, kind: "income", amount: 1, currency: "USD" },
    { id: 2, date: "2026-11-28", accountId: 32, kind: "expense", amount: 1075.39, currency: "USD" },
    { id: 3, date: "2026-12-04", accountId: 1, kind: "expense", amount: 1, currency: "USD" },
    { id: 4, date: "2026-12-06", accountId: 1, kind: "expense", amount: 1, currency: "USD" }];
  const rows = history.map((row) => ({ ...row, id: `transaction:${row.id}`, transactionId: row.id, source: "transaction", completed: true }));
  const before = structuredClone({ accounts, history, rows });
  const snapshots = withLivePlannerAccountSnapshots({ accounts, rows, today, historyTransactions: history,
    historyFrom: "2026-11-20", historyThrough: today, historyComplete: true });
  assert.deepEqual(snapshots.map((row) => row.accountBalanceSnapshot.find((balance) => balance.accountId === 32).balance),
    [1658.16, 2733.55, 2733.55, 1075.39]);
  const actualCredit = { id: 5, date: "2026-12-05", accountId: 32, kind: "income", amount: 1658.16, currency: "USD" };
  const imported = withLivePlannerAccountSnapshots({ accounts, rows, today, historyTransactions: [...history, actualCredit],
    historyFrom: "2026-11-20", historyThrough: today, historyComplete: true });
  assert.deepEqual(imported.map((row) => row.accountBalanceSnapshot), snapshots.map((row) => row.accountBalanceSnapshot),
    "a real bank credit replaces the virtual history evidence without counting both");
  assert.deepEqual({ accounts, history, rows }, before);
});

test("in-transit payment funding reduces projected funds once while current bank and card balances remain reported", () => {
  const today = "2026-12-07";
  const accounts = [account(1, "checking", 2132.90), { ...account(32, "credit", 1075.39), isLinked: true,
    creditCardDue: { lastStatementDate: "2026-11-23", dueDate: "2026-12-18", statementBalance: 1658.16,
      lastPaymentDate: "2026-12-05", lastPaymentAmount: 1658.16 } }];
  const plan = { id: "live", startDate: today, endDate: "2027-01-31", balanceMode: "live", accountLinks: { availableUsdAccountId: 1 } };
  const rows = buildAccountPlan(plan, { salary: {}, bills: [], allocations: [] }, 58, { accounts,
    rows: getBankPaymentFundingRows(plan, accounts, [], { today }), today }).rows;
  const analytics = getLivePlannerAnalytics({ accounts, rows, range: { startDate: today, endDate: "2027-01-31" }, today });
  assert.equal(analytics.assets.USD.current, 2132.90);
  assert.equal(analytics.assets.USD.projected, 474.74);
  assert.equal(analytics.debt.USD.current, 1075.39);
  assert.equal(analytics.debt.USD.projected, 1075.39);
  assert.equal(analytics.cashflow.USD.payments, 1658.16);
  assert.equal(withLivePlannerBalances({ accounts, rows, today })[0].projectedBalanceUsd, 474.74);
});

test("retained provider receiving observations keep old historical balances stable after last-payment rotation", () => {
  const today = "2027-01-07";
  const accounts = [account(1, "checking", 1000), { ...account(32, "credit", 0), isLinked: true,
    providerCardPayments: [{ date: "2026-12-05", amount: 1658.16, source: "plaidLiabilities" },
      { date: "2027-01-05", amount: 1075.39, source: "plaidLiabilities" }],
    creditCardDue: { statementBalance: 1075.39, lastStatementDate: "2026-12-23", dueDate: "2027-01-18",
      lastPaymentDate: "2027-01-05", lastPaymentAmount: 1075.39 } }];
  const history = [
    { id: 1, date: "2026-11-21", accountId: 1, kind: "income", amount: 1, currency: "USD" },
    { id: 2, date: "2026-11-28", accountId: 32, kind: "expense", amount: 1075.39, currency: "USD" },
    { id: 3, date: "2026-12-04", accountId: 1, kind: "expense", amount: 1, currency: "USD" },
    { id: 4, date: "2026-12-06", accountId: 1, kind: "expense", amount: 1, currency: "USD" },
    { id: 5, date: "2027-01-06", accountId: 1, kind: "expense", amount: 1, currency: "USD" },
  ];
  const rows = history.map((row) => ({ ...row, id: `transaction:${row.id}`, transactionId: row.id, source: "transaction", completed: true }));
  const snapshots = withLivePlannerAccountSnapshots({ accounts, rows, today, historyTransactions: history,
    historyFrom: "2026-11-20", historyThrough: today, historyComplete: true });
  assert.deepEqual(snapshots.map((row) => row.accountBalanceSnapshot.find((balance) => balance.accountId === 32).balance),
    [1658.16, 2733.55, 2733.55, 1075.39, 0]);
});

test("statement reconciliation credits retain their dated effect in reconstructed card balances", () => {
  const marker = { operationId: "statement-fix", statementDate: "2026-12-01" };
  const accounts = [account(37, "credit", 14457.50, "PHP")];
  const history = [{ id: 39, date: "2026-12-05", accountId: 37, kind: "expense", amount: 100, currency: "PHP" },
    { id: 40, date: "2026-12-06", accountId: 37, kind: "income", amount: 4655.73, currency: "PHP", statementReconciliation: marker }];
  const rows = history.map((row) => ({ ...row, id: `transaction:${row.id}`, transactionId: row.id, source: "transaction", completed: true }));
  const snapshots = withLivePlannerAccountSnapshots({ accounts, rows, today: "2026-12-06", historyTransactions: history,
    historyFrom: "2026-12-05", historyThrough: "2026-12-06", historyComplete: true });
  assert.deepEqual(snapshots.map((row) => row.accountBalanceSnapshot[0].balance), [19113.23, 14457.50]);
});

test("an already-received linked salary restores prior-day history without changing the bank balance or projecting the receipt twice", () => {
  const date = "2026-11-18";
  const received = { id: "received-payroll", date, description: "Salary", kind: "income", amount: 60,
    currency: "USD", accountId: 1, recurrence: "once", amountMode: "fixed", scheduledRowId: `salary:${date}` };
  const plan = { id: "live", continuous: true, balanceMode: "live", startDate: "2026-11-17", endDate: "2026-12-02",
    includeIncome: true, includeTransactions: true, includeAllocations: false, includeAnnualReserve: false,
    openingUsd: 0, openingPhp: 0, accountLinks: { availableUsdAccountId: 1 }, entries: [received],
    rowOverrides: [{ rowId: `salary:${date}`, date, description: "Salary", amount: 60 }],
    completedRows: [{ rowId: "entry:received-payroll", completedAt: `${date}T12:00:00.000Z` }] };
  const document = { salary: { amount: 216.67, currency: "USD", payFrequency: "biweekly", firstPayDate: date, accountId: 1 },
    bills: [], allocations: [], plans: [plan] };
  const rawAccount = { id: 1, name: "Bank checking", account_type: "checking", currency: "USD", opening_balance: 0,
    current_balance: 260, external_provider: "plaid", external_account_id: "checking" };
  const accounts = [{ ...account(1, "checking", 260), isLinked: true }];
  const prior = { id: 1, date: "2026-11-17", kind: "expense", amount: 20, currency: "USD", accountId: 1,
    merchant: "Earlier purchase", provider: "plaid" };
  const specs = financePlanPostingSpecs(document, [rawAccount], [], { today: date, rate: 58 });
  assert.equal(specs.length, 1);
  const spec = specs[0];
  assert.equal(spec.amount, 60);
  assert.equal(spec.awaitingBankSync, true);
  assert.equal(spec.planScheduledRowId, `salary:${date}`);
  const receipt = { ...financePlanTransactionMetadata({ source_plan_id: spec.planId, source_plan_row_id: spec.rowId,
    source_plan_leg: spec.leg, plan_generated: 1, plan_provisional: 1, plan_record_json: JSON.stringify(spec) }),
    id: 2, date: spec.date, accountId: spec.accountId, kind: spec.kind, amount: spec.amount,
    currency: spec.currency, merchant: spec.description, category: spec.category };
  const transactions = [prior, receipt];
  const input = { plan, document, accounts, transactions };
  const before = structuredClone(input);
  const nativeRows = buildPlanRows(plan, document, 58, { accounts, transactions, today: date });
  const ordered = orderPlanRows(buildAccountPlan(plan, document, 58, { accounts, rows: nativeRows, today: date }).rows, plan);
  const rows = withLivePlannerAccountSnapshots({ accounts, rows: ordered, today: date,
    historyTransactions: transactions, historyFrom: plan.startDate, historyThrough: date, historyComplete: true,
    includePlannedInRecordedSnapshots: true });
  const priorRow = rows.find((row) => row.transactionId === prior.id);
  assert.equal(priorRow.accountBalanceSnapshot[0].balance, 200, "the later received deposit is reversed out of the prior day");
  const income = rows.filter((row) => row.date === date && row.kind === "income");
  assert.equal(income.length, 1, "the receipt and its scheduled salary are one logical transaction");
  assert.equal(income[0].amount, 60);
  assert.equal(income[0].completed, true);
  assert.equal(income[0].awaitingBankSync, true);
  assert.equal(income[0].accountBalanceSnapshot[0].balance, 260);
  const future = rows.find((row) => row.source === "salary" && row.date === "2026-12-02");
  assert.equal(future.amount, 100, "a one-off actual amount does not change the next scheduled salary");
  assert.equal(future.accountBalanceSnapshot[0].balance, 360);
  const analytics = getLivePlannerAnalytics({ accounts, rows, today: date,
    range: { startDate: plan.startDate, endDate: plan.endDate } });
  assert.equal(analytics.assets.USD.current, 260);
  assert.equal(analytics.assets.USD.projected, 360);
  assert.deepEqual(input, before);
});

test("completed linked reserve and savings transfers have historical snapshots and are not projected again", () => {
  const date = "2026-11-18";
  const nextPayday = "2026-12-02";
  const reserveId = `reserve:USD:${date}`;
  const savingsId = `allocation:savings:${date}`;
  const plan = { id: "live", continuous: true, balanceMode: "live", startDate: "2026-11-17", endDate: nextPayday,
    includeIncome: false, includeTransactions: true, includeAllocations: true, includeAnnualReserve: true,
    openingUsd: 0, openingPhp: 0, entries: [],
    accountLinks: { availableUsdAccountId: 1, annualReserveUsdAccountId: 2, savingsUsdAccountId: 3 },
    rowOverrides: [date, nextPayday].map((payday) => ({ rowId: `reserve:USD:${payday}`, date: payday,
      description: "Set aside for annual bills", amount: 20 })),
    completedRows: [reserveId, savingsId].map((rowId) => ({ rowId, completedAt: `${date}T12:00:00.000Z` })) };
  const document = { salary: { amount: 0, currency: "USD", payFrequency: "biweekly", firstPayDate: date, accountId: 1 },
    bills: [{ id: "annual", name: "Annual renewal", amount: 520, savedAmount: 100, currency: "USD", cadence: "annual",
      dueMonths: [1], dueDay: 1, accountId: 1, sourceAccountId: 1, reserveAccountId: 2 }],
    allocations: [{ id: "savings", name: "Savings", kind: "savings", amount: 30, currency: "USD", accountId: 3, sourceAccountId: 1 }],
    plans: [plan] };
  const accounts = [account(1, "checking", 1000), account(2, "savings", 120), account(3, "savings", 200)]
    .map((row) => ({ ...row, isLinked: true }));
  const rawAccounts = accounts.map((row) => ({ id: row.id, name: row.name, account_type: row.type, currency: row.currency,
    opening_balance: 0, current_balance: row.nativeCurrentBalance, external_provider: "plaid", external_account_id: `linked-${row.id}` }));
  const before = structuredClone({ document, accounts, rawAccounts });
  const specs = financePlanPostingSpecs(document, rawAccounts, [], { today: date, rate: 58 });
  assert.equal(specs.length, 4, "each marked Done transfer has one source and one destination receipt");
  assert.deepEqual(specs.map((spec) => [spec.rowId, spec.accountId, spec.kind, spec.amount]), [
    [reserveId, 1, "expense", 20], [reserveId, 2, "income", 20],
    [savingsId, 1, "expense", 30], [savingsId, 3, "income", 30],
  ]);
  assert.ok(specs.every((spec) => spec.awaitingBankSync && !spec.manualPlannerSource && spec.planScheduledRowId === spec.rowId));
  const prior = { id: 1, date: "2026-11-17", kind: "expense", amount: 10, currency: "USD", accountId: 1,
    merchant: "Earlier purchase", provider: "plaid" };
  const receipts = (stage) => specs.map((spec, index) => {
    const adopted = stage === "settled" || (stage === "partial" && spec.kind === "expense");
    return {
    ...financePlanTransactionMetadata({ source_plan_id: spec.planId, source_plan_row_id: spec.rowId,
      source_plan_leg: spec.leg, plan_generated: adopted ? 0 : 1, plan_provisional: adopted ? 0 : 1,
      ...(adopted ? { external_provider: "plaid", external_transaction_id: `bank-${index}` } : {}),
      plan_record_json: JSON.stringify(spec) }),
    id: 2 + index, date: spec.date, accountId: spec.accountId, kind: spec.kind, amount: spec.amount,
    currency: spec.currency, merchant: spec.description, category: spec.category, provider: adopted ? "plaid" : "",
    };
  });
  const render = (transactions) => {
    const nativeRows = buildPlanRows(plan, document, 58, { accounts, transactions, today: date });
    const ordered = orderPlanRows(buildAccountPlan(plan, document, 58, { accounts, rows: nativeRows, today: date }).rows, plan);
    return withLivePlannerAccountSnapshots({ accounts, rows: ordered, today: date, historyTransactions: transactions,
      historyFrom: plan.startDate, historyThrough: date, historyComplete: true, includePlannedInRecordedSnapshots: true });
  };
  const balances = (row) => row.accountBalanceSnapshot.map((snapshot) => snapshot.balance);
  for (const stage of ["provisional", "partial", "settled"]) {
    const rows = render([prior, ...receipts(stage)]);
    assert.deepEqual(balances(rows.find((row) => row.transactionId === prior.id)), [1050, 100, 170]);
    const completed = rows.filter((row) => row.date === date);
    assert.equal(completed.length, 2, "the transfer receipts are folded into one row per scheduled transfer");
    const reserve = completed.find((row) => row.id === reserveId);
    const savings = completed.find((row) => row.id === savingsId);
    assert.equal(reserve.completed, true);
    assert.equal(savings.completed, true);
    assert.equal(Boolean(reserve.awaitingBankSync), stage !== "settled", "a remaining provisional credit still awaits a bank match");
    assert.equal(Boolean(savings.awaitingBankSync), stage !== "settled", "a remaining provisional credit still awaits a bank match");
    assert.deepEqual(balances(reserve), [1030, 120, 170]);
    assert.deepEqual(balances(savings), [1000, 120, 200]);
    const future = rows.filter((row) => row.date === nextPayday);
    assert.deepEqual(future.map((row) => row.completed), [false, false]);
    assert.deepEqual(balances(future.at(-1)), [950, 140, 230], "only the next payday's transfers affect the projection");
    const analytics = getLivePlannerAnalytics({ accounts, rows, today: date,
      range: { startDate: plan.startDate, endDate: plan.endDate } });
    assert.equal(analytics.assets.USD.current, 1320);
    assert.equal(analytics.assets.USD.projected, 1320, "internal transfers do not change total funds");
  }
  assert.deepEqual({ document, accounts, rawAccounts }, before, "bank balances and completed markers stay unchanged");
});

test("view range validation and computation dates preserve history without extending a historical query to today", () => {
  assert.deepEqual(getLivePlannerRange({ today }), { startDate: "2026-11-04", endDate: "2027-02-16" });
  assert.deepEqual(getLivePlannerComputationRange({ startDate: "2026-12-01", endDate: "2027-01-01" }, today), range);
  assert.deepEqual(getLivePlannerComputationRange({ startDate: "2020-01-01", endDate: "2020-02-01" }, today), { startDate: "2020-01-01", endDate: "2020-02-01" });
  for (const dates of [
    { startDate: "2026-02-30", endDate: today }, { startDate: today, endDate: "2026-11-17" },
    { startDate: "2026-01-01", endDate: "2029-01-01" }, { startDate: "2028-11-18", endDate: "2028-12-18" },
  ]) assert.throws(() => getLivePlannerRange({ ...dates, today }), (error) => error.status === 400);
});

test("a view filter preserves computed running balances and never mutates or saves the source rows", () => {
  const rows = [flow("before", today, [], { balanceUsd: 90 }), flow("visible", "2026-12-01", [], { balanceUsd: 75 }), flow("after", "2027-02-01", [])];
  const before = structuredClone(rows);
  assert.deepEqual(filterLivePlannerRows(rows, { startDate: "2026-12-01", endDate: "2027-01-01" }), [rows[1]]);
  assert.deepEqual(rows, before);
});

test("a restarted timeline clamps stale history URLs to its known starting day", () => {
  const date = "2026-11-20";
  assert.deepEqual(getLivePlannerRange({ today: date, minDate: date }), { startDate: date, endDate: "2027-02-18" });
  assert.deepEqual(getLivePlannerRange({ today: date, minDate: date, startDate: "2026-11-01", endDate: "2026-11-15" }),
    { startDate: date, endDate: "2027-02-18" });
  assert.deepEqual(getLivePlannerRange({ today: date, minDate: date, startDate: "2026-11-25", endDate: "2026-11-30" }),
    { startDate: "2026-11-25", endDate: "2026-11-30" });
});

test("a reset opening retains captured native values when current accounts later refresh", () => {
  const plan = { restart: { version: 1, date: "2026-11-20", transactionId: 100, balances: [
    { accountId: 1, type: "checking", currency: "USD", balance: 1252.13 },
    { accountId: 2, type: "credit", currency: "PHP", balance: 10824.12 },
  ] } };
  const accounts = [account(1, "checking", 9999), account(2, "credit", 9999, "PHP")];
  const before = structuredClone({ plan, accounts });
  const opening = getLivePlannerOpeningRow(plan, { accounts });
  assert.equal(opening.description, "Starting balances");
  assert.equal(opening.date, "2026-11-20");
  assert.equal(opening.isOpeningBalance, true);
  assert.deepEqual(opening.accountBalanceSnapshot.map((item) => item.balance), [1252.13, 10824.12]);
  assert.equal(opening.projectedBalanceUsd, 1252.13);
  assert.equal(opening.projectedBalancePhp, 0, "card debt stays separate from native account funds");
  assert.equal(opening.accountMovements, undefined, "an opening must not move money or become another posting");
  assert.equal(getLivePlannerOpeningRow(plan, { accounts: [{ ...accounts[0], nativeCurrentBalance: 700 }, accounts[1]] })
    .accountBalanceSnapshot[0].balance, 1252.13);
  const unknown = getLivePlannerOpeningRow({ restart: { ...plan.restart, balances: [] } }, { accounts });
  assert.ok(unknown.accountBalanceSnapshot.every((item) => item.balance === null), "missing reset values never use today's newer balances");
  assert.deepEqual({ plan, accounts }, before);
});

test("analytics start with real native balances and apply future movements once, including hidden earlier future flows", () => {
  const accounts = [account(1, "checking", 1000), account(2, "savings", 500), account(3, "credit", 300), account(4, "checking", 6300, "PHP")];
  const rows = [
    flow("already-paid", "2026-11-17", [movement(1, -200)], { completed: true, source: "transaction" }),
    flow("unpaid-overdue", "2026-11-17", [movement(1, -20)]),
    flow("hidden-income", "2026-11-20", [movement(1, 100)], { kind: "income" }),
    flow("internal-transfer", "2026-12-01", [movement(1, -50), movement(2, 50)], { kind: "transfer" }),
    flow("card-purchase", "2026-12-03", [movement(3, -80, "USD", { balanceDelta: 80 })]),
    flow("card-payment", "2026-12-15", [movement(1, -100), movement(3, 100, "USD", { balanceDelta: -100 })], { kind: "transfer" }),
    flow("php-bill", "2026-12-20", [movement(4, -300, "PHP")]),
    flow("outside", "2027-02-01", [movement(1, -999)]),
  ];
  // Share-weighted balances in a planner row must not replace live total funds.
  rows[2].accountBalances = { 1: 5, 2: 10 };
  const before = structuredClone({ accounts, rows });
  const result = getLivePlannerAnalytics({ accounts, rows, today, range: { startDate: "2026-12-01", endDate: "2027-01-01" } });
  assert.deepEqual(result.assets.USD, { current: 1500, projected: 1500, change: 0 });
  assert.deepEqual(result.assets.PHP, { current: 6300, projected: 6000, change: -300 });
  assert.deepEqual(result.debt.USD, { current: 300, projected: 280, change: -20 });
  assert.deepEqual(result.cashflow.USD, { income: 0, payments: 100, net: -100 });
  assert.deepEqual(result.cashflow.PHP, { income: 0, payments: 300, net: -300 });
  assert.equal(result.upcomingCount, 4);
  assert.equal(result.overdueCount, 0);
  assert.equal(result.points[0].USD, 1500);
  assert.equal(result.points.at(-1).USD, 1500);
  const expandedHistory = getLivePlannerAnalytics({ accounts, rows, today, range: { startDate: "2026-11-01", endDate: "2027-01-01" } });
  assert.deepEqual(expandedHistory.assets, result.assets, "the history filter cannot change the same ending projection");
  assert.deepEqual(expandedHistory.debt, result.debt);
  assert.equal(expandedHistory.overdueCount, 1);
  assert.deepEqual({ accounts, rows }, before);
});

test("unavailable balances remain unavailable and liabilities never appear as cash", () => {
  const result = getLivePlannerAnalytics({ today, range, accounts: [account(1, "checking", null), account(2, "credit", 800),
    { ...account(3, "checking", 9000), isArchived: true }, account(4, "checking", "250.25", "PHP")],
    rows: [flow("unassigned", "2026-11-25", [], { accountId: null })] });
  assert.deepEqual(result.assets.USD, { current: null, projected: null, change: null });
  assert.equal(result.debt.USD.current, 800);
  assert.equal(result.assets.PHP.current, 250.25);
  assert.equal(result.unassignedCount, 1);
  assert.equal(result.accounts.length, 3);
});

test("historical ranges keep current balances live without inventing a historical or projected balance", () => {
  const result = getLivePlannerAnalytics({ today, range: { startDate: "2026-10-01", endDate: "2026-10-31" },
    accounts: [account(1, "checking", 100)], rows: [flow("old", "2026-10-25", [movement(1, -50)])] });
  assert.equal(result.hasProjection, false);
  assert.deepEqual(result.assets.USD, { current: 100, projected: null, change: null });
  assert.deepEqual(result.points, []);
  assert.equal(result.upcomingCount, 0);
});

test("native conversions affect projected balances without being counted as earned income or payments", () => {
  const result = getLivePlannerAnalytics({ today, range, accounts: [account(1, "checking", 100), account(2, "checking", 0, "PHP")],
    rows: [flow("conversion", "2026-11-25", [movement(1, -10), movement(2, 630, "PHP")], { kind: "conversion" })] });
  assert.equal(result.assets.USD.projected, 90);
  assert.equal(result.assets.PHP.projected, 630);
  assert.equal(result.cashflow.PHP.income, 0);
  assert.equal(result.cashflow.USD.payments, 0);
});

test("table balances use actual account funds and agree with summary after transfers and card payments", () => {
  const accounts = [account(1, "checking", 1000), account(2, "savings", 500), account(3, "credit", 300), account(4, "checking", 700, "PHP")];
  const rows = [
    flow("past", "2026-11-01", [movement(1, -50)], { balanceUsd: -50 }),
    flow("posted", today, [], { completed: true, source: "transaction", balanceUsd: 0 }),
    flow("transfer", "2026-11-20", [movement(1, -200), movement(2, 200)], { kind: "transfer", balanceUsd: -200 }),
    flow("payment", "2026-11-21", [movement(1, -100), movement(3, 100, "USD", { balanceDelta: -100 })], { kind: "transfer", balanceUsd: -300 }),
    flow("php", "2026-11-22", [movement(4, -70, "PHP")]),
  ];
  const before = structuredClone(rows);
  const table = withLivePlannerBalances({ accounts, rows, today });
  assert.equal(table[2].projectedBalanceUsd, 1500, "internal cash transfers keep total funds");
  assert.equal(table[3].projectedBalanceUsd, 1400, "card payment reduces cash, without subtracting debt twice");
  assert.equal(table.at(-1).projectedBalancePhp, 630);
  const analytics = getLivePlannerAnalytics({ accounts, rows, range, today });
  assert.equal(table.at(-1).projectedBalanceUsd, analytics.assets.USD.projected);
  assert.equal(table.at(-1).projectedBalancePhp, analytics.assets.PHP.projected);
  assert.deepEqual(rows, before);
  assert.equal(withLivePlannerBalances({ accounts: [account(1, "checking", null)], rows, today })[0].projectedBalanceUsd, null);
});

test("card dues need a valid cash funding leg before projected debt can be paid", () => {
  const accounts = [account(1, "checking", 1000), account(2, "credit", 300),
    { ...account(3, "checking", 500), isArchived: true }, account(4, "checking", 600, "PHP")];
  const makeDue = (moves) => flow("due", "2026-12-01", moves, { source: "creditCardDue", creditAccountId: 2, amount: 100, currency: "USD" });
  const cardCredit = movement(2, 100, "USD", { balanceDelta: -100 });
  for (const moves of [[], [cardCredit], [movement(3, -100), cardCredit], [movement(4, -100, "USD"), cardCredit]]) {
    const result = getLivePlannerAnalytics({ accounts, rows: [makeDue(moves)], range, today });
    assert.equal(result.debt.USD.current, 300);
    assert.equal(result.debt.USD.projected, 300, "missing, archived or wrong-currency funding cannot erase debt");
    assert.equal(result.assets.USD.projected, 1000);
    assert.equal(result.unassignedCount, 1, "an incomplete due is counted once even when it has no valid movements");
  }
  const funded = getLivePlannerAnalytics({ accounts, rows: [makeDue([movement(1, -100), cardCredit])], range, today });
  assert.equal(funded.debt.USD.projected, 200);
  assert.equal(funded.assets.USD.projected, 900);
  assert.equal(funded.unassignedCount, 0);
  assert.equal(funded.cashflow.USD.payments, 100);
});

test("a carried issued payment projects once from current funds while preserving its real due and configured dates", () => {
  const today = "2026-11-22";
  const accounts = [account(1, "checking", 1000), { ...account(2, "credit", 100), isLinked: true,
    creditCardDueStatus: "current", creditCardAutopayEnabled: true, creditCardAutopayDaysBeforeDue: 7,
    creditCardDue: { statementBalance: 100, dueDate: "2026-11-25", lastStatementDate: "2026-11-01" } }];
  const range = { startDate: "2026-11-23", endDate: "2026-12-01" };
  const plan = { id: "live", continuous: true, balanceMode: "live", ...getLivePlannerComputationRange(range, today),
    accountLinks: { availableUsdAccountId: 1 }, includeIncome: false, includeTransactions: true,
    includeAnnualReserve: false, includeAllocations: false, entries: [],
    restart: { version: 1, date: "2026-11-20", transactionId: 100, balances: [], coveredEntryIds: [] } };
  const document = { salary: {}, bills: [], allocations: [], plans: [plan] };
  const before = structuredClone({ accounts, plan, document });
  const rows = buildPlanRows(plan, document, 58, { today, accounts });
  const native = buildAccountPlan(plan, document, 58, { today, accounts, rows });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].carriedPayment, true);
  assert.equal(rows[0].date, today);
  assert.equal(rows[0].dueDate, "2026-11-25");
  assert.equal(rows[0].scheduledPaymentDate, "2026-11-18");
  assert.equal(rows[0].amount, 100);
  const snapshot = withLivePlannerAccountSnapshots({ today, accounts, rows: native.rows })[0];
  assert.equal(snapshot.projectedBalanceUsd, 900);
  assert.deepEqual(snapshot.accountBalanceSnapshot.map((item) => item.balance), [900, 0]);
  const summary = getLivePlannerAnalytics({ today, accounts, rows: native.rows, range });
  assert.equal(summary.assets.USD.current, 1000);
  assert.equal(summary.assets.USD.projected, 900);
  assert.equal(summary.debt.USD.current, 100);
  assert.equal(summary.debt.USD.projected, 0);
  assert.deepEqual(filterLivePlannerRows([snapshot], range), [], "hiding today's carried row cannot remove its effect on later projections");
  assert.deepEqual({ accounts, plan, document }, before);
});

test("partially funded card dues reduce debt only by their known native funding", () => {
  const date = "2026-11-20";
  const accounts = [account(1, "checking", 60), account(2, "savings", 40), account(3, "credit", 100)];
  const due = { id: "due", date: "2026-11-21", description: "Card statement", source: "creditCardDue",
    kind: "expense", amount: 100, currency: "USD", creditAccountId: 3,
    annualBillCoverage: [{ billId: "fee", billName: "Annual fee", reserveUsed: 40, reserveAccountId: 2 }] };
  for (const fullyFunded of [false, true]) {
    const plan = { id: "live", startDate: date, endDate: due.date, balanceMode: "live", entries: [],
      accountLinks: { annualReserveUsdAccountId: 2, ...(fullyFunded ? { availableUsdAccountId: 1 } : {}) } };
    const built = buildAccountPlan(plan, { salary: {}, bills: [], allocations: [] }, 63,
      { today: date, accounts, rows: [due] });
    const before = structuredClone({ accounts, rows: built.rows });
    const input = { accounts, rows: built.rows, today: date };
    const summary = getLivePlannerAnalytics({ ...input, range: { startDate: date, endDate: due.date } });
    const snapshot = withLivePlannerAccountSnapshots(input)[0];
    assert.equal(summary.debt.USD.projected, fullyFunded ? 0 : 60);
    assert.equal(built.accounts.find((item) => item.accountId === 3).endingBalance, summary.debt.USD.projected);
    assert.equal(summary.assets.USD.projected, fullyFunded ? 0 : 60);
    assert.equal(summary.cashflow.USD.payments, fullyFunded ? 100 : 40);
    assert.equal(summary.unassignedCount, fullyFunded ? 0 : 1);
    assert.equal(snapshot.accountBalanceSnapshot.find((item) => item.accountId === 3).balance, summary.debt.USD.projected);
    assert.equal(snapshot.projectedBalanceUsd, summary.assets.USD.projected);
    assert.equal(withLivePlannerBalances(input)[0].projectedBalanceUsd, summary.assets.USD.projected);
    assert.deepEqual({ accounts, rows: built.rows }, before, "funding caps must not rewrite stored rows or account balances");
  }
});

test("card payment funding caps ignore unavailable, invalid and already recorded native debits", () => {
  const date = "2026-11-20";
  const accounts = [account(1, "checking", 100), account(2, "credit", 100),
    { ...account(3, "savings", 500), isArchived: true }, account(4, "checking", 500, "PHP"),
    { ...account(5, "checking", 500), isSyncExcluded: true }];
  const credit = movement(2, 100, "USD", { balanceDelta: -100 });
  for (const ignored of [movement(3, -60), movement(5, -60), movement(99, -60), movement(4, -60),
    movement(4, -60, "PHP"), movement(1, -60, "USD", { recordedDate: date }),
    movement(1, -60, "USD", { balanceDelta: NaN })]) {
    const rows = [flow("due", "2026-11-21", [movement(1, -40), ignored, credit],
      { source: "creditCardDue", amount: 100, currency: "USD", creditAccountId: 2 })];
    const before = structuredClone({ accounts, rows });
    const input = { accounts, rows, today: date };
    const summary = getLivePlannerAnalytics({ ...input, range: { startDate: date, endDate: rows[0].date } });
    const snapshot = withLivePlannerAccountSnapshots(input)[0];
    assert.equal(summary.debt.USD.projected, 60);
    assert.equal(summary.unassignedCount, 1);
    assert.equal(snapshot.accountBalanceSnapshot.find((item) => item.accountId === 2).balance, 60);
    assert.equal(snapshot.projectedBalanceUsd, summary.assets.USD.projected);
    assert.deepEqual({ accounts, rows }, before);
  }
});

test("multiple card credit legs share their funding once and cannot exceed the remaining due", () => {
  const accounts = [account(1, "checking", 200), account(2, "credit", 200)];
  for (const [funding, expectedDebt] of [[40, 160], [200, 100]]) {
    const rows = [flow("due", "2026-11-21", [movement(1, -funding), movement(2, 60), movement(2, 60)],
      { source: "creditCardDue", amount: 100, currency: "USD", creditAccountId: 2 })];
    const input = { accounts, rows, today };
    const summary = getLivePlannerAnalytics({ ...input, range });
    const snapshot = withLivePlannerAccountSnapshots(input)[0];
    assert.equal(summary.debt.USD.projected, expectedDebt);
    assert.equal(snapshot.accountBalanceSnapshot.find((item) => item.accountId === 2).balance, expectedDebt);
    assert.equal(snapshot.projectedBalanceUsd, summary.assets.USD.projected);
  }
});

test("a known future funding amount does not invent an unavailable cash balance", () => {
  const accounts = [account(1, "checking", null), account(2, "credit", 100)];
  const rows = [flow("due", "2026-11-21", [movement(1, -40), movement(2, 100)],
    { source: "creditCardDue", amount: 100, currency: "USD", creditAccountId: 2 })];
  const input = { accounts, rows, today };
  const summary = getLivePlannerAnalytics({ ...input, range });
  const snapshot = withLivePlannerAccountSnapshots(input)[0];
  assert.equal(summary.assets.USD.projected, null);
  assert.equal(summary.debt.USD.projected, 60);
  assert.deepEqual(snapshot.accountBalanceSnapshot.map((item) => item.balance), [null, 60]);
});

test("expanded recorded balances reverse later posted movements and keep both transfer legs together", () => {
  const accounts = [account(1, "checking", 900), account(2, "savings", 600), account(3, "credit", 225),
    account(4, "checking", 3000, "PHP"), account(5, "savings", null), { ...account(6, "checking", 9), isArchived: true }];
  const history = [
    [1, "2026-11-17", 1, "expense", 100], [2, "2026-11-17", 1, "income", 200],
    [3, "2026-11-17", 3, "expense", 50], [4, "2026-11-18", 1, "expense", 100],
    [5, "2026-11-18", 2, "income", 100], [6, "2026-11-18", 3, "income", 25],
    [7, "2026-11-18", 1, "expense", 25], [8, "2026-11-19", 1, "expense", 75],
  ].map(([id, date, accountId, kind, amount]) => ({ id, date, accountId, kind, amount, currency: "USD" }));
  const rows = [
    ...[1, 2, 3].map((id) => ({ id: `transaction:${id}`, transactionId: id, source: "transaction", date: "2026-11-17", completed: true })),
    { id: "entry:transfer", date: "2026-11-18", completed: true, recordedInAccounts: true,
      recordedTransactions: [{ transactionId: 4 }, { id: "transaction:5" }] },
    { id: "entry:payment", date: "2026-11-18", completed: true, completionSource: "plan", matchedTransactionIds: [6, 7] },
    { id: "transaction:8", transactionId: 8, date: "2026-11-19", source: "transaction", completed: true },
  ];
  const before = structuredClone({ accounts, rows, history });
  const result = withLivePlannerAccountSnapshots({ accounts, rows, today: "2026-11-20", historyTransactions: history,
    historyFrom: "2026-11-17", historyThrough: "2026-11-20", historyComplete: true });
  const balances = (row) => row.accountBalanceSnapshot.map((item) => item.balance);
  assert.deepEqual(balances(result[0]), [900, 500, 200, 3000, null]);
  assert.deepEqual(balances(result[1]), [1100, 500, 200, 3000, null]);
  assert.deepEqual(balances(result[2]), [1100, 500, 250, 3000, null]);
  assert.deepEqual(balances(result[3]), [1000, 600, 250, 3000, null]);
  assert.deepEqual(balances(result[4]), [975, 600, 225, 3000, null]);
  assert.deepEqual(balances(result[5]), [900, 600, 225, 3000, null]);
  assert.ok(result.every((row) => row.accountBalanceSnapshotKind === "recorded"));
  assert.equal(result[4].accountBalanceSnapshot[2].isDebt, true);
  assert.match(result[0].accountBalanceSnapshotNote, /Reconstructed/);
  assert.deepEqual({ accounts, rows, history }, before);
});

test("same-day recorded snapshots follow planner rows when posting IDs were saved in a different order", () => {
  const date = "2026-11-20";
  const accounts = [account(1, "checking", 67554.08, "PHP"), account(2, "credit", 10824.12, "PHP"),
    account(3, "checking", 300)];
  const history = [
    [1, 2, "expense", 26487.24],
    [2, 1, "income", 44576.70],
    [3, 1, "expense", 20000],
    [4, 2, "income", 20000],
  ].map(([id, accountId, kind, amount]) => ({ id, date, accountId, kind, amount, currency: "PHP" }));
  const rows = [
    { id: "entry:income", date, completed: true, recordedInAccounts: true, matchedTransactionIds: [2] },
    { id: "entry:payment", date, completed: true, recordedInAccounts: true, matchedTransactionIds: [3, 4] },
    { id: "entry:fill", date, completed: true, recordedInAccounts: true, matchedTransactionIds: [1] },
  ];
  const before = structuredClone({ accounts, rows, history });
  const result = withLivePlannerAccountSnapshots({ accounts, rows, today: date, historyTransactions: history,
    historyFrom: date, historyThrough: date, historyComplete: true });
  assert.deepEqual(result.map((row) => row.accountBalanceSnapshot.map((item) => item.balance)), [
    [87554.08, 4336.88, 300],
    [67554.08, -15663.12, 300],
    [67554.08, 10824.12, 300],
  ]);
  assert.ok(result.every((row) => row.accountBalanceSnapshotKind === "recorded"));
  assert.deepEqual(filterLivePlannerRows(result, { startDate: date, endDate: date }), result);
  assert.deepEqual({ accounts, rows, history }, before, "snapshot ordering cannot change saved or bank balances");
});

test("saved row order moves a complete native transfer together and keeps future and missing-history balances honest", () => {
  const date = "2026-11-20";
  const accounts = [account(1, "checking", 950), account(2, "savings", 100), account(3, "credit", 230)];
  const history = [[1, 1, "expense", 100], [2, 2, "income", 100], [3, 1, "income", 50], [4, 3, "expense", 30]]
    .map(([id, accountId, kind, amount]) => ({ id, date, accountId, kind, amount, currency: "USD" }));
  const rows = [
    { id: "entry:transfer", date, completed: true, recordedInAccounts: true, matchedTransactionIds: [1, 2] },
    { id: "transaction:3", completionKey: "entry:income", date, source: "transaction", transactionId: 3, completed: true },
    { id: "entry:charge", date, completed: true, recordedInAccounts: true, matchedTransactionIds: [4] },
    flow("future", "2026-11-21", [movement(1, -25)]),
  ];
  const plan = { rowOrder: [{ date, rowIds: ["entry:charge", "entry:income", "entry:transfer"] }] };
  const input = { accounts, rows, plan, history };
  const before = structuredClone(input);
  const ordered = orderPlanRows(rows, plan);
  const options = { accounts, rows: ordered, today: date, historyTransactions: history,
    historyFrom: date, historyThrough: date, historyComplete: true };
  const result = withLivePlannerAccountSnapshots(options);
  assert.deepEqual(result.map((row) => row.accountBalanceSnapshot.map((item) => item.balance)),
    [[1000, 0, 230], [1050, 0, 230], [950, 100, 230], [925, 100, 230]]);
  assert.deepEqual(result.map((row) => row.accountBalanceSnapshotKind), ["recorded", "recorded", "recorded", "projected"]);
  assert.deepEqual(result[2].matchedTransactionIds, [1, 2], "both actual transfer legs remain owned by the one moved row");
  const summary = getLivePlannerAnalytics({ accounts, rows: ordered, today: date, range: { startDate: date, endDate: "2026-11-21" } });
  assert.equal(summary.assets.USD.current, 1050);
  assert.equal(summary.assets.USD.projected, 1025);
  const incomplete = withLivePlannerAccountSnapshots({ ...options, historyComplete: false });
  assert.ok(incomplete.slice(0, 3).every((row) => row.accountBalanceSnapshotKind === "unavailable"));
  assert.deepEqual(incomplete[3].accountBalanceSnapshot.map((item) => item.balance), [925, 100, 230]);
  assert.deepEqual(input, before);
});

test("November 20 Done balances anchor to reported bank 1252.13 without losing remaining future plans", () => {
  const date = "2026-11-20";
  const accounts = [{ ...account(1, "checking", 1252.13), isLinked: true }];
  const history = [
    { id: 1, date: "2026-11-19", accountId: 1, kind: "income", amount: 100, currency: "USD" },
    { id: 2, date, accountId: 1, kind: "expense", amount: 50, currency: "USD" },
  ];
  const rows = [
    { id: "transaction:1", date: "2026-11-19", source: "transaction", transactionId: 1, completed: true },
    flow("unrecorded-today", date, [movement(1, -100)]),
    { id: "transaction:2", date, source: "transaction", transactionId: 2, completed: true },
    flow("future", "2026-11-21", [movement(1, -25)]),
  ];
  const input = { accounts, rows, today: date, historyTransactions: history,
    historyFrom: "2026-11-19", historyThrough: date, historyComplete: true };
  const before = structuredClone(input);
  const result = withLivePlannerAccountSnapshots(input);
  assert.deepEqual(result.map((row) => row.accountBalanceSnapshot[0].balance), [1302.13, 1202.13, 1252.13, 1127.13]);
  assert.deepEqual(result.map((row) => row.projectedBalanceUsd), [1302.13, 1202.13, 1252.13, 1127.13]);
  assert.deepEqual(result.map((row) => row.accountBalanceSnapshotKind), ["recorded", "projected", "recorded", "projected"]);
  assert.doesNotMatch(result[2].accountBalanceSnapshotNote, /including earlier planned/);
  const summary = getLivePlannerAnalytics({ ...input, range: { startDate: "2026-11-19", endDate: "2026-11-21" } });
  assert.equal(summary.assets.USD.current, 1252.13);
  assert.equal(summary.assets.USD.projected, 1127.13, "the unrecorded 100 and future 25 remain projected exactly once");
  assert.deepEqual(input, before);
});

test("a saved November 20 Done receipt awaiting a bank match still closes at reported 1252.13", () => {
  const date = "2026-11-20";
  for (const status of [{ awaitingBankSync: true }, { plan_provisional: 1 }]) {
    const accounts = [{ ...account(1, "checking", 1252.13), isLinked: true }];
    const receipt = { id: 2, date, accountId: 1, kind: "expense", amount: 50, currency: "USD", planGenerated: true, ...status };
    const history = [{ id: 1, date: "2026-11-19", accountId: 1, kind: "income", amount: 100, currency: "USD" }, receipt];
    const rows = [
      { id: "transaction:1", date: "2026-11-19", source: "transaction", transactionId: 1, completed: true },
      flow("unrecorded-today", date, [movement(1, -100)]),
      { id: "entry:saved-done", date, completed: true, recordedInAccounts: true, completionSource: "plan",
        matchedTransactionIds: [2], recordedTransactions: [receipt], awaitingBankSync: true },
      flow("future", "2026-11-21", [movement(1, -25)]),
    ];
    const input = { accounts, rows, today: date, historyTransactions: history,
      historyFrom: "2026-11-19", historyThrough: date, historyComplete: true };
    const before = structuredClone(input);
    const result = withLivePlannerAccountSnapshots(input);
    assert.deepEqual(result.map((row) => row.accountBalanceSnapshot[0].balance), [1302.13, 1202.13, 1252.13, 1127.13]);
    assert.deepEqual(result.map((row) => row.accountBalanceSnapshotKind), ["recorded", "projected", "recorded", "projected"]);
    assert.equal(result[2].awaitingBankSync, true, "bank matching remains a separate status from the saved dated balance");
    assert.equal(getLivePlannerAnalytics({ ...input, range: { startDate: date, endDate: "2026-11-21" } }).assets.USD.projected,
      1127.13, "the saved Done expense is not subtracted again in future projections");
    assert.deepEqual(input, before);
  }
});

test("past bank-pending forecasts leave recorded native history unchanged and project once after their display date is restored", () => {
  const date = "2026-11-23";
  for (const [type, current, projected] of [["checking", 1000, 980], ["credit", 1.99, 21.99]]) {
    const accounts = [{ ...account(1, type, current), isLinked: true }];
    const pending = { id: 302, date: "2026-11-20", accountId: 1, kind: "expense", amount: 20,
      currency: "USD", merchant: "OPENAI", provider: "plaid", pending: true };
    const rows = [
      { id: "transaction:301", date: "2026-11-19", transactionId: 301, source: "transaction", completed: true },
      flow("entry:openai", "2026-11-20", [movement(1, -20)], { description: "OpenAI", amount: 20, currency: "USD",
        completed: false, recordedInAccounts: false, completionSource: null, bankPending: true, carriedPending: true,
        pendingOriginalDate: "2026-11-20", pendingTransactionIds: [302], pendingTransactions: [pending] }),
    ];
    const history = [{ id: 301, date: "2026-11-19", accountId: 1, kind: "expense", amount: 1.99,
      currency: "USD", merchant: "Earlier purchase", provider: "plaid" }, pending];
    const input = { accounts, rows, today: date, historyTransactions: history,
      historyFrom: "2026-11-01", historyThrough: date, historyComplete: true };
    const before = structuredClone(input);
    const snapshots = withLivePlannerAccountSnapshots(input);
    assert.deepEqual(snapshots.map((row) => row.accountBalanceSnapshot[0].balance), [current, projected]);
    assert.deepEqual(snapshots.map((row) => row.accountBalanceSnapshotKind), ["recorded", "projected"]);
    assert.equal(snapshots[1].bankPending, true);
    const summary = getLivePlannerAnalytics({ ...input, range: { startDate: "2026-11-01", endDate: "2026-11-30" } });
    const balances = type === "credit" ? summary.debt.USD : summary.assets.USD;
    assert.equal(balances.current, current);
    assert.equal(balances.projected, projected);
    assert.equal(summary.overdueCount, 0);
    const running = withLivePlannerBalances(input);
    if (type === "checking") assert.equal(running[1].projectedBalanceUsd, 980);
    assert.deepEqual(input, before);
  }
});

test("recorded bank and manual card rows exclude forecasts while later projections keep both outstanding legs", () => {
  const date = "2026-11-20";
  const accounts = [{ ...account(1, "checking", 1252.13), isLinked: true }, account(2, "credit", 200)];
  const history = [
    { id: 1, date, accountId: 1, kind: "expense", amount: 50, currency: "USD" },
    { id: 2, date, accountId: 2, kind: "expense", amount: 30, currency: "USD", manualPlannerSource: true },
  ];
  const rows = [
    flow("planned-cash", date, [movement(1, -100)]),
    flow("planned-card", date, [movement(2, -40, "USD", { balanceDelta: 40 })]),
    { id: "transaction:1", date, source: "transaction", transactionId: 1, completed: true },
    { id: "entry:manual-card", date, completed: true, recordedInAccounts: true, matchedTransactionIds: [2] },
    flow("future", "2026-11-21", [movement(1, -25), movement(2, -10, "USD", { balanceDelta: 10 })]),
  ];
  const input = { accounts, rows, today: date, historyTransactions: history,
    historyFrom: date, historyThrough: date, historyComplete: true };
  const result = withLivePlannerAccountSnapshots(input);
  assert.deepEqual(result.map((row) => row.accountBalanceSnapshot.map((item) => item.balance)), [
    [1202.13, 170], [1202.13, 210], [1252.13, 170], [1252.13, 200], [1127.13, 250],
  ]);
  assert.deepEqual(result.map((row) => row.accountBalanceSnapshotKind), ["projected", "projected", "recorded", "recorded", "projected"]);
  const summary = getLivePlannerAnalytics({ ...input, range: { startDate: date, endDate: "2026-11-21" } });
  assert.equal(summary.assets.USD.projected, 1127.13);
  assert.equal(summary.debt.USD.projected, 250);
});

test("table running snapshots carry earlier plans across today's recorded rows without replaying a posted conversion leg", () => {
  const date = "2026-11-20";
  const accounts = [account(1, "checking", 1000), account(2, "savings", 50), account(3, "savings", 100),
    account(4, "credit", 20), account(5, "checking", 5000, "PHP"), account(6, "credit", 110, "PHP")];
  const history = [
    { id: 1, date, accountId: 5, kind: "income", amount: 2000, currency: "PHP" },
    { id: 2, date, accountId: 5, kind: "expense", amount: 3000, currency: "PHP" },
    { id: 3, date, accountId: 6, kind: "expense", amount: 10, currency: "PHP" },
  ];
  const rows = [
    flow("salary", date, [movement(1, 100)], { kind: "income" }),
    flow("conversion", date, [movement(1, -50)], { kind: "conversion", matchedTransactionIds: [1],
      recordedTransactions: [{ transactionId: 1, accountId: 5, date }], completed: false }),
    flow("reserve", date, [movement(1, -10), movement(3, 10)], { kind: "transfer" }),
    flow("savings", date, [movement(1, -50), movement(2, 50)], { kind: "transfer" }),
    flow("card-charge", date, [movement(4, -5, "USD", { balanceDelta: 5 })]),
    flow("carried-card-due", date, [movement(5, -40, "PHP"), movement(6, 40, "PHP", { balanceDelta: -40 })],
      { source: "creditCardDue", currency: "PHP", amount: 40, creditAccountId: 6, carriedPayment: true }),
    { id: "entry:house", date, completed: true, recordedInAccounts: true, matchedTransactionIds: [2] },
    { id: "entry:fill", date, completed: true, recordedInAccounts: true, matchedTransactionIds: [3] },
    flow("future-income", "2026-11-21", [movement(1, 10)], { kind: "income" }),
  ];
  const input = { accounts, rows, today: date, historyTransactions: history,
    historyFrom: date, historyThrough: date, historyComplete: true, includePlannedInRecordedSnapshots: true };
  const before = structuredClone(input);
  const result = withLivePlannerAccountSnapshots(input);
  const balances = (id) => result.map((row) => row.accountBalanceSnapshot.find((item) => item.accountId === id).balance);
  assert.deepEqual(balances(1), [1100, 1050, 1040, 990, 990, 990, 990, 990, 1000]);
  assert.deepEqual(balances(2), [50, 50, 50, 100, 100, 100, 100, 100, 100]);
  assert.deepEqual(balances(3), [100, 100, 110, 110, 110, 110, 110, 110, 110]);
  assert.deepEqual(balances(4), [20, 20, 20, 20, 25, 25, 25, 25, 25]);
  assert.deepEqual(balances(5), [6000, 8000, 8000, 8000, 8000, 7960, 4960, 4960, 4960],
    "the conversion's posted PHP receipt is applied once and the recorded house debit still changes the running balance by exactly 3000");
  assert.deepEqual(balances(6), [100, 100, 100, 100, 100, 60, 60, 70, 70]);
  assert.deepEqual(result.slice(6, 8).map((row) => row.recordedAccountBalanceSnapshot.map((item) => item.balance)), [
    [1000, 50, 100, 20, 5000, 100], [1000, 50, 100, 20, 5000, 110],
  ], "dated actual account anchors remain available separately from the table projection");
  assert.ok(result.slice(6, 8).every((row) => row.accountBalanceSnapshotKind === "projected" && row.completed));
  assert.match(result[6].accountBalanceSnapshotNote, /earlier planned movements/);
  assert.deepEqual(result.map((row) => row.projectedBalanceUsd), [1250, 1200, 1200, 1200, 1200, 1200, 1200, 1200, 1210]);
  assert.deepEqual(result.map((row) => row.projectedBalancePhp), balances(5));
  const exact = withLivePlannerAccountSnapshots({ ...input, includePlannedInRecordedSnapshots: false });
  assert.deepEqual(exact.slice(6, 8).map((row) => row.accountBalanceSnapshot), result.slice(6, 8).map((row) => row.recordedAccountBalanceSnapshot));
  const later = withLivePlannerAccountSnapshots({ ...input, today: "2026-11-21", historyThrough: "2026-11-21" });
  assert.deepEqual(later.slice(6, 8).map((row) => row.accountBalanceSnapshot), exact.slice(6, 8).map((row) => row.accountBalanceSnapshot),
    "past recorded dates never inherit today's display projections");
  const incomplete = withLivePlannerAccountSnapshots({ ...input, historyComplete: false });
  assert.equal(incomplete[6].accountBalanceSnapshotKind, "unavailable");
  assert.equal(incomplete[6].recordedAccountBalanceSnapshot, undefined);
  const unknown = withLivePlannerAccountSnapshots({ ...input, accounts: [...accounts, account(7, "savings", null)] });
  assert.equal(unknown[6].accountBalanceSnapshot.find((item) => item.accountId === 7).balance, null);
  assert.equal(unknown[6].projectedBalanceUsd, null);
  const summary = getLivePlannerAnalytics({ ...input, range: { startDate: date, endDate: "2026-11-21" } });
  assert.equal(summary.assets.USD.current, 1150);
  assert.equal(summary.assets.PHP.current, 5000);
  assert.equal(summary.assets.USD.projected, result.at(-1).projectedBalanceUsd);
  assert.equal(summary.assets.PHP.projected, result.at(-1).projectedBalancePhp);
  assert.equal(summary.debt.USD.projected, balances(4).at(-1));
  assert.equal(summary.debt.PHP.projected, balances(6).at(-1));
  assert.deepEqual(input, before);
});

test("an older displayed pending charge carries into today's running recorded snapshot once", () => {
  const date = "2026-11-20";
  const accounts = [account(1, "checking", 100), account(2, "credit", 20)];
  const rows = [
    flow("pending-card", "2026-11-19", [movement(2, -10, "USD", { balanceDelta: 10 })], { bankPending: true }),
    flow("planned-cash", date, [movement(1, -20)]),
    { id: "transaction:1", date, source: "transaction", transactionId: 1, completed: true },
    flow("future-cash", "2026-11-21", [movement(1, -10)]),
  ];
  const input = { accounts, rows, today: date, historyTransactions: [
    { id: 1, date, accountId: 1, kind: "expense", amount: 5, currency: "USD" },
  ], historyFrom: date, historyThrough: date, historyComplete: true, includePlannedInRecordedSnapshots: true };
  const result = withLivePlannerAccountSnapshots(input);
  assert.deepEqual(result.slice(1).map((row) => row.accountBalanceSnapshot.map((item) => item.balance)), [
    [85, 30], [80, 30], [70, 30],
  ]);
  assert.deepEqual(result[2].recordedAccountBalanceSnapshot.map((item) => item.balance), [100, 20]);
  assert.equal(getLivePlannerAnalytics({ ...input, range: { startDate: date, endDate: "2026-11-21" } }).debt.USD.projected, 30);
});

test("partial today rows keep forecasts while fully recorded rows retain their actual balances", () => {
  const date = "2026-11-20";
  const accounts = [account(1, "checking", 67554.08, "PHP"), account(2, "credit", 10824.12, "PHP"), account(3, "cash", 100)];
  const history = [
    { id: 1, date, accountId: 2, kind: "expense", amount: 26487.24, currency: "PHP" },
    { id: 2, date, accountId: 2, kind: "income", amount: 20000, currency: "PHP" },
  ];
  const rows = [
    flow("income", date, [movement(1, 44576.70, "PHP")], { kind: "income" }),
    ...[1, 2, 3].map((id) => flow(`bill:${id}`, date, [movement(3, -1)])),
    flow("payment", date, [movement(1, -20000, "PHP")], { kind: "transfer", matchedTransactionIds: [2],
      recordedTransactions: [{ transactionId: 2, date, accountId: 2 }], completed: false }),
    flow("fill", date, [], { completed: true, recordedInAccounts: true, matchedTransactionIds: [1] }),
    flow("future", "2026-11-21", [movement(1, -100, "PHP")]),
  ];
  const before = structuredClone({ accounts, rows, history });
  const result = withLivePlannerAccountSnapshots({ accounts, rows, today: date, historyTransactions: history,
    historyFrom: date, historyThrough: date, historyComplete: true });
  const balances = (accountId) => result.map((row) => row.accountBalanceSnapshot.find((item) => item.accountId === accountId).balance);
  assert.deepEqual(balances(2), [4336.88, 4336.88, 4336.88, 4336.88, -15663.12, 10824.12, 10824.12]);
  assert.deepEqual(balances(1), [112130.78, 112130.78, 112130.78, 112130.78, 92130.78, 67554.08, 92030.78]);
  assert.deepEqual(balances(3), [100, 99, 98, 97, 97, 100, 97]);
  assert.deepEqual(result.map((row) => row.projectedBalancePhp), balances(1), "collapsed totals use the same display timeline");
  assert.deepEqual(result.map((row) => row.projectedBalanceUsd), balances(3));
  assert.deepEqual(result.map((row) => row.accountBalanceSnapshotKind),
    ["projected", "projected", "projected", "projected", "projected", "recorded", "projected"]);
  assert.equal(result[4].completed, false, "the partially recorded transfer keeps its outstanding funding projection");
  assert.equal(result[5].completed, true, "display provenance cannot change completion status");
  const analytics = getLivePlannerAnalytics({ accounts, rows, today: date, range: { startDate: date, endDate: "2026-11-21" } });
  assert.equal(analytics.assets.PHP.current, 67554.08);
  assert.equal(analytics.assets.PHP.projected, balances(1).at(-1));
  assert.equal(analytics.debt.PHP.current, 10824.12);
  assert.equal(analytics.debt.PHP.projected, balances(2).at(-1));
  assert.deepEqual({ accounts, rows, history }, before);
});

test("saved linked and manual receipts reconstruct the dated closing balance while plans remain separate", () => {
  const date = "2026-11-20";
  for (const flag of [{ awaitingBankSync: true }, { plan_provisional: 1 }]) {
    const accounts = [{ ...account(1, "checking", 1000), isLinked: true }, account(2, "savings", 250),
      { ...account(3, "checking", 300, "PHP"), isLinked: true }];
    const bankIncome = { id: 1, date, accountId: 1, kind: "income", amount: 100, currency: "USD" };
    const bankDebit = { id: 2, date, accountId: 1, kind: "expense", amount: 50, currency: "USD", ...flag };
    const manualCredit = { id: 3, date, accountId: 2, kind: "income", amount: 50, currency: "USD",
      manualPlannerSource: true, awaitingBankSync: true };
    const history = [bankIncome, bankDebit, manualCredit];
    const rows = [
      flow("forecast-before", date, [movement(1, -20)]),
      { id: "transaction:1", date, source: "transaction", transactionId: 1, completed: true },
      { id: "entry:transfer", date, kind: "transfer", completed: true, recordedInAccounts: true, awaitingBankSync: true,
        matchedTransactionIds: [2, 3], recordedTransactions: [bankDebit, manualCredit] },
      flow("future", "2026-11-21", [movement(1, -10)]),
    ];
    const input = { accounts, rows, today: date, historyTransactions: history,
      historyFrom: date, historyThrough: date, historyComplete: true };
    const before = structuredClone(input);
    const result = withLivePlannerAccountSnapshots(input);
    assert.deepEqual(result.map((row) => row.accountBalanceSnapshot.map((item) => item.balance)),
      [[930, 200, 300], [1050, 200, 300], [1000, 250, 300], [970, 250, 300]]);
    assert.deepEqual(result.map((row) => row.projectedBalanceUsd), [1130, 1250, 1250, 1220]);
    assert.ok(result.every((row) => row.projectedBalancePhp === 300));
    assert.deepEqual(result.map((row) => row.accountBalanceSnapshotKind), ["projected", "recorded", "recorded", "projected"]);
    assert.match(result[2].accountBalanceSnapshotNote, /Reconstructed/);
    const summary = getLivePlannerAnalytics({ ...input, range: { startDate: date, endDate: "2026-11-21" } });
    assert.equal(summary.assets.USD.current, 1250, "the provider baseline and the manual actual remain authoritative");
    assert.equal(summary.assets.USD.projected, 1220, "future flows start from the reported bank value once");
    assert.deepEqual(input, before);
  }
});

test("a saved Done row with a genuinely missing receipt stays unavailable even when it is awaiting a bank match", () => {
  const date = "2026-11-20";
  const accounts = [{ ...account(1, "checking", 1000), balanceSource: "bank" }, account(2, "cash", 250)];
  const history = [{ id: 1, date, accountId: 1, kind: "income", amount: 100, currency: "USD" }];
  const rows = [
    flow("before", date, [movement(1, -20)]),
    { id: "transaction:1", date, source: "transaction", transactionId: 1, completed: true },
    { id: "transaction:2", date, source: "transaction", transactionId: 2, accountId: 1, kind: "expense",
      amount: 50, currency: "USD", completed: true, awaitingBankSync: true },
    flow("future", "2026-11-21", [movement(1, -10)]),
  ];
  const result = withLivePlannerAccountSnapshots({ accounts, rows, today: date, historyTransactions: history,
    historyFrom: date, historyThrough: date, historyComplete: true });
  assert.deepEqual(result.map((row) => row.accountBalanceSnapshotKind), ["unavailable", "recorded", "unavailable", "projected"]);
  assert.deepEqual(result[0].accountBalanceSnapshot.map((item) => item.balance), [null, null]);
  assert.deepEqual(result[2].accountBalanceSnapshot.map((item) => item.balance), [null, null]);
  assert.deepEqual(result[3].accountBalanceSnapshot.map((item) => item.balance), [970, 250]);
  assert.equal(result[2].completed, true, "balance provenance does not rewrite the transaction's completion state");
});

test("later saved receipts reconstruct earlier dated rows before and after a bank match", () => {
  const date = "2026-11-20";
  const income = { id: 1, date, accountId: 1, kind: "income", amount: 100, currency: "USD" };
  const localDebit = { id: 2, date, accountId: 1, kind: "expense", amount: 50, currency: "USD", awaitingBankSync: true };
  const rows = [{ id: "transaction:1", date, source: "transaction", transactionId: 1, completed: true },
    flow("future", "2026-11-21", [movement(1, -10)])];
  const input = { rows, today: date, historyFrom: date, historyThrough: date, historyComplete: true };
  const unconfirmed = withLivePlannerAccountSnapshots({ ...input, accounts: [{ ...account(1, "checking", 1000), isLinked: true }],
    historyTransactions: [income, localDebit] });
  assert.deepEqual(unconfirmed.map((row) => row.accountBalanceSnapshot[0].balance), [1050, 990]);
  const imported = withLivePlannerAccountSnapshots({ ...input, accounts: [{ ...account(1, "checking", 950), isLinked: true }],
    historyTransactions: [income, { ...localDebit, awaitingBankSync: false, provider: "plaid", planGenerated: false }] });
  assert.deepEqual(imported.map((row) => row.accountBalanceSnapshot[0].balance), [1000, 940],
    "the updated bank closing balance remains the dated anchor after a bank match");
});

test("an imported bank receipt overrides stale provisional row metadata after reconciliation", () => {
  const date = "2026-11-20";
  const accounts = [{ ...account(1, "checking", 950), isLinked: true }];
  const history = [{ id: 1, date, accountId: 1, kind: "expense", amount: 50, currency: "USD", awaitingBankSync: false }];
  const rows = [{ id: "transaction:1", date, source: "transaction", transactionId: 1, accountId: 1,
    completed: true, awaitingBankSync: true }, flow("future", "2026-11-21", [movement(1, -10)])];
  const result = withLivePlannerAccountSnapshots({ accounts, rows, today: date, historyTransactions: history,
    historyFrom: date, historyThrough: date, historyComplete: true });
  assert.deepEqual(result.map((row) => row.accountBalanceSnapshot[0].balance), [950, 940]);
  assert.equal(result[0].accountBalanceSnapshotKind, "recorded");
});

test("saved card charges and payments reconstruct their closing balances regardless of bank match status", () => {
  const date = "2026-11-20";
  for (const kind of ["expense", "income"]) {
    const accounts = [{ ...account(1, "credit", 500), isLinked: true }, account(2, "credit", 100)];
    const history = [
      { id: 1, date, accountId: 1, kind, amount: 40, currency: "USD", awaitingBankSync: true },
      { id: 2, date, accountId: 2, kind: "expense", amount: 20, currency: "USD", awaitingBankSync: true, manualPlannerSource: true },
      { id: 3, date, accountId: 1, kind: "expense", amount: 10, currency: "USD", provider: "plaid" },
    ];
    const rows = [
      { id: "transaction:2", date, source: "transaction", transactionId: 2, completed: true },
      { id: "transaction:1", date, source: "transaction", transactionId: 1, completed: true },
      { id: "transaction:3", date, source: "transaction", transactionId: 3, completed: true },
      flow("future-charge", "2026-11-21", [movement(1, -30, "USD", { balanceDelta: 30 })]),
    ];
    const input = { accounts, rows, today: date, historyTransactions: history,
      historyFrom: date, historyThrough: date, historyComplete: true };
    const result = withLivePlannerAccountSnapshots(input);
    assert.deepEqual(result.map((row) => row.accountBalanceSnapshot.map((item) => item.balance)),
      [[kind === "expense" ? 450 : 530, 100], [490, 100], [500, 100], [530, 100]]);
    const summary = getLivePlannerAnalytics({ ...input, range: { startDate: date, endDate: "2026-11-21" } });
    assert.equal(summary.debt.USD.current, 600);
    assert.equal(summary.debt.USD.projected, 630);
  }
});

test("today forecasts preserve hidden actual slots without changing recorded row anchors", () => {
  const date = "2026-11-20";
  const accounts = [account(1, "checking", 85)];
  const history = [
    { id: 1, date, accountId: 1, kind: "income", amount: 10, currency: "USD" },
    { id: 2, date, accountId: 1, kind: "expense", amount: 5, currency: "USD" },
    { id: 3, date, accountId: 1, kind: "expense", amount: 20, currency: "USD" },
  ];
  const rows = [
    flow("before", date, [movement(1, -2)]),
    { id: "entry:first", date, completed: true, recordedInAccounts: true, matchedTransactionIds: [3] },
    flow("between", date, [movement(1, 3)]),
    { id: "entry:last", date, completed: true, recordedInAccounts: true, matchedTransactionIds: [1] },
    flow("after", date, [movement(1, -4)]),
  ];
  const result = withLivePlannerAccountSnapshots({ accounts, rows, today: date, historyTransactions: history,
    historyFrom: date, historyThrough: date, historyComplete: true });
  assert.deepEqual(result.map((row) => row.accountBalanceSnapshot[0].balance), [98, 80, 76, 85, 82]);
  assert.deepEqual(result.map((row) => row.projectedBalanceUsd), [98, 80, 76, 85, 82]);
  assert.deepEqual(result.map((row) => row.accountBalanceSnapshotKind), ["projected", "recorded", "projected", "recorded", "projected"]);
  assert.equal(getLivePlannerAnalytics({ accounts, rows, today: date, range: { startDate: date, endDate: date } }).assets.USD.projected, 82);
});

test("incomplete today receipt history cannot seed earlier planned rows with a closing balance", () => {
  const date = "2026-11-20";
  const accounts = [account(1, "checking", 90)];
  const history = [{ id: 1, date, accountId: 1, kind: "expense", amount: 10, currency: "USD" }];
  const rows = [
    flow("planned", date, [movement(1, -5)]),
    { id: "transaction:1", date, source: "transaction", transactionId: 1, completed: true },
    flow("future", "2026-11-21", [movement(1, 2)]),
  ];
  const input = { accounts, rows, today: date, historyTransactions: history, historyFrom: date, historyThrough: date, historyComplete: true };
  for (const change of [{ historyComplete: false }, { historyTransactions: [] }, { historyThrough: "2026-11-19" }, { historyFrom: "2026-11-21" }]) {
    const result = withLivePlannerAccountSnapshots({ ...input, ...change });
    assert.deepEqual(result.map((row) => row.accountBalanceSnapshot[0].balance), [null, null, 87]);
    assert.deepEqual(result.map((row) => row.accountBalanceSnapshotKind), ["unavailable", "unavailable", "projected"]);
    assert.equal(result[0].projectedBalanceUsd, null);
  }
  const forecastsOnly = withLivePlannerAccountSnapshots({ accounts, rows: [rows[0]], today: date });
  assert.equal(forecastsOnly[0].accountBalanceSnapshot[0].balance, 85, "a forecast without a same-day recorded row still starts from current funds");
});

test("partial transfers with earlier actual legs keep those native movements on their actual dates", () => {
  const date = "2026-11-20";
  const accounts = [account(1, "checking", 85), account(2, "savings", 0)];
  const history = [
    { id: 1, date: "2026-11-18", accountId: 1, kind: "expense", amount: 20, currency: "USD" },
    { id: 2, date: "2026-11-19", accountId: 1, kind: "income", amount: 5, currency: "USD" },
  ];
  const rows = [
    { id: "transaction:2", date: "2026-11-19", source: "transaction", transactionId: 2, completed: true },
    flow("income", date, [movement(1, 10)]),
    flow("transfer", date, [movement(2, 20)], { kind: "transfer", matchedTransactionIds: [1],
      recordedTransactions: [{ transactionId: 1, date: "2026-11-18", accountId: 1 }], completed: false }),
    flow("future", "2026-11-21", [movement(1, -5)]),
  ];
  const input = { accounts, rows, today: date, historyTransactions: history,
    historyFrom: "2026-11-18", historyThrough: date, historyComplete: true };
  const result = withLivePlannerAccountSnapshots(input);
  assert.deepEqual(result.map((row) => row.accountBalanceSnapshot.map((item) => item.balance)), [[85, 0], [95, 0], [95, 20], [90, 20]]);
  const visibleRange = { startDate: date, endDate: "2026-11-21" };
  assert.deepEqual(withLivePlannerAccountSnapshots({ ...input, rows: filterLivePlannerRows(rows, visibleRange) }),
    filterLivePlannerRows(result, visibleRange));
  const analytics = getLivePlannerAnalytics({ accounts, rows, today: date, range: visibleRange });
  assert.equal(analytics.assets.USD.projected, 110);
  assert.equal(result.at(-1).projectedBalanceUsd, 110);
});

test("statement payment references do not claim the same actual movements as their visible payment rows", () => {
  const date = "2026-11-20";
  const accounts = [account(1, "checking", 800), account(2, "credit", 300)];
  const history = [
    { id: 1, date, accountId: 1, kind: "expense", amount: 200, currency: "USD" },
    { id: 2, date, accountId: 2, kind: "income", amount: 200, currency: "USD" },
  ];
  const rows = [
    { id: "transaction:2", date, source: "transaction", transactionId: 2, completed: true },
    { id: "due:paid", date, source: "creditCardDue", amount: 0, completed: true, completionSource: "transaction",
      matchedTransactionIds: [2, 1], paymentTransactionIds: [2, 1] },
    { id: "transaction:1", date, source: "transaction", transactionId: 1, completed: true },
    flow("due:remaining", "2026-11-21", [movement(1, -50), movement(2, 50, "USD", { balanceDelta: -50 })],
      { source: "creditCardDue", creditAccountId: 2, amount: 50, matchedTransactionIds: [2, 1] }),
    { id: "due:future-paid", date: "2026-11-22", source: "creditCardDue", amount: 0, completed: true,
      completionSource: "transaction", matchedTransactionIds: [2, 1] },
  ];
  const result = withLivePlannerAccountSnapshots({ accounts, rows, today: date, historyTransactions: history,
    historyFrom: date, historyThrough: date, historyComplete: true });
  assert.deepEqual(result.map((row) => row.accountBalanceSnapshot.map((item) => item.balance)),
    [[1000, 300], [1000, 300], [800, 300], [750, 250], [750, 250]]);
  assert.deepEqual(result.map((row) => row.accountBalanceSnapshotKind), ["recorded", "recorded", "recorded", "projected", "projected"]);
});

test("reordering planner events preserves hidden same-day slots and reverses later hidden dates", () => {
  const date = "2026-11-20";
  const accounts = [account(1, "checking", 92)];
  const history = [
    { id: 1, date, accountId: 1, kind: "income", amount: 10, currency: "USD" },
    { id: 2, date, accountId: 1, kind: "expense", amount: 5, currency: "USD" },
    { id: 3, date, accountId: 1, kind: "expense", amount: 20, currency: "USD" },
    { id: 4, date: "2026-11-21", accountId: 1, kind: "income", amount: 7, currency: "USD" },
  ];
  const rows = [
    { id: "entry:first", date, completed: true, recordedInAccounts: true, matchedTransactionIds: [3] },
    { id: "entry:last", date, completed: true, recordedInAccounts: true, matchedTransactionIds: [1] },
  ];
  const result = withLivePlannerAccountSnapshots({ accounts, rows, today: "2026-11-21", historyTransactions: history,
    historyFrom: date, historyThrough: "2026-11-21", historyComplete: true });
  assert.deepEqual(result.map((row) => row.accountBalanceSnapshot[0].balance), [80, 85]);
  assert.equal(accounts[0].nativeCurrentBalance, 92, "later independent receipts remain in the current balance");
});

test("multi-day transfer receipts retain actual dates and snapshot after the final leg", () => {
  const accounts = [account(1, "checking", 90), account(2, "savings", 30)];
  const history = [
    [1, "2026-11-18", 1, "expense", 20],
    [2, "2026-11-19", 1, "expense", 5],
    [3, "2026-11-20", 1, "income", 10],
    [4, "2026-11-20", 2, "income", 20],
    [5, "2026-11-20", 2, "income", 10],
    [6, "2026-11-21", 1, "income", 5],
  ].map(([id, date, accountId, kind, amount]) => ({ id, date, accountId, kind, amount, currency: "USD" }));
  const rows = [
    { id: "transaction:2", date: "2026-11-19", source: "transaction", transactionId: 2, completed: true },
    { id: "entry:transfer", date: "2026-11-20", recordedInAccounts: true, completed: true, matchedTransactionIds: [1, 4] },
  ];
  const input = { accounts, rows, today: "2026-11-21", historyTransactions: history,
    historyFrom: "2026-11-18", historyThrough: "2026-11-21", historyComplete: true };
  const result = withLivePlannerAccountSnapshots(input);
  assert.deepEqual(result.map((row) => row.accountBalanceSnapshot.map((item) => item.balance)), [[75, 0], [85, 20]],
    "the Nov 19 row includes the Nov 18 debit even though its paired row is on Nov 20");
  const visibleRange = { startDate: "2026-11-20", endDate: "2026-11-20" };
  assert.deepEqual(withLivePlannerAccountSnapshots({ ...input, rows: filterLivePlannerRows(rows, visibleRange) }),
    filterLivePlannerRows(result, visibleRange), "hiding an earlier date cannot change the transfer snapshot");
  const incomplete = withLivePlannerAccountSnapshots({ ...input, historyFrom: "2026-11-19" });
  assert.equal(incomplete[1].accountBalanceSnapshotKind, "unavailable", "coverage must include every paired receipt date");
  assert.deepEqual(incomplete[1].accountBalanceSnapshot.map((item) => item.balance), [null, null]);
});

test("an earlier conversion credit stays ahead of spending when its funding debit posts on a later date", () => {
  const accounts = [account(1, "checking", 308.26), account(34, "savings", 10646.06, "PHP")];
  const history = [
    { id: 34884, date: "2026-12-04", accountId: 34, kind: "income", amount: 31540, currency: "PHP" },
    { id: 34888, date: "2026-12-04", accountId: 34, kind: "expense", amount: 20000, currency: "PHP" },
    { id: 57036, date: "2026-12-05", accountId: 34, kind: "expense", amount: 8000, currency: "PHP" },
    { id: 74658, date: "2026-12-07", accountId: 34, kind: "expense", amount: 2393.94, currency: "PHP" },
    { id: 97365, date: "2026-12-07", accountId: 1, kind: "expense", amount: 500, currency: "USD" },
  ];
  const rows = [
    { id: "transaction:34888", date: "2026-12-04", source: "transaction", transactionId: 34888, completed: true },
    { id: "transaction:57036", date: "2026-12-05", source: "transaction", transactionId: 57036, completed: true },
    { id: "entry:conversion", date: "2026-12-07", kind: "conversion", source: "manual", completed: true,
      completionSource: "transaction", matchedTransactionIds: [34884, 97365] },
    { id: "transaction:74658", date: "2026-12-07", source: "transaction", transactionId: 74658, completed: true },
  ];
  const input = { accounts, rows, today: "2026-12-12", historyTransactions: history,
    historyFrom: "2026-12-01", historyThrough: "2026-12-12", historyComplete: true };
  const before = structuredClone(input);
  const result = withLivePlannerAccountSnapshots(input);
  const values = (snapshots) => snapshots.map((row) => row.accountBalanceSnapshot.map((account) => account.balance));
  assert.deepEqual(values(result), [[808.26, 21040], [808.26, 13040], [308.26, 13040], [308.26, 10646.06]]);
  assert.deepEqual(values(withLivePlannerAccountSnapshots({ ...input, rows: rows.slice(0, 2) })), values(result).slice(0, 2),
    "showing the later conversion cannot move its earlier receipt behind the spending it funded");
  assert.deepEqual(values(withLivePlannerAccountSnapshots({ ...input, rows: rows.slice(1) })), values(result).slice(1));
  assert.deepEqual(input, before, "reconstruction preserves actual ledger dates and balances");
});

test("rows claiming the same receipt stay unavailable without replaying shared history twice", () => {
  const date = "2026-11-20";
  const accounts = [account(1, "checking", 75)];
  const history = [
    { id: 1, date, accountId: 1, kind: "expense", amount: 10, currency: "USD" },
    { id: 2, date, accountId: 1, kind: "expense", amount: 20, currency: "USD" },
    { id: 3, date, accountId: 1, kind: "income", amount: 5, currency: "USD" },
  ];
  const rows = [
    { id: "entry:first", date, recordedInAccounts: true, completed: true, matchedTransactionIds: [1] },
    { id: "entry:duplicate", date, recordedInAccounts: true, completed: true, matchedTransactionIds: [1, 2] },
    { id: "transaction:3", date, source: "transaction", transactionId: 3, completed: true },
  ];
  const result = withLivePlannerAccountSnapshots({ accounts, rows, today: date, historyTransactions: history,
    historyFrom: date, historyThrough: date, historyComplete: true });
  assert.deepEqual(result.map((row) => row.accountBalanceSnapshotKind), ["unavailable", "unavailable", "recorded"]);
  assert.deepEqual(result.map((row) => row.accountBalanceSnapshot[0].balance), [null, null, 75]);
});

test("each future row snapshots all native accounts without replaying recorded movements", () => {
  const accounts = [account(1, "checking", 1000), account(2, "savings", 500), account(3, "credit", 300), account(4, "cash", 0, "PHP")];
  const rows = [
    flow("posted", today, [movement(1, -10, "USD", { recordedDate: today })], { completed: true, source: "transaction", transactionId: 9 }),
    flow("transfer", "2026-11-20", [movement(1, -100), movement(2, 100)]),
    flow("charge", "2026-11-21", [movement(3, -50, "USD", { balanceDelta: 50 })]),
    flow("card-payment", "2026-11-22", [movement(1, -200), movement(3, 200, "USD", { balanceDelta: -200 })]),
  ];
  const result = withLivePlannerAccountSnapshots({ accounts, rows, today });
  const values = (index) => result[index].accountBalanceSnapshot.map((item) => item.balance);
  assert.deepEqual(values(1), [900, 600, 300, 0]);
  assert.deepEqual(values(2), [900, 600, 350, 0]);
  assert.deepEqual(values(3), [700, 600, 150, 0]);
  assert.equal(result[3].accountBalanceSnapshotKind, "projected");
  assert.deepEqual(values(0), [null, null, null, null], "missing history cannot be replaced with current values");
});

test("incomplete or missing historical coverage stays unavailable and never fabricates past balances", () => {
  const accounts = [account(1, "checking", 0)];
  const row = { id: "transaction:10", transactionId: 10, date: "2026-11-17", source: "transaction", completed: true };
  const history = [{ id: 10, date: "2026-11-17", accountId: 1, kind: "expense", amount: 10, currency: "USD" },
    { id: 11, date: "2026-11-17", accountId: 1, kind: "expense", amount: 5, currency: "USD" }];
  const input = { accounts, rows: [row], today, historyTransactions: history, historyFrom: "2026-11-17", historyThrough: today, historyComplete: true };
  assert.equal(withLivePlannerAccountSnapshots(input)[0].accountBalanceSnapshot[0].balance, 5);
  for (const change of [{ historyComplete: false }, { historyThrough: "2026-11-17" }, { historyFrom: today }, { historyTransactions: [] }]) {
    const result = withLivePlannerAccountSnapshots({ ...input, ...change })[0];
    assert.equal(result.accountBalanceSnapshotKind, "unavailable");
    assert.equal(result.accountBalanceSnapshot[0].balance, null);
  }
  const past = withLivePlannerAccountSnapshots({ accounts, today, rows: [flow("unpaid", "2026-11-01", [])] })[0];
  assert.equal(past.accountBalanceSnapshotKind, "unavailable");
});

test("expanded snapshots and the analytics summary both retain unfunded card debt", () => {
  const accounts = [account(1, "checking", 500), account(2, "credit", 300)];
  const due = flow("due", "2026-12-01", [movement(2, 100, "USD", { balanceDelta: -100 })],
    { source: "creditCardDue", amount: 100, creditAccountId: 2 });
  const unfunded = withLivePlannerAccountSnapshots({ accounts, rows: [due], today })[0];
  assert.deepEqual(unfunded.accountBalanceSnapshot.map((item) => item.balance), [500, 300]);
  const funded = { ...due, accountMovements: [movement(1, -100), ...due.accountMovements] };
  const snapshot = withLivePlannerAccountSnapshots({ accounts, rows: [funded], today })[0];
  const analytics = getLivePlannerAnalytics({ accounts, rows: [funded], today, range });
  assert.equal(snapshot.accountBalanceSnapshot[1].balance, analytics.debt.USD.projected);
  assert.equal(snapshot.accountBalanceSnapshot[0].balance, analytics.assets.USD.projected);
});
