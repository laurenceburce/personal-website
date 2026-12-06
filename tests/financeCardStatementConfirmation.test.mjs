import test from "node:test";
import assert from "node:assert/strict";
import { confirmFinanceCardOutstandingStatement } from "../app/lib/financeCardStatementConfirmation.mjs";

const today = "2027-01-20";
const operation = () => ({ id: "confirmed-example-statement-v1", target: { accountId: 7, name: "Example linked card", currency: "USD", mask: "1234" },
  statement: { statementDate: "2027-01-12", dueDate: "2027-02-05", statementBalance: 200 },
  expectedBankBalance: 75, expectedTrackedBalance: 275 });
function database(fault) {
  let saved = { accounts: [{ id: 7, name: "Example linked card", account_type: "credit", currency: "USD", account_mask: "1234",
    current_balance: "75.00", available_balance: "925.00", opening_balance: "0.00", external_provider: "plaid", external_account_id: "card-7",
    connection_id: 2, is_archived: 0, is_sync_excluded: 0, merged_into_account_id: null, credit_card_due_status: "current",
    credit_card_autopay_enabled: 1, credit_card_autopay_days_before_due: 7, credit_card_balance_reconciliation_json: null,
    credit_card_due_json: JSON.stringify({ statementBalance: 200, lastStatementDate: "2027-01-12", dueDate: "2027-02-05",
      lastPaymentDate: null, lastPaymentAmount: null }), updated_at: "2027-01-19" }],
  transactions: [{ id: 1, account_id: 7, currency: "USD", kind: "expense", amount: "200.00", transaction_date: "2027-01-10",
    external_provider: "plaid", external_transaction_id: "charge-1", pending: 0, duplicate_of_id: null, is_provider_removed: 0 },
  { id: 2, account_id: 7, currency: "USD", kind: "expense", amount: "75.00", transaction_date: "2027-01-15",
    external_provider: "plaid", external_transaction_id: "charge-2", pending: 0, duplicate_of_id: null, is_provider_removed: 0 }],
  planners: [{ document: "{\"plans\":[{\"id\":\"live\"}]}", revision: 1, exchange_rate: "{\"rate\":63}" }], audits: {} };
  let current;
  const calls = [];
  const query = async (source, sql, parameters = []) => {
    const text = sql.replace(/\s+/g, " ").trim();
    calls.push({ source, sql: text });
    const state = source === "connection" ? current : saved;
    if (text.startsWith("CREATE TABLE")) { assert.equal(current, undefined); return [{ affectedRows: 0 }]; }
    if (text.startsWith("SELECT document")) return [structuredClone(state.planners)];
    if (text.startsWith("SELECT * FROM personal_finance_accounts")) return [structuredClone(state.accounts.filter((row) => row.id === parameters[0]))];
    if (text.startsWith("SELECT t.*, DATE_FORMAT")) return [structuredClone(state.transactions.filter((row) => row.account_id === parameters[0])
      .map((row) => ({ ...row, confirmation_date: row.transaction_date })))];
    if (text.startsWith("INSERT IGNORE INTO personal_finance_statement_imports")) {
      if (state.audits[parameters[0]]) return [{ affectedRows: 0 }];
      state.audits[parameters[0]] = { operation_id: parameters[0], request_hash: parameters[1], status: "pending" };
      return [{ affectedRows: 1 }];
    }
    if (text.startsWith("SELECT * FROM personal_finance_statement_imports")) return [[state.audits[parameters[0]]]];
    if (text.startsWith("UPDATE personal_finance_accounts")) {
      state.accounts[0].credit_card_balance_reconciliation_json = parameters[0]; state.accounts[0].updated_at = today;
      if (fault === "balance") state.accounts[0].current_balance = "1.00";
      if (fault === "ledger") state.transactions[0].amount = "1.00";
      return [{ affectedRows: 1 }];
    }
    if (text.startsWith("UPDATE personal_finance_statement_imports")) {
      if (fault === "audit") throw new Error("Audit unavailable");
      const [accountId, before, after, id] = parameters;
      Object.assign(state.audits[id], { account_id: accountId, before_json: before, after_json: after, status: "applied" });
      return [{ affectedRows: 1 }];
    }
    throw new Error(`Unexpected SQL: ${text}`);
  };
  const connection = { beginTransaction: async () => { current = structuredClone(saved); },
    commit: async () => { saved = current; current = undefined; calls.push({ source: "commit" }); },
    rollback: async () => { current = undefined; calls.push({ source: "rollback" }); }, release: () => calls.push({ source: "release" }),
    query: (sql, parameters) => query("connection", sql, parameters) };
  return { get state() { return saved; }, calls, pool: { getConnection: async () => connection, query: (sql, parameters) => query("pool", sql, parameters) } };
}
async function preview(db, request = operation()) {
  const result = await confirmFinanceCardOutstandingStatement(db.pool, request, { today });
  return { result, request: { ...request, expectedSnapshot: result.expectedSnapshot } };
}

