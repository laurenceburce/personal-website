import assert from "node:assert/strict";
import test from "node:test";
import {
  financeActivityWindow,
  financeProviderStatus,
  mapFinanceActivityAccount,
  mergeFinanceCreditCardDue,
  normalizeFinanceCreditCardDue,
  normalizeFinanceProviderCardPayments,
  validateFinanceTransactionInput,
} from "../app/lib/financeActivity.mjs";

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

test("checking and savings expose an optional native maintaining balance independently of account funds", () => {
  const row = { id: 34, name: "RCBC Savings", account_type: "savings", currency: "PHP", opening_balance: 5000,
    native_movement: 5646.06, minimum_balance: "5000.00" };
  const before = structuredClone(row);
  const mapped = mapFinanceActivityAccount(row);
  assert.equal(mapped.minimumBalance, 5000);
  assert.equal(mapped.nativeCurrentBalance, 10646.06);
  for (const minimum_balance of [null, undefined, "", -1, "bad", Infinity])
    assert.equal(mapFinanceActivityAccount({ ...row, minimum_balance }).minimumBalance, null);
  assert.equal(mapFinanceActivityAccount({ ...row, minimum_balance: 0 }).minimumBalance, 0);
  assert.equal(mapFinanceActivityAccount({ ...row, account_type: "checking", minimum_balance: "250.25" }).minimumBalance, 250.25);
  assert.equal(mapFinanceActivityAccount({ ...row, account_type: "credit" }).minimumBalance, null);
  assert.deepEqual(row, before);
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
  assert.deepEqual(normalizeFinanceCreditCardDue(result.due), { ...cached, lastPaymentDate: incoming.lastPaymentDate, lastPaymentAmount: 50 });
  assert.deepEqual(result.due.providerPaymentHistory, [
    { date: "2026-11-01", amount: 100, source: "plaidLiabilities" },
    { date: "2026-11-10", amount: 50, source: "plaidLiabilities" },
  ]);
  const absent = mergeFinanceCreditCardDue(cached, { syncedAt: incoming.syncedAt });
  assert.equal(absent.status, "stale");
  assert.deepEqual(normalizeFinanceCreditCardDue(absent.due), cached, "an unidentified empty provider record cannot erase the last known cycle");
  assert.deepEqual(absent.due.providerPaymentHistory, [{ date: "2026-11-01", amount: 100, source: "plaidLiabilities" }]);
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

test("provider payment observations survive statement rotations and replacement of the last-payment fields", () => {
  const previous = { statementBalance: 1658.16, dueDate: "2026-11-18", lastStatementDate: "2026-10-23",
    lastPaymentDate: "2026-11-05", lastPaymentAmount: 1658.16,
    providerPaymentHistory: [{ date: "2026-10-05", amount: 1200, source: "plaidLiabilities" }] };
  const incoming = { statementBalance: 1075.39, dueDate: "2026-12-18", lastStatementDate: "2026-11-23",
    minimumPayment: 25, lastPaymentDate: "2026-12-05", lastPaymentAmount: 1075.39 };
  const before = structuredClone({ previous, incoming });
  const merged = mergeFinanceCreditCardDue(JSON.stringify(previous), incoming);
  assert.equal(merged.status, "current");
  const expected = [
    { date: "2026-10-05", amount: 1200, source: "plaidLiabilities" },
    { date: "2026-11-05", amount: 1658.16, source: "plaidLiabilities" },
    { date: "2026-12-05", amount: 1075.39, source: "plaidLiabilities" },
  ];
  assert.deepEqual(merged.due.providerPaymentHistory, expected);
  assert.deepEqual(normalizeFinanceProviderCardPayments(JSON.stringify(merged.due)), expected);
  const again = mergeFinanceCreditCardDue(JSON.stringify(merged.due), { ...incoming, lastPaymentDate: "2026-12-06", lastPaymentAmount: null });
  assert.deepEqual(again.due.providerPaymentHistory, expected, "a partial observation cannot create a guessed payment pair");
  assert.equal(again.due.lastPaymentDate, "2026-12-05");
  assert.deepEqual(mergeFinanceCreditCardDue(again.due, incoming).due.providerPaymentHistory, expected,
    "repeated cached pairs do not duplicate observed payments");
  assert.deepEqual({ previous, incoming }, before);
});

test("provider payment history validates provenance, date and amount without altering canonical statement details", () => {
  const saved = { statementBalance: 500, lastPaymentDate: "2026-11-05", lastPaymentAmount: "100.00",
    providerPaymentHistory: [
      { date: "2026-11-05", amount: 100, source: "plaidLiabilities", privateMetadata: "excluded" },
      { date: "2026-11-05", amount: 50, source: "plaidLiabilities" },
      { date: "2026-02-30", amount: 100, source: "plaidLiabilities" },
      { date: "2200-01-01", amount: 100, source: "plaidLiabilities" },
      { date: "2026-11-06", amount: -100, source: "plaidLiabilities" },
      { date: "2026-11-06", amount: 0, source: "plaidLiabilities" },
      { date: "2026-11-06", amount: true, source: "plaidLiabilities" },
      { date: "2026-11-06", amount: Infinity, source: "plaidLiabilities" },
      { date: "2026-11-06", amount: 100, source: "manual" },
    ] };
  assert.deepEqual(normalizeFinanceProviderCardPayments(saved), [
    { date: "2026-11-05", amount: 50, source: "plaidLiabilities" },
    { date: "2026-11-05", amount: 100, source: "plaidLiabilities" },
  ]);
  assert.deepEqual(normalizeFinanceCreditCardDue(saved), normalizeFinanceCreditCardDue({ ...saved, providerPaymentHistory: undefined }));
  for (const value of [null, [], "bad", "null", "[]", 100]) assert.deepEqual(normalizeFinanceProviderCardPayments(value), []);
});

test("only linked Plaid credit cards expose observed provider payments and their balances stay provider-reported", () => {
  const row = { id: 32, account_type: "credit", currency: "USD", external_provider: "plaid", external_account_id: "card-32",
    current_balance: "1075.39", available_balance: "1000.00", opening_balance: 9999, native_movement: 3000,
    credit_card_due_json: JSON.stringify({ statementBalance: 1658.16, lastPaymentDate: "2026-12-05", lastPaymentAmount: 1658.16 }) };
  const before = structuredClone(row);
  const mapped = mapFinanceActivityAccount(row);
  assert.deepEqual(mapped.providerCardPayments, [{ date: "2026-12-05", amount: 1658.16, source: "plaidLiabilities" }],
    "a previously cached last-payment pair works before its first durable history merge");
  assert.equal(mapped.nativeCurrentBalance, 1075.39);
  assert.equal(mapped.nativeAvailableBalance, 1000);
  assert.equal("providerPaymentHistory" in mapped.creditCardDue, false);
  for (const change of [{ external_provider: null, external_account_id: null }, { external_account_id: null },
    { account_type: "checking" }, { external_provider: "brankas" }])
    assert.equal("providerCardPayments" in mapFinanceActivityAccount({ ...row, ...change }), false);
  assert.deepEqual(row, before);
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
