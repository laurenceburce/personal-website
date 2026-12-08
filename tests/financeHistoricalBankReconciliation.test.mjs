import test from "node:test";
import assert from "node:assert/strict";
import { reconcileHistoricalBankBalances } from "../app/lib/financeHistoricalBankBalances.mjs";

const today = "2026-12-08";
function fixture() {
  const restart = { version: 1, date: "2026-11-20", transactionId: 7687,
    balances: [{ accountId: 1, balance: 1252.13, currency: "USD" }] };
  const accounts = [{ id: 1, type: "checking", currency: "USD", isLinked: true, nativeCurrentBalance: 308.26,
    nativeAvailableBalance: 166.43 }];
  const transactions = [
    { id: 10540, date: "2026-11-20", amount: 1136.83, kind: "income" },
    { id: 10539, date: "2026-11-20", amount: 25.40, kind: "expense" },
    { id: 57169, date: "2026-12-04", amount: 1009.23, kind: "income" },
    { id: 57168, date: "2026-12-04", amount: 28.59, kind: "expense" },
    { id: 57167, date: "2026-12-04", amount: 199.87, kind: "expense" },
    { id: 73024, date: "2026-12-07", amount: 100, kind: "income" },
    { id: 86542, date: "2026-12-07", amount: 395, kind: "income" },
    { id: 73025, date: "2026-12-06", amount: 35.50, kind: "expense", pending: true },
    { id: 86538, date: "2026-12-07", amount: 19.99, kind: "expense", pending: true },
    { id: 86539, date: "2026-12-07", amount: 5.99, kind: "expense", pending: true },
    { id: 86540, date: "2026-12-07", amount: 1658.16, kind: "expense", pending: true },
    { id: 86541, date: "2026-12-07", amount: 500, kind: "expense", pending: true, planRowId: "entry:conversion:2026-12-04" },
  ].map((row) => ({ accountId: 1, currency: "USD", provider: "plaid", pending: false, ...row }));
  const rows = [
    { id: "entry:conversion:2026-12-04", date: "2026-12-04", projectionDate: today,
      pendingOriginalDate: "2026-12-04", pendingTransactionIds: [86541] },
    { id: "bank-payment:32:2026-12-05", date: today, cardPaymentPostedDate: "2026-12-05",
      bankPaymentInTransit: true, pendingFundingTransactionIds: [86540] },
  ];
  return { accounts, transactions, restart, rows, today, historyFrom: "2026-11-20", historyThrough: today, historyComplete: true };
}

test("a captured opening and complete ledger recover every bank-reflected stale pending withdrawal once", () => {
  const input = fixture();
  const before = structuredClone(input);
  const result = reconcileHistoricalBankBalances(input);
  assert.deepEqual(result.reconciledAccountIds, [1]);
  assert.deepEqual(result.verifiedAccountIds, [1]);
  assert.equal(result.reconciliations[0].amount, 2219.64);
  assert.deepEqual(result.transactions.map((row) => row.id), [86541, 73025, 86538, 86539, 86540]);
  assert.equal(result.transactions.find((row) => row.id === 86541).date, "2026-12-04");
  assert.equal(result.transactions.find((row) => row.id === 86540).date, "2026-12-07",
    "a cash debit uses its bank date rather than the card receipt date or today's projection date");
  assert.ok(result.transactions.every((row) => !row.pending && !row.bankPending && row.reflectedBankPending && row.estimatedPostingDate));
  assert.deepEqual(result.transactions.find((row) => row.id === 86541).historicalBankRowIds, ["entry:conversion:2026-12-04"]);
  assert.deepEqual(input, before, "reconstruction must never rewrite actual pending transactions or bank balances");
  assert.deepEqual(reconcileHistoricalBankBalances({ ...input, transactions: [...input.transactions, ...input.transactions] }), result,
    "overlapping evidence slices cannot duplicate a withdrawal");
});

test("historical inference requires complete coverage of a valid opening through today", () => {
  for (const override of [{ historyComplete: false }, { historyFrom: "2026-11-21" }, { historyThrough: "2026-12-07" },
    { restart: undefined }, { restart: { version: 1, date: "bad", balances: [] } },
    { restart: { ...fixture().restart, balances: [] } },
    { accounts: [{ ...fixture().accounts[0], nativeCurrentBalance: null }] }]) {
    assert.deepEqual(reconcileHistoricalBankBalances({ ...fixture(), ...override }).transactions, []);
  }
});

