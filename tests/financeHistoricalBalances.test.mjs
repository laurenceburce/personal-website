import test from "node:test";
import assert from "node:assert/strict";
import { withLivePlannerAccountSnapshots } from "../app/lib/financeLivePlanner.mjs";
import { buildPlanRows, withBankPendingFundingRows } from "../app/lib/financePlanner.mjs";
import { buildAccountPlan } from "../app/lib/financeAccountPlan.mjs";
import { orderPlanRows } from "../app/lib/financePlanRowOrder.mjs";

const today = "2026-12-08";
const account = (id, type, currency, nativeCurrentBalance) => ({ id, name: `Account ${id}`, type, currency, nativeCurrentBalance });
const record = (id, date, accountId, kind, amount, currency = "USD") => ({ id, date, accountId, kind, amount, currency });
const row = (transaction) => ({ id: `transaction:${transaction.id}`, transactionId: transaction.id,
  date: transaction.date, source: "transaction", kind: transaction.kind, amount: transaction.amount,
  currency: transaction.currency, accountId: transaction.accountId, completed: true });
const balances = (snapshot) => snapshot.accountBalanceSnapshot.map((account) => account.balance);

test("past rows carry existing account balances even when a planned payment has not been recorded", () => {
  const accounts = [account(1, "checking", "USD", 1400), account(2, "savings", "USD", 100),
    account(3, "savings", "PHP", 3000), account(4, "credit", "USD", 200)];
  const history = [record(1, "2026-12-03", 3, "expense", 100, "PHP"),
    record(2, "2026-12-04", 1, "income", 1000),
    record(3, "2026-12-04", 3, "expense", 200, "PHP"),
    record(4, "2026-12-06", 1, "expense", 50)];
  const overdue = { id: "entry:cebu", date: "2026-12-05", source: "manual", kind: "expense",
    description: "CEBU AIR INC", amount: 50, currency: "USD", accountId: 4,
    accountMovements: [{ accountId: 4, currency: "USD", amount: -50, balanceDelta: 50 }] };
  const rows = [row(history[0]), row(history[1]), row(history[2]), overdue, row(history[3])];
  const input = { accounts, rows, today, historyTransactions: history,
    historyFrom: "2026-12-01", historyThrough: today, historyComplete: true };
  const before = structuredClone(input);
  const snapshots = withLivePlannerAccountSnapshots(input);
  assert.deepEqual(snapshots.map(balances), [
    [450, 100, 3200, 200], [1450, 100, 3200, 200], [1450, 100, 3000, 200],
    [1450, 100, 3000, 200], [1400, 100, 3000, 200],
  ]);
  assert.equal(snapshots[3].completed, undefined, "showing a carried balance never records the overdue payment");
  assert.equal(snapshots[3].accountBalanceSnapshot[3].balance, 200, "the unpaid card charge is not applied to debt");
  assert.match(snapshots[3].accountBalanceSnapshotNote, /unrecorded|not recorded|carried/i);
  assert.deepEqual(input, before);
});

test("same-day unrecorded rows carry the balance between the surrounding recorded movements", () => {
  const date = "2026-12-04";
  const accounts = [account(1, "checking", "USD", 1400), account(2, "credit", "USD", 200)];
  const history = [record(1, date, 1, "income", 1000), record(2, date, 1, "expense", 50)];
  const unpaid = { id: "entry:unpaid", date, source: "manual", kind: "expense", amount: 70,
    currency: "USD", accountId: 2, accountMovements: [{ accountId: 2, currency: "USD", amount: -70, balanceDelta: 70 }] };
  const input = { accounts, rows: [row(history[0]), unpaid, row(history[1])], today,
    historyTransactions: history, historyFrom: date, historyThrough: today, historyComplete: true };
  const result = withLivePlannerAccountSnapshots(input);
  assert.deepEqual(result.map(balances), [[1450, 200], [1450, 200], [1400, 200]]);
  const narrow = withLivePlannerAccountSnapshots({ ...input, rows: [unpaid, row(history[1])] });
  assert.deepEqual(balances(narrow[0]), balances(result[1]), "hiding an earlier row cannot change the carried balance");
});

