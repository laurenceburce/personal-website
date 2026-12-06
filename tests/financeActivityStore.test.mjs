import assert from "node:assert/strict";
import test from "node:test";
import {
  financeActivityWindow,
  financeCreditCardReconciliationSql,
  financeProviderStatus,
  mapFinanceActivityAccount,
  mergeFinanceCreditCardDue,
  normalizeFinanceCreditCardBalanceReconciliation,
  validateFinanceTransactionInput,
} from "../app/lib/financeActivity.mjs";
import { buildPlanRows } from "../app/lib/financePlanner.mjs";
import { buildAccountPlan } from "../app/lib/financeAccountPlan.mjs";

function confirmedBankCard(changes = {}) {
  return { id: 32, name: "Venture X", account_type: "credit", currency: "USD", opening_balance: 0,
    current_balance: 1075.39, external_provider: "plaid", external_account_id: "venture", connection_id: 4,
    credit_card_due_status: "current", credit_card_autopay_enabled: 1, credit_card_autopay_days_before_due: 7,
    credit_card_due_json: JSON.stringify({ statementBalance: 1658.16, minimumPayment: 25,
      lastStatementDate: "2026-11-23", dueDate: "2026-12-18" }),
    credit_card_balance_reconciliation_json: JSON.stringify({ version: 1, operationId: "venture-confirmed-v1",
      statementDate: "2026-11-23", dueDate: "2026-12-18", statementBalance: 1658.16, confirmedAt: "2026-12-06" }),
    credit_card_reconciliation_movement: 1075.39, credit_card_reconciliation_payment_matched: 0,
    credit_card_reconciliation_as_of: "2026-12-06", ...changes };
}

test("a confirmed unpaid statement supplements an incomplete bank debt balance without changing the raw amount", () => {
  const row = confirmedBankCard();
  const before = structuredClone(row);
  const card = mapFinanceActivityAccount(row);
  assert.equal(card.nativeCurrentBalance, 2733.55);
  assert.equal(card.bankReportedBalance, 1075.39);
  assert.equal(card.balanceReconciliation.statementBalance, 1658.16);
  assert.equal(card.balanceReconciliation.adjustmentAmount, 1658.16);
  assert.equal(card.balanceReconciliation.postStatementMovement, 1075.39);
  assert.equal(card.creditCardDue.statementBalance, 1658.16);
  assert.deepEqual(row, before, "mapping never rewrites a bank balance or records a transaction");
});

test("confirmed statement debt follows partial, full and excess provider credits and provider catch-up once", () => {
  for (const [movement, raw, expected, adjustment] of [
    [575.39, 1075.39, 2233.55, 1158.16],
    [-582.77, 1075.39, 1075.39, 0],
    [-924.61, 733.55, 733.55, 0],
    [1075.39, 2733.55, 2733.55, 0],
    [-582.77, -100, 1075.39, 1175.39],
    [-1758.16, -100, -100, 0],
  ]) {
    const card = mapFinanceActivityAccount(confirmedBankCard({ current_balance: raw, credit_card_reconciliation_movement: movement }));
    assert.equal(card.nativeCurrentBalance, expected, `movement=${movement}, raw=${raw}`);
    assert.equal(card.bankReportedBalance, raw);
    assert.equal(card.balanceReconciliation.adjustmentAmount, adjustment);
  }
});

test("cached post-close payment evidence and its posted replacement reduce confirmed debt only once", () => {
  const base = confirmedBankCard();
  const due = { ...JSON.parse(base.credit_card_due_json), lastPaymentDate: "2026-12-05", lastPaymentAmount: 1658.16 };
  const cached = mapFinanceActivityAccount({ ...base, credit_card_due_json: JSON.stringify(due) });
  assert.equal(cached.nativeCurrentBalance, 1075.39);
  assert.equal(cached.balanceReconciliation.unmatchedPaymentAmount, 1658.16);
  const posted = mapFinanceActivityAccount({ ...base, credit_card_due_json: JSON.stringify(due),
    credit_card_reconciliation_movement: -582.77, credit_card_reconciliation_payment_matched: 1 });
  assert.equal(posted.nativeCurrentBalance, 1075.39);
  assert.equal(posted.balanceReconciliation.unmatchedPaymentAmount, 0);
  const partial = mapFinanceActivityAccount({ ...base, credit_card_due_json: JSON.stringify({ ...due, lastPaymentAmount: 500 }) });
  assert.equal(partial.nativeCurrentBalance, 2233.55);
  const future = mapFinanceActivityAccount({ ...base, credit_card_due_json: JSON.stringify({ ...due, lastPaymentDate: "2026-12-07" }) });
  assert.equal(future.nativeCurrentBalance, 2733.55, "future payment metadata is not posted evidence");
});

