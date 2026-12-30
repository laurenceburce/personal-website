import assert from "node:assert/strict";
import test from "node:test";
import mysql from "mysql2/promise";
import {
  createDefaultFinancePlanner,
  validateFinancePlanner,
  validateFinancePlannerAccounts,
  captureFinancePlannerOpenings,
  getFinancePlanner,
  saveFinancePlanner,
} from "../app/lib/financePlannerStore.js";
import { capturePlanAccountOpenings } from "../app/lib/financePlanOpening.mjs";
import { createPrimaryFinancePlan, ensurePrimaryFinancePlanner } from "../app/lib/financePrimaryPlanner.mjs";
import { addDays, buildPlanRows } from "../app/lib/financePlanner.mjs";
import { buildAccountPlan } from "../app/lib/financeAccountPlan.mjs";
import { getLivePlannerAnalytics } from "../app/lib/financeLivePlanner.mjs";
import { createRestartedFinancePlanner } from "../app/lib/financePlannerRestart.mjs";

const document = () => ({
  salary: {
    amount: 2000,
    currency: "USD",
    payFrequency: "semimonthly",
    firstPayDate: "2026-11-06",
  },
  bills: [
    {
      id: "bill-1",
      name: " Microsoft ",
      amount: 100,
      currency: "USD",
      cadence: "annual",
      dueDay: 9,
      dueMonths: [9],
      paymentMethod: "US Bank Credit",
      isAutopay: true,
    },
  ],
  allocations: [
    {
      id: "saving-1",
      name: "Savings",
      amount: 500,
      currency: "USD",
      kind: "savings",
    },
  ],
  plans: [
    {
      id: "plan-1",
      balanceMode: "snapshot",
      name: "November",
      startDate: "2026-11-01",
      endDate: "2026-11-30",
      openingUsd: 750,
      openingPhp: 0,
      includeIncome: true,
      entries: [
        {
          id: "conversion-1",
          date: "2026-11-06",
          description: "Convert for bills",
          kind: "conversion",
          amount: 333.09,
          currency: "USD",
        },
      ],
    },
  ],
});

test("monthly pricing periods round-trip with ordered dates, a valid day and a native price", () => {
  const input = document();
  const bill = input.bills[0];
  Object.assign(bill, { cadence: "monthly", monthlyPeriods: [
    { through: "2026-12-29", name: "Basic", amount: 6, dueDay: 10 },
    { through: "2027-03-27", amount: 3.5, dueDay: 30 },
  ] });
  const saved = validateFinancePlanner(input);
  assert.deepEqual(saved.bills[0].monthlyPeriods, bill.monthlyPeriods);
  assert.deepEqual(validateFinancePlanner(saved), saved);
  for (const invalid of [{ through: "2026-12-29" }, { through: "2026-02-30" }, { dueDay: 32 }, { amount: -1 }]) {
    const copy = structuredClone(input);
    Object.assign(copy.bills[0].monthlyPeriods[1], invalid);
    assert.throws(() => validateFinancePlanner(copy), /bill period/i);
  }
  bill.cadence = "annual";
  assert.equal(validateFinancePlanner(input).bills[0].monthlyPeriods, undefined);
});

test("dated bank openings reverse posted native movements through today, including after a plan ends", async () => {
  const planner = document();
  Object.assign(planner.plans[0], {
    endDate: "2026-11-03",
    startingAccounts: [{ accountId: 1, percentage: 80 }],
    entries: [],
  });
  const queries = [];
  const connection = { query: async (sql, parameters) => {
    queries.push({ sql, parameters });
    if (sql.includes("SELECT a.*")) return [[{
      id: 1, name: "Checking", currency: "USD", account_type: "checking",
      external_provider: "plaid", external_account_id: "bank-1", current_balance: "270.00",
    }]];
    return [[
      { account_id: 1, currency: "USD", kind: "income", amount: "100.00", transaction_date: "2026-11-02" },
      { account_id: 1, currency: "USD", kind: "expense", amount: "30.00", transaction_date: "2026-11-07" },
    ]];
  } };
  const before = structuredClone(planner);
  const frozen = await captureFinancePlannerOpenings(connection, planner, {}, "2026-11-08");
  assert.deepEqual(frozen.plans[0].accountOpeningBalances, [{ accountId: 1, balance: 200 }]);
  assert.deepEqual(planner, before);
  assert.equal(frozen.plans[0].startingAccounts[0].percentage, 80);
  assert.deepEqual(queries[1].parameters, [[1], "2026-11-01", "2026-11-08"]);
  for (const { sql } of queries) {
    assert.match(sql, /pending = 0/);
    assert.match(sql, /duplicate_of_id IS NULL/);
    assert.match(sql, /is_provider_removed = 0/);
  }
  const unchanged = await captureFinancePlannerOpenings({ query: () => {
    throw new Error("A saved opening must never read live balances again");
  } }, frozen, {}, "2026-11-09");
  assert.deepEqual(unchanged, frozen);
});

test("manual account snapshots use native opening plus all posted movement before reversing the plan window", async () => {
  const planner = document();
  planner.plans[0].startingAccounts = [{ accountId: 2, percentage: 100 }];
  const connection = { query: async (sql) => sql.includes("SELECT a.*") ? [[{
    id: 2, name: "PHP wallet", currency: "PHP", account_type: "cash",
    opening_balance: "500.00", native_movement: "125.00", current_balance: null,
  }]] : [[{
    account_id: 2, currency: "PHP", kind: "income", amount: "75.00", transaction_date: "2026-11-02",
  }]] };
  const frozen = await captureFinancePlannerOpenings(connection, planner, {}, "2026-11-08");
  assert.deepEqual(frozen.plans[0].accountOpeningBalances, [{ accountId: 2, balance: 550 }]);
});

test("column, reserve and savings account openings stay fixed while unrelated edits and old clients preserve them", async () => {
  const planner = document();
  planner.allocations[0].accountId = 3;
  planner.bills[0].reserveAccountId = 2;
  planner.plans[0].accountLinks = { availableUsdAccountId: 1 };
  const accounts = [1, 2, 3].map((id) => ({ id, currency: "USD", type: "checking", nativeCurrentBalance: id * 200 }));
  const frozenPlan = capturePlanAccountOpenings(planner.plans[0], planner, accounts, [], "2026-11-08");
  assert.deepEqual(frozenPlan.accountOpeningBalances, [
    { accountId: 1, balance: 200 }, { accountId: 2, balance: 400 }, { accountId: 3, balance: 600 },
  ]);
  const previous = { ...planner, plans: [frozenPlan] };
  planner.plans[0].name = "Renamed";
  const result = await captureFinancePlannerOpenings({ query: () => {
    throw new Error("Unrelated edits must preserve previously saved openings");
  } }, planner, previous, "2026-11-09");
  assert.deepEqual(result.plans[0].accountOpeningBalances, frozenPlan.accountOpeningBalances);
  assert.equal(result.plans[0].name, "Renamed");
});

test("capturing a new selected account preserves explicit zero and negative balances without guessing unavailable bank funds", () => {
  const plan = { startDate: "2026-11-01", startingAccounts: [1, 2, 3, 4, 5].map((accountId) => ({ accountId, percentage: 100 })),
    accountOpeningBalances: [{ accountId: 1, balance: 0 }, { accountId: 2, balance: -20 }] };
  const accounts = [
    { id: 1, type: "checking", currency: "USD", nativeCurrentBalance: 999 },
    { id: 2, type: "checking", currency: "USD", nativeCurrentBalance: 999 },
    { id: 3, type: "checking", currency: "USD", nativeCurrentBalance: null },
    { id: 4, type: "checking", currency: "USD", nativeCurrentBalance: -12.34 },
    { id: 5, type: "checking", currency: "USD", nativeCurrentBalance: 200, isArchived: true },
  ];
  const result = capturePlanAccountOpenings(plan, {}, accounts, [
    { accountId: 4, currency: "USD", amount: 50, kind: "income", date: "2026-11-02", pending: true },
    { accountId: 4, currency: "USD", amount: 50, kind: "income", date: "2026-11-09" },
  ], "2026-11-08");
  assert.deepEqual(result.accountOpeningBalances, [
    { accountId: 1, balance: 0 }, { accountId: 2, balance: -20 }, { accountId: 4, balance: -12.34 },
  ]);
});