test("explicit unpaid statement confirmation previews billed plus unbilled debt without writing bank data", async () => {
  const db = database();
  const before = structuredClone(db.state);
  const { result } = await preview(db);
  assert.equal(result.proposed.currentBalance, 275);
  assert.equal(result.proposed.balanceReconciliation.adjustmentAmount, 200);
  assert.equal(result.account.bankReportedBalance, 75);
  assert.deepEqual(db.state, before);
  assert.ok(db.calls.filter((call) => call.sql).every((call) => call.sql.startsWith("SELECT")));
});

test("confirmation saves only scoped metadata and audit, retaining original bank balance, statement, planner and ledger", async () => {
  const db = database();
  const before = structuredClone(db.state);
  const { request } = await preview(db);
  const result = await confirmFinanceCardOutstandingStatement(db.pool, request, { apply: true, today });
  assert.equal(result.mode, "applied");
  assert.equal(result.proposed.currentBalance, 275);
  assert.deepEqual(db.state.transactions, before.transactions);
  assert.deepEqual(db.state.planners, before.planners);
  assert.equal(db.state.accounts[0].current_balance, "75.00");
  assert.equal(db.state.accounts[0].credit_card_due_json, before.accounts[0].credit_card_due_json);
  assert.equal(db.state.accounts[0].credit_card_autopay_days_before_due, 7);
  assert.equal(JSON.parse(db.state.accounts[0].credit_card_balance_reconciliation_json).operationId, request.id);
  assert.equal(db.state.audits[request.id].status, "applied");
  const saved = structuredClone(db.state);
  const retried = await confirmFinanceCardOutstandingStatement(db.pool, request, { apply: true, today });
  assert.equal(retried.mode, "already-applied");
  assert.deepEqual(db.state, saved);
  await assert.rejects(confirmFinanceCardOutstandingStatement(db.pool, { ...request, expectedTrackedBalance: 300 }, { apply: true, today }),
    (error) => error.code === "OPERATION_CONFLICT");
});

test("changed reviewed request, history or planner prevents an unreviewed confirmation", async () => {
  for (const change of [(db) => db.state.planners[0].revision++, (db) => db.state.transactions[1].amount = "76.00"] ) {
    const db = database();
    const { request } = await preview(db);
    change(db);
    const before = structuredClone(db.state);
    await assert.rejects(confirmFinanceCardOutstandingStatement(db.pool, request, { apply: true, today }));
    assert.deepEqual(db.state, before);
  }
  const db = database();
  const { request } = await preview(db);
  await assert.rejects(confirmFinanceCardOutstandingStatement(db.pool, { ...request, id: "changed-request" }, { apply: true, today }),
    (error) => error.code === "SNAPSHOT_CONFLICT");
});

test("unrelated account changes, ledger writes and audit failures roll back the entire confirmation", async () => {
  for (const fault of ["balance", "ledger", "audit"]) {
    const db = database(fault);
    const { request } = await preview(db);
    const before = structuredClone(db.state);
    await assert.rejects(confirmFinanceCardOutstandingStatement(db.pool, request, { apply: true, today }));
    assert.deepEqual(db.state, before);
    assert.equal(db.calls.at(-2).source, "rollback");
  }
});

test("wrong card identity, changed provider balances and invalid statement totals fail before mutation", async () => {
  for (const patch of [{ target: { ...operation().target, mask: "9999" } }, { target: { ...operation().target, name: "Other card" } },
    { statement: { ...operation().statement, statementDate: "2027-01-11" } }, { expectedBankBalance: 76 }, { expectedTrackedBalance: 300 },
    { statement: { ...operation().statement, statementBalance: 0 } }]) {
    const db = database();
    const before = structuredClone(db.state);
    await assert.rejects(preview(db, { ...operation(), ...patch }));
    assert.deepEqual(db.state, before);
  }
  const db = database();
  db.state.accounts[0].external_provider = null;
  await assert.rejects(preview(db), /active linked card/);
  await assert.rejects(confirmFinanceCardOutstandingStatement(database().pool, operation(), { apply: true, today }), /Preview/);
});