test("only a valid explicit confirmation for the current statement cycle can supplement a linked credit account", () => {
  const base = confirmedBankCard();
  const metadata = JSON.parse(base.credit_card_balance_reconciliation_json);
  for (const changes of [
    { credit_card_balance_reconciliation_json: null }, { credit_card_balance_reconciliation_json: "bad JSON" },
    { credit_card_balance_reconciliation_json: JSON.stringify({ ...metadata, version: 2 }) },
    { credit_card_balance_reconciliation_json: JSON.stringify({ ...metadata, statementBalance: 100 }) },
    { credit_card_balance_reconciliation_json: JSON.stringify({ ...metadata, confirmedAt: "2026-12-07" }) },
    { credit_card_reconciliation_movement: null }, { credit_card_reconciliation_as_of: null },
    { credit_card_due_json: JSON.stringify({ statementBalance: 1075.39, lastStatementDate: "2026-12-23", dueDate: "2027-01-18" }) },
    { credit_card_due_json: JSON.stringify({ ...JSON.parse(base.credit_card_due_json), dueDate: "2026-12-19" }) },
    { account_type: "checking" },
  ]) {
    const card = mapFinanceActivityAccount({ ...base, ...changes });
    assert.equal(card.nativeCurrentBalance, 1075.39, JSON.stringify(changes));
    assert.equal(card.balanceReconciliation, undefined);
  }
  const manual = mapFinanceActivityAccount({ ...base, external_provider: null, external_account_id: null, connection_id: null,
    opening_balance: 800, native_movement: -100 });
  assert.equal(manual.nativeCurrentBalance, 900);
  assert.equal(manual.balanceReconciliation, undefined);
  assert.equal(normalizeFinanceCreditCardBalanceReconciliation({ ...metadata, statementDate: "2026-11-31" }), null);
});

test("statement evidence SQL excludes unsettled, removed, duplicate and planner-only activity", () => {
  const sql = financeCreditCardReconciliationSql("a", "2026-12-06");
  for (const guard of ["t.pending = 0", "t.duplicate_of_id IS NULL", "t.is_provider_removed = 0",
    "t.external_provider <> ''", "t.external_transaction_id <> ''", "COALESCE(t.plan_provisional, 0) = 0",
    "COALESCE(t.plan_generated, 0) = 0", "t.transaction_date >", "t.transaction_date <= '2026-12-06'", "t.kind = 'income'"])
    assert.ok(sql.includes(guard), guard);
  assert.throws(() => financeCreditCardReconciliationSql("a; DROP TABLE accounts", "2026-12-06"));
  assert.throws(() => financeCreditCardReconciliationSql("a", "2026-02-30"));
});

test("the confirmed Venture X statement and next-cycle charges project separate payments without losing issued debt", () => {
  const today = "2026-12-06";
  const accounts = [{ id: 1, name: "Checking", type: "checking", currency: "USD", nativeCurrentBalance: 5000 },
    mapFinanceActivityAccount(confirmedBankCard())];
  const plan = { id: "live", continuous: true, balanceMode: "live", startDate: today, endDate: "2027-01-31",
    includeIncome: false, includeTransactions: true, includeAllocations: false, includeAnnualReserve: false,
    entries: [], accountLinks: { availableUsdAccountId: 1 } };
  const document = { salary: {}, bills: [], allocations: [] };
  const transactions = [{ id: 32013, date: "2026-11-28", amount: 1075.39, currency: "USD", accountId: 32,
    merchant: "Korean Air", kind: "expense", provider: "plaid" }];
  const rows = buildPlanRows(plan, document, 63, { accounts, transactions, creditCardPaymentTransactions: transactions, today });
  const projected = buildAccountPlan(plan, document, 63, { accounts, rows, today }).rows;
  assert.deepEqual(projected.filter((row) => row.source === "creditCardDue").map((row) =>
    [row.date, row.amount, row.accountBalances[32]]), [["2026-12-11", 1658.16, 1075.39], ["2027-01-11", 1075.39, 0]]);
  assert.equal(accounts[1].nativeCurrentBalance, 2733.55);
});

