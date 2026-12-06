import test from "node:test";
import assert from "node:assert/strict";
import { reconcileFinanceCardStatement } from "../app/lib/financeStatementReconciliation.mjs";

const today = "2027-01-20";
const operation = () => ({ id: "example-card-reconciliation-v1", target: { accountId: 7, name: "Example card", currency: "PHP", mask: "1234" },
  statement: { statementBalance: 100, minimumPayment: 25, lastStatementDate: "2027-01-12", dueDate: "2027-02-05" },
  uncoveredTransactionIds: [3, 4] });
const account = () => ({ id: 7, name: "Example card", account_type: "credit", currency: "PHP", account_mask: "1234",
  opening_balance: "200.00", current_balance: null, external_provider: null, external_account_id: null, connection_id: null,
  merged_into_account_id: null, is_archived: 0, is_sync_excluded: 0, credit_card_autopay_enabled: 1, credit_card_autopay_days_before_due: 7,
  credit_card_due_status: "manual", credit_card_due_json: JSON.stringify({ statementBalance: 50, minimumPayment: 25,
    lastStatementDate: "2026-12-12", dueDate: "2027-01-05", lastPaymentDate: "2026-12-20", lastPaymentAmount: 50, syncedAt: null }),
  updated_at: "2027-01-19" });
const transaction = (id, amount, extra = {}) => ({ id, account_id: 7, currency: "PHP", kind: "expense", amount: String(amount),
  transaction_date: "2027-01-10", pending: 0, duplicate_of_id: null, is_provider_removed: 0, source_plan_id: null, ...extra });
const records = () => [transaction(1, 30, { source_plan_id: "live", plan_generated: 1, plan_record_json: "{\"manualPlannerSource\":true}" }),
  transaction(2, 40, { kind: "income", category: "Transfer" }), transaction(3, 10, { transaction_date: "2027-01-12" }),
  transaction(4, 20), transaction(5, 15, { transaction_date: "2027-01-15" }),
  transaction(6, 5, { kind: "income", transaction_date: "2027-01-16" }), transaction(7, 900, { pending: 1 }),
  transaction(8, 100, { transaction_date: "2027-02-01" }), transaction(9, 10, { duplicate_of_id: 1 }), transaction(10, 10, { is_provider_removed: 1 })];
function database({ account: selected = account(), transactions = records(), fault } = {}) {
  let saved = { accounts: [selected], transactions: structuredClone(transactions),
    planners: [{ document: JSON.stringify({ plans: [{ id: "live", continuous: true }] }), revision: 1, exchange_rate: "{\"rate\":63}" }], audits: {} };
  let current;
  const calls = [];
  const query = async (source, sql, parameters = []) => {
    const text = sql.replace(/\s+/g, " ").trim();
    calls.push({ source, sql: text, parameters });
    const state = source === "connection" ? current : saved;
    if (text.startsWith("CREATE TABLE")) { assert.equal(current, undefined); return [{ affectedRows: 0 }]; }
    if (text.startsWith("SELECT document")) return [structuredClone(state.planners)];
    if (text.startsWith("SELECT * FROM personal_finance_accounts")) return [structuredClone(state.accounts.filter((row) => row.id === parameters[0]))];
    if (text.startsWith("SELECT t.*, DATE_FORMAT")) return [structuredClone(state.transactions.filter((row) => row.account_id === parameters[0])
      .map((row) => ({ ...row, statement_import_date: row.transaction_date })))];
    if (text.startsWith("INSERT IGNORE INTO personal_finance_statement_imports")) {
      if (state.audits[parameters[0]]) return [{ affectedRows: 0 }];
      state.audits[parameters[0]] = { operation_id: parameters[0], request_hash: parameters[1], status: "pending" };
      return [{ affectedRows: 1 }];
    }
    if (text.startsWith("SELECT * FROM personal_finance_statement_imports")) return [[state.audits[parameters[0]]]];
    if (text.startsWith("UPDATE personal_finance_accounts")) {
      state.accounts[0].credit_card_due_json = parameters[0]; state.accounts[0].credit_card_due_status = "manual";
      state.accounts[0].updated_at = today;
      if (fault === "account") state.accounts[0].opening_balance = "1.00";
      if (fault === "history") state.transactions[0].amount = "1.00";
      return [{ affectedRows: 1 }];
    }
    if (text.startsWith("INSERT INTO personal_finance_transactions")) {
      const [date, kind, accountId, category, merchant, note, amount, currency, metadata] = parameters;
      state.transactions.push(transaction(101, amount, { transaction_date: date, kind, account_id: accountId, category, merchant, note,
        currency, plan_record_json: metadata }));
      if (fault === "adjustment") state.transactions.at(-1).amount = "1.00";
      return [{ insertId: 101, affectedRows: 1 }];
    }
    if (text.startsWith("UPDATE personal_finance_statement_imports")) {
      if (fault === "audit") throw new Error("Audit unavailable");
      const [accountId, before, after, operationId] = parameters;
      Object.assign(state.audits[operationId], { account_id: accountId, before_json: before, after_json: after, status: "applied" });
      return [{ affectedRows: 1 }];
    }
    throw new Error(`Unexpected query: ${text}`);
  };
  const connection = { beginTransaction: async () => { current = structuredClone(saved); },
    commit: async () => { saved = current; current = undefined; calls.push({ source: "commit" }); },
    rollback: async () => { current = undefined; calls.push({ source: "rollback" }); }, release: () => calls.push({ source: "release" }),
    query: (sql, parameters) => query("connection", sql, parameters) };
  return { get state() { return saved; }, calls, pool: { query: (sql, parameters) => query("pool", sql, parameters), getConnection: async () => connection } };
}
async function preview(db, request = operation()) {
  const result = await reconcileFinanceCardStatement(db.pool, request, { today });
  return { result, request: { ...request, expectedSnapshot: result.expectedSnapshot } };
}