test("only a unique exact-cent pending subset can explain a missing posted amount", () => {
  const input = fixture();
  input.restart.balances[0].balance = 100;
  input.accounts[0].nativeCurrentBalance = 65;
  input.transactions = [{ id: 1, amount: 25 }, { id: 2, amount: 10 }, { id: 3, amount: 40 }]
    .map((row) => ({ ...row, accountId: 1, currency: "USD", kind: "expense", provider: "plaid", pending: true, date: "2026-12-07" }));
  assert.deepEqual(reconcileHistoricalBankBalances(input).transactions.map((row) => row.id), [1, 2]);
  input.transactions.push({ ...input.transactions[0], id: 4, amount: 35 });
  assert.deepEqual(reconcileHistoricalBankBalances(input).transactions, [], "25+10 and35 are ambiguous, so neither can be asserted");
  input.accounts[0].nativeCurrentBalance = 64.99;
  assert.deepEqual(reconcileHistoricalBankBalances(input).transactions, [], "nearby amounts are not proof of settlement");
});

test("posted replacements retire inferred pending history even when an older slice still contains the same ID", () => {
  const input = fixture();
  const original = reconcileHistoricalBankBalances(input);
  input.transactions.push(...original.transactions.map((row) => ({ ...row, date: row.bankPendingOriginalDate,
    reflectedBankPending: undefined, estimatedPostingDate: undefined })));
  assert.deepEqual(reconcileHistoricalBankBalances(input).transactions, [], "posted rows take priority over stale pending copies");
});

test("reconciliation remains per account and excludes unavailable, mismatched and provisional evidence", () => {
  for (const account of [{ isLinked: false }, { type: "credit" }, { isArchived: true }, { isSyncExcluded: true },
    { mergedIntoAccountId: 2 }, { currency: "PHP" }]) {
    const input = fixture(); input.accounts[0] = { ...input.accounts[0], ...account };
    assert.deepEqual(reconcileHistoricalBankBalances(input).transactions, []);
  }
  const input = fixture();
  input.transactions.push({ id: 90000, accountId: 1, currency: "USD", kind: "income", amount: 800,
    date: "2026-12-08", awaitingBankSync: true, pending: false });
  assert.equal(reconcileHistoricalBankBalances(input).transactions.length, 5, "unconfirmed provisional money cannot establish a bank closing balance");
});

test("an unclaimed recurring receipt retains its logical schedule date", () => {
  const input = fixture(); input.rows = [];
  const receipt = reconcileHistoricalBankBalances(input).transactions.find((row) => row.id === 86541);
  assert.equal(receipt.date, "2026-12-04");
  assert.deepEqual(receipt.historicalBankRowIds, []);
});

test("a complete posted ledger verifies history when stale authorizations no longer explain a missing amount", () => {
  const input = fixture();
  const reflected = reconcileHistoricalBankBalances(input);
  input.transactions.push(...reflected.transactions.map((row) => ({ ...row, id: row.id + 100000,
    date: row.bankPendingOriginalDate, reflectedBankPending: undefined, estimatedPostingDate: undefined })));
  const result = reconcileHistoricalBankBalances(input);
  assert.deepEqual(result.transactions, [], "stale authorization details cannot create a second historical debit");
  assert.deepEqual(result.reconciledAccountIds, [], "a verified posted balance does not need an estimated pending movement");
  assert.deepEqual(result.verifiedAccountIds, [1], "the matched opening and posted closing keep history available");

  const untouched = fixture();
  untouched.restart.balances[0].balance = 100;
  untouched.accounts[0].nativeCurrentBalance = 100;
  untouched.accounts[0].nativeAvailableBalance = 100;
  untouched.transactions = [{ id: 1, accountId: 1, currency: "USD", kind: "expense", amount: 50,
    date: "2026-12-07", pending: true, provider: "plaid" }];
  assert.deepEqual(reconcileHistoricalBankBalances(untouched).verifiedAccountIds, [1],
    "a new unheld authorization cannot invalidate an independently proved historical balance");
});

test("the actual planner owner wins over a generic pending row when assigning the logical conversion date", () => {
  const input = fixture();
  input.rows.unshift({ id: "bank-pending-funding:86541", source: "bankPending", date: "2026-12-07",
    pendingOriginalDate: "2026-12-07", linkedPlanRowId: "entry:conversion:2026-12-04", pendingTransactionIds: [86541] });
  const receipt = reconcileHistoricalBankBalances(input).transactions.find((row) => row.id === 86541);
  assert.equal(receipt.date, "2026-12-04");
  assert.deepEqual(receipt.historicalBankRowIds, ["entry:conversion:2026-12-04"]);
});