test("legacy migration retries a revision race in a consistent transaction and subsequent saves keep the opening", async (t) => {
  const original = document();
  original.plans[0].startingAccounts = [{ accountId: 1, percentage: 100 }];
  original.plans.unshift(createPrimaryFinancePlan());
  const stored = {
    document: JSON.stringify(original), revision: 1,
    exchange_rate: JSON.stringify({ rate: 58, fetchedAt: "2000-01-01T00:00:00.000Z" }),
  };
  const lifecycle = [];
  const ledgerWrites = [];
  let conflict = true;
  const account = { id: 1, name: "Checking", currency: "USD", account_type: "checking",
    external_provider: "plaid", external_account_id: "bank-1", current_balance: "150.00" };
  const connection = {
    beginTransaction: async () => lifecycle.push("begin"),
    rollback: async () => lifecycle.push("rollback"),
    commit: async () => lifecycle.push("commit"),
    release: () => lifecycle.push("release"),
    query: async (sql) => {
      if (/^\s*(?:INSERT INTO|UPDATE|DELETE FROM) personal_finance_transactions/.test(sql)) ledgerWrites.push(sql);
      if (sql.includes("SELECT document, revision")) return [[{ ...stored }]];
      if (sql.includes("SELECT a.*")) return [[account]];
      if (sql.includes("SELECT id, currency")) return [[account]];
      if (sql.includes("COALESCE(MAX(id)")) return [[{ transaction_id: 0 }]];
      if (sql.includes("t.source_plan_id = ?")) return [[]];
      if (sql.includes("source_plan_id IS NOT NULL")) return [[]];
      if (sql.includes("FROM personal_finance_transactions")) return [[{
        account_id: 1, currency: "USD", kind: "expense", amount: "50.00", transaction_date: "2026-11-02",
      }]];
      throw new Error(`Unexpected query: ${sql}`);
    },
    execute: async (sql, parameters) => {
      if (sql.includes("AND revision = ?") && conflict) {
        conflict = false;
        const concurrent = JSON.parse(stored.document);
        concurrent.plans[1].name = "Saved on another device";
        stored.document = JSON.stringify(concurrent);
        stored.revision++;
        return [{ affectedRows: 0 }];
      }
      assert.match(sql, /UPDATE personal_finance_planner SET document/);
      stored.document = parameters[0];
      stored.revision++;
      return [{ affectedRows: 1 }];
    },
  };
  const pool = {
    query: async (sql) => {
      if (/^\s*(CREATE TABLE|ALTER TABLE)/.test(sql)) return [{}];
      if (sql.includes("SELECT id FROM")) return [[{ id: 1 }]];
      throw new Error(`Unexpected pool query: ${sql}`);
    },
    execute: async (sql) => {
      assert.match(sql, /SET exchange_rate/);
      assert.equal(lifecycle.at(-2), "release", "Release the read connection before the rate fetch needs the pool");
      return [{ affectedRows: 1 }];
    },
    getConnection: async () => connection,
  };
  t.mock.method(mysql, "createPool", () => pool);
  t.mock.method(globalThis, "fetch", async () => {
    lifecycle.push("rate");
    return { ok: true, json: async () => ({ base: "USD", quote: "PHP", rate: 58, date: "2026-11-08" }) };
  });
  const previousUrl = process.env.FINANCE_DATABASE_URL;
  process.env.FINANCE_DATABASE_URL = "mysql://test:unused@localhost/test";
  t.after(() => {
    if (previousUrl === undefined) delete process.env.FINANCE_DATABASE_URL;
    else process.env.FINANCE_DATABASE_URL = previousUrl;
  });
  const migrated = await getFinancePlanner();
  assert.equal(migrated.configured, true);
  assert.equal(migrated.revision, 3);
  assert.equal(migrated.document.plans[0].id, "live-planner");
  assert.equal(migrated.document.plans[0].continuous, true);
  assert.equal(migrated.document.plans[1].name, "Saved on another device");
  assert.deepEqual(migrated.document.plans[1].accountOpeningBalances, [{ accountId: 1, balance: 200 }]);
  assert.deepEqual(lifecycle, ["begin", "rollback", "begin", "commit", "release", "rate"]);

  // An older browser tab omits snapshots while changing an unrelated field.
  const edited = structuredClone(migrated.document);
  edited.plans[1].accountOpeningBalances = [];
  edited.plans[1].name = "Renamed";
  edited.plans[1].entries[0].receivedAmount = 19_000.126;
  edited.plans[1].rowOverrides = [{ rowId: "entry:conversion-1", date: "2026-11-06",
    description: "Actual conversion", amount: 333.09, receivedAmount: 19_100.126 }];
  account.current_balance = "999.00";
  const saved = await saveFinancePlanner(edited, migrated.revision);
  assert.equal(saved.revision, 4);
  assert.deepEqual(saved.document.plans[1].accountOpeningBalances, [{ accountId: 1, balance: 200 }]);
  assert.equal(saved.document.plans[1].entries[0].receivedAmount, 19_000.13);
  assert.equal(saved.document.plans[1].rowOverrides[0].receivedAmount, 19_100.13);
  assert.deepEqual(lifecycle.slice(-3), ["begin", "commit", "release"]);
  const stable = await getFinancePlanner();
  assert.equal(stable.revision, saved.revision, "a repeated load does not rewrite the same primary migration");
  assert.equal(stable.document.plans[1].entries[0].receivedAmount, 19_000.13);
  assert.equal(stable.document.plans[1].rowOverrides[0].receivedAmount, 19_100.13);
  assert.equal(stored.document, JSON.stringify(saved.document));
  const raw = JSON.parse(stored.document);
  delete raw.plans[0].includeTransactions;
  stored.document = JSON.stringify(raw);
  const normalized = await getFinancePlanner();
  assert.equal(normalized.revision, stable.revision + 1, "validator-supplied primary fields are saved with a revision bump");
  assert.equal(JSON.parse(stored.document).plans[0].includeTransactions, true);
  assert.equal((await getFinancePlanner()).revision, normalized.revision, "the normalized stored shape is idempotent");
  assert.deepEqual(ledgerWrites, [], "workspace migration cannot manufacture or delete account receipts");
});

test("the authorized restart commits once with a backup, preserves financial history and rejects stale reset edits", async (t) => {
  const date = createPrimaryFinancePlan().startDate;
  const past = addDays(date, -1);
  const source = document();
  source.salary.firstPayDate = past;
  source.salary.payFrequency = "biweekly";
  source.salary.accountId = 1;
  Object.assign(source.plans[0], { continuous: true, startDate: addDays(date, -20), endDate: addDays(date, 365),
    accountLinks: { availableUsdAccountId: 1 }, entries: [
      { id: "old", date: past, description: "Old fee", kind: "expense", amount: 5, currency: "USD", accountId: 2 },
      { id: "daily", date: addDays(date, -10), description: "Daily fee", kind: "expense", amount: 1,
        currency: "USD", accountId: 2, recurrence: "daily", repeatUntil: null },
      { id: "future", date: addDays(date, 1), description: "Future payment", kind: "expense", amount: 20, currency: "USD", accountId: 1 },
    ] });
  source.bills[0].accountId = 1;
  source.plans.push({ ...source.plans[0], id: "legacy-plan", continuous: false, balanceMode: "live", entries: [
    { id: "history", date: past, description: "Legacy saved fee", kind: "expense", amount: 3, currency: "USD", accountId: 2 },
    { id: "missing", date: past, description: "Obsolete completed fee", kind: "expense", amount: 9, currency: "USD", accountId: 2 },
  ], completedRows: [
    { rowId: "entry:history", completedAt: `${past}T12:00:00.000Z` },
    { rowId: "entry:missing", completedAt: `${past}T12:00:00.000Z` },
  ] });
  const original = validateFinancePlanner(source);
  const state = { document: JSON.stringify(original), revision: 7, restart_backup: null };
  const accounts = [
    { id: 1, name: "Bank", account_type: "checking", currency: "USD", external_provider: "plaid", external_account_id: "bank", current_balance: 1252.13 },
    { id: 2, name: "Manual wallet", account_type: "cash", currency: "USD", opening_balance: 75 },
    { id: 3, name: "Manual card", account_type: "credit", currency: "USD", opening_balance: 100 },
    { id: 4, name: "Unknown bank", account_type: "checking", currency: "USD", external_provider: "plaid", external_account_id: "unknown", current_balance: null },
    { id: 5, name: "Archived", account_type: "savings", currency: "USD", opening_balance: 999, is_archived: 1 },
  ];
  const receipts = [
    { id: 10, transaction_date: past, account_id: 2, kind: "expense", amount: 5, currency: "USD", merchant: "Old fee", category: "Bills", note: "Saved note",
      source_plan_id: "plan-1", source_plan_row_id: "entry:old", source_plan_leg: "single", plan_generated: 1, plan_provisional: 0,
      plan_record_json: JSON.stringify({ manualPlannerSource: true }) },
    { id: 11, transaction_date: date, account_id: 1, kind: "income", amount: 100, currency: "USD", merchant: "Bank income",
      external_provider: "plaid", external_transaction_id: "bank-income", source_plan_id: null, plan_generated: 0, plan_provisional: 0 },
    { id: 12, transaction_date: past, account_id: 3, kind: "expense", amount: 20, currency: "USD", merchant: "Independent card purchase",
      source_plan_id: null, plan_generated: 0, plan_provisional: 0 },
    { id: 13, transaction_date: past, account_id: 2, kind: "expense", amount: 3, currency: "USD", merchant: "Legacy saved fee", category: "Bills", note: "Legacy note",
      source_plan_id: "legacy-plan", source_plan_row_id: "entry:history", source_plan_leg: "single", plan_generated: 1, plan_provisional: 0,
      plan_record_json: JSON.stringify({ planId: "legacy-plan", rowId: "entry:history", leg: "single", accountId: 2, kind: "expense", amount: 3, currency: "USD" }) },
  ];
  const financialRows = () => receipts.map(({ plan_record_json, ...row }) => structuredClone(row));
  const initialFinancial = financialRows();
  const initialAccounts = structuredClone(accounts);
  const initialDocument = state.document;
  const lifecycle = [];
  let rollbackState;
  let failWrite = true;
  const storedRows = (values = receipts) => values.map((row) => ({ ...row, posting_date: row.transaction_date }));
  const connection = {
    beginTransaction: async () => { lifecycle.push("begin"); rollbackState = structuredClone({ state, receipts }); },
    rollback: async () => {
      lifecycle.push("rollback"); Object.assign(state, rollbackState.state);
      receipts.splice(0, receipts.length, ...rollbackState.receipts);
    },
    commit: async () => lifecycle.push("commit"), release: () => lifecycle.push("release"),
    query: async (sql, parameters = []) => {
      if (sql.includes("SELECT document, revision")) return [[{ ...state,
        exchange_rate: JSON.stringify({ rate: 58, fetchedAt: new Date().toISOString() }) }]];
      if (sql.includes("COALESCE(MAX(id)")) { lifecycle.push("watermark"); return [[{ transaction_id: Math.max(0, ...receipts.map((row) => row.id)) }]]; }
      if (sql.includes("t.source_plan_id = ?")) { lifecycle.push("freeze-read"); return [storedRows(receipts.filter((row) =>
        row.source_plan_id === parameters[0] && row.id <= parameters[1] && row.transaction_date <= parameters[2]))]; }
      if (sql.includes("t.source_plan_id IS NOT NULL") && sql.includes("t.id <= ?")) {
        lifecycle.push("freeze-read"); return [storedRows(receipts.filter((row) => row.source_plan_id &&
          row.id <= parameters[0] && row.transaction_date <= parameters[1]))];
      }
      if (sql.includes("SET plan_record_json = ?")) {
        lifecycle.push("freeze-write"); receipts.find((row) => row.id === parameters[1]).plan_record_json = parameters[0];
        return [{ affectedRows: 1 }];
      }
      if (sql.includes("SELECT a.*")) {
        lifecycle.push("balances");
        return [accounts.map((account) => ({ ...account, native_movement: receipts.filter((row) => row.account_id === account.id &&
          row.currency === account.currency && row.transaction_date <= date)
          .reduce((sum, row) => sum + (row.kind === "income" ? 1 : -1) * row.amount, 0) }))];
      }
      if (sql.includes("SELECT id, currency")) return [accounts];
      if (sql.includes("source_plan_id IS NOT NULL")) { lifecycle.push("synchronize"); return [storedRows(receipts.filter((row) => row.source_plan_id))]; }
      if (sql.includes("t.account_id IN (?)")) return [storedRows(receipts.filter((row) => row.external_provider))];
      if (sql.includes("FROM personal_finance_transactions t WHERE t.pending = 0")) return [storedRows()];
      if (sql.includes("INSERT INTO personal_finance_transactions")) {
        const [transaction_date, kind, account_id, category, merchant, note, amount, currency, source_plan_id, source_plan_row_id,
          source_plan_leg, plan_provisional, plan_record_json] = parameters;
        const row = receipts.find((row) => row.source_plan_id === source_plan_id && row.source_plan_row_id === source_plan_row_id && row.source_plan_leg === source_plan_leg);
        assert.ok(row, "a restart refresh cannot manufacture an old manual receipt");
        Object.assign(row, { transaction_date, kind, account_id, category, merchant, note, amount, currency, plan_provisional, plan_record_json });
        return [{ affectedRows: 1 }];
      }
      throw new Error(`Unexpected restart query: ${sql}`);
    },
    execute: async (sql, parameters) => {
      assert.match(sql, /UPDATE personal_finance_planner SET document/);
      lifecycle.push("persist");
      if (failWrite) { failWrite = false; throw new Error("Injected restart persistence failure"); }
      if (sql.includes("restart_backup")) state.restart_backup ??= parameters[1];
      state.document = parameters[0]; state.revision++;
      return [{ affectedRows: 1 }];
    },
  };
  const pool = { getConnection: async () => connection, query: async (sql) => {
    if (/^\s*(CREATE TABLE|ALTER TABLE)/.test(sql)) return [{}];
    if (sql.includes("SELECT id FROM")) return [[{ id: 1 }]];
    throw new Error(`Unexpected restart schema query: ${sql}`);
  } };
  t.mock.method(mysql, "createPool", () => pool);
  const previousUrl = process.env.FINANCE_DATABASE_URL;
  process.env.FINANCE_DATABASE_URL = "mysql://test:unused@localhost/restart-test";
  t.after(() => { if (previousUrl === undefined) delete process.env.FINANCE_DATABASE_URL; else process.env.FINANCE_DATABASE_URL = previousUrl; });
  const isolated = await import(`../app/lib/financePlannerStore.js?restart-transaction=${Date.now()}`);
  const failed = await isolated.getFinancePlanner();
  assert.equal(failed.configured, false);
  assert.equal(state.document, initialDocument);
  assert.equal(state.revision, 7);
  assert.equal(state.restart_backup, null);
  assert.deepEqual(financialRows(), initialFinancial);
  assert.equal(JSON.parse(receipts[0].plan_record_json).detached, undefined, "receipt metadata rolls back with a failed reset");
  const restarted = await isolated.getFinancePlanner();
  assert.equal(restarted.configured, true);
  assert.equal(restarted.revision, 8);
  assert.equal(state.restart_backup, initialDocument);
  assert.deepEqual(restarted.document.plans[0].restart, { version: 1, date, transactionId: 13,
    balances: [
      { accountId: 1, currency: "USD", type: "checking", balance: 1252.13 },
      { accountId: 2, currency: "USD", type: "cash", balance: 67 },
      { accountId: 3, currency: "USD", type: "credit", balance: 120 },
      { accountId: 4, currency: "USD", type: "checking", balance: null },
    ], coveredEntryIds: ["old", "daily"] });
  assert.ok(lifecycle.indexOf("freeze-write") < lifecycle.indexOf("balances"));
  assert.equal(lifecycle.includes("synchronize"), false, "old posting rules never run before the restart is committed");
  for (let index = 0; index < 3; index++) assert.equal((await isolated.getFinancePlanner()).revision, 8);
  assert.equal(JSON.parse(receipts.find((row) => row.id === 13).plan_record_json).resetHistory, true,
    "secondary-plan receipts are frozen in the same current account baseline");
  await assert.rejects(() => isolated.saveFinancePlanner(original, 7), (error) => error.status === 409);
  const edited = structuredClone(restarted.document);
  delete edited.plans[0].restart;
  edited.plans[0].id = "untrusted-client-id";
  edited.plans[0].rowOrder = [{ date, rowIds: ["entry:future", "transaction:11"] }];
  edited.salary.amount += 1;
  const saved = await isolated.saveFinancePlanner(edited, 8);
  assert.equal(saved.document.plans[0].id, "plan-1");
  assert.deepEqual(saved.document.plans[0].restart, restarted.document.plans[0].restart);
  assert.deepEqual(saved.document.plans[0].rowOrder, edited.plans[0].rowOrder);
  const tampered = structuredClone(saved.document);
  tampered.plans[0].restart = { version: 99, date: "invalid", transactionId: -1 };
  const preserved = await isolated.saveFinancePlanner(tampered, 9);
  assert.deepEqual(preserved.document.plans[0].restart, restarted.document.plans[0].restart);
  assert.deepEqual(preserved.document.plans[0].rowOrder, edited.plans[0].rowOrder);
  const reloaded = await isolated.getFinancePlanner();
  assert.equal(reloaded.revision, preserved.revision, "loading a saved row order does not create another revision");
  assert.deepEqual(reloaded.document.plans[0].rowOrder, edited.plans[0].rowOrder);
  assert.equal(state.restart_backup, initialDocument);
  assert.deepEqual(financialRows(), initialFinancial);
  assert.deepEqual(accounts, initialAccounts);
});