const transaction = (overrides = {}) => ({
  date: "2026-11-02",
  kind: "expense",
  amount: 169,
  currency: "PHP",
  accountId: null,
  merchant: "Groceries",
  category: "Food",
  note: "",
  ...overrides,
});

test("one-time transactions preserve native amounts and optional unassigned accounts", () => {
  const clean = validateFinanceTransactionInput(
    transaction({ merchant: "  Weekly   groceries ", amount: 169.126 }),
  );
  assert.equal(clean.amount, 169.13);
  assert.equal(clean.currency, "PHP");
  assert.equal(clean.accountId, null);
  assert.equal(clean.merchant, "Weekly groceries");
  assert.equal(
    validateFinanceTransactionInput(
      transaction({ accountId: "12", kind: "income" }),
    ).accountId,
    12,
  );
});

test("transactions reject impossible dates, unsupported currencies and unsafe amounts", () => {
  for (const date of [
    "2026-02-29",
    "2026-11-31",
    "2026-13-01",
    "1899-12-31",
    "2026-1-1",
  ]) {
    assert.throws(
      () => validateFinanceTransactionInput(transaction({ date })),
      /valid transaction date/,
    );
  }
  assert.equal(
    validateFinanceTransactionInput(transaction({ date: "2028-02-29" })).date,
    "2028-02-29",
  );
  for (const amount of [
    0,
    -1,
    Infinity,
    NaN,
    "12",
    null,
    1_000_000_000,
    0.001,
  ]) {
    assert.throws(
      () => validateFinanceTransactionInput(transaction({ amount })),
      /Amount/,
    );
  }
  assert.throws(
    () => validateFinanceTransactionInput(transaction({ currency: "EUR" })),
    /USD or PHP/,
  );
  assert.throws(
    () => validateFinanceTransactionInput(transaction({ merchant: " " })),
    /description/,
  );
  assert.throws(
    () => validateFinanceTransactionInput(transaction({ kind: "transfer" })),
    /income or expense/,
  );
  assert.throws(
    () => validateFinanceTransactionInput(transaction({ accountId: -2 })),
    /valid account/,
  );
});

test("six-month activity windows cross year boundaries without date rollover", () => {
  const window = financeActivityWindow("2026-02");
  assert.equal(window.historyStart, "2025-09-01");
  assert.equal(window.historyEnd, "2026-02-28");
  assert.equal(window.nextMonthStart, "2026-03-01");
  assert.equal(financeActivityWindow("2028-02").historyEnd, "2028-02-29");
  for (const value of ["2026-13", "2026-00", "2026-2", "bad", 202611])
    assert.throws(() => financeActivityWindow(value), /valid month/);
});

test("PHP cash balances use native movement and credit accounts increase debt on expenses", () => {
  const row = {
    id: 1,
    name: "Cash",
    account_type: "cash",
    currency: "PHP",
    opening_balance: "10000",
    native_movement: "-1500",
  };
  assert.equal(mapFinanceActivityAccount(row).nativeCurrentBalance, 8500);
  assert.equal(
    mapFinanceActivityAccount({
      ...row,
      account_type: "credit",
      opening_balance: 500,
    }).nativeCurrentBalance,
    2000,
  );
  assert.equal(mapFinanceActivityAccount({ ...row, currency: "EUR" }), null);
});

test("active manual accounts expose their native starting balance and Live planner provenance", () => {
  const row = { id: 34, name: "PHP savings", account_type: "savings", currency: "PHP",
    opening_balance: "100000.25", native_movement: "-10457.95" };
  const before = structuredClone(row);
  const asset = mapFinanceActivityAccount(row);
  assert.equal(asset.balanceSource, "livePlanner");
  assert.equal(asset.openingBalance, 100000.25);
  assert.equal(asset.nativeCurrentBalance, 89542.3);
  const debt = mapFinanceActivityAccount({ ...row, account_type: "credit", opening_balance: "25000" });
  assert.equal(debt.balanceSource, "livePlanner");
  assert.equal(debt.openingBalance, 25000);
  assert.equal(debt.nativeCurrentBalance, 35457.95);
  assert.equal(mapFinanceActivityAccount({ ...row, opening_balance: 0, native_movement: 50 }).openingBalance, 0);
  assert.deepEqual(row, before);
  for (const flags of [{ is_archived: 1 }, { is_sync_excluded: 1 }, { merged_into_account_id: 99 },
    { connection_id: 7 }, { external_provider: "plaid" }, { external_account_id: "bank-34" }])
    assert.equal(mapFinanceActivityAccount({ ...row, ...flags }).balanceSource, "ledger", JSON.stringify(flags));
});