test("carried historical balances retain genuinely unknown accounts and unavailable history", () => {
  const date = "2026-12-05";
  const accounts = [account(1, "checking", "USD", 100), account(2, "savings", "USD", null)];
  const unpaid = { id: "entry:unpaid", date, source: "manual", kind: "expense", amount: 10, currency: "USD", accountId: 1 };
  const input = { accounts, rows: [unpaid], today, historyTransactions: [],
    historyFrom: "2026-12-01", historyThrough: today, historyComplete: true };
  assert.deepEqual(balances(withLivePlannerAccountSnapshots(input)[0]), [100, null]);
  for (const incomplete of [{ historyComplete: false }, { historyFrom: "2026-12-06" }, { historyThrough: "2026-12-07" }]) {
    const result = withLivePlannerAccountSnapshots({ ...input, ...incomplete })[0];
    assert.equal(result.accountBalanceSnapshotKind, "unavailable");
    assert.deepEqual(balances(result), [null, null]);
  }
});

test("past card authorizations carry the dated Checking balance before later bank withdrawals", () => {
  const accounts = [account(1, "checking", "USD", 1400), account(2, "credit", "USD", 200)];
  const history = [record(1, "2026-12-04", 1, "income", 1000), record(2, "2026-12-06", 1, "expense", 50)];
  const pending = { ...record(3, "2026-12-05", 2, "expense", 10), provider: "plaid", pending: true };
  const authorization = { id: "bill:railway:2026-12-05", date: pending.date, source: "bill", kind: "expense",
    accountId: 2, amount: 10, currency: "USD", bankPending: true, pendingTransactionIds: [3], pendingTransactions: [pending],
    accountMovements: [{ accountId: 2, currency: "USD", amount: -10, balanceDelta: 10 }] };
  const future = { id: "future", date: "2026-12-09", source: "manual", kind: "expense", amount: 5,
    accountId: 1, currency: "USD", accountMovements: [{ accountId: 1, currency: "USD", amount: -5 }] };
  const input = { accounts, rows: [row(history[0]), authorization, row(history[1]), future], today,
    historyTransactions: history, bankPendingTransactions: [pending],
    historyFrom: "2026-12-01", historyThrough: today, historyComplete: true };
  const before = structuredClone(input);
  const result = withLivePlannerAccountSnapshots(input);
  assert.equal(result[1].accountBalanceSnapshot[0].balance, 1450,
    "the pending card row cannot pull Checking forward to today's1400 before the later50 withdrawal");
  assert.equal(result[1].accountBalanceSnapshot[1].balance, 210, "only the pending card's own movement is projected");
  assert.equal(result[2].accountBalanceSnapshot[0].balance, 1400);
  assert.equal(result[3].accountBalanceSnapshot[0].balance, 1395);
  assert.deepEqual(input, before);
});

test("an unreflected past Checking authorization changes its dated running balance once and future funds once", () => {
  const accounts = [{ ...account(1, "checking", "USD", 1400), isLinked: true, nativeAvailableBalance: 1380 }];
  const history = [record(1, "2026-12-04", 1, "income", 1000), record(2, "2026-12-06", 1, "expense", 50)];
  const pending = { ...record(3, "2026-12-05", 1, "expense", 20), provider: "plaid", pending: true };
  const authorization = { id: "bank-pending-funding:3", date: pending.date, source: "bankPending", kind: "expense",
    accountId: 1, amount: 20, currency: "USD", bankPending: true, pendingTransactionIds: [3], pendingTransactions: [pending],
    accountMovements: [{ accountId: 1, currency: "USD", amount: -20 }] };
  const future = { id: "future", date: "2026-12-09", source: "manual", kind: "expense", amount: 5,
    accountId: 1, currency: "USD", accountMovements: [{ accountId: 1, currency: "USD", amount: -5 }] };
  const input = { accounts, rows: [row(history[0]), authorization, row(history[1]), future], today,
    historyTransactions: history, bankPendingTransactions: [pending],
    historyFrom: "2026-12-01", historyThrough: today, historyComplete: true };
  const result = withLivePlannerAccountSnapshots(input);
  assert.equal(result[1].accountBalanceSnapshot[0].balance, 1430, "the authorization uses its own dated1450 anchor");
  assert.equal(result[3].accountBalanceSnapshot[0].balance, 1375, "future projection starts at1400 and includes the20 hold once");
  assert.equal(accounts[0].nativeCurrentBalance, 1400);
  assert.equal(accounts[0].nativeAvailableBalance, 1380);
});