test("statement reconciliation previews one difference while preserving explicit same-day and later uncovered activity", async () => {
  const db = database();
  const before = structuredClone(db.state);
  const { result } = await preview(db);
  assert.equal(result.account.currentBalance, 230);
  assert.equal(result.proposed.currentBalance, 140);
  assert.equal(result.proposed.outsideStatementBalance, 40);
  assert.deepEqual(result.proposed.uncoveredTransactionIds, [3, 4, 5, 6]);
  assert.deepEqual(result.proposed.adjustment, { date: "2027-01-12", kind: "income", amount: 90, debtChange: -90, category: "Statement reconciliation" });
  assert.equal(result.proposed.creditCardDue.lastPaymentDate, null);
  assert.deepEqual(db.state, before);
  assert.ok(db.calls.filter((call) => call.sql).every((call) => call.sql.startsWith("SELECT")), "preview has no DDL or financial writes");
});

test("apply preserves every existing row, baseline and autopay while atomically saving one protected adjustment and audit", async () => {
  const db = database();
  const { request } = await preview(db);
  const before = structuredClone(db.state);
  const result = await reconcileFinanceCardStatement(db.pool, request, { apply: true, today });
  assert.equal(result.account.currentBalance, 140);
  assert.equal(result.adjustmentId, 101);
  assert.deepEqual(db.state.transactions.slice(0, -1), before.transactions);
  assert.deepEqual(db.state.planners, before.planners);
  assert.equal(db.state.accounts[0].opening_balance, before.accounts[0].opening_balance);
  assert.equal(db.state.accounts[0].current_balance, before.accounts[0].current_balance);
  assert.equal(db.state.accounts[0].credit_card_autopay_enabled, 1);
  assert.equal(db.state.transactions.at(-1).source_plan_id, null);
  assert.equal(JSON.parse(db.state.transactions.at(-1).plan_record_json).statementReconciliation.operationId, request.id);
  assert.equal(db.state.audits[request.id].status, "applied");
  assert.deepEqual(JSON.parse(db.state.audits[request.id].before_json).history.map(({ statement_import_date, ...row }) => row), before.transactions);
  const retried = await reconcileFinanceCardStatement(db.pool, request, { apply: true, today });
  assert.equal(retried.mode, "already-applied");
  assert.equal(db.state.transactions.length, before.transactions.length + 1);
  await assert.rejects(reconcileFinanceCardStatement(db.pool, { ...request, statement: { ...request.statement, statementBalance: 120 } },
    { apply: true, today }), (error) => error.code === "OPERATION_CONFLICT");
});

test("changed account, ledger or planner snapshots cannot publish a stale correction", async () => {
  for (const change of [(db) => db.state.transactions.push(transaction(20, 5)),
    (db) => db.state.accounts[0].opening_balance = "201.00", (db) => db.state.planners[0].revision++]) {
    const db = database();
    const { request } = await preview(db);
    change(db);
    const changed = structuredClone(db.state);
    await assert.rejects(reconcileFinanceCardStatement(db.pool, request, { apply: true, today }), (error) => error.code === "SNAPSHOT_CONFLICT");
    assert.deepEqual(db.state, changed);
  }
  for (const changes of [{ statement: { ...operation().statement, statementBalance: 150 } }, { uncoveredTransactionIds: [3] }]) {
    const db = database();
    const { request } = await preview(db);
    const before = structuredClone(db.state);
    await assert.rejects(reconcileFinanceCardStatement(db.pool, { ...request, ...changes }, { apply: true, today }),
      (error) => error.code === "SNAPSHOT_CONFLICT", "the reviewed request is bound to the preview");
    assert.deepEqual(db.state, before);
  }
});