test("linked balances remain provider balances and unknown balances remain unknown", () => {
  const row = {
    id: 2,
    name: "Bank",
    account_type: "checking",
    currency: "USD",
    external_provider: "plaid",
    external_account_id: "external-id",
    connection_id: 9,
    current_balance: "125.75",
    available_balance: "120.10",
    native_movement: 10000,
    opening_balance: 200,
  };
  assert.equal(mapFinanceActivityAccount(row).nativeCurrentBalance, 125.75);
  assert.equal(mapFinanceActivityAccount(row).nativeAvailableBalance, 120.1);
  assert.equal(mapFinanceActivityAccount(row).isLinked, true);
  assert.equal(mapFinanceActivityAccount(row).balanceSource, "bank");
  assert.equal(mapFinanceActivityAccount(row).openingBalance, 200);
  assert.equal(
    mapFinanceActivityAccount({ ...row, current_balance: null })
      .nativeCurrentBalance,
    null,
  );
});

test("recorded planner entries awaiting a bank match never adjust a connected balance", () => {
  for (const currency of ["USD", "PHP"]) for (const type of ["checking", "savings", "credit", "loan"])
    for (const pending of [-40, 40]) {
      const row = { id: 2, account_type: type, currency, external_provider: "plaid", external_account_id: "bank-id",
        current_balance: "125.75", available_balance: "120.10", opening_balance: 999,
        native_movement: 10000, plan_pending_movement: pending };
      const before = structuredClone(row);
      const account = mapFinanceActivityAccount(row);
      assert.equal(account.nativeCurrentBalance, 125.75, `${currency} ${type} ${pending}`);
      assert.equal(account.nativeAvailableBalance, 120.1);
      assert.equal(account.bankReportedBalance, 125.75);
      assert.equal(account.planPendingMovement, pending, "retain matching evidence without changing the bank balance");
      assert.equal(account.awaitingBankSync, true);
      assert.equal(mapFinanceActivityAccount({ ...row, current_balance: null }).nativeCurrentBalance, null);
      assert.deepEqual(row, before);
    }
});

test("credit statement dues preserve unknown fields and never use the revolving balance", () => {
  const row = {
    id: 2, name: "Credit card", account_type: "credit", currency: "USD",
    external_provider: "plaid", external_account_id: "card", current_balance: 999,
    credit_card_due_status: "current",
    credit_card_due_json: JSON.stringify({
      statementBalance: "350.126", minimumPayment: null, dueDate: "2026-11-25",
      lastStatementDate: "2026-10-31", lastPaymentDate: "2026-10-25",
      lastPaymentAmount: "40", syncedAt: "2026-11-04T13:00:00Z",
      secret: "not exposed",
    }),
  };
  assert.deepEqual(mapFinanceActivityAccount(row).creditCardDue, {
    statementBalance: 350.13, minimumPayment: null, dueDate: "2026-11-25",
    lastStatementDate: "2026-10-31", lastPaymentDate: "2026-10-25",
    lastPaymentAmount: 40, syncedAt: "2026-11-04T13:00:00.000Z",
  });
  assert.equal(mapFinanceActivityAccount(row).creditCardDueStatus, "current");
  assert.equal(mapFinanceActivityAccount({...row, credit_card_due_status: "stale"}).creditCardDueStatus, "stale");
  assert.equal(mapFinanceActivityAccount({...row, credit_card_due_json: "bad"}).creditCardDue, null);
  const missing = mapFinanceActivityAccount({...row, credit_card_due_json: JSON.stringify({
    statementBalance: null, minimumPayment: 0, dueDate: "2026-02-30",
  })}).creditCardDue;
  assert.equal(missing.statementBalance, null);
  assert.equal(missing.minimumPayment, 0);
  assert.equal(missing.dueDate, null);
  assert.equal(mapFinanceActivityAccount({...row, account_type: "checking"}).creditCardDue, null);
});