test("a bank balance reconciled to its known opening restores Checking across recorded, pending and overdue history", () => {
  const accounts = [{ ...account(1, "checking", "USD", 500), isLinked: true, nativeAvailableBalance: 480 },
    account(2, "savings", "PHP", 1000), account(3, "credit", "USD", 200)];
  const history = [record(1, "2026-12-03", 2, "expense", 100, "PHP"),
    record(2, "2026-12-04", 1, "income", 600), record(3, "2026-12-06", 1, "expense", 950)];
  const pending = [record(10, "2026-12-04", 1, "expense", 100),
    record(11, "2026-12-05", 1, "expense", 50), record(12, "2026-12-07", 1, "expense", 20)]
    .map((transaction) => ({ ...transaction, provider: "plaid", pending: true }));
  const reconciliation = { accountId: 1, currentBalance: 500, availableBalance: 480, pendingAmount: 170, amount: 20, asOf: today };
  const pendingRow = (transaction) => ({ id: `bank-pending-funding:${transaction.id}`, date: transaction.date,
    source: "bankPending", kind: "expense", accountId: 1, amount: transaction.amount, currency: "USD", bankPending: true,
    pendingTransactionIds: [transaction.id], pendingTransactions: [transaction], accountMovements: [], pendingBankFunding: [],
    bankPendingBalanceReconciled: true, bankPendingReconciliation: reconciliation });
  const overdue = { id: "entry:cebu", date: "2026-12-05", source: "manual", kind: "expense",
    accountId: 3, amount: 70, currency: "USD", accountMovements: [{ accountId: 3, currency: "USD", amount: -70, balanceDelta: 70 }] };
  const residual = { ...pendingRow(pending[2]), id: "bank-pending-other:1", date: today, unexplainedBankPendingFunds: true,
    pendingTransactionIds: [], pendingTransactions: [], amount: 20, accountMovements: [{ accountId: 1, currency: "USD", amount: -20 }] };
  const input = { accounts, rows: [row(history[0]), row(history[1]), pendingRow(pending[0]), pendingRow(pending[1]),
    overdue, row(history[2]), pendingRow(pending[2]), residual], today, historyTransactions: history, bankPendingTransactions: pending,
    restart: { version: 1, date: "2026-12-01", transactionId: 0,
      balances: [{ accountId: 1, currency: "USD", type: "checking", balance: 1000 }] },
    historyFrom: "2026-12-01", historyThrough: today, historyComplete: true };
  const before = structuredClone(input);
  const result = withLivePlannerAccountSnapshots(input);
  assert.deepEqual(result.map((snapshot) => snapshot.accountBalanceSnapshot[0].balance),
    [1000, 1600, 1500, 1450, 1450, 500, 500, 480]);
  assert.equal(result[4].accountBalanceSnapshot[2].balance, 200, "the overdue card purchase remains unrecorded");
  assert.equal(result[2].bankPending, true, "display reconstruction does not mark an authorization posted");
  assert.equal(result[2].accountBalanceSnapshot[0].estimated, true, "pending evidence is explicitly labeled as estimated history");
  assert.equal(accounts[0].nativeCurrentBalance, 500);
  assert.equal(accounts[0].nativeAvailableBalance, 480);
  assert.deepEqual(input, before);
});

test("a linked conversion authorization retains one logical row and its original historical Checking balance", () => {
  const accounts = [{ ...account(1, "checking", "USD", 900), isLinked: true, nativeAvailableBalance: 880 },
    account(2, "savings", "PHP", 30000)];
  const income = record(1, "2026-12-04", 1, "income", 400);
  const received = { ...record(2, "2026-12-04", 2, "income", 30000, "PHP"), planId: "live", planRowId: "entry:conversion" };
  const pending = { ...record(3, "2026-12-07", 1, "expense", 500), provider: "plaid", pending: true,
    planId: "live", planRowId: "entry:conversion" };
  const entry = { id: "conversion", date: "2026-12-04", description: "Conversion", kind: "conversion",
    fromAccountId: 1, toAccountId: 2, amount: 500, receivedAmount: 30000, currency: "USD" };
  const plan = { id: "live", startDate: "2026-12-01", endDate: today, entries: [entry], balanceMode: "live" };
  const owner = { ...entry, id: "entry:conversion", source: "manual", completed: true, completionSource: "manual",
    recordedTransactions: [received], matchedTransactionIds: [2] };
  const evidence = [income, received, pending];
  const combined = withBankPendingFundingRows(plan, [row(income), owner], accounts, evidence, { today });
  assert.equal(combined.filter((item) => item.id === owner.id).length, 1);
  assert.equal(combined.some((item) => item.id === "bank-pending-funding:3"), false,
    "a bank receipt linked to the conversion cannot create a second generic Remitly row");
  const built = buildAccountPlan(plan, { salary: {}, bills: [], allocations: [] }, 60, { accounts, rows: combined, today }).rows;
  const snapshots = withLivePlannerAccountSnapshots({ accounts, rows: built, today, historyTransactions: [income, received],
    bankPendingTransactions: evidence, historyFrom: plan.startDate, historyThrough: today, historyComplete: true,
    restart: { version: 1, date: plan.startDate, balances: [{ accountId: 1, currency: "USD", balance: 1000 }] } });
  assert.equal(snapshots.find((item) => item.id === owner.id).accountBalanceSnapshot[0].balance, 900);
  assert.equal(snapshots.find((item) => item.id === owner.id).accountBalanceSnapshot[1].balance, 30000,
    "the recorded PHP receiving credit stays counted once");
  assert.equal(snapshots.at(-1).accountBalanceSnapshot[0].balance, 880);
});