test("default personal planner automatically includes one ongoing live workspace", () => {
  const planner = createDefaultFinancePlanner();
  assert.equal(planner.salary.amount, 0);
  assert.equal(planner.salary.currency, "USD");
  assert.equal(planner.salary.payFrequency, "biweekly");
  assert.match(planner.salary.firstPayDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(planner.plans.length, 1);
  assert.equal(planner.plans[0].id, "live-planner");
  assert.equal(planner.plans[0].continuous, true);
  assert.deepEqual(planner.plans[0].entries, []);
  assert.deepEqual(validateFinancePlanner(planner), planner);
});

test("a fresh automatic planner cannot invent income or increase projected account balances", () => {
  const planner = createDefaultFinancePlanner();
  const currentDate = planner.salary.firstPayDate;
  const accounts = [{ id: 1, name: "Checking", type: "checking", currency: "USD", nativeCurrentBalance: 1000 }];
  const range = { startDate: currentDate, endDate: addDays(currentDate, 90) };
  const view = { ...planner.plans[0], ...range };
  const rows = buildPlanRows(view, planner, 58, { today: currentDate, accounts });
  assert.ok(rows.every((row) => row.kind !== "income" || row.amount === 0));
  const projected = buildAccountPlan(view, planner, 58, { today: currentDate, accounts, rows });
  const analytics = getLivePlannerAnalytics({ today: currentDate, accounts, rows: projected.rows, range });
  assert.deepEqual(analytics.assets.USD, { current: 1000, projected: 1000, change: 0 });
  assert.equal(analytics.cashflow.USD.income, 0);
  const saved = document();
  assert.equal(ensurePrimaryFinancePlanner(saved, currentDate).salary.amount, 2000, "saved salary is never replaced by the fresh default");
});

test("primary migration preserves saved identities, history and legacy plans while expanding its storage horizon", () => {
  const planner = document();
  planner.plans[0].includeTransactions = false;
  planner.plans[0].completedRows = [{ rowId: "entry:conversion-1", completedAt: "2026-11-06T12:00:00.000Z" }];
  planner.plans[0].rowOverrides = [{ rowId: "entry:historical:2023-02-02", date: "2023-02-03", description: "Historical", amount: 1 }];
  planner.plans.push({ ...planner.plans[0], id: "legacy-plan", name: "Historical plan" });
  const before = structuredClone(planner);
  const normalized = ensurePrimaryFinancePlanner(planner, "2026-11-18");
  const primary = normalized.plans[0];
  assert.equal(primary.id, "plan-1");
  assert.equal(primary.balanceMode, "live");
  assert.equal(primary.continuous, true);
  assert.equal(primary.includeTransactions, true);
  assert.equal(primary.startDate, "2023-02-02");
  assert.equal(primary.endDate, "2027-11-18");
  assert.deepEqual(primary.entries, before.plans[0].entries);
  assert.deepEqual(primary.completedRows, before.plans[0].completedRows);
  assert.deepEqual(primary.rowOverrides, before.plans[0].rowOverrides);
  assert.deepEqual(normalized.plans[1], before.plans[1]);
  assert.deepEqual(planner, before);
  assert.deepEqual(ensurePrimaryFinancePlanner(normalized, "2026-11-18"), normalized, "repeated reads do not change the document again");
  assert.equal(ensurePrimaryFinancePlanner({ ...planner, plans: [] }, "2026-11-18").plans[0].id, "live-planner");
});

test("a planner restart retains schedules and future exceptions while capturing only known active native accounts", () => {
  const planner = validateFinancePlanner(document());
  Object.assign(planner.plans[0], { continuous: true, startDate: "2026-10-01", endDate: "2027-11-20",
    includeIncome: false, includeTransactions: false, includeAllocations: false, includeAnnualReserve: false,
    startingAccounts: [{ accountId: 1, percentage: 80 }], accountOpeningBalances: [{ accountId: 1, balance: 9999 }],
    accountLinks: { availableUsdAccountId: 1 }, openingReserveUsd: 250,
    entries: [
      { id: "old", date: "2026-11-19", kind: "expense", amount: 10, currency: "USD" },
      { id: "future", date: "2026-11-21", kind: "expense", amount: 20, currency: "USD" },
      { id: "oneoff-moved", date: "2026-11-18", kind: "expense", amount: 15, currency: "USD" },
      { id: "daily", date: "2026-11-01", kind: "expense", amount: 1, currency: "USD", recurrence: "daily", repeatUntil: null },
      { id: "moved", date: "2026-10-01", kind: "expense", amount: 2, currency: "USD", recurrence: "monthly", repeatUntil: "2026-11-01" },
      { id: "ended", date: "2026-10-01", kind: "expense", amount: 3, currency: "USD", recurrence: "daily", repeatUntil: "2026-11-01" },
    ],
    rowOverrides: [
      { rowId: "entry:daily:2026-11-19", date: "2026-11-19", description: "Old exception", amount: 2 },
      { rowId: "entry:moved:2026-11-01", date: "2026-11-22", description: "Moved future exception", amount: 4 },
      { rowId: "entry:oneoff-moved", date: "2026-11-22", description: "Moved one-off", amount: 15 },
      { rowId: "entry:deleted", date: "2026-11-22", description: "Orphan exception", amount: 15 },
    ], completedRows: [
      { rowId: "entry:old", completedAt: "2026-11-19T12:00:00.000Z" },
      { rowId: "entry:future", completedAt: "2026-11-19T12:00:00.000Z" },
      { rowId: "entry:daily:2026-11-19", completedAt: "2026-11-19T12:00:00.000Z" },
      { rowId: "entry:moved:2026-11-01", completedAt: "2026-11-19T12:00:00.000Z" },
    ] });
  const accounts = [
    { id: 1, type: "checking", currency: "USD", nativeCurrentBalance: 1252.13 },
    { id: 2, type: "credit", currency: "PHP", nativeCurrentBalance: -125 },
    { id: 3, type: "checking", currency: "USD", nativeCurrentBalance: null },
    { id: 4, type: "cash", currency: "PHP", nativeCurrentBalance: 0 },
    { id: 5, type: "checking", currency: "USD", nativeCurrentBalance: 100, isArchived: true },
    { id: 6, type: "savings", currency: "USD", nativeCurrentBalance: 100, isSyncExcluded: true },
    { id: 7, type: "checking", currency: "EUR", nativeCurrentBalance: 100 },
  ];
  const before = structuredClone({ planner, accounts });
  const restarted = createRestartedFinancePlanner(planner, accounts, { date: "2026-11-20", transactionId: 77 });
  const primary = restarted.plans[0];
  assert.deepEqual(primary.restart, { version: 1, date: "2026-11-20", transactionId: 77,
    balances: [
      { accountId: 1, type: "checking", currency: "USD", balance: 1252.13 },
      { accountId: 2, type: "credit", currency: "PHP", balance: -125 },
      { accountId: 3, type: "checking", currency: "USD", balance: null },
      { accountId: 4, type: "cash", currency: "PHP", balance: 0 },
    ], coveredEntryIds: ["old", "oneoff-moved", "daily", "moved", "ended"] });
  assert.equal(primary.id, planner.plans[0].id);
  for (const field of ["salary", "bills", "allocations"]) assert.deepEqual(restarted[field], planner[field]);
  for (const field of ["accountLinks", "includeIncome", "includeTransactions", "includeAllocations", "includeAnnualReserve"])
    assert.deepEqual(primary[field], planner.plans[0][field]);
  assert.deepEqual(primary.entries.map((entry) => entry.id), ["future", "oneoff-moved", "daily", "moved"]);
  assert.equal(primary.entries.find((entry) => entry.id === "daily").date, "2026-11-01");
  assert.deepEqual(primary.rowOverrides.map((row) => row.rowId), ["entry:moved:2026-11-01", "entry:oneoff-moved"]);
  assert.deepEqual(primary.completedRows.map((row) => row.rowId), ["entry:future", "entry:moved:2026-11-01"]);
  for (const field of ["openingUsd", "openingPhp", "openingReserveUsd", "openingReservePhp"]) assert.equal(primary[field], 0);
  assert.deepEqual(primary.startingAccounts, []);
  assert.deepEqual(primary.accountOpeningBalances, []);
  const refreshed = ensurePrimaryFinancePlanner(restarted, "2026-11-21");
  assert.deepEqual(refreshed.plans[0].restart, primary.restart);
  assert.equal(refreshed.plans[0].includeTransactions, false);
  assert.deepEqual({ planner, accounts }, before);
});

test("restart markers validate signed, zero and unknown balances without accepting malformed cutover metadata", () => {
  const planner = createRestartedFinancePlanner(validateFinancePlanner(document()), [],
    { date: "2026-11-20", transactionId: 0 });
  assert.deepEqual(validateFinancePlanner(planner).plans[0].restart,
    { version: 1, date: "2026-11-20", transactionId: 0, balances: [], coveredEntryIds: ["conversion-1"] });
  for (const patch of [
    { version: 2 }, { date: "2026-02-30" }, { transactionId: -1 }, { transactionId: Number.MAX_SAFE_INTEGER + 1 },
    { balances: null }, { balances: [{ accountId: 1, currency: "USD", type: "checking", balance: "10" }] },
    { balances: [{ accountId: 1, currency: "EUR", type: "checking", balance: 10 }] },
    { balances: [{ accountId: 1, currency: "USD", type: "checking", balance: NaN }] },
    { coveredEntryIds: ["bad:id"] },
  ]) {
    const changed = structuredClone(planner);
    Object.assign(changed.plans[0].restart, patch);
    assert.throws(() => validateFinancePlanner(changed), /restart/i);
  }
  const fresh = createRestartedFinancePlanner({ ...createDefaultFinancePlanner(), plans: [] }, [],
    { date: "2026-11-20", transactionId: 0 });
  assert.equal(fresh.plans[0].id, "live-planner");
  assert.deepEqual(validateFinancePlanner(fresh).plans[0].restart,
    { version: 1, date: "2026-11-20", transactionId: 0, balances: [], coveredEntryIds: [] });
  assert.deepEqual(createRestartedFinancePlanner(fresh, [{ id: 1, currency: "USD", type: "cash", nativeCurrentBalance: 100 }],
    { date: "2026-11-21", transactionId: 99 }).plans[0].restart, fresh.plans[0].restart,
  "an already restarted workspace cannot silently capture a second opening");
});

test("restart retains past-effective exclusions so already-covered future occurrences cannot reappear", () => {
  const planner = document();
  planner.bills = [];
  planner.allocations = [];
  Object.assign(planner.plans[0], { includeIncome: false, entries: [
    { id: "daily", date: "2026-11-21", description: "Daily expense", kind: "expense", amount: 5,
      currency: "USD", recurrence: "daily", repeatUntil: "2026-11-22" },
    { id: "once", date: "2026-11-21", description: "Already moved one-off", kind: "expense", amount: 7, currency: "USD" },
  ], rowOverrides: [
    { rowId: "entry:daily:2026-11-21", date: "2026-11-10", description: "Already paid early", amount: 5 },
    { rowId: "entry:once", date: "2026-11-10", description: "Already paid one-off", amount: 7 },
  ] });
  const clean = validateFinancePlanner(planner);
  const restarted = validateFinancePlanner(createRestartedFinancePlanner(clean, [], { date: "2026-11-20", transactionId: 99 }));
  const primary = restarted.plans[0];
  assert.deepEqual(primary.entries.map((entry) => entry.id), ["daily"]);
  assert.deepEqual(primary.rowOverrides.map((row) => row.rowId), ["entry:daily:2026-11-21"]);
  assert.equal(primary.startDate, "2026-11-10", "storage retains the exclusion date while the display floor remains the restart date");
  const rows = buildPlanRows({ ...primary, startDate: "2026-11-20", endDate: "2026-11-22" }, restarted, 58, { today: "2026-11-20" });
  assert.deepEqual(rows.map((row) => [row.id, row.amount]), [["entry:daily:2026-11-22", 5]]);
});

test("continuous storage retains decades of entries without expanding all recurring forecasts", () => {
  const planner = document();
  Object.assign(planner.plans[0], { continuous: true, startDate: "2000-01-01", endDate: "2040-12-31",
    entries: [{ id: "daily", date: "2000-01-01", description: "Daily commitment", recurrence: "daily", repeatUntil: null,
      kind: "expense", currency: "USD", amount: 1 }] });
  assert.equal(validateFinancePlanner(planner).plans[0].entries[0].date, "2000-01-01");
  planner.plans[0].continuous = false;
  assert.throws(() => validateFinancePlanner(planner), /two years/);
  planner.plans[0].continuous = "true";
  assert.throws(() => validateFinancePlanner(planner), /Continuous planner/);
  for (const invalid of [null, [], { ...planner.plans[0], entries: {} }])
    assert.throws(() => validateFinancePlanner(ensurePrimaryFinancePlanner({ ...planner, plans: [invalid] })),
      (error) => error.status === 400);
});

test("plans default to live balances, explicit snapshots stay opt-in, and live payment entries validate their card target", async () => {
  const planner = document();
  delete planner.plans[0].balanceMode;
  const clean = validateFinancePlanner(planner);
  assert.equal(clean.plans[0].balanceMode, "live");
  const untouched = await captureFinancePlannerOpenings({ query() { throw new Error("Live plans do not capture snapshots"); } }, clean);
  assert.deepEqual(untouched, clean);
  planner.plans[0].balanceMode = "invalid";
  assert.throws(() => validateFinancePlanner(planner), /balance mode/);
  planner.plans[0].balanceMode = "live";
  Object.assign(planner.plans[0].entries[0], { kind: "transfer", amountMode: "cardBalance", fromAccountId: 1, toAccountId: 2,
    scheduledRowId: "creditCardDue:2:2027-01-01" });
  const payment = validateFinancePlanner(planner);
  assert.equal(payment.plans[0].entries[0].scheduledRowId, "creditCardDue:2:2027-01-01");
  assert.equal(payment.plans[0].entries[0].amountMode, "cardBalance");
  const accounts = [{ id: 1, currency: "USD", account_type: "checking" }, { id: 2, currency: "USD", account_type: "credit" }];
  assert.doesNotThrow(() => validateFinancePlannerAccounts(payment, accounts));
  assert.throws(() => validateFinancePlannerAccounts(payment, [accounts[0], { ...accounts[1], account_type: "checking" }]), /credit card/);
  planner.plans[0].entries[0].scheduledRowId = "transaction:9";
  assert.throws(() => validateFinancePlanner(planner), /scheduled payment/);
});

test("planner account links and native opening balances round trip as positive numeric identifiers", () => {
  const planner = document();
  planner.salary.accountId = "1";
  Object.assign(planner.bills[0], {
    accountId: 4,
    reserveAccountId: 2,
    sourceAccountId: 1,
  });
  Object.assign(planner.allocations[0], { accountId: 3, sourceAccountId: 1 });
  planner.plans[0].accountOpeningBalances = [
    { accountId: "1", balance: -25.126 },
    { accountId: 2, balance: 500 },
  ];
  Object.assign(planner.plans[0].entries[0], {
    fromAccountId: 1,
    toAccountId: 5,
  });
  const before = structuredClone(planner);
  const clean = validateFinancePlanner(planner);
  assert.equal(clean.salary.accountId, 1);
  assert.equal(clean.bills[0].reserveAccountId, 2);
  assert.equal(clean.bills[0].sourceAccountId, 1);
  assert.equal(clean.allocations[0].accountId, 3);
  assert.deepEqual(clean.plans[0].accountOpeningBalances, [
    { accountId: 1, balance: -25.13 },
    { accountId: 2, balance: 500 },
  ]);
  assert.deepEqual(validateFinancePlanner(clean), clean);
  assert.deepEqual(planner, before);
});

test("manual transfers require two distinct accounts and reject unsafe account IDs", () => {
  const planner = document();
  Object.assign(planner.plans[0].entries[0], {
    kind: "transfer",
    fromAccountId: "1",
    toAccountId: "2",
  });
  const clean = validateFinancePlanner(planner);
  assert.equal(clean.plans[0].entries[0].fromAccountId, 1);
  assert.equal(clean.plans[0].entries[0].toAccountId, 2);
  for (const [fromAccountId, toAccountId] of [
    [1, 1],
    [null, 2],
    [1, null],
    ["bad", 2],
    [1, 2.5],
  ]) {
    planner.plans[0].entries[0].fromAccountId = fromAccountId;
    planner.plans[0].entries[0].toAccountId = toAccountId;
    assert.throws(() => validateFinancePlanner(planner), /accounts|account/);
  }
  for (const value of [
    -1,
    0,
    true,
    {},
    [],
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
    "1e2",
  ]) {
    const current = document();
    current.salary.accountId = value;
    assert.throws(() => validateFinancePlanner(current), /valid account/);
  }
});

test("budget column account links round trip with separate native accounts and preserve legacy plans", () => {
  assert.equal(Object.hasOwn(validateFinancePlanner(document()).plans[0], "accountLinks"), false);
  const planner = document();
  planner.plans[0].accountLinks = {
    availableUsdAccountId: "1", availablePhpAccountId: "4",
    annualReserveUsdAccountId: 2, savingsUsdAccountId: 3,
    secret: "discard",
  };
  const before = structuredClone(planner);
  const clean = validateFinancePlanner(planner);
  assert.deepEqual(clean.plans[0].accountLinks, {
    availableUsdAccountId: 1, availablePhpAccountId: 4,
    annualReserveUsdAccountId: 2, annualReservePhpAccountId: null,
    savingsUsdAccountId: 3, savingsPhpAccountId: null,
  });
  assert.deepEqual(validateFinancePlanner(clean), clean);
  assert.deepEqual(planner, before);
  const blank = document();
  blank.plans[0].accountLinks = {};
  assert.ok(Object.values(validateFinancePlanner(blank).plans[0].accountLinks).every((id) => id === null));
});

test("budget column account links reject invalid shapes, unsafe IDs and accounts shared across columns", () => {
  for (const accountLinks of [
    null, true, "accounts", [],
    { availableUsdAccountId: -1 }, { availableUsdAccountId: 0 },
    { availableUsdAccountId: true }, { availableUsdAccountId: [] },
    { availableUsdAccountId: {} }, { availableUsdAccountId: Infinity },
    { availableUsdAccountId: Number.MAX_SAFE_INTEGER + 1 },
    { availableUsdAccountId: "1e2" },
    { availableUsdAccountId: 1, annualReserveUsdAccountId: "1" },
    { annualReservePhpAccountId: 4, savingsPhpAccountId: 4 },
  ]) {
    const planner = document();
    planner.plans[0].accountLinks = accountLinks;
    assert.throws(() => validateFinancePlanner(planner), /account|accounts/);
  }
});

test("each budget column validates its active asset account and native currency", () => {
  for (const [field, currency] of [
    ["availableUsdAccountId", "USD"], ["availablePhpAccountId", "PHP"],
    ["annualReserveUsdAccountId", "USD"], ["annualReservePhpAccountId", "PHP"],
    ["savingsUsdAccountId", "USD"], ["savingsPhpAccountId", "PHP"],
  ]) {
    const source = document();
    source.plans[0].accountLinks = { [field]: 1 };
    const planner = validateFinancePlanner(source);
    const account = { id: 1, currency, type: "savings" };
    assert.deepEqual(validateFinancePlannerAccounts(planner, [account]), [1], field);
    assert.throws(() => validateFinancePlannerAccounts(planner, [{ ...account, currency: currency === "USD" ? "PHP" : "USD" }]), /currency must match/, field);
    assert.throws(() => validateFinancePlannerAccounts(planner, [{ ...account, type: "credit" }]), /must hold funds/, field);
    assert.throws(() => validateFinancePlannerAccounts(planner, [{ ...account, type: "loan" }]), /must hold funds/, field);
    assert.throws(() => validateFinancePlannerAccounts(planner, [{ ...account, isArchived: true }]), /unavailable/, field);
    assert.throws(() => validateFinancePlannerAccounts(planner, []), /unavailable/, field);
    assert.doesNotThrow(() => validateFinancePlannerAccounts(planner, [{ ...account, isArchived: true }], planner), field);
    const changed = structuredClone(planner);
    changed.plans[0].accountLinks[field] = 2;
    assert.throws(() => validateFinancePlannerAccounts(changed, [account], planner), /unavailable/, field);
  }
});

test("account validation requires native currencies and active funding accounts, while retaining removed historical links", () => {
  const planner = validateFinancePlanner(document());
  planner.salary.accountId = 1;
  planner.bills[0].reserveAccountId = 2;
  const accounts = [
    { id: 1, currency: "USD", account_type: "checking", is_archived: 0 },
    { id: 2, currency: "USD", account_type: "savings", is_archived: 0 },
  ];
  assert.deepEqual(validateFinancePlannerAccounts(planner, accounts), [1, 2]);
  assert.throws(
    () =>
      validateFinancePlannerAccounts(planner, [
        { ...accounts[0], currency: "PHP" },
        accounts[1],
      ]),
    /currency must match USD/,
  );
  assert.throws(
    () =>
      validateFinancePlannerAccounts(planner, [
        accounts[0],
        { ...accounts[1], account_type: "credit" },
      ]),
    /must hold funds/,
  );
  assert.throws(
    () =>
      validateFinancePlannerAccounts(planner, [
        { ...accounts[0], is_archived: 1 },
        accounts[1],
      ]),
    /unavailable/,
  );
  assert.doesNotThrow(() =>
    validateFinancePlannerAccounts(
      planner,
      [{ ...accounts[0], is_archived: 1 }, accounts[1]],
      planner,
    ),
  );
  const changed = structuredClone(planner);
  changed.salary.accountId = 3;
  assert.throws(
    () => validateFinancePlannerAccounts(changed, accounts, planner),
    /unavailable/,
  );
  planner.plans[0].entries[0].fromAccountId = 1;
  planner.plans[0].entries[0].toAccountId = 2;
  assert.throws(
    () => validateFinancePlannerAccounts(planner, accounts),
    /currency must match PHP/,
  );
});

test("account opening balances reject duplicate IDs and invalid native values", () => {
  for (const opening of [
    [
      { accountId: 1, balance: 1 },
      { accountId: 1, balance: 2 },
    ],
    [{ accountId: null, balance: 1 }],
    [{ accountId: 1, balance: Infinity }],
    [{ accountId: 1, balance: "100" }],
    null,
  ]) {
    const planner = document();
    planner.plans[0].accountOpeningBalances = opening;
    assert.throws(
      () => validateFinancePlanner(planner),
      /opening balance|opening balances/,
    );
  }
});

test("dated openings accommodate distinct selected, linked, annual and savings accounts", () => {
  const planner = document();
  planner.plans[0].accountOpeningBalances = Array.from({ length: 906 }, (_, index) => ({
    accountId: index + 1, balance: 200,
  }));
  assert.equal(validateFinancePlanner(planner).plans[0].accountOpeningBalances.length, 906);
  planner.plans[0].accountOpeningBalances = Array.from({ length: 1001 }, (_, index) => ({
    accountId: index + 1, balance: 200,
  }));
  assert.throws(() => validateFinancePlanner(planner), /at most 1000 account opening balances/);
});

test("live starting account selections persist bounded percentages and validate active asset accounts", () => {
  const planner = document();
  planner.plans[0].startingAccounts = [
    { accountId: "1", percentage: 80.126, secret: "discard" },
    { accountId: 2, percentage: 0 },
  ];
  const clean = validateFinancePlanner(planner);
  assert.deepEqual(clean.plans[0].startingAccounts, [
    { accountId: 1, percentage: 80.13 }, { accountId: 2, percentage: 0 },
  ]);
  const accounts = [
    { id: 1, currency: "USD", account_type: "checking" },
    { id: 2, currency: "PHP", account_type: "savings" },
  ];
  assert.deepEqual(validateFinancePlannerAccounts(clean, accounts), [1, 2]);
  assert.throws(() => validateFinancePlannerAccounts(clean, [{ ...accounts[0], account_type: "credit" }, accounts[1]]), /must hold funds/);
  assert.throws(() => validateFinancePlannerAccounts(clean, [{ ...accounts[0], currency: "EUR" }, accounts[1]]), /USD or PHP/);
  assert.throws(() => validateFinancePlannerAccounts(clean, [{ ...accounts[0], is_archived: 1 }, accounts[1]]), /unavailable/);
  assert.doesNotThrow(() => validateFinancePlannerAccounts(clean, [{ ...accounts[0], is_archived: 1 }, accounts[1]], clean));
  for (const starting of [
    [{ accountId: 1, percentage: -1 }], [{ accountId: 1, percentage: 100.001 }],
    [{ accountId: 1, percentage: "80" }], [{ accountId: 1, percentage: Infinity }],
    [{ accountId: null, percentage: 80 }],
    [{ accountId: 1, percentage: 80 }, { accountId: 1, percentage: 20 }],
    null,
  ]) {
    planner.plans[0].startingAccounts = starting;
    assert.throws(() => validateFinancePlanner(planner), /Starting balance|Starting balances|starting balance/);
  }
});

test("row order preserves date-local priority and stale canonical identifiers independently of the view", () => {
  const planner = document();
  assert.deepEqual(validateFinancePlanner(planner).plans[0].rowOrder, []);
  planner.plans[0].rowOrder = [
    { date: "2026-11-20", rowIds: [" entry:conversion-1 ", "transaction:11", "linked-transfer:12:13"], ignored: true },
    { date: "2026-11-19", rowIds: ["transaction:11", "bill:removed:2026-11-19"] },
    { date: "2030-01-01", rowIds: ["__proto__", "constructor", "future-source:unknown"] },
  ];
  const before = structuredClone(planner);
  const clean = validateFinancePlanner(planner);
  assert.deepEqual(clean.plans[0].rowOrder, [
    { date: "2026-11-20", rowIds: ["entry:conversion-1", "transaction:11", "linked-transfer:12:13"] },
    { date: "2026-11-19", rowIds: ["transaction:11", "bill:removed:2026-11-19"] },
    { date: "2030-01-01", rowIds: ["__proto__", "constructor", "future-source:unknown"] },
  ]);
  assert.deepEqual(validateFinancePlanner(clean), clean);
  assert.deepEqual(planner, before);
  assert.equal({}.polluted, undefined);
});

test("row order rejects ambiguous dates and references, invalid text and excessive collections", () => {
  const ordered = (rowOrder) => {
    const planner = document();
    planner.plans[0].rowOrder = rowOrder;
    return planner;
  };
  for (const invalid of [
    null, {}, "rows", [null], [{ date: "2026-02-30", rowIds: [] }], [{ date: "1899-12-31", rowIds: [] }],
    [{ date: "2026-11-20", rowIds: [] }, { date: "2026-11-20", rowIds: ["entry:one"] }],
    [{ date: "2026-11-20", rowIds: "entry:one" }], [{ date: "2026-11-20", rowIds: ["entry:one", " entry:one "] }],
    ...["", " ", "row\u0000id", "row\nid", "row\u007fid", "x".repeat(241), 42, true, null, {}, []]
      .map((id) => [{ date: "2026-11-20", rowIds: [id] }]),
    Array.from({ length: 2001 }, (_, index) => ({ date: addDays("2026-01-01", index), rowIds: [] })),
    [{ date: "2026-11-20", rowIds: Array.from({ length: 10001 }, (_, index) => `transaction:${index + 1}`) }],
  ]) assert.throws(() => validateFinancePlanner(ordered(invalid)), /row order/i);
  const valid = validateFinancePlanner(ordered([
    { date: "2026-11-20", rowIds: Array.from({ length: 5000 }, (_, index) => `transaction:${index + 1}`) },
    { date: "2026-11-21", rowIds: Array.from({ length: 5000 }, (_, index) => `transaction:${index + 1}`) },
  ]));
  assert.equal(valid.plans[0].rowOrder.reduce((sum, row) => sum + row.rowIds.length, 0), 10000);
});

test("completed plan rows retain orphan history but store only validated identifiers and timestamps", () => {
  const planner = document();
  const completedAt = "2026-11-02T15:00:00.000Z";
  planner.plans[0].completedRows = [
    { rowId: "bill:removed-bill:2025-01-01", completedAt, arbitrary: "discard" },
    { rowId: "entry:conversion-1", completedAt },
    { rowId: "creditCardDue:7:2026-11-15", completedAt },
  ];
  const clean = validateFinancePlanner(planner);
  assert.deepEqual(clean.plans[0].completedRows, [
    { rowId: "bill:removed-bill:2025-01-01", completedAt },
    { rowId: "entry:conversion-1", completedAt },
    { rowId: "creditCardDue:7:2026-11-15", completedAt },
  ]);
  assert.deepEqual(validateFinancePlanner(clean), clean);
  for (const completed of [
    [{ rowId: "arbitrary:thing", completedAt }],
    [{ rowId: "salary:2026-02-30", completedAt }],
    [{ rowId: "creditCardDue:7:2026-02-30", completedAt }],
    [{ rowId: "creditCardDue:0:2026-11-15", completedAt }],
    [{ rowId: "entry:conversion-1", completedAt: "2026-02-30T15:00:00.000Z" }],
    [{ rowId: "entry:conversion-1", completedAt: "yesterday" }],
    [{ rowId: "entry:conversion-1", completedAt }, { rowId: "entry:conversion-1", completedAt }],
  ]) {
    planner.plans[0].completedRows = completed;
    assert.throws(() => validateFinancePlanner(planner), /Completed row/);
  }
});

test("merged account aliases stay unavailable even if an older sync unarchives them", () => {
  const planner = validateFinancePlanner(document());
  planner.salary.accountId = 7;
  const accounts = [
    {
      id: 7,
      currency: "USD",
      account_type: "checking",
      is_archived: 0,
      merged_into_account_id: 1,
    },
  ];
  assert.throws(
    () => validateFinancePlannerAccounts(planner, accounts),
    /unavailable/,
  );
  assert.doesNotThrow(() =>
    validateFinancePlannerAccounts(planner, accounts, planner),
  );
  assert.throws(
    () =>
      validateFinancePlannerAccounts(planner, [
        {
          ...accounts[0],
          merged_into_account_id: null,
          mergedIntoAccountId: 1,
        },
      ]),
    /unavailable/,
  );
});

test("round trips annual installments, savings and two-currency conversion entries", () => {
  const planner = document();
  planner.bills[0].dueMonths = [9, 3, 9];
  const clean = validateFinancePlanner(planner);
  assert.equal(clean.bills[0].name, "Microsoft");
  assert.deepEqual(clean.bills[0].dueMonths, [3, 9]);
  assert.deepEqual(
    clean.plans[0].entries,
    planner.plans[0].entries.map((entry) => ({
      ...entry,
      recurrence: "once",
      repeatUntil: null,
      accountId: null,
      fromAccountId: null,
      toAccountId: null,
    })),
  );
});

test("conversion received amounts round trip as native destination money in either direction", () => {
  const planner = document();
  Object.assign(planner.plans[0].entries[0], { receivedAmount: 19_000.126, fromAccountId: 1, toAccountId: 2 });
  planner.plans[0].entries.push({ id: "reverse", date: "2026-11-07", description: "Convert back", kind: "conversion",
    amount: 5800, currency: "PHP", receivedAmount: 99.125, fromAccountId: 2, toAccountId: 1 });
  const before = structuredClone(planner);
  const clean = validateFinancePlanner(planner);
  assert.deepEqual(clean.plans[0].entries.map((entry) => entry.receivedAmount), [19_000.13, 99.13]);
  const accounts = [{ id: 1, currency: "USD", type: "checking" }, { id: 2, currency: "PHP", type: "savings" }];
  assert.deepEqual(validateFinancePlannerAccounts(clean, accounts), [1, 2]);
  assert.throws(() => validateFinancePlannerAccounts(clean, [{ ...accounts[0], currency: "PHP" }, accounts[1]]), /From account currency/);
  assert.throws(() => validateFinancePlannerAccounts(clean, [accounts[0], { ...accounts[1], currency: "USD" }]), /To account currency/);
  assert.throws(() => validateFinancePlannerAccounts(clean, [accounts[0]]), /unavailable/);
  assert.deepEqual(validateFinancePlanner(JSON.parse(JSON.stringify(clean))), clean);
  assert.deepEqual(planner, before);
  planner.plans[0].entries[0].receivedAmount = 999_999_999;
  assert.equal(validateFinancePlanner(planner).plans[0].entries[0].receivedAmount, 999_999_999);
});

test("blank conversion received amounts keep rate estimates and other entry kinds discard the field", () => {
  for (const receivedAmount of [undefined, null, "", "   "]) {
    const planner = document();
    planner.plans[0].entries[0].receivedAmount = receivedAmount;
    assert.equal(Object.hasOwn(validateFinancePlanner(planner).plans[0].entries[0], "receivedAmount"), false);
  }
  for (const kind of ["income", "expense", "transfer"]) {
    const planner = document();
    Object.assign(planner.plans[0].entries[0], { kind, fromAccountId: 1, toAccountId: 2, receivedAmount: "irrelevant" });
    assert.equal(Object.hasOwn(validateFinancePlanner(planner).plans[0].entries[0], "receivedAmount"), false);
  }
});

test("received amounts reject invalid or rounded-zero money on conversion entries and overrides", () => {
  for (const receivedAmount of [0, -1, Infinity, NaN, "123", false, {}, [], 1_000_000_000, 0.001]) {
    const planner = document();
    planner.plans[0].entries[0].receivedAmount = receivedAmount;
    assert.throws(() => validateFinancePlanner(planner), (error) => error.status === 400 && /received amount/.test(error.message));
    delete planner.plans[0].entries[0].receivedAmount;
    planner.plans[0].rowOverrides = [{ rowId: "entry:conversion-1", date: "2026-11-06", description: "Actual conversion",
      amount: 333.09, receivedAmount }];
    assert.throws(() => validateFinancePlanner(planner), (error) => error.status === 400 && /received amount/.test(error.message));
  }
});

test("conversion occurrence overrides preserve inherit, actual receipt, and explicit estimate reset", () => {
  const planner = document();
  Object.assign(planner.plans[0].entries[0], { recurrence: "daily", repeatUntil: "2026-11-08", receivedAmount: 19_000 });
  planner.plans[0].rowOverrides = [
    { rowId: "entry:conversion-1:2026-11-06", date: "2026-11-06", description: "Inherit actual receipt", amount: 333.09 },
    { rowId: "entry:conversion-1:2026-11-07", date: "2026-11-07", description: "Different actual receipt", amount: 200, receivedAmount: 11_500.126 },
    { rowId: "entry:conversion-1:2026-11-08", date: "2026-11-08", description: "Estimate this occurrence", amount: 100, receivedAmount: null },
    { rowId: "salary:2026-11-06", date: "2026-11-06", description: "Salary", amount: 1000, receivedAmount: "irrelevant" },
  ];
  const clean = validateFinancePlanner(planner);
  assert.equal(clean.plans[0].entries[0].receivedAmount, 19_000);
  const overrides = clean.plans[0].rowOverrides;
  assert.equal(Object.hasOwn(overrides[0], "receivedAmount"), false, "an absent override inherits the conversion entry's receipt");
  assert.equal(overrides[1].receivedAmount, 11_500.13);
  assert.equal(overrides[2].receivedAmount, null, "an explicit reset survives JSON storage and validation");
  assert.equal(Object.hasOwn(overrides[3], "receivedAmount"), false);
  assert.deepEqual(validateFinancePlanner(JSON.parse(JSON.stringify(clean))), clean);
  planner.plans[0].entries[0].kind = "income";
  assert.ok(validateFinancePlanner(planner).plans[0].rowOverrides.every((row) => !Object.hasOwn(row, "receivedAmount")),
    "changing an entry kind clears conversion-only override amounts");
});

test("recurring plan entries persist schedules, optional end dates and native account links", () => {
  const planner = document();
  planner.plans[0].entries = [
    { id: "daily", date: "2026-11-01", description: " Daily food ", kind: "expense", amount: 12.126, currency: "USD", accountId: "1", recurrence: "daily", repeatUntil: "2026-11-20", arbitrary: "discard" },
    { id: "monthly", date: "2026-11-15", description: "Convert monthly", kind: "conversion", amount: 100, currency: "USD", fromAccountId: 1, toAccountId: 2, recurrence: "monthly", repeatUntil: null },
    { id: "payday", date: "2026-11-01", description: "Payday savings", kind: "transfer", amount: 200, currency: "USD", fromAccountId: 1, toAccountId: 3, recurrence: "payday" },
  ];
  const before = structuredClone(planner);
  const clean = validateFinancePlanner(planner);
  assert.deepEqual(clean.plans[0].entries.map((entry) => [entry.recurrence, entry.repeatUntil]), [
    ["daily", "2026-11-20"], ["monthly", null], ["payday", null],
  ]);
  assert.equal(clean.plans[0].entries[0].accountId, 1);
  assert.equal(clean.plans[0].entries[0].description, "Daily food");
  assert.equal(clean.plans[0].entries[0].amount, 12.13);
  assert.equal(clean.plans[0].entries[1].toAccountId, 2);
  assert.equal(clean.plans[0].entries[2].fromAccountId, 1);
  assert.ok(!Object.hasOwn(clean.plans[0].entries[0], "arbitrary"));
  assert.deepEqual(validateFinancePlanner(clean), clean);
  assert.deepEqual(planner, before);
});

test("legacy one-time entries keep their date and clear inactive recurrence end dates", () => {
  const planner = document();
  const clean = validateFinancePlanner(planner);
  assert.equal(clean.plans[0].entries[0].recurrence, "once");
  assert.equal(clean.plans[0].entries[0].repeatUntil, null);
  assert.equal(clean.plans[0].entries[0].date, "2026-11-06");
  Object.assign(planner.plans[0].entries[0], { recurrence: "once", repeatUntil: "2026-11-30" });
  assert.equal(validateFinancePlanner(planner).plans[0].entries[0].repeatUntil, null);
});

test("entry recurrence rejects unsupported schedules and invalid or out-of-plan end dates", () => {
  for (const recurrence of [null, "weekly", "Daily", true, {}, []]) {
    const planner = document();
    planner.plans[0].entries[0].recurrence = recurrence;
    assert.throws(() => validateFinancePlanner(planner), /Entry recurrence/);
  }
  for (const repeatUntil of ["", "2026-02-30", "2026-11-05", "2026-12-01", true, {}, []]) {
    const planner = document();
    Object.assign(planner.plans[0].entries[0], { recurrence: "daily", repeatUntil });
    assert.throws(() => validateFinancePlanner(planner), /repeat end date/);
  }
  const planner = document();
  Object.assign(planner.plans[0].entries[0], { recurrence: "daily", repeatUntil: "2026-11-06" });
  assert.equal(validateFinancePlanner(planner).plans[0].entries[0].repeatUntil, "2026-11-06");
});

test("manual recurrence expansion is bounded at ten thousand dated occurrences per plan", () => {
  const planner = document();
  const plan = planner.plans[0];
  plan.startDate = "2026-01-01";
  plan.endDate = "2028-01-02";
  plan.entries = Array.from({ length: 14 }, (_, index) => ({
    id: `daily-${index}`, date: plan.startDate, description: "Daily expense", kind: "expense",
    amount: 1, currency: "USD", recurrence: "daily", repeatUntil: null,
  }));
  // Thirteen full 732-day schedules plus 484 dates exactly reach the limit.
  plan.entries[13].repeatUntil = new Date(Date.UTC(2026, 0, 1) + 483 * 86400000).toISOString().slice(0, 10);
  assert.doesNotThrow(() => validateFinancePlanner(planner));
  plan.entries[13].repeatUntil = new Date(Date.UTC(2026, 0, 1) + 484 * 86400000).toISOString().slice(0, 10);
  assert.throws(() => validateFinancePlanner(planner), /at most 10000 entry occurrences/);
});

test("recurring entry occurrence progress and exceptions keep their own dated identifiers", () => {
  const planner = document();
  Object.assign(planner.plans[0].entries[0], { recurrence: "daily", repeatUntil: "2026-11-10" });
  const completedAt = "2026-11-07T15:00:00.000Z";
  planner.plans[0].completedRows = [
    { rowId: "entry:conversion-1:2026-11-06", completedAt },
    { rowId: "entry:removed-series:2025-12-31", completedAt },
  ];
  planner.plans[0].rowOverrides = [{ rowId: "entry:conversion-1:2026-11-07", date: "2026-11-08", description: "One adjusted conversion", amount: 50 }];
  const clean = validateFinancePlanner(planner);
  assert.deepEqual(clean.plans[0].completedRows, planner.plans[0].completedRows);
  assert.deepEqual(clean.plans[0].rowOverrides, planner.plans[0].rowOverrides);
  assert.equal(clean.plans[0].entries[0].amount, 333.09);
  assert.equal(clean.plans[0].entries[0].recurrence, "daily");
  for (const invalid of ["entry:conversion-1:2026-02-30", "entry:conversion-1:1899-12-31", "entry:bad/id:2026-11-07"]) {
    planner.plans[0].completedRows = [{ rowId: invalid, completedAt }];
    assert.throws(() => validateFinancePlanner(planner), /Completed row/);
    planner.plans[0].completedRows = [];
    planner.plans[0].rowOverrides = [{ ...clean.plans[0].rowOverrides[0], rowId: invalid }];
    assert.throws(() => validateFinancePlanner(planner), /row ID|row date/);
    planner.plans[0].rowOverrides = [];
  }
});

test("legacy annual bills receive zero saved funds without changing their source document", () => {
  const planner = document();
  const before = structuredClone(planner);
  const clean = validateFinancePlanner(planner);
  assert.equal(clean.bills[0].savedAmount, 0);
  assert.deepEqual(planner, before);
  assert.equal(Object.hasOwn(planner.bills[0], "savedAmount"), false);
  assert.deepEqual(validateFinancePlanner(clean), clean);
});

test("annual saved funds round trip in the bill currency and can exceed the yearly cost", () => {
  const planner = document();
  planner.bills[0].savedAmount = 150.126;
  planner.bills.push({
    ...planner.bills[0],
    id: "php-bill",
    currency: "PHP",
    savedAmount: 12600.5,
  });
  const clean = validateFinancePlanner(planner);
  assert.equal(clean.bills[0].amount, 100);
  assert.equal(clean.bills[0].savedAmount, 150.13);
  assert.equal(clean.bills[0].currency, "USD");
  assert.equal(clean.bills[1].savedAmount, 12600.5);
  assert.equal(clean.bills[1].currency, "PHP");
  assert.deepEqual(validateFinancePlanner(clean), clean);
  planner.bills[0].savedAmount = 999_999_999;
  assert.equal(
    validateFinancePlanner(planner).bills[0].savedAmount,
    999_999_999,
  );
});

test("annual saved funds reject negative, nonfinite, nonnumeric and excessive values", () => {
  for (const savedAmount of [
    -0.01,
    NaN,
    Infinity,
    -Infinity,
    1_000_000_000,
    "100",
    null,
    true,
    {},
    [],
  ]) {
    const planner = document();
    planner.bills[0].savedAmount = savedAmount;
    assert.throws(
      () => validateFinancePlanner(planner),
      /Saved amount/,
      `saved amount ${String(savedAmount)}`,
    );
  }
});

test("monthly bills normalize stale annual saved funds to zero", () => {
  for (const savedAmount of [undefined, 100, 999_999_999, null, "stale"]) {
    const planner = document();
    Object.assign(planner.bills[0], {
      cadence: "monthly",
      dueMonths: [],
      savedAmount,
    });
    const clean = validateFinancePlanner(planner);
    assert.equal(clean.bills[0].savedAmount, 0);
    assert.deepEqual(validateFinancePlanner(clean), clean);
  }
});

test("retains a signed opening balance and allows a zero salary", () => {
  const planner = document();
  planner.salary.amount = 0;
  planner.plans[0].openingUsd = -120;
  assert.equal(validateFinancePlanner(planner).plans[0].openingUsd, -120);
});

test("rejects invalid calendar dates instead of silently rolling them forward", () => {
  const planner = document();
  planner.salary.firstPayDate = "2026-02-29";
  assert.throws(() => validateFinancePlanner(planner), /valid date/);
  planner.salary.firstPayDate = "2028-02-29";
  assert.equal(
    validateFinancePlanner(planner).salary.firstPayDate,
    "2028-02-29",
  );
});

test("rejects unknown currencies and pay schedules", () => {
  for (const [key, value] of [
    ["currency", "EUR"],
    ["payFrequency", "weekly"],
  ]) {
    const planner = document();
    planner.salary[key] = value;
    assert.throws(() => validateFinancePlanner(planner), /invalid/);
  }
});

test("rejects NaN, infinity, negative and out of bounds monthly salary", () => {
  for (const value of [NaN, Infinity, -1, 1_000_000_000, "2000", null]) {
    const planner = document();
    planner.salary.amount = value;
    assert.throws(() => validateFinancePlanner(planner), /amount/);
  }
});

test("requires an annual due month and allows an open due day for both bill frequencies", () => {
  const planner = document();
  planner.bills[0].dueMonths = [];
  assert.throws(
    () => validateFinancePlanner(planner),
    /at least one due month/,
  );
  planner.bills[0].cadence = "monthly";
  planner.bills[0].dueDay = null;
  assert.equal(validateFinancePlanner(planner).bills[0].dueDay, null);
  planner.bills[0].cadence = "annual";
  planner.bills[0].dueMonths = [11];
  assert.equal(validateFinancePlanner(planner).bills[0].dueDay, null);
});

test("monthly payments normalize two due days without changing the total monthly bill amount", () => {
  const planner = document();
  Object.assign(planner.bills[0], {
    cadence: "monthly",
    amount: 100.01,
    dueDay: 20,
    dueDays: [20, 5, 20],
    dueMonths: [],
  });
  const bill = validateFinancePlanner(planner).bills[0];
  assert.deepEqual(bill.dueDays, [5, 20]);
  assert.equal(bill.dueDay, 5);
  assert.equal(bill.amount, 100.01);
  assert.deepEqual(
    validateFinancePlanner({ ...planner, bills: [bill] }).bills[0],
    bill,
  );
});

test("legacy monthly due days are preserved and explicit empty dates remain open", () => {
  const planner = document();
  Object.assign(planner.bills[0], {
    cadence: "monthly",
    dueDay: 11,
    dueMonths: [],
  });
  assert.deepEqual(validateFinancePlanner(planner).bills[0].dueDays, [11]);
  planner.bills[0].dueDays = [];
  const open = validateFinancePlanner(planner).bills[0];
  assert.deepEqual(open.dueDays, []);
  assert.equal(open.dueDay, null);
  assert.equal(
    validateFinancePlanner(planner).salary.payFrequency,
    "semimonthly",
  );
});

test("monthly schedules reject more than two unique dates and invalid day values", () => {
  for (const dueDays of [
    [1, 15, 30],
    [0, 15],
    [15, 32],
    [1.5],
    ["15"],
    null,
    "1,15",
  ]) {
    const planner = document();
    Object.assign(planner.bills[0], {
      cadence: "monthly",
      dueMonths: [],
      dueDays,
    });
    assert.throws(
      () => validateFinancePlanner(planner),
      /two monthly due days/,
    );
  }
});

test("annual month schedules retain their single due day independently of monthly split dates", () => {
  const planner = document();
  planner.bills[0].dueDays = [4, 19];
  const annual = validateFinancePlanner(planner).bills[0];
  assert.equal(annual.dueDay, 9);
  assert.deepEqual(annual.dueMonths, [9]);
  assert.deepEqual(annual.dueDays, []);
});

test("payday bills round trip the full amount per payday with salary-owned dates", () => {
  const planner = document();
  Object.assign(planner.bills[0], {
    name: "House",
    cadence: "payday",
    currency: "PHP",
    amount: 19000.01,
    dueDay: 14,
    dueDays: [14, 28],
    dueMonths: [3, 9],
    savedAmount: 100,
  });
  const before = structuredClone(planner);
  const clean = validateFinancePlanner(planner);
  assert.equal(clean.bills[0].cadence, "payday");
  assert.equal(clean.bills[0].amount, 19000.01);
  assert.equal(clean.bills[0].currency, "PHP");
  assert.equal(clean.bills[0].dueDay, null);
  assert.deepEqual(clean.bills[0].dueDays, []);
  assert.deepEqual(clean.bills[0].dueMonths, []);
  assert.equal(clean.bills[0].savedAmount, 0);
  assert.deepEqual(validateFinancePlanner(clean), clean);
  assert.deepEqual(planner, before);
});

test("payday bills do not require fixed dates and discard stale calendar or annual fields", () => {
  for (const stale of [
    { dueDay: undefined, dueDays: undefined, dueMonths: undefined },
    {
      dueDay: 99,
      dueDays: "old dates",
      dueMonths: "old months",
      savedAmount: "old savings",
    },
    { dueDay: "14", dueDays: [0, 32], dueMonths: [0, 13], savedAmount: -100 },
  ]) {
    const planner = document();
    Object.assign(planner.bills[0], { cadence: "payday", ...stale });
    const clean = validateFinancePlanner(planner).bills[0];
    assert.equal(clean.dueDay, null);
    assert.deepEqual(clean.dueDays, []);
    assert.deepEqual(clean.dueMonths, []);
    assert.equal(clean.savedAmount, 0);
  }
});

test("payday bills still validate the payment amount, currency, name and autopay", () => {
  for (const [key, value] of [
    ["amount", -1],
    ["amount", Infinity],
    ["amount", "19000"],
    ["amount", 1_000_000_000],
    ["currency", "EUR"],
    ["name", ""],
    ["isAutopay", "false"],
    ["cadence", "weekly"],
  ]) {
    const planner = document();
    Object.assign(planner.bills[0], { cadence: "payday", [key]: value });
    assert.throws(
      () => validateFinancePlanner(planner),
      `${key} remains validated`,
    );
  }
});

test("legacy plans default to full money flow and distinct zero opening annual reserves", () => {
  const plan = validateFinancePlanner(document()).plans[0];
  assert.deepEqual(plan.rowOverrides, []);
  assert.equal(plan.includeIncome, true);
  assert.equal(plan.includeTransactions, true);
  assert.equal(plan.includeAllocations, true);
  assert.equal(plan.includeAnnualReserve, true);
  assert.equal(plan.openingReserveUsd, 0);
  assert.equal(plan.openingReservePhp, 0);
  assert.equal(plan.openingUsd, 750);
  assert.equal(plan.openingPhp, 0);
});

test("scheduled row overrides round trip per plan without changing recurring values", () => {
  const planner = document();
  planner.plans[0].rowOverrides = [
    { rowId: "allocation:saving-1:2026-11-06", date: "2026-11-07", description: "  Smaller savings this payday  ", amount: 175.126, arbitrary: "discard" },
    { rowId: "salary:2026-11-06", date: "2026-11-06", description: "Adjusted salary", amount: 1000 },
    { rowId: "bill:bill-1:2026-11-09", date: "2026-11-10", description: "Single payment", amount: 80 },
    { rowId: "reserve:PHP:2026-11-06", date: "2026-11-06", description: "Skip reserve once", amount: 0 },
    // Keep stable IDs when the source schedule or plan date range has changed.
    { rowId: "allocation:removed-allocation:2026-10-23", date: "2026-11-02", description: "Moved occurrence", amount: 25 },
  ];
  const before = structuredClone(planner);
  const clean = validateFinancePlanner(planner);
  assert.deepEqual(clean.plans[0].rowOverrides, planner.plans[0].rowOverrides.map(({ arbitrary, ...row }, index) => ({
    ...row,
    description: row.description.trim(),
    amount: index === 0 ? 175.13 : row.amount,
  })));
  assert.equal(clean.allocations[0].amount, 500);
  assert.equal(clean.salary.amount, 2000);
  assert.equal(clean.bills[0].amount, 100);
  assert.deepEqual(validateFinancePlanner(clean), clean);
  assert.deepEqual(planner, before);
});

test("row overrides reject duplicate or non-scheduled identifiers and invalid original dates", () => {
  const override = { rowId: "allocation:saving-1:2026-11-06", date: "2026-11-06", description: "Savings", amount: 250 };
  for (const rowId of [
    "transaction:123", "reserve:EUR:2026-11-06",
    "allocation:saving-1:2026-02-30", "salary:2026-13-01", "salary:1899-12-31",
    "bill:bad/id:2026-11-06", "allocation::2026-11-06", "unknown:2026-11-06",
  ]) {
    const planner = document();
    planner.plans[0].rowOverrides = [{ ...override, rowId }];
    assert.throws(() => validateFinancePlanner(planner), /row ID|row date/);
  }
  const planner = document();
  planner.plans[0].rowOverrides = [override, { ...override, amount: 100 }];
  assert.throws(() => validateFinancePlanner(planner), /unique scheduled/);
});

test("a one-off entry moved into the future retains its override through restart normalization", () => {
  const planner = document();
  planner.plans[0].rowOverrides = [{ rowId: "entry:conversion-1", date: "2026-11-25", description: "Future conversion", amount: 300 }];
  const clean = validateFinancePlanner(planner);
  const restarted = validateFinancePlanner(createRestartedFinancePlanner(clean, [], { date: "2026-11-20", transactionId: 0 }));
  assert.equal(restarted.plans[0].entries[0].id, "conversion-1");
  assert.deepEqual(restarted.plans[0].rowOverrides, clean.plans[0].rowOverrides);
  assert.equal(restarted.plans[0].restart.date, "2026-11-20");
});

test("occurrence descriptions preserve prefixed allocation labels at the recurring name limit", () => {
  const planner = document();
  planner.allocations[0].name = "s".repeat(120);
  const description = `Savings · ${planner.allocations[0].name}`;
  planner.plans[0].rowOverrides = [{
    rowId: "allocation:saving-1:2026-11-06",
    date: "2026-11-06",
    description,
    amount: 250,
  }];
  const clean = validateFinancePlanner(planner);
  assert.equal(clean.plans[0].rowOverrides[0].description, description);
  assert.equal(clean.allocations[0].name.length, 120);
  assert.equal(clean.allocations[0].amount, 500);
});

test("row overrides validate bounded money, descriptions, edited dates and collection shape", () => {
  const override = { rowId: "allocation:saving-1:2026-11-06", date: "2026-11-06", description: "Savings", amount: 250 };
  for (const [field, value] of [
    ["amount", -1], ["amount", Infinity], ["amount", NaN], ["amount", "250"],
    ["amount", null], ["amount", 1_000_000_000], ["description", "   "],
    ["description", "x".repeat(161)], ["description", null],
    ["date", "2026-02-30"], ["date", "2026-10-31"], ["date", "2026-12-01"],
  ]) {
    const planner = document();
    planner.plans[0].rowOverrides = [{ ...override, [field]: value }];
    assert.throws(() => validateFinancePlanner(planner), `Invalid override ${field} must be rejected`);
  }
  for (const rowOverrides of [null, {}, [null], new Array(10001).fill(0)]) {
    const planner = document();
    planner.plans[0].rowOverrides = rowOverrides;
    assert.throws(() => validateFinancePlanner(planner), /row override|row overrides/);
  }
});

test("plans retain selected flow switches and native opening annual reserves", () => {
  const planner = document();
  Object.assign(planner.plans[0], {
    includeTransactions: false,
    includeAllocations: false,
    includeAnnualReserve: false,
    openingReserveUsd: 120.126,
    openingReservePhp: 6500.5,
  });
  const clean = validateFinancePlanner(planner).plans[0];
  assert.equal(clean.includeTransactions, false);
  assert.equal(clean.includeAllocations, false);
  assert.equal(clean.includeAnnualReserve, false);
  assert.equal(clean.openingReserveUsd, 120.13);
  assert.equal(clean.openingReservePhp, 6500.5);
  assert.deepEqual(
    validateFinancePlanner({ ...planner, plans: [clean] }).plans[0],
    clean,
  );
});

test("reserve balances cannot be negative or nonnumeric and flow switches must be booleans", () => {
  for (const [key, value] of [
    ["openingReserveUsd", -1],
    ["openingReservePhp", null],
    ["openingReservePhp", "500"],
    ["openingReserveUsd", Infinity],
    ["openingReserveUsd", 1_000_000_000],
    ["includeTransactions", "false"],
    ["includeAllocations", null],
    ["includeAnnualReserve", 0],
  ]) {
    const planner = document();
    planner.plans[0][key] = value;
    assert.throws(() => validateFinancePlanner(planner));
  }
});

test("rejects invalid due days, due months and automatic payment flags", () => {
  for (const [key, value] of [
    ["dueDay", 32],
    ["dueDay", 1.5],
    ["dueMonths", [0]],
    ["dueMonths", [13]],
    ["isAutopay", "false"],
  ]) {
    const planner = document();
    planner.bills[0][key] = value;
    assert.throws(() => validateFinancePlanner(planner));
  }
});

test("rejects duplicate IDs to prevent ambiguous edits", () => {
  const planner = document();
  planner.bills.push({ ...planner.bills[0] });
  assert.throws(() => validateFinancePlanner(planner), /IDs must be unique/);
});

test("rejects inverted dates, plans over two years and out of range entries", () => {
  const planner = document();
  planner.plans[0].endDate = "2026-10-31";
  assert.throws(
    () => validateFinancePlanner(planner),
    /dates must be in order/,
  );
  planner.plans[0].endDate = "2029-11-30";
  assert.throws(() => validateFinancePlanner(planner), /two years/);
  planner.plans[0].endDate = "2026-11-30";
  planner.plans[0].entries[0].date = "2026-12-01";
  assert.throws(() => validateFinancePlanner(planner), /within the plan/);
});

test("strips arbitrary properties and prototype names from stored records", () => {
  const planner = document();
  planner.admin = true;
  planner.salary.sensitive = "discard";
  planner.bills[0].constructor = "discard";
  const clean = validateFinancePlanner(planner);
  assert.equal(Object.hasOwn(clean, "admin"), false);
  assert.equal(Object.hasOwn(clean.salary, "sensitive"), false);
  assert.equal(Object.hasOwn(clean.bills[0], "constructor"), false);
});

test("caps row counts and total UTF-8 document size", () => {
  const planner = document();
  planner.bills = Array.from({ length: 301 }, (_, index) => ({
    ...planner.bills[0],
    id: `bill-${index}`,
  }));
  assert.throws(() => validateFinancePlanner(planner), /at most 300/);
  planner.bills = [];
  planner.ignored = "x".repeat(1_000_000);
  assert.throws(
    () => validateFinancePlanner(planner),
    (error) => error.status === 413,
  );
});