test("partial provider records preserve a coherent same-cycle statement as stale last-known data", () => {
  const cached = { statementBalance: 500, minimumPayment: 25, dueDate: "2026-11-25", lastStatementDate: "2026-10-31",
    lastPaymentDate: "2026-11-01", lastPaymentAmount: 100, syncedAt: "2026-11-02T12:00:00.000Z" };
  const incoming = { statementBalance: null, minimumPayment: null, dueDate: "2026-11-25", lastStatementDate: "2026-10-31",
    lastPaymentDate: "2026-11-10", lastPaymentAmount: 50, syncedAt: "2026-11-12T12:00:00.000Z" };
  const before = structuredClone({ cached, incoming });
  const result = mergeFinanceCreditCardDue(cached, incoming);
  assert.equal(result.status, "stale");
  assert.deepEqual(result.due, { ...cached, lastPaymentDate: incoming.lastPaymentDate, lastPaymentAmount: 50 });
  const absent = mergeFinanceCreditCardDue(cached, { syncedAt: incoming.syncedAt });
  assert.equal(absent.status, "stale");
  assert.deepEqual(absent.due, cached, "an unidentified empty provider record cannot erase the last known cycle");
  const closingOnly = mergeFinanceCreditCardDue(cached, { ...incoming, dueDate: null });
  assert.equal(closingOnly.status, "stale");
  assert.equal(closingOnly.due.dueDate, cached.dueDate, "a matching closing date can identify the same cached cycle");
  assert.equal(closingOnly.due.statementBalance, cached.statementBalance);
  assert.deepEqual({ cached, incoming }, before);
});

test("a new due or closing date never inherits an older cycle's statement amount", () => {
  const cached = { statementBalance: 500, minimumPayment: 25, dueDate: "2026-11-25", lastStatementDate: "2026-10-31",
    lastPaymentDate: "2026-11-01", lastPaymentAmount: 100, syncedAt: "2026-11-02T12:00:00.000Z" };
  for (const cycle of [{ dueDate: "2026-12-25", lastStatementDate: "2026-11-30" },
    { dueDate: "2026-11-25", lastStatementDate: "2026-11-20" },
    { dueDate: "2026-12-25", lastStatementDate: null }, { dueDate: null, lastStatementDate: "2026-11-30" }]) {
    const incoming = { statementBalance: null, minimumPayment: null, ...cycle,
      lastPaymentDate: "2026-11-10", lastPaymentAmount: 50, syncedAt: "2026-11-12T12:00:00.000Z" };
    const result = mergeFinanceCreditCardDue(cached, incoming);
    assert.equal(result.status, "stale");
    assert.equal(result.due.statementBalance, null);
    assert.equal(result.due.minimumPayment, null);
    assert.equal(result.due.dueDate, cycle.dueDate);
    assert.equal(result.due.lastStatementDate, cycle.lastStatementDate);
  }
  const fresh = mergeFinanceCreditCardDue(cached, { statementBalance: 0, minimumPayment: 0, dueDate: "2026-12-25",
    lastStatementDate: "2026-11-30", lastPaymentDate: "2026-11-10", lastPaymentAmount: 50, syncedAt: "2026-11-12T12:00:00Z" });
  assert.equal(fresh.status, "current");
  assert.equal(fresh.due.statementBalance, 0);
  assert.equal(fresh.due.minimumPayment, 0);
});

test("a partially reported last payment cannot combine its new date or amount with an older payment", () => {
  const cached = { statementBalance: 500, dueDate: "2026-11-25", lastStatementDate: "2026-10-31",
    lastPaymentDate: "2026-11-01", lastPaymentAmount: 100, syncedAt: "2026-11-02T12:00:00.000Z" };
  for (const partial of [{ lastPaymentDate: "2026-11-10", lastPaymentAmount: null },
    { lastPaymentDate: null, lastPaymentAmount: 50 }, { lastPaymentDate: null, lastPaymentAmount: null }]) {
    const result = mergeFinanceCreditCardDue(cached, { ...cached, ...partial, syncedAt: "2026-11-12T12:00:00Z" });
    assert.equal(result.status, "stale");
    assert.equal(result.due.lastPaymentDate, "2026-11-01");
    assert.equal(result.due.lastPaymentAmount, 100);
    assert.equal(result.due.syncedAt, cached.syncedAt);
  }
  const fresh = mergeFinanceCreditCardDue(cached, { ...cached, lastPaymentDate: "2026-11-10", lastPaymentAmount: 0,
    syncedAt: "2026-11-12T12:00:00Z" });
  assert.equal(fresh.status, "current");
  assert.equal(fresh.due.lastPaymentDate, "2026-11-10");
  assert.equal(fresh.due.lastPaymentAmount, 0);
});