test("a complete opening-to-bank match keeps historical Checking numeric despite a stale pending feed", () => {
  const accounts = [{ ...account(1, "checking", "USD", 100), isLinked: true, nativeAvailableBalance: 100 }];
  const transaction = record(1, "2026-12-04", 1, "income", 50);
  const pending = { ...record(2, "2026-12-07", 1, "expense", 20), provider: "plaid", pending: true };
  const snapshots = withLivePlannerAccountSnapshots({ accounts, rows: [row(transaction)], today,
    historyTransactions: [transaction], bankPendingTransactions: [pending], historyFrom: "2026-12-01",
    historyThrough: today, historyComplete: true,
    restart: { version: 1, date: "2026-12-01", balances: [{ accountId: 1, currency: "USD", balance: 50 }] } });
  assert.equal(snapshots[0].accountBalanceSnapshot[0].balance, 100);
  assert.equal(snapshots[0].accountBalanceSnapshot[0].estimated, undefined,
    "a fully posted ledger needs no estimated pending history");
});

test("a paired same-day savings transfer prevents invented December 7 checking overdrafts", () => {
  const date = "2026-12-12";
  const accounts = [{ ...account(1, "checking", "USD", 165.71), isLinked: true, nativeAvailableBalance: 165.71 },
    { ...account(2, "savings", "USD", 186.06), isLinked: true, nativeAvailableBalance: 186.06 }];
  const transactions = [
    { ...record(1, "2026-12-04", 1, "income", 1009.23), merchant: "Salary" },
    { ...record(2, "2026-12-04", 1, "expense", 28.59), merchant: "Earlier cost" },
    { ...record(3, "2026-12-04", 1, "expense", 199.87), merchant: "Earlier payment" },
    { ...record(4, "2026-12-07", 1, "income", 100), merchant: "Zelle" },
    { ...record(5, "2026-12-07", 1, "expense", 500), merchant: "Conversion" },
    { ...record(6, "2026-12-07", 1, "expense", 1658.16), merchant: "Venture X Automatic Payment" },
    { ...record(7, "2026-12-07", 1, "expense", 19.99), merchant: "Paypal" },
    { ...record(8, "2026-12-07", 1, "expense", 5.99), merchant: "Paypal" },
    { ...record(9, "2026-12-07", 1, "expense", 35.50), merchant: "Remitly" },
    { ...record(10, "2026-12-07", 2, "expense", 395), merchant: "Transfer to Checking", category: "Transfer Out" },
    { ...record(11, "2026-12-07", 1, "income", 395), merchant: "Transfer from Annual Savings", category: "Transfer In" },
    { ...record(12, "2026-12-08", 1, "expense", 141.83), merchant: "Later withdrawal" },
    { ...record(13, "2026-12-10", 1, "expense", 0.72), merchant: "Later adjustment" },
  ].map((transaction) => ({ ...transaction, provider: "plaid", pending: false }));
  const plan = { id: "live", startDate: "2026-11-20", endDate: date, balanceMode: "live", continuous: true,
    includeTransactions: true, includeIncome: false, includeAnnualReserve: false, includeAllocations: false,
    accountLinks: { availableUsdAccountId: 1, annualReserveUsdAccountId: 2 }, entries: [],
    restart: { version: 1, date: "2026-11-20", transactionId: 0,
      balances: [{ accountId: 1, currency: "USD", balance: 1252.13 }, { accountId: 2, currency: "USD", balance: 581.06 }] } };
  const document = { salary: {}, bills: [], allocations: [], plans: [plan] };
  const before = structuredClone({ accounts, transactions, plan, document });
  const snapshots = (selectedPlan) => {
    const rows = buildPlanRows(selectedPlan, document, 60, { accounts, transactions, today: date });
    const built = buildAccountPlan(selectedPlan, document, 60, { accounts, rows: orderPlanRows(rows, selectedPlan), today: date });
    return withLivePlannerAccountSnapshots({ accounts, rows: built.rows, today: date, historyTransactions: transactions,
      historyFrom: plan.startDate, historyThrough: date, historyComplete: true, restart: plan.restart });
  };
  const result = snapshots(plan);
  const day = result.filter((item) => item.date === "2026-12-07");
  assert.deepEqual(day.map((item) => item.id),
    ["transaction:4", "transaction-pair:10:11", "transaction:5", "transaction:6", "transaction:7", "transaction:8", "transaction:9"]);
  assert.deepEqual(day.map((item) => item.accountBalanceSnapshot[0].balance),
    [2132.90, 2527.90, 2027.90, 369.74, 349.75, 343.76, 308.26]);
  assert.equal(day[1].accountBalanceSnapshot[1].balance, 186.06, "both transfer legs move together once");
  assert.ok(result.every((item) => item.accountBalanceSnapshot[0].balance >= 0));
  assert.equal(result.at(-1).accountBalanceSnapshot[0].balance, 165.71, "later posted activity still reaches the live balance");
  const narrow = snapshots({ ...plan, startDate: "2026-12-07", endDate: "2026-12-07" });
  assert.deepEqual(narrow.map((item) => item.accountBalanceSnapshot), day.map((item) => item.accountBalanceSnapshot),
    "selecting a smaller historical range cannot change its balances");

  const saved = snapshots({ ...plan, rowOrder: [{ date: "2026-12-07", rowIds: day.map((item) => item.id)
    .filter((id) => id !== "transaction-pair:10:11").concat("transaction:10") }] });
  assert.equal(saved.filter((item) => item.date === "2026-12-07").at(-1).id, "transaction-pair:10:11",
    "an explicitly saved same-day sequence still wins over the default funding order");
  assert.deepEqual(saved.filter((item) => item.date === "2026-12-07").map((item) => item.accountBalanceSnapshot[0].balance),
    [2132.90, 1632.90, -25.26, -45.25, -51.24, -86.74, 308.26],
    "balances follow the selected sequence, without clamping negative values or altering transactions");
  assert.deepEqual({ accounts, transactions, plan, document }, before);
});