test("read-back or audit failures roll back both statement and adjustment", async () => {
  for (const fault of ["account", "history", "adjustment", "audit"]) {
    const db = database({ fault });
    const { request } = await preview(db);
    const before = structuredClone(db.state);
    await assert.rejects(reconcileFinanceCardStatement(db.pool, request, { apply: true, today }));
    assert.deepEqual(db.state, before, fault);
    assert.equal(db.calls.at(-2).source, "rollback");
  }
});

test("invalid coverage, wrong identities and newer statements fail without publishing changes", async () => {
  for (const patch of [{ uncoveredTransactionIds: [7] }, { uncoveredTransactionIds: [9] }, { uncoveredTransactionIds: [8] },
    { uncoveredTransactionIds: [999] }, { uncoveredTransactionIds: [3, 3] },
    { target: { ...operation().target, mask: "9999" } }, { target: { ...operation().target, name: "Other card" } },
    { statement: { ...operation().statement, lastStatementDate: "2027-02-01" } }]) {
    const db = database();
    const before = structuredClone(db.state);
    await assert.rejects(reconcileFinanceCardStatement(db.pool, { ...operation(), ...patch }, { today }));
    assert.deepEqual(db.state, before);
  }
  const newer = account();
  newer.credit_card_due_json = JSON.stringify({ lastStatementDate: "2027-02-12", dueDate: "2027-03-05" });
  await assert.rejects(reconcileFinanceCardStatement(database({ account: newer }).pool, operation(), { today }), (error) => error.code === "NEWER_STATEMENT");
  await assert.rejects(reconcileFinanceCardStatement(database().pool, operation(), { apply: true, today }), /Preview/);
});

test("a higher statement adds a debit, an already-balanced statement adds no filler, and negative card balances remain possible", async () => {
  for (const [statementBalance, expectedAdjustment, expectedBalance] of [[220, 30, 260], [190, 0, 230], [0, -190, 40]]) {
    const db = database();
    const request = { ...operation(), statement: { ...operation().statement, statementBalance, minimumPayment: 0 } };
    const { result, request: checked } = await preview(db, request);
    assert.equal(result.proposed.adjustment?.debtChange || 0, expectedAdjustment);
    const applied = await reconcileFinanceCardStatement(db.pool, checked, { apply: true, today });
    assert.equal(applied.account.currentBalance, expectedBalance);
    assert.equal(db.state.transactions.length, records().length + (expectedAdjustment ? 1 : 0));
  }
  const db = database({ transactions: records().map((row) => row.id === 3 ? { ...row, kind: "income", amount: "250.00" } : row) });
  const { request } = await preview(db, { ...operation(), statement: { ...operation().statement, statementBalance: 0, minimumPayment: 0 } });
  const applied = await reconcileFinanceCardStatement(db.pool, request, { apply: true, today });
  assert.equal(applied.account.currentBalance, -220, "uncovered credits can leave a real credit balance after the issued statement");
});

test("a retry reports subsequent activity and a newer cycle without duplicating or overwriting the correction", async () => {
  const db = database();
  const { request } = await preview(db);
  await reconcileFinanceCardStatement(db.pool, request, { apply: true, today });
  db.state.transactions.push(transaction(105, 12, { transaction_date: today }));
  const newer = { ...operation().statement, statementBalance: 152, lastStatementDate: "2027-02-12", dueDate: "2027-03-05" };
  db.state.accounts[0].credit_card_due_json = JSON.stringify(newer);
  const before = structuredClone(db.state);
  const retried = await reconcileFinanceCardStatement(db.pool, request, { apply: true, today });
  assert.equal(retried.mode, "already-applied");
  assert.equal(retried.account.currentBalance, 152);
  assert.deepEqual(retried.account.creditCardDue, newer);
  assert.deepEqual(db.state, before);
});

test("advancing a statement retains valid post-close payment evidence and rejects incomplete evidence", async () => {
  const selected = account();
  selected.credit_card_due_json = JSON.stringify({ ...JSON.parse(selected.credit_card_due_json),
    lastPaymentDate: "2027-01-15", lastPaymentAmount: 15 });
  const db = database({ account: selected });
  const { result, request } = await preview(db);
  assert.equal(result.proposed.creditCardDue.lastPaymentDate, "2027-01-15");
  assert.equal(result.proposed.creditCardDue.lastPaymentAmount, 15);
  const applied = await reconcileFinanceCardStatement(db.pool, request, { apply: true, today });
  assert.equal(applied.account.creditCardDue.lastPaymentAmount, 15);
  for (const payment of [{ lastPaymentDate: "2027-01-15", lastPaymentAmount: null },
    { lastPaymentDate: null, lastPaymentAmount: 15 }, { lastPaymentDate: "2027-01-25", lastPaymentAmount: 15 },
    { lastPaymentDate: "2027-01-15", lastPaymentAmount: -15 }]) {
    const invalid = account();
    invalid.credit_card_due_json = JSON.stringify({ ...JSON.parse(invalid.credit_card_due_json), ...payment });
    await assert.rejects(preview(database({ account: invalid })), /payment evidence|amount/);
  }
});