test("manual PHP credit card statements round trip without replacing the tracked balance", () => {
  const row = {
    id: 9, name: "RCBC Gold JCB", account_type: "credit", currency: "PHP", opening_balance: "14930.79",
    current_balance: null, native_movement: "1500.00", external_provider: null, external_account_id: null,
    credit_card_due_status: "manual", credit_card_autopay_enabled: 1, credit_card_autopay_days_before_due: 7,
    credit_card_due_json: JSON.stringify({ statementBalance: 14300.25, minimumPayment: 500,
      dueDate: "2026-11-25", lastStatementDate: "2026-10-31", syncedAt: null,
      lastPaymentDate: null, lastPaymentAmount: null }),
  };
  const before = structuredClone(row);
  const account = mapFinanceActivityAccount(row);
  assert.equal(account.isLinked, false);
  assert.equal(account.creditCardDueStatus, "manual");
  assert.equal(account.creditCardDue.statementBalance, 14300.25);
  assert.equal(account.creditCardDue.minimumPayment, 500);
  assert.equal(account.creditCardDue.dueDate, "2026-11-25");
  assert.equal(account.creditCardDue.lastStatementDate, "2026-10-31");
  assert.equal(account.creditCardDue.syncedAt, null);
  assert.equal(account.nativeCurrentBalance, 13430.79);
  assert.equal(account.creditCardAutopayEnabled, true);
  assert.deepEqual(row, before);
  assert.equal(mapFinanceActivityAccount({ ...row, credit_card_due_json: null }).creditCardDueStatus, "unavailable");
  assert.equal(mapFinanceActivityAccount({ ...row, account_type: "checking" }).creditCardDue, null);
  assert.equal(mapFinanceActivityAccount({ ...row, external_provider: "plaid", external_account_id: null }).creditCardDue, null);
});

test("credit card autopay preferences expose safe defaults independently of bank statement details", () => {
  const card = { id: 7, account_type: "credit", currency: "USD", current_balance: 250 };
  const defaults = mapFinanceActivityAccount(card);
  assert.equal(defaults.creditCardAutopayEnabled, false);
  assert.equal(defaults.creditCardAutopayDaysBeforeDue, 7);
  for (const days of [0, 7, 31]) {
    const account = mapFinanceActivityAccount({ ...card, credit_card_autopay_enabled: 1, credit_card_autopay_days_before_due: days });
    assert.equal(account.creditCardAutopayEnabled, true);
    assert.equal(account.creditCardAutopayDaysBeforeDue, days);
    assert.equal(account.creditCardDue, null);
  }
  for (const days of [null, undefined, -1, 32, 1.5, "invalid"]) {
    assert.equal(mapFinanceActivityAccount({ ...card, credit_card_autopay_days_before_due: days }).creditCardAutopayDaysBeforeDue, 7);
  }
  assert.equal(mapFinanceActivityAccount({ ...card, account_type: "checking", credit_card_autopay_enabled: 1 }).creditCardAutopayEnabled, false);
});

test("bank setup distinguishes sandbox and real setup, encryption and HTTPS requirements", () => {
  assert.equal(financeProviderStatus({}).plaid.configured, false);
  const env = {
    PLAID_CLIENT_ID: "test-client",
    PLAID_SECRET: "test-secret",
    AUTH_SECRET: "test-encryption-key",
  };
  assert.deepEqual(financeProviderStatus(env).plaid, {
    configured: true,
    environment: "sandbox",
  });
  assert.equal(
    financeProviderStatus({ ...env, PLAID_ENV: "production" }).plaid
      .environment,
    "production",
  );
  assert.equal(
    financeProviderStatus({ ...env, PLAID_ENV: "typo" }).plaid.configured,
    false,
  );
  assert.equal(
    financeProviderStatus({ PLAID_CLIENT_ID: "id", PLAID_SECRET: "secret" })
      .plaid.configured,
    false,
  );
  assert.equal(
    financeProviderStatus({ ...env, BRANKAS_LINK_URL: "javascript:alert(1)" })
      .brankas.configured,
    false,
  );
  assert.equal(
    financeProviderStatus({ ...env, BRANKAS_LINK_URL: "http://bank.test" })
      .brankas.configured,
    false,
  );
  assert.deepEqual(
    financeProviderStatus({
      ...env,
      BRANKAS_LINK_URL: "https://bank.test/link",
    }).brankas,
    { configured: true, syncSupported: false },
  );
});