test("refreshing the bank without a matching post cannot change earlier linked balances", () => {
  const history = [record(1, "2026-12-03", 1, "expense", 20), record(2, "2026-12-04", 1, "income", 50)];
  const input = { today, rows: [...history.map(row), { id: "later", date: "2026-12-09" }],
    restart: { version: 1, date: "2026-12-01", balances: [{ accountId: 1, currency: "USD", balance: 1000 }] },
    historyFrom: "2026-12-01", historyThrough: today, historyComplete: true };
  for (const [current, activity] of [[1030, history], [980, history], [1630, history],
    [980, [...history, record(3, today, 1, "expense", 50)]],
    [1630, [...history, record(4, today, 1, "income", 600)]]]) {
    const accounts = [{ ...account(1, "checking", "USD", current), isLinked: true }];
    const result = withLivePlannerAccountSnapshots({ ...input, historyTransactions: activity, accounts });
    assert.deepEqual(result.map(balances), [[980], [1030], [current]]);
    const narrow = withLivePlannerAccountSnapshots({ ...input, rows: [row(history[1])], historyTransactions: activity, accounts });
    assert.deepEqual(balances(narrow[0]), [1030]);
  }
});

test("a credit on a different account, a shortfall or an incomplete opening cannot suppress payday", () => {
  const checking = { ...account(1, "checking", "USD", 149.99), isLinked: true };
  const savings = { ...account(2, "savings", "USD", 500), isLinked: true };
  const salary = { id: "salary:" + today, date: today, accountId: 1, amount: 50, currency: "USD",
    source: "salary", kind: "income", accountMovements: [{ accountId: 1, currency: "USD", amount: 50 }] };
  const input = { today, accounts: [checking, savings], rows: [salary], historyFrom: "2026-12-01",
    historyThrough: today, historyComplete: true, restart: { version: 1, date: "2026-12-01",
      balances: [1, 2].map((accountId) => ({ accountId, balance: 100, currency: "USD" })) } };
  const enough = { ...checking, nativeCurrentBalance: 150 };
  for (const patch of [{}, { accounts: [enough], historyComplete: false },
    { accounts: [enough], historyFrom: "2026-12-02" }, { accounts: [{ ...enough, isLinked: false }] },
    { accounts: [enough], rows: [salary, { ...salary, source: "manual", id: "another", bankPending: true }] }]) {
    const options = { ...input, ...patch };
    const before = structuredClone(options);
    const result = withLivePlannerAccountSnapshots(options);
    assert.equal(result[0].bankIncomeReconciliation, undefined);
    assert.equal(balances(result[0])[0], options.accounts[0].nativeCurrentBalance + 50);
    assert.deepEqual(options, before);
  }
});
