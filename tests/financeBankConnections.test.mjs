import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import * as activity from "../app/lib/financeActivity.mjs";
import * as planActivity from "../app/lib/financePlanActivity.mjs";
import * as identity from "../app/lib/financeAccountIdentity.mjs";
import * as postings from "../app/lib/financePlanPostings.mjs";

const require = createRequire(import.meta.url);
const { transformSync } = require("next/dist/build/swc");
const { code } = transformSync(
  await readFile(
    new URL("../app/lib/financeStore.js", import.meta.url),
    "utf8",
  ),
  {
    jsc: { parser: { syntax: "ecmascript" }, target: "es2022" },
    module: { type: "commonjs" },
  },
);
const secret = "test-only-finance-token-key";
function encryptedToken(token) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(
    "aes-256-gcm",
    crypto.createHash("sha256").update(secret).digest(),
    iv,
  );
  const encrypted = Buffer.concat([cipher.update(token), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted]
    .map((part) => part.toString("base64url"))
    .join(".");
}
function bankEnvironment(t, fetcher) {
  const keys = [
    "FINANCE_DATABASE_URL",
    "FINANCE_TOKEN_SECRET",
    "PLAID_CLIENT_ID",
    "PLAID_SECRET",
    "PLAID_ENV",
  ];
  const previous = Object.fromEntries(
    keys.map((key) => [key, process.env[key]]),
  );
  Object.assign(process.env, {
    FINANCE_DATABASE_URL: "mysql://mock",
    FINANCE_TOKEN_SECRET: secret,
    PLAID_CLIENT_ID: "mock-client",
    PLAID_SECRET: "mock-secret",
    PLAID_ENV: "sandbox",
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch =
    fetcher ||
    (() => {
      throw new Error("Unexpected provider request");
    });
  t.after(() => {
    globalThis.fetch = originalFetch;
    for (const key of keys)
      previous[key] === undefined
        ? delete process.env[key]
        : (process.env[key] = previous[key]);
  });
}
function backend(handler, transactionHooks = {}) {
  const queries = [];
  const lifecycle = [];
  const events = [];
  let inTransaction = false;
  const database = {
    async query(sql, params = []) {
      const query = {
        sql: sql.replace(/\s+/g, " ").trim(),
        params,
        inTransaction,
      };
      queries.push(query);
      events.push({ type: "query", ...query });
      return [
        (await handler(sql.replace(/\s+/g, " ").trim(), params)) ?? [],
        [],
      ];
    },
    async getConnection() {
      return database;
    },
    async beginTransaction() {
      lifecycle.push("begin");
      inTransaction = true;
      events.push({ type: "begin" });
      transactionHooks.begin?.();
    },
    async commit() {
      lifecycle.push("commit");
      inTransaction = false;
      events.push({ type: "commit" });
      transactionHooks.commit?.();
    },
    async rollback() {
      lifecycle.push("rollback");
      inTransaction = false;
      events.push({ type: "rollback" });
      transactionHooks.rollback?.();
    },
    release() {
      lifecycle.push("release");
    },
  };
  const module = { exports: {} };
  const localRequire = (specifier) => {
    if (specifier === "mysql2/promise") return { createPool: () => database };
    if (specifier === "./financeActivity.mjs") return activity;
    if (specifier === "./financePlanActivity.mjs") return planActivity;
    if (specifier === "./financeAccountIdentity.mjs") return identity;
    if (specifier === "./financePlanPostings.mjs") return postings;
    return require(specifier);
  };
  new Function("require", "module", "exports", code)(
    localRequire,
    module,
    module.exports,
  );
  return { api: module.exports, queries, lifecycle, events };
}
const response = (body, status = 200) => ({
  ok: status < 400,
  status,
  json: async () => body,
});

test("maintaining-balance settings change only the native threshold for an active savings or checking account", async (t) => {
  bankEnvironment(t);
  const account = { id: 34, account_type: "savings", currency: "PHP", opening_balance: 5000, current_balance: null,
    minimum_balance: null, native_movement: 5646.06, credit_card_due_json: null, external_provider: null };
  const before = structuredClone(account);
  const { api, queries } = backend((sql, params) => {
    if (sql.startsWith("UPDATE personal_finance_accounts SET minimum_balance")) {
      account.minimum_balance = params[0];
      return { affectedRows: 1 };
    }
  });
  for (const minimumBalance of [5000, 250.25, 0, null]) {
    assert.deepEqual(await api.updateFinanceAccountMinimumBalance({ accountId: "34", minimumBalance }), { accountId: 34, minimumBalance });
    assert.equal(account.minimum_balance, minimumBalance);
    assert.equal(activity.mapFinanceActivityAccount(account).nativeCurrentBalance, 10646.06);
  }
  const updates = queries.filter(({ sql }) => sql.startsWith("UPDATE personal_finance_accounts SET minimum_balance"));
  assert.equal(updates.length, 4);
  for (const { sql, params } of updates) {
    assert.match(sql, /account_type IN \('checking', 'savings'\)/);
    assert.match(sql, /is_archived = 0 AND is_sync_excluded = 0 AND merged_into_account_id IS NULL/);
    assert.doesNotMatch(sql.split(" WHERE ")[0], /opening_balance|current_balance|available_balance|credit_card_due_json|account_type\s*=/);
    assert.equal(params.at(-1), 34);
  }
  assert.ok(queries.some(({ sql }) => sql.includes("ADD COLUMN minimum_balance DECIMAL(13,2) NULL")));
  assert.ok(!queries.some(({ sql }) => /^(INSERT INTO|UPDATE|DELETE FROM) personal_finance_transactions/.test(sql)));
  assert.deepEqual(account, before, "clearing the threshold restores the same account without touching any funds");
});

test("maintaining-balance updates reject malformed values before database access and unavailable account types", async (t) => {
  bankEnvironment(t);
  const invalid = backend(() => { throw new Error("Invalid data must not query the database"); });
  for (const accountId of [null, undefined, 0, -1, 1.5, "1.5", "not-id", true, Number.MAX_SAFE_INTEGER + 1])
    await assert.rejects(invalid.api.updateFinanceAccountMinimumBalance({ accountId, minimumBalance: 5000 }), (error) => error.status === 400);
  for (const minimumBalance of [undefined, "5000", "", -0.01, 1.001, NaN, Infinity, 1_000_000_000])
    await assert.rejects(invalid.api.updateFinanceAccountMinimumBalance({ accountId: 34, minimumBalance }), (error) => error.status === 400);
  assert.equal(invalid.queries.length, 0);
  const missing = backend(() => ({ affectedRows: 0 }));
  await assert.rejects(missing.api.updateFinanceAccountMinimumBalance({ accountId: 34, minimumBalance: 5000 }),
    (error) => error.status === 404);
});

test("credit card autopay saves only timing preferences for an active credit account", async (t) => {
  bankEnvironment(t);
  const { api, queries } = backend(() => ({ affectedRows: 1 }));
  for (const [enabled, daysBeforeDue] of [[true, 7], [false, 7], [true, 0], [true, 31]]) {
    assert.deepEqual(await api.updateFinanceCreditCardAutopay({ accountId: 7, enabled, daysBeforeDue }), {
      accountId: 7, enabled, daysBeforeDue,
    });
  }
  const updates = queries.filter(({ sql }) => sql.startsWith("UPDATE personal_finance_accounts"));
  assert.equal(updates.length, 4);
  for (const { sql, params } of updates) {
    assert.match(sql, /account_type = 'credit' AND is_archived = 0 AND merged_into_account_id IS NULL/);
    assert.doesNotMatch(sql, /current_balance|available_balance|credit_card_due_json|credit_card_due_status|opening_balance/);
    assert.equal(params.at(-1), 7);
  }
  assert.deepEqual(updates.map(({ params }) => params.slice(0, 2)), [[1, 7], [0, 7], [1, 0], [1, 31]]);
  assert.ok(queries.some(({ sql }) => sql.includes("ADD COLUMN credit_card_autopay_enabled")));
  assert.ok(queries.some(({ sql }) => sql.includes("ADD COLUMN credit_card_autopay_days_before_due")));
});

test("credit card autopay rejects malformed preferences and unavailable accounts", async (t) => {
  bankEnvironment(t);
  const valid = { accountId: 7, enabled: true, daysBeforeDue: 7 };
  const { api, queries } = backend(() => ({ affectedRows: 0 }));
  for (const [field, values] of [
    ["accountId", [null, true, 0, -1, 2.5, Number.MAX_SAFE_INTEGER + 1, "7x"]],
    ["enabled", [null, undefined, "true", 1]],
    ["daysBeforeDue", [null, undefined, "7", -1, 32, 2.5, Infinity]],
  ]) for (const value of values) {
    await assert.rejects(api.updateFinanceCreditCardAutopay({ ...valid, [field]: value }), (error) => error.status === 400);
  }
  assert.equal(queries.length, 0, "invalid requests cannot write preferences");
  await assert.rejects(api.updateFinanceCreditCardAutopay(valid), (error) => error.status === 404);
});

test("manual card payment details save native statement data without moving funds or changing autopay", async (t) => {
  bankEnvironment(t);
  const { api, queries } = backend(() => ({ affectedRows: 1 }));
  const details = { accountId: "9", statementBalance: 14930.79, minimumPayment: 500,
    dueDate: "2026-11-25", lastStatementDate: "2026-10-31", lastPaymentAmount: 999, admin: true };
  const result = await api.updateFinanceManualCreditCardDetails(details);
  const update = queries.find(({ sql }) => sql.startsWith("UPDATE personal_finance_accounts"));
  assert.equal(update.params.at(-1), 9);
  assert.match(update.sql, /account_type = 'credit' AND is_archived = 0 AND merged_into_account_id IS NULL/);
  assert.match(update.sql, /is_sync_excluded = 0/);
  assert.match(update.sql, /external_provider IS NULL OR external_provider = ''/);
  assert.match(update.sql, /external_account_id IS NULL OR external_account_id = ''/);
  assert.doesNotMatch(update.sql, /current_balance|available_balance|opening_balance|credit_card_autopay/);
  const stored = JSON.parse(update.params[0]);
  assert.deepEqual(stored, { statementBalance: 14930.79, minimumPayment: 500, dueDate: "2026-11-25",
    lastStatementDate: "2026-10-31", lastPaymentDate: null, lastPaymentAmount: null, syncedAt: null });
  assert.deepEqual(result, { accountId: 9, creditCardDue: stored, creditCardDueStatus: "manual" });
  const mapped = activity.mapFinanceActivityAccount({ id: 9, account_type: "credit", currency: "PHP",
    opening_balance: 14930.79, credit_card_due_json: update.params[0], credit_card_due_status: "manual" });
  assert.equal(mapped.nativeCurrentBalance, 14930.79);
  assert.deepEqual(mapped.creditCardDue, stored);
  assert.equal(mapped.creditCardDueStatus, "manual");
  assert.ok(!queries.some(({ sql }) => /^(INSERT INTO|UPDATE|DELETE FROM) personal_finance_transactions/.test(sql)));

  await api.updateFinanceManualCreditCardDetails({ accountId: 9, statementBalance: 0, dueDate: "2028-02-29" });
  const zero = JSON.parse(queries.filter(({ sql }) => sql.startsWith("UPDATE personal_finance_accounts")).at(-1).params[0]);
  assert.equal(zero.statementBalance, 0);
  assert.equal(zero.minimumPayment, null);
  assert.equal(zero.lastStatementDate, null);
});

test("manual card details reject invalid dates, money and provider-managed or unavailable cards", async (t) => {
  bankEnvironment(t);
  const valid = { accountId: 9, statementBalance: 200, dueDate: "2026-11-25", minimumPayment: null, lastStatementDate: null };
  const { api, queries } = backend(() => ({ affectedRows: 0 }));
  for (const [field, values] of [
    ["accountId", [null, true, 0, -1, 2.5, Number.MAX_SAFE_INTEGER + 1, "9e0"]],
    ["statementBalance", [null, undefined, "200", -1, 1.001, Infinity, NaN, 1_000_000_000]],
    ["dueDate", [null, undefined, "", "2026-02-29", "2026-11-31", "2026-1-1", "1899-12-31", "2201-01-01"]],
    ["minimumPayment", [-1, "25", Infinity, 0.001, 201]],
    ["lastStatementDate", ["", "bad", "2026-02-30", "2026-11-26", "2201-01-01"]],
  ]) for (const value of values) {
    await assert.rejects(api.updateFinanceManualCreditCardDetails({ ...valid, [field]: value }), (error) => error.status === 400,
      `${field}: ${String(value)}`);
  }
  assert.equal(queries.length, 0, "invalid details cannot reach the database");
  await assert.rejects(api.updateFinanceManualCreditCardDetails(valid), (error) => error.status === 404);
});

test("account renaming changes only the display name for manual and bank-linked accounts", async (t) => {
  bankEnvironment(t);
  const { api, queries } = backend(() => ({ affectedRows: 1 }));
  assert.deepEqual(await api.renameFinanceAccount("9", { name: "  Daily   spending  ",
    currentBalance: 0, currency: "EUR", type: "credit", connectionId: 999 }), { id: 9, name: "Daily spending" });
  const update = queries.find(({ sql }) => sql.startsWith("UPDATE personal_finance_accounts"));
  assert.deepEqual(update.params.slice(0, 2), ["Daily spending", "Daily spending"]);
  assert.equal(update.params.at(-1), 9);
  assert.match(update.sql, /is_archived = 0 AND is_sync_excluded = 0 AND merged_into_account_id IS NULL/);
  assert.match(update.sql, /THEN name ELSE official_name END/, "legacy provider names remain available for identity matching");
  assert.doesNotMatch(update.sql.split(" WHERE ")[0], /(?:^|,)\s*(?:currency|account_type|opening_balance|current_balance|available_balance|credit_card_[a-z_]+|external_provider|external_account_id|connection_id)\s*=/);
  assert.ok(!queries.some(({ sql }) => /^(INSERT INTO|UPDATE|DELETE FROM) personal_finance_transactions/.test(sql)));
  assert.ok(queries.some(({ sql }) => sql.includes("ADD COLUMN custom_name")));
});

test("account rename rejects malformed names and cannot update removed accounts", async (t) => {
  bankEnvironment(t);
  const { api, queries } = backend(() => ({ affectedRows: 0 }));
  for (const id of [null, undefined, true, 0, -1, 2.5, Number.MAX_SAFE_INTEGER + 1, "9e0", "9x", ""])
    await assert.rejects(api.renameFinanceAccount(id, { name: "Checking" }), (error) => error.status === 400);
  for (const name of [null, undefined, true, "", "  ", "x".repeat(81)])
    await assert.rejects(api.renameFinanceAccount(9, { name }), (error) => error.status === 400);
  assert.equal(queries.length, 0);
  await assert.rejects(api.renameFinanceAccount(9, { name: "Checking" }), (error) => error.status === 404);
});

test("manual account edits reconcile native balances against recorded movement for assets and liabilities", async (t) => {
  bankEnvironment(t);
  for (const entry of [
    { type: "checking", currency: "PHP", movement: -1500, balance: 6300, opening: 7800, operator: "-" },
    { type: "credit", currency: "PHP", movement: -1500, balance: 9000, opening: 7500, operator: "+" },
    { type: "loan", currency: "USD", movement: 200, balance: -50, opening: 150, operator: "+" },
    { type: "savings", currency: "USD", movement: -50, balance: -250.25, opening: -200.25, operator: "-" },
    { type: "credit", currency: "USD", movement: -20, balance: 0, opening: -20, operator: "+" },
  ]) {
    let storedOpening;
    const { api, queries } = backend((sql, params) => {
      if (!sql.startsWith("UPDATE personal_finance_accounts a")) return;
      // Apply the emitted SQL expression to a row with existing posted activity.
      const operator = sql.match(/opening_balance = \? ([+-]) \(/)?.[1];
      assert.equal(operator, entry.operator);
      storedOpening = params[2] + (operator === "+" ? entry.movement : -entry.movement);
      return { affectedRows: 1 };
    });
    assert.deepEqual(await api.updateFinanceAccount("9", {
      name: "  Manual   account  ", type: entry.type, currentBalance: entry.balance, currency: entry.currency,
    }), { id: 9 });
    const update = queries.find(({ sql }) => sql.startsWith("UPDATE personal_finance_accounts a"));
    assert.equal(storedOpening, entry.opening);
    assert.equal(activity.mapFinanceActivityAccount({ id: 9, account_type: entry.type, currency: entry.currency,
      opening_balance: storedOpening, native_movement: entry.movement }).nativeCurrentBalance, entry.balance);
    assert.deepEqual(update.params.slice(0, 3), ["Manual account", entry.type, entry.balance]);
    assert.equal(update.params[3], activity.financeActivityWindow().today);
    assert.equal(update.params[4], null, "omitted color retains the saved color");
    assert.equal(update.params[6], 9);
    assert.deepEqual(update.params.slice(7), [entry.currency, entry.currency]);
    assert.match(update.sql, /t\.account_id = a\.id AND t\.currency = a\.currency/);
    assert.match(update.sql, /t\.pending = 0 AND t\.duplicate_of_id IS NULL AND t\.is_provider_removed = 0/);
    assert.match(update.sql, /t\.transaction_date <= \?/);
    assert.match(update.sql, /CASE WHEN t\.kind = 'income' THEN t\.amount ELSE -t\.amount END/);
    assert.match(update.sql, /color = COALESCE\(\?, color\)/);
    const setClause = update.sql.split(" WHERE a.id =")[0];
    assert.doesNotMatch(setClause, /(?:^|,)\s*(?:currency|current_balance|available_balance|credit_card_[a-z_]+)\s*=/);
    assert.ok(!queries.some(({ sql }) => /^(INSERT INTO|UPDATE|DELETE FROM) personal_finance_transactions/.test(sql)));
  }
});

test("active plan receipts are edited through their plan while detached manual history can be corrected or deleted", async (t) => {
  bankEnvironment(t);
  const input = { date: "2026-11-18", kind: "expense", accountId: null, category: "Food", merchant: "Corrected receipt",
    note: "", amount: 125, currency: "PHP" };
  for (const [row, allowed] of [
    [{ id: 9, source_plan_id: "plan", plan_generated: 1, plan_record_json: JSON.stringify({ detached: false }) }, false],
    [{ id: 9, source_plan_id: "deleted-plan", plan_generated: 1, plan_record_json: JSON.stringify({ detached: true }) }, true],
    [{ id: 9, source_plan_id: "deleted-plan", plan_generated: 0, external_provider: "plaid", external_transaction_id: "bank-9",
      plan_record_json: JSON.stringify({ detached: true }) }, false],
  ]) {
    const { api } = backend((sql) => sql.startsWith("SELECT id, external_provider") ? [row] : { affectedRows: 1 });
    if (allowed) {
      assert.deepEqual(await api.updateFinanceTransaction(9, input), { id: 9 });
      assert.deepEqual(await api.deleteFinanceTransaction(9), { id: 9 });
    } else {
      await assert.rejects(api.updateFinanceTransaction(9, input), (error) => error.status === 409);
      await assert.rejects(api.deleteFinanceTransaction(9), (error) => error.status === 409);
    }
  }
});

test("manual transaction edits hold the ownership lock until commit so planner adoption sees the corrected receipt", async (t) => {
  bankEnvironment(t);
  let receipt = { id: 9, amount: 20, source_plan_id: null, plan_generated: 0 };
  let locked = false;
  let adoptionWaiting = false;
  const adopt = () => {
    if (receipt && receipt.amount === 20) receipt.source_plan_id = "live";
  };
  const { api, queries, lifecycle } = backend((sql, params) => {
    if (sql.startsWith("SELECT id, external_provider")) {
      locked = sql.endsWith("FOR UPDATE");
      return [{ ...receipt }];
    }
    if (sql.startsWith("SELECT id, currency")) {
      if (locked) adoptionWaiting = true; else adopt();
      return [{ id: 1, currency: "USD" }];
    }
    if (sql.startsWith("UPDATE personal_finance_transactions")) {
      receipt.amount = params[6];
      return { affectedRows: 1 };
    }
    return [];
  }, { commit() {
    locked = false;
    if (adoptionWaiting) adopt();
  } });
  await api.updateFinanceTransaction(9, { date: "2026-11-18", kind: "expense", accountId: 1,
    category: "Food", merchant: "Corrected", note: "", amount: 25, currency: "USD" });
  assert.equal(receipt.amount, 25);
  assert.equal(receipt.source_plan_id, null, "a planner entry for the previous amount cannot adopt the corrected receipt");
  assert.deepEqual(lifecycle, ["begin", "commit", "release"]);
  assert.ok(queries.filter(({ sql }) => /SELECT id, external_provider|UPDATE personal_finance_transactions/.test(sql))
    .every(({ inTransaction }) => inTransaction));
});

test("audited statement adjustments reject manual edit and delete API requests", async (t) => {
  bankEnvironment(t);
  const { api, queries } = backend((sql) => sql.startsWith("SELECT id, external_provider") ? [{
    id: 40, source_plan_id: null, plan_generated: 0,
    plan_record_json: JSON.stringify({ statementReconciliation: { operationId: "statement-fix", statementDate: "2026-12-06" } }),
  }] : []);
  await assert.rejects(api.updateFinanceTransaction(40, { date: "2026-12-06", kind: "income", accountId: null,
    category: "Other", merchant: "Changed", note: "", amount: 1, currency: "PHP" }),
    (error) => error.status === 409 && /balance adjustments are read-only/.test(error.message));
  await assert.rejects(api.deleteFinanceTransaction(40), (error) => error.status === 409);
  assert.ok(!queries.some(({ sql }) => /^(UPDATE|DELETE FROM) personal_finance_transactions/.test(sql)));
});

test("manual receipt deletes and failed edits release transactional ownership locks", async (t) => {
  bankEnvironment(t);
  for (const operation of ["delete", "failure"]) {
    let receipt = { id: 9, amount: 20, source_plan_id: null, plan_generated: 0 };
    let original;
    const { api, queries, lifecycle } = backend((sql) => {
      if (sql.startsWith("SELECT id, external_provider")) {
        assert.match(sql, /FOR UPDATE$/);
        return [receipt];
      }
      if (sql.startsWith("DELETE FROM personal_finance_transactions")) {
        receipt = null;
        return { affectedRows: 1 };
      }
      if (sql.startsWith("UPDATE personal_finance_transactions")) {
        receipt.amount = 25;
        throw new Error("Write failed");
      }
      return [];
    }, { begin() { original = structuredClone(receipt); }, rollback() { receipt = original; } });
    if (operation === "delete") {
      await api.deleteFinanceTransaction(9);
      assert.equal(receipt, null);
      assert.deepEqual(lifecycle, ["begin", "commit", "release"]);
    } else {
      await assert.rejects(api.updateFinanceTransaction(9, { date: "2026-11-18", kind: "expense", accountId: null,
        category: "Food", merchant: "Corrected", note: "", amount: 25, currency: "USD" }), /Write failed/);
      assert.equal(receipt.amount, 20);
      assert.deepEqual(lifecycle, ["begin", "rollback", "release"]);
    }
    assert.ok(queries.filter(({ sql }) => /^(?:DELETE FROM|UPDATE) personal_finance_transactions/.test(sql)).every(({ inTransaction }) => inTransaction));
  }
});

test("malformed destructive IDs cannot be coerced into another account or receipt", async (t) => {
  bankEnvironment(t);
  const { api, queries } = backend((sql) => sql.startsWith("SELECT id FROM personal_finance_accounts")
    ? [{ id: 1 }] : { affectedRows: 1 });
  for (const id of [true, false, {}, [1], "1e0", " 1 ", "1.0", 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(api.archiveFinanceAccount(id), (error) => error.status === 400, String(id));
    await assert.rejects(api.deleteFinanceTransaction(id), (error) => error.status === 400, String(id));
  }
  assert.ok(!queries.some(({ sql }) => /^(?:DELETE FROM personal_finance_transactions|UPDATE personal_finance_accounts SET is_archived)/.test(sql)));
  assert.deepEqual(await api.archiveFinanceAccount("1"), { id: 1 }, "ordinary numeric string IDs remain valid");
});

test("manual account edits reject malformed values before database access", async (t) => {
  bankEnvironment(t);
  const valid = { name: "Cash", type: "cash", currentBalance: 125.50 };
  const { api, queries } = backend(() => ({ affectedRows: 1 }));
  for (const id of [null, undefined, true, 0, -1, 2.5, Number.MAX_SAFE_INTEGER + 1, "9e0", "9x", ""])
    await assert.rejects(api.updateFinanceAccount(id, valid), (error) => error.status === 400);
  for (const [field, values] of [
    ["name", [null, undefined, true, "", "  ", "x".repeat(81)]],
    ["type", [null, undefined, true, "", "debit", "credit card"]],
    ["currentBalance", [null, undefined, true, "125.50", "", NaN, Infinity, 1.001, 1_000_000_000, -1_000_000_000]],
    ["color", [true, "red", "#fff"]],
    ["currency", [true, "EUR", "php", ""]],
  ]) for (const value of values)
    await assert.rejects(api.updateFinanceAccount(9, { ...valid, [field]: value }), (error) => error.status === 400,
      `${field}: ${String(value)}`);
  assert.equal(queries.length, 0, "invalid edits cannot reach the database");
});

test("account edit SQL only matches active manual accounts and keeps the stored currency", async (t) => {
  bankEnvironment(t);
  const { api, queries } = backend(() => ({ affectedRows: 0 }));
  await assert.rejects(api.updateFinanceAccount(9, { name: "Manual card", type: "credit", currentBalance: 50,
    currency: "PHP", color: "#548564" }), (error) => error.status === 404);
  const update = queries.find(({ sql }) => sql.startsWith("UPDATE personal_finance_accounts a"));
  assert.match(update.sql, /custom_name = NULL/, "the manual editor clears an obsolete display override");
  assert.match(update.sql, /a\.is_archived = 0 AND a\.is_sync_excluded = 0/);
  assert.match(update.sql, /a\.merged_into_account_id IS NULL AND a\.connection_id IS NULL/);
  assert.match(update.sql, /a\.external_provider IS NULL OR a\.external_provider = ''/);
  assert.match(update.sql, /a\.external_account_id IS NULL OR a\.external_account_id = ''/);
  assert.match(update.sql, /a\.currency IN \('USD', 'PHP'\) AND \(\? IS NULL OR a\.currency = \?\)/);
  assert.equal(update.params[4], "#548564");
  assert.deepEqual(update.params.slice(-2), ["PHP", "PHP"]);
});

function manualCorrectionBackend({ failCorrection = false, restarted = true } = {}) {
  const currentDate = activity.financeActivityWindow().today;
  let account = { id: 9, name: "Cash", account_type: "cash", currency: "PHP", opening_balance: 0 };
  let transactions = [];
  let snapshot;
  const document = { salary: {}, bills: [], allocations: [], plans: [{ id: "live", continuous: true,
    ...(restarted ? { restart: { version: 1, date: "1900-01-01", transactionId: 0, balances: [], coveredEntryIds: [] } } : {}),
    balanceMode: "live", startDate: currentDate, endDate: currentDate, includeIncome: false,
    includeAllocations: false, includeAnnualReserve: false, completedRows: [], entries: [{ id: "new-day",
      date: currentDate, description: "Today's income", kind: "income", amount: 1000, currency: "PHP", accountId: 9 }] }] };
  const movement = () => transactions.filter((row) => row.transaction_date <= currentDate)
    .reduce((sum, row) => sum + (row.kind === "income" ? 1 : -1) * row.amount, 0);
  const harness = backend((sql, params) => {
    if (sql.startsWith("SELECT document")) return [{ document, exchange_rate: JSON.stringify({ rate: 58 }) }];
    if (sql.startsWith("SELECT a.*")) return [{ ...account, native_movement: movement() }];
    if (sql.startsWith("SELECT t.*")) return structuredClone(transactions);
    if (sql.startsWith("INSERT INTO personal_finance_transactions")) {
      const previous = transactions.find((row) => row.source_plan_id === params[8] &&
        row.source_plan_row_id === params[9] && row.source_plan_leg === params[10]);
      const row = { id: previous?.id || 100, transaction_date: params[0], kind: params[1], account_id: params[2], category: params[3],
        merchant: params[4], note: params[5], amount: params[6], currency: params[7], source_plan_id: params[8],
        source_plan_row_id: params[9], source_plan_leg: params[10], plan_generated: 1, plan_provisional: params[11], plan_record_json: params[12] };
      if (previous) Object.assign(previous, row); else transactions.push(row);
      return { affectedRows: 1 };
    }
    if (sql.startsWith("UPDATE personal_finance_accounts a")) {
      if (failCorrection) throw new Error("Calibration failed");
      account.opening_balance = params[2] - movement();
      return { affectedRows: 1 };
    }
  }, {
    begin() { snapshot = structuredClone({ account, transactions }); },
    rollback() { ({ account, transactions } = snapshot); },
  });
  return { ...harness, currentDate, account: () => structuredClone(account), transactions: () => structuredClone(transactions),
    balance: () => activity.mapFinanceActivityAccount({ ...account, native_movement: movement() }).nativeCurrentBalance };
}

test("manual balance correction materializes a new day's planner income inside the same transaction", async (t) => {
  bankEnvironment(t);
  const store = manualCorrectionBackend();
  assert.equal(store.transactions().length, 0);
  await store.api.updateFinanceAccount(9, { name: "Cash", type: "cash", currency: "PHP", currentBalance: 500 });
  assert.equal(store.transactions().length, 1);
  assert.equal(store.transactions()[0].amount, 1000);
  assert.equal(store.account().opening_balance, -500);
  assert.equal(store.balance(), 500);
  assert.deepEqual(store.lifecycle, ["begin", "commit", "release"]);
  const locked = store.queries.findIndex(({ sql }) => sql.startsWith("SELECT document") && sql.endsWith("FOR UPDATE"));
  const posted = store.queries.findIndex(({ sql }) => sql.startsWith("INSERT INTO personal_finance_transactions"));
  const corrected = store.queries.findIndex(({ sql }) => sql.startsWith("UPDATE personal_finance_accounts a"));
  assert.ok(locked >= 0 && posted > locked && corrected > posted);
  assert.ok(store.queries.slice(locked, corrected + 1).every((query) => query.inTransaction));
  assert.equal(store.queries[corrected].params[3], store.currentDate);
  const refreshed = await store.api.getFinanceActivity();
  assert.equal(refreshed.accounts[0].nativeCurrentBalance, 500, "refreshing cannot apply today's salary after calibration");
});

test("manual balance edits before the first restart cannot replay legacy planner activity", async (t) => {
  bankEnvironment(t);
  const store = manualCorrectionBackend({ restarted: false });
  await store.api.updateFinanceAccount(9, { name: "Cash", type: "cash", currency: "PHP", currentBalance: 500 });
  assert.deepEqual(store.transactions(), []);
  assert.equal(store.account().opening_balance, 500);
  assert.equal(store.balance(), 500);
  assert.equal((await store.api.getFinanceActivity()).accounts[0].nativeCurrentBalance, 500);
  assert.deepEqual(store.transactions(), [], "opening another screen cannot materialize old money before the reset captures it");
});

test("failed manual calibration rolls back both the new planner receipt and its opening baseline", async (t) => {
  bankEnvironment(t);
  const store = manualCorrectionBackend({ failCorrection: true });
  await assert.rejects(store.api.updateFinanceAccount(9, { name: "Cash", type: "cash", currentBalance: 500 }), /Calibration failed/);
  assert.equal(store.account().opening_balance, 0);
  assert.equal(store.transactions().length, 0);
  assert.equal(store.balance(), 0);
  assert.deepEqual(store.lifecycle, ["begin", "rollback", "release"]);
});

test("dashboard reads materialize live planner activity before returning manual balances", async (t) => {
  bankEnvironment(t);
  const store = manualCorrectionBackend();
  const dashboard = await store.api.getFinanceDashboard();
  assert.equal(store.transactions().length, 1);
  assert.equal(dashboard.accounts[0].nativeCurrentBalance, 1000);
  assert.equal(dashboard.accounts[0].currentBalance, 17.24);
  const insert = store.queries.findIndex(({ sql }) => sql.startsWith("INSERT INTO personal_finance_transactions"));
  const read = store.queries.findIndex(({ sql }) => sql.startsWith("SELECT a.*") && sql.includes("c.institution_name"));
  assert.ok(insert >= 0 && read > insert);
});

test("legacy dashboard returns pending rows but excludes pending and future activity from actual totals and charts", async (t) => {
  bankEnvironment(t);
  const currentDate = activity.financeActivityWindow().today;
  const month = currentDate.slice(0, 7);
  const tomorrow = new Date(Date.parse(`${currentDate}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const row = (id, kind, amount, extra = {}) => ({ id, transaction_date: currentDate, kind, amount, currency: "USD", category: "Food", pending: 0, ...extra });
  const transactions = [row(1, "income", 100), row(2, "expense", 20), row(3, "expense", 30, { pending: 1 }),
    row(4, "income", 40, { pending: 1 }), row(5, "expense", 50, { transaction_date: tomorrow }),
    row(6, "income", 60, { transaction_date: tomorrow })];
  const { api, queries } = backend((sql, params) => {
    if (sql.startsWith("SELECT setting_key")) return [{ setting_key: "exchangeRate", setting_value: "58" },
      { setting_key: "exchangeRateUpdatedAt", setting_value: new Date().toISOString() }];
    if (sql.startsWith("SELECT t.id,")) return transactions;
    if (sql.startsWith("SELECT DATE_FORMAT(transaction_date")) return [{ budget_month: month,
      income_usd: sql.includes("pending = 0") && params.at(-1) === currentDate ? 100 : 200, income_php: 0,
      expenses_usd: sql.includes("pending = 0") && params.at(-1) === currentDate ? 20 : 100, expenses_php: 0 }];
    if (sql.startsWith("SELECT id, budget_month")) return [{ id: 1, budget_month: month, category: "Food", amount: 100, currency: "USD" }];
    return [];
  });
  const result = await api.getFinanceDashboard({ month });
  assert.equal(result.transactions.length, 6);
  assert.equal(result.transactions.filter((transaction) => transaction.pending).length, 2);
  assert.equal(result.summary.incomeUsd, 100);
  assert.equal(result.summary.expensesUsd, 20);
  assert.equal(result.summary.budgetUsedUsd, 20);
  assert.equal(result.categorySpend.find((category) => category.category === "Food").spentUsd, 20);
  assert.equal(result.monthlySeries.at(-1).incomeUsd, 100);
  assert.equal(result.monthlySeries.at(-1).expensesUsd, 20);
  const series = queries.find(({ sql }) => sql.startsWith("SELECT DATE_FORMAT(transaction_date"));
  assert.match(series.sql, /pending = 0/);
  assert.match(series.sql, /transaction_date <= \?/);
  assert.match(series.sql, /duplicate_of_id IS NULL AND is_provider_removed = 0/);
});

test("dashboard account balances share manual math and reported bank balances with activity", async (t) => {
  bankEnvironment(t);
  const rows = [
    { id: 1, account_type: "checking", currency: "USD", opening_balance: 100, native_movement: 50 },
    { id: 2, account_type: "credit", currency: "USD", opening_balance: 100, native_movement: -20 },
    { id: 3, account_type: "savings", currency: "PHP", opening_balance: 1000, native_movement: 100 },
    { id: 4, account_type: "credit", currency: "PHP", opening_balance: 1000, native_movement: -100 },
    { id: 5, account_type: "credit", currency: "PHP", opening_balance: 50, native_movement: 75 },
    { id: 6, account_type: "checking", currency: "PHP", opening_balance: 0, current_balance: 5800,
      external_provider: "plaid", external_account_id: "bank-6", plan_pending_movement: -580, native_movement: -9999 },
  ];
  const store = backend((sql) => {
    if (sql.startsWith("SELECT a.*") && sql.includes("c.institution_name")) return rows;
    if (sql.startsWith("SELECT setting_key")) return [
      { setting_key: "exchangeRate", setting_value: "58" },
      { setting_key: "exchangeRateUpdatedAt", setting_value: new Date().toISOString() },
    ];
  });
  const dashboard = await store.api.getFinanceDashboard();
  assert.deepEqual(dashboard.accounts.map((account) => account.nativeCurrentBalance), [150, 120, 1100, 1100, -25, 5800]);
  assert.deepEqual(dashboard.accounts.map((account) => account.currentBalance), [150, -120, 18.97, -18.97, 0.43, 100]);
  assert.deepEqual(dashboard.accounts.map((account) => account.nativeCurrentBalance), rows.map(activity.mapFinanceActivityAccount).map((account) => account.nativeCurrentBalance));
  assert.equal(dashboard.summary.totalBalanceUsd, 130.43);
  assert.equal(dashboard.accounts[5].bankReportedBalance, 5800);
  const query = store.queries.find(({ sql }) => sql.startsWith("SELECT a.*") && sql.includes("c.institution_name"));
  assert.match(query.sql, /t\.account_id = a\.id AND t\.currency = a\.currency/);
  assert.match(query.sql, /t\.pending = 0 AND t\.duplicate_of_id IS NULL AND t\.is_provider_removed = 0/);
  assert.match(query.sql, /t\.transaction_date <= \?/);
  assert.deepEqual(query.params, [activity.financeActivityWindow().today]);
});

test("removing an account persists the sync exclusion and retains financial history", async (t) => {
  bankEnvironment(t);
  const { api, queries } = backend((sql) =>
    sql.startsWith("SELECT id FROM personal_finance_accounts")
      ? [{ id: 7 }]
      : { affectedRows: 1 },
  );
  assert.deepEqual(await api.archiveFinanceAccount(7), { id: 7 });
  assert.ok(
    queries.some((query) => query.sql.includes("is_sync_excluded = 1")),
  );
  assert.ok(!queries.some((query) => /^DELETE/.test(query.sql)));
});

test("superseded and disconnected connections cannot sync or request update-mode tokens", async (t) => {
  bankEnvironment(t);
  for (const status of ["superseded", "disconnected"]) {
    const { api } = backend((sql) =>
      sql.includes("FROM personal_finance_connections")
        ? [
            {
              id: 1,
              provider: "plaid",
              status,
              encrypted_access_token: encryptedToken("test-token"),
            },
          ]
        : [],
    );
    await assert.rejects(
      api.syncFinanceConnection(1),
      (error) => error.status === 409,
    );
    await assert.rejects(
      api.createPlaidLinkToken("owner@example.com", { connectionId: 1 }),
      (error) => error.status === 400,
    );
  }
});

test("update mode reuses the existing Item and enables account selection without exchanging a token", async (t) => {
  const requests = [];
  bankEnvironment(t, async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) });
    return response({ link_token: "mock-link", expiration: "2026-11-03" });
  });
  const { api } = backend((sql) =>
    sql.includes("FROM personal_finance_connections")
      ? [
          {
            provider: "plaid",
            status: "active",
            encrypted_access_token: encryptedToken("existing-item-token"),
          },
        ]
      : [],
  );
  const result = await api.createPlaidLinkToken("owner@example.com", {
    connectionId: 3,
  });
  assert.equal(result.connectionId, 3);
  assert.equal(requests.length, 1);
  assert.ok(requests[0].url.endsWith("/link/token/create"));
  assert.equal(requests[0].body.access_token, "existing-item-token");
  assert.deepEqual(requests[0].body.update, {
    account_selection_enabled: true,
  });
  assert.equal(requests[0].body.products, undefined);
  assert.equal(requests[0].body.transactions, undefined);
  assert.deepEqual(requests[0].body.additional_consented_products, ["liabilities"]);
});

test("new Plaid links collect optional liability consent without restricting checking-only banks", async (t) => {
  let body;
  bankEnvironment(t, async (_url, options) => {
    body = JSON.parse(options.body);
    return response({link_token: "mock-link"});
  });
  const {api} = backend(() => []);
  await api.createPlaidLinkToken("owner@example.com");
  assert.ok(body.products.includes("transactions"));
  assert.ok(!body.products.includes("liabilities"));
  assert.deepEqual(body.additional_consented_products, ["liabilities"]);
});

test("Link retries only optional Liabilities product access failures and preserves required products", async (t) => {
  const requests = [];
  bankEnvironment(t, async (_url, options) => {
    const body = JSON.parse(options.body);
    requests.push(body);
    return body.additional_consented_products
      ? response({error_code: "INVALID_PRODUCT", error_message: "client is not authorized to access liabilities"}, 400)
      : response({link_token: "fallback-link"});
  });
  const {api} = backend((sql) => sql.includes("FROM personal_finance_connections")
    ? [{provider: "plaid", status: "active", encrypted_access_token: encryptedToken("existing-token")}]
    : []);
  for (const data of [{}, {connectionId: 3}]) {
    requests.length = 0;
    const result = await api.createPlaidLinkToken("owner@example.com", data);
    assert.equal(result.linkToken, "fallback-link");
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[0].products, requests[1].products);
    assert.deepEqual(requests[0].update, requests[1].update);
    assert.deepEqual(requests[0].transactions, requests[1].transactions);
    assert.equal(requests[1].additional_consented_products, undefined);
  }
});

test("Link does not retry authentication and outage errors as optional product failures", async (t) => {
  let count = 0;
  let providerCode = "INVALID_API_KEYS";
  bankEnvironment(t, async () => {
    count++;
    return response({error_code: providerCode, error_message: "Provider request failed"}, 400);
  });
  const {api} = backend(() => []);
  for (const code of ["INVALID_API_KEYS", "INTERNAL_SERVER_ERROR"]) {
    count = 0;
    providerCode = code;
    await assert.rejects(api.createPlaidLinkToken("owner@example.com"), /Provider request failed/);
    assert.equal(count, 1);
  }
});

test("unlink revokes the provider Item then atomically disables syncing while retaining transaction rows", async (t) => {
  const requests = [];
  bankEnvironment(t, async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) });
    return response({ request_id: "mock" });
  });
  const { api, queries, lifecycle } = backend((sql) =>
    sql.startsWith("SELECT provider, status")
      ? [
          {
            provider: "plaid",
            status: "active",
            encrypted_access_token: encryptedToken("unlink-token"),
          },
        ]
      : [],
  );
  assert.deepEqual(await api.unlinkFinanceConnection(3), {
    id: 3,
    status: "disconnected",
  });
  assert.ok(requests[0].url.endsWith("/item/remove"));
  assert.equal(requests[0].body.access_token, "unlink-token");
  assert.deepEqual(lifecycle, ["begin", "commit", "release"]);
  assert.ok(
    queries.some((query) =>
      query.sql.includes("encrypted_access_token = NULL"),
    ),
  );
  assert.ok(
    queries.some((query) =>
      query.sql.startsWith(
        "UPDATE personal_finance_accounts SET is_archived = 1",
      ),
    ),
  );
  assert.ok(!queries.some((query) => /^DELETE/.test(query.sql)));
});

test("provider unlink failure retains local credentials for a safe retry", async (t) => {
  bankEnvironment(t, async () =>
    response(
      { error_code: "INTERNAL_ERROR", error_message: "Provider unavailable" },
      500,
    ),
  );
  const { api, queries, lifecycle } = backend((sql) =>
    sql.startsWith("SELECT provider, status")
      ? [
          {
            provider: "plaid",
            status: "active",
            encrypted_access_token: encryptedToken("unlink-token"),
          },
        ]
      : [],
  );
  await assert.rejects(
    api.unlinkFinanceConnection(3),
    (error) => error.status === 502,
  );
  assert.deepEqual(lifecycle, []);
  assert.ok(
    !queries.some((query) =>
      query.sql.includes("encrypted_access_token = NULL"),
    ),
  );
});

const identityAccount = (id, connectionId, overrides = {}) => ({
  id,
  name: "Savings",
  official_name: "Savings",
  account_type: "savings",
  currency: "USD",
  external_provider: "plaid",
  external_account_id: `external-${id}`,
  connection_id: connectionId,
  institution_id: "bank",
  connection_status: "active",
  account_mask: "1234",
  persistent_account_id: "same-savings",
  is_archived: 0,
  is_sync_excluded: 0,
  current_balance: 503.7,
  available_balance: 503.7,
  ...overrides,
});

test("repair preview reads cached provider identity and leaves financial records untouched", async (t) => {
  const endpoints = [];
  bankEnvironment(t, async (url, options) => {
    endpoints.push(url);
    const token = JSON.parse(options.body).access_token;
    return response({
      accounts: [
        {
          account_id: token === "old" ? "external-2" : "external-30",
          name: "Savings",
          mask: "1234",
          persistent_account_id: "same-savings",
        },
      ],
    });
  });
  const rows = [
    identityAccount(2, 1),
    identityAccount(30, 3),
    identityAccount(28, 3, {
      account_mask: "5678",
      persistent_account_id: "new-savings",
    }),
  ];
  const { api, queries, lifecycle } = backend((sql) => {
    if (sql.startsWith("SELECT a.*, c.institution_id")) return rows;
    if (sql.startsWith("SELECT id, institution_id"))
      return [
        {
          id: 1,
          institution_id: "bank",
          encrypted_access_token: encryptedToken("old"),
        },
        {
          id: 3,
          institution_id: "bank",
          encrypted_access_token: encryptedToken("new"),
        },
      ];
    return [];
  });
  const result = await api.repairDuplicateFinanceAccounts({ preview: true });
  assert.equal(result.duplicateAccounts, 1);
  assert.deepEqual(result.groups[0].duplicateIds, [30]);
  assert.ok(result.unmatchedAccounts.some((account) => account.id === 28));
  assert.ok(endpoints.every((url) => url.endsWith("/accounts/get")));
  assert.ok(
    !queries.some((query) => /^(UPDATE|DELETE|INSERT)/.test(query.sql)),
  );
  assert.deepEqual(lifecycle, []);
  assert.ok(!JSON.stringify(result).includes("encrypted_access_token"));
  assert.ok(!JSON.stringify(result).includes("same-savings"));
});

test("repair uses locked removal flags, preserves imported copies and remaps planner references in one transaction", async (t) => {
  bankEnvironment(t, async () => response({ accounts: [] }));
  const rows = [identityAccount(2, 1), identityAccount(30, 3)];
  const planner = {
    salary: { accountId: null },
    bills: [{ reserveAccountId: 30, savedAmount: 503.7 }],
    plans: [],
  };
  const tx = [
    {
      id: 1,
      external_provider: "plaid",
      import_connection_id: 1,
      import_account_key: "old",
      transaction_date: "2026-11-01",
      kind: "income",
      amount: 100,
      currency: "USD",
      merchant: "Transfer",
      pending: 0,
    },
    {
      id: 2,
      external_provider: "plaid",
      import_connection_id: 3,
      import_account_key: "new",
      transaction_date: "2026-11-01",
      kind: "income",
      amount: 100,
      currency: "USD",
      merchant: "Transfer",
      pending: 0,
    },
  ];
  const { api, queries, lifecycle } = backend((sql, params) => {
    if (sql.startsWith("SELECT a.*, c.institution_id"))
      return rows.map((row) => ({
        ...row,
        ...(sql.endsWith("FOR UPDATE") && row.id === 2
          ? { is_sync_excluded: 1, is_archived: 1 }
          : {}),
      }));
    if (sql.startsWith("SELECT id, institution_id")) return [];
    if (sql.startsWith("SELECT *, DATE_FORMAT")) return tx;
    if (sql.startsWith("SELECT document, revision"))
      return [{ document: JSON.stringify(planner), revision: 1 }];
    if (
      sql.startsWith(
        "SELECT id FROM personal_finance_accounts WHERE connection_id",
      )
    )
      return params[0] === 1 ? [] : [{ id: 2 }];
    return { affectedRows: 1 };
  });
  const result = await api.repairDuplicateFinanceAccounts({ preview: false });
  assert.equal(result.mergedAccounts, 1);
  assert.equal(result.duplicateTransactions, 1);
  assert.deepEqual(lifecycle, ["begin", "commit", "release"]);
  const canonicalUpdate = queries.find((query) =>
    query.sql.includes("SET connection_id = ?"),
  );
  assert.equal(
    canonicalUpdate.params.at(-3),
    1,
    "concurrent exclusion stays set",
  );
  assert.equal(
    canonicalUpdate.params.at(-2),
    1,
    "removed account stays archived",
  );
  const plannerUpdate = queries.find((query) =>
    query.sql.startsWith("UPDATE personal_finance_planner"),
  );
  assert.equal(
    JSON.parse(plannerUpdate.params[0]).bills[0].reserveAccountId,
    2,
  );
  assert.equal(JSON.parse(plannerUpdate.params[0]).bills[0].savedAmount, 503.7);
  assert.ok(
    queries.some((query) => query.sql.includes("duplicate_of_id = CASE id")),
  );
  assert.ok(!queries.some((query) => /^DELETE/.test(query.sql)));
});

function syncBackend({ excluded = false, removedOwner = 3, creditDue = null, onQuery } = {}) {
  return backend((sql, params) => {
    const intercepted = onQuery?.(sql, params);
    if (intercepted !== undefined) return intercepted;
    if (
      sql.startsWith("SELECT id, provider, status") ||
      sql.startsWith("SELECT id, institution_name, status")
    ) {
      return [
        {
          id: 3,
          provider: "plaid",
          status: "active",
          institution_name: "Bank",
          encrypted_access_token: encryptedToken("sync-token"),
        },
      ];
    }
    if (sql.startsWith("SELECT institution_id, status"))
      return [{ institution_id: "bank", status: "active" }];
    if (sql.startsWith("SELECT status, sync_cursor FROM personal_finance_connections"))
      return [{ status: "active" }];
    if (sql.startsWith("SELECT a.id FROM personal_finance_account_aliases"))
      return [{ id: 2 }];
    if (sql.startsWith("SELECT a.id FROM personal_finance_accounts a"))
      return [{ id: 2 }];
    if (sql.startsWith("SELECT is_sync_excluded"))
      return [{ is_sync_excluded: excluded ? 1 : 0 }];
    if (sql.startsWith("SELECT credit_card_due_json"))
      return [{ credit_card_due_json: creditDue && JSON.stringify(creditDue) }];
    if (sql.startsWith("SELECT DISTINCT account_id"))
      return [{ account_id: 2 }];
    if (sql.startsWith("SELECT t.id, t.duplicate_of_id"))
      return [
        { id: 20, duplicate_of_id: 10, owner_connection_id: removedOwner },
      ];
    if (sql.startsWith("SELECT *, DATE_FORMAT")) return [];
    return { affectedRows: 1 };
  });
}
test("merging re-linked cards preserves the newest statement cache on the canonical account", async (t) => {
  bankEnvironment(t);
  const rows = [identityAccount(2, 1, {account_type: "credit", credit_card_due_json: JSON.stringify({
    statementBalance: 100, dueDate: "2026-10-25", syncedAt: "2026-10-01T12:00:00Z",
  }), credit_card_due_status: "current", credit_card_autopay_enabled: 1, credit_card_autopay_days_before_due: 7}), identityAccount(30, 3, {account_type: "credit",
    credit_card_due_json: JSON.stringify({statementBalance: 350, dueDate: "2026-11-25", syncedAt: "2026-11-01T12:00:00Z"}),
    credit_card_due_status: "current", credit_card_autopay_enabled: 0, credit_card_autopay_days_before_due: 3})];
  const {api, queries} = backend((sql) => sql.startsWith("SELECT a.*, c.institution_id") ? rows : []);
  await api.repairDuplicateFinanceAccounts({preview: false});
  const update = queries.find(({sql}) => sql.includes("SET connection_id = ?"));
  assert.equal(JSON.parse(update.params[6]).statementBalance, 350);
  assert.equal(JSON.parse(update.params[6]).dueDate, "2026-11-25");
  assert.equal(update.params[7], "current");
  assert.equal(update.params[8], 1, "canonical autopay is independent of newer bank statement metadata");
  assert.equal(update.params[9], 7);
  assert.equal(update.params.at(-1), 2);
});

test("duplicate card repair keeps a coherent last-known statement without filling a different cycle's unknown balance", async (t) => {
  bankEnvironment(t);
  const cached = { statementBalance: 350, minimumPayment: 25, dueDate: "2026-11-25", lastStatementDate: "2026-10-31",
    lastPaymentDate: "2026-11-01", lastPaymentAmount: 40, syncedAt: "2026-11-02T12:00:00.000Z" };
  for (const newCycle of [false, true]) {
    const incoming = { statementBalance: null, minimumPayment: null, dueDate: newCycle ? "2026-12-25" : null,
      lastStatementDate: newCycle ? "2026-11-30" : null, lastPaymentDate: null, lastPaymentAmount: null,
      syncedAt: "2026-11-20T12:00:00.000Z" };
    const rows = [identityAccount(2, 1, { account_type: "credit", credit_card_due_json: JSON.stringify(cached), credit_card_due_status: "current" }),
      identityAccount(30, 3, { account_type: "credit", credit_card_due_json: JSON.stringify(incoming), credit_card_due_status: "current" })];
    const before = structuredClone(rows);
    const { api, queries } = backend((sql) => sql.startsWith("SELECT a.*, c.institution_id") ? rows : []);
    await api.repairDuplicateFinanceAccounts({ preview: false });
    const update = queries.find(({ sql }) => sql.includes("SET connection_id = ?"));
    const saved = JSON.parse(update.params[6]);
    assert.equal(saved.statementBalance, newCycle ? null : 350);
    assert.equal(saved.dueDate, newCycle ? "2026-12-25" : "2026-11-25");
    assert.equal(saved.lastStatementDate, newCycle ? "2026-11-30" : "2026-10-31");
    assert.equal(update.params[7], "stale");
    assert.deepEqual(update.params.slice(1, 3), [before[1].current_balance, before[1].available_balance],
      "statement reconciliation cannot change the selected bank balance");
    assert.deepEqual(rows, before);
  }
});

test("duplicate card repair retains an enabled autopay preference from the re-linked card", async (t) => {
  bankEnvironment(t);
  const rows = [identityAccount(2, 1, { account_type: "credit" }),
    identityAccount(30, 3, { account_type: "credit", credit_card_autopay_enabled: 1, credit_card_autopay_days_before_due: 10 })];
  const { api, queries } = backend((sql) => sql.startsWith("SELECT a.*, c.institution_id") ? rows : []);
  await api.repairDuplicateFinanceAccounts({ preview: false });
  const update = queries.find(({ sql }) => sql.includes("SET connection_id = ?"));
  assert.deepEqual(update.params.slice(8, 10), [1, 10]);
});

test("duplicate account repair keeps a preferred name from the canonical or most recent renamed account", async (t) => {
  bankEnvironment(t);
  for (const [canonicalName, expected] of [["Daily spending", "Daily spending"], [null, "Vacation savings"]]) {
    const rows = [identityAccount(2, 1, { custom_name: canonicalName }),
      identityAccount(30, 3, { custom_name: "Vacation savings" })];
    const { api, queries } = backend((sql) => sql.startsWith("SELECT a.*, c.institution_id") ? rows : []);
    await api.repairDuplicateFinanceAccounts({ preview: false });
    const update = queries.find(({ sql }) => sql.includes("SET connection_id = ?"));
    assert.deepEqual(update.params.slice(10, 12), [expected, expected]);
    assert.match(update.sql, /name = COALESCE\(\?, name\), custom_name = COALESCE\(\?, custom_name\)/);
  }
});

function bankSyncResponse(url, transactions) {
  return response(
    url.endsWith("/accounts/balance/get")
      ? {
          item: { institution_id: "bank" },
          accounts: [
            {
              account_id: "account-new",
              name: "Savings",
              type: "depository",
              subtype: "savings",
              mask: "1234",
              persistent_account_id: "persistent-savings",
              balances: {
                current: 100,
                available: 100,
                iso_currency_code: "USD",
              },
            },
          ],
        }
      : {
          added: [],
          modified: [],
          removed: [],
          next_cursor: "new-cursor",
          has_more: false,
          ...transactions,
        },
  );
}

async function creditBankResponse(url) {
  const payload = await bankSyncResponse(url).json();
  if (url.endsWith("/accounts/balance/get")) {
    payload.accounts[0].type = "credit";
    payload.accounts[0].subtype = "credit card";
  }
  return response(payload);
}

test("bank balance refresh keeps a renamed account while updating its provider details", async (t) => {
  bankEnvironment(t, (url) => bankSyncResponse(url));
  const stored = { name: "Savings", custom_name: null, current_balance: 50, minimum_balance: 5000 };
  const { api, queries } = syncBackend({ onQuery(sql, params) {
    if (sql.startsWith("UPDATE personal_finance_accounts SET official_name")) {
      stored.name = params[0];
      stored.custom_name = params[1];
      return { affectedRows: 1 };
    }
    if (sql.startsWith("UPDATE personal_finance_accounts SET name")) {
      assert.match(sql, /name = COALESCE\(custom_name, \?\)/);
      stored.name = stored.custom_name ?? params[0];
      stored.current_balance = params[3];
      return { affectedRows: 1 };
    }
  } });
  await api.renameFinanceAccount(2, { name: "Vacation savings" });
  const result = await api.syncFinanceConnection(3);
  assert.equal(result.accounts, 1);
  assert.equal(stored.name, "Vacation savings");
  assert.equal(stored.current_balance, 100);
  assert.equal(stored.minimum_balance, 5000, "provider balance refresh preserves the account's maintaining-balance setting");
  const update = queries.find(({ sql }) => sql.startsWith("UPDATE personal_finance_accounts SET name"));
  assert.equal(update.params[0], "Savings", "provider name updates cannot replace the chosen display name");
  assert.doesNotMatch(update.sql, /custom_name\s*=/);
  assert.doesNotMatch(update.sql, /minimum_balance\s*=/);
});

test("credit sync imports the full statement and due date separately from current balances", async (t) => {
  const requests = [];
  bankEnvironment(t, async (url, options) => {
    requests.push({url, body: JSON.parse(options.body)});
    if (url.endsWith("/liabilities/get")) return response({liabilities: {credit: [{
      account_id: "account-new", last_statement_balance: 350.12,
      minimum_payment_amount: 25, next_payment_due_date: "2026-11-25",
      last_statement_issue_date: "2026-10-31", last_payment_date: "2026-10-25",
      last_payment_amount: 40, private_extra_field: "not-stored",
    }, {account_id: "unrelated-card", last_statement_balance: 999}]}});
    return creditBankResponse(url);
  });
  const {api, queries} = syncBackend();
  const result = await api.syncFinanceConnection(3);
  assert.equal(result.accounts, 1);
  assert.equal(requests.length, 3);
  assert.deepEqual(requests[2].body.options, {account_ids: ["account-new"]});
  const updates = queries.filter(({sql}) => sql.includes("SET credit_card_due_json = ?"));
  assert.equal(updates.length, 1);
  assert.match(updates[0].sql, /is_archived = 0 AND is_sync_excluded = 0/);
  assert.deepEqual(updates[0].params.slice(1), ["current", 2, 3]);
  assert.deepEqual(JSON.parse(updates[0].params[0]), {
    statementBalance: 350.12, minimumPayment: 25, dueDate: "2026-11-25",
    lastStatementDate: "2026-10-31", lastPaymentDate: "2026-10-25", lastPaymentAmount: 40,
    syncedAt: JSON.parse(updates[0].params[0]).syncedAt,
    providerPaymentHistory: [{ date: "2026-10-25", amount: 40, source: "plaidLiabilities" }],
  });
  assert.doesNotMatch(updates[0].params[0], /not-stored|unrelated-card/);
  for (const { sql } of queries.filter(({ sql }) => /^UPDATE personal_finance_accounts/.test(sql)))
    assert.doesNotMatch(sql, /credit_card_autopay_(?:enabled|days_before_due)\s*=/, "bank sync cannot reset local autopay preferences");
  assert.ok(updates[0].inTransaction);
});

test("credit sync stores zero and missing statement fields without inferring from balances", async (t) => {
  bankEnvironment(t, async (url) => url.endsWith("/liabilities/get")
    ? response({liabilities: {credit: [{account_id: "account-new", last_statement_balance: null,
      minimum_payment_amount: 0, next_payment_due_date: null, last_payment_amount: 0}]}})
    : creditBankResponse(url));
  const {api, queries} = syncBackend();
  await api.syncFinanceConnection(3);
  const saved = JSON.parse(queries.find(({sql}) => sql.includes("SET credit_card_due_json = ?")).params[0]);
  assert.equal(saved.statementBalance, null);
  assert.equal(saved.minimumPayment, 0);
  assert.equal(saved.dueDate, null);
  assert.equal(saved.lastPaymentAmount, 0);
});

test("a partial same-cycle liability response retains cached statement details as stale under an account lock", async (t) => {
  const cached = { statementBalance: 350.12, minimumPayment: 25, dueDate: "2026-11-25", lastStatementDate: "2026-10-31",
    lastPaymentDate: "2026-11-01", lastPaymentAmount: 40, syncedAt: "2026-11-02T12:00:00.000Z" };
  bankEnvironment(t, async (url) => url.endsWith("/liabilities/get")
    ? response({ liabilities: { credit: [{ account_id: "account-new", last_statement_balance: null,
      minimum_payment_amount: null, next_payment_due_date: "2026-11-25", last_statement_issue_date: "2026-10-31",
      last_payment_date: "2026-11-10", last_payment_amount: null }] } }) : creditBankResponse(url));
  const { api, queries } = syncBackend({ creditDue: cached });
  await api.syncFinanceConnection(3);
  const update = queries.find(({ sql }) => sql.includes("SET credit_card_due_json = ?"));
  assert.deepEqual(JSON.parse(update.params[0]), { ...cached,
    providerPaymentHistory: [{ date: "2026-11-01", amount: 40, source: "plaidLiabilities" }] },
  "a partial new payment cannot borrow the last payment's amount");
  assert.deepEqual(update.params.slice(1), ["stale", 2, 3]);
  assert.doesNotMatch(update.sql, /current_balance|opening_balance|available_balance/);
  const locked = queries.find(({ sql }) => sql.startsWith("SELECT credit_card_due_json"));
  assert.ok(locked.inTransaction);
  assert.match(locked.sql, /connection_id = \?.*is_archived = 0.*is_sync_excluded = 0.*FOR UPDATE/);
  assert.deepEqual(locked.params, [2, 3]);
});

test("a new liability cycle with an unknown amount never reuses the older statement balance", async (t) => {
  const cached = { statementBalance: 350.12, minimumPayment: 25, dueDate: "2026-11-25", lastStatementDate: "2026-10-31",
    lastPaymentDate: "2026-11-01", lastPaymentAmount: 40, syncedAt: "2026-11-02T12:00:00.000Z" };
  bankEnvironment(t, async (url) => url.endsWith("/liabilities/get")
    ? response({ liabilities: { credit: [{ account_id: "account-new", last_statement_balance: null,
      minimum_payment_amount: null, next_payment_due_date: "2026-12-25", last_statement_issue_date: "2026-11-30",
      last_payment_date: "2026-11-10", last_payment_amount: 50 }] } }) : creditBankResponse(url));
  const { api, queries } = syncBackend({ creditDue: cached });
  await api.syncFinanceConnection(3);
  const update = queries.find(({ sql }) => sql.includes("SET credit_card_due_json = ?"));
  const saved = JSON.parse(update.params[0]);
  assert.equal(saved.statementBalance, null);
  assert.equal(saved.minimumPayment, null);
  assert.equal(saved.dueDate, "2026-12-25");
  assert.equal(saved.lastStatementDate, "2026-11-30");
  assert.equal(saved.lastPaymentDate, "2026-11-10");
  assert.equal(saved.lastPaymentAmount, 50);
  assert.equal(update.params[1], "stale");
});

test("liability updates skip accounts whose canonical ownership changed after the balance refresh", async (t) => {
  bankEnvironment(t, async (url) => url.endsWith("/liabilities/get")
    ? response({ liabilities: { credit: [{ account_id: "account-new", last_statement_balance: 100,
      next_payment_due_date: "2026-11-25" }] } }) : creditBankResponse(url));
  const { api, queries } = syncBackend({ onQuery(sql) {
    if (sql.startsWith("SELECT credit_card_due_json")) return [];
  } });
  await api.syncFinanceConnection(3);
  assert.ok(!queries.some(({ sql }) => sql.includes("SET credit_card_due_json = ?")));
});

test("unsupported liability access keeps cached dues stale while balances and transactions still refresh", async (t) => {
  bankEnvironment(t, async (url) => url.endsWith("/liabilities/get")
    ? response({error_code: "PRODUCT_NOT_READY", error_message: "sync-token secret-provider-info"}, 400)
    : creditBankResponse(url));
  const {api, queries} = syncBackend();
  const result = await api.syncFinanceConnection(3);
  assert.equal(result.accounts, 1);
  assert.ok(queries.some(({sql}) => sql.includes("credit_card_due_status = IF(credit_card_due_json IS NULL, 'unavailable', 'stale')")));
  assert.ok(!queries.some(({sql}) => sql.includes("SET credit_card_due_json = ?")));
  assert.ok(queries.some(({sql}) => sql.includes("SET status = 'active'")));
  assert.doesNotMatch(JSON.stringify(result), /sync-token|secret-provider-info/);
});

test("removed credit accounts do not initialize liability access", async (t) => {
  const requests = [];
  bankEnvironment(t, async (url) => {
    requests.push(url);
    return creditBankResponse(url);
  });
  const {api} = syncBackend({excluded: true});
  await api.syncFinanceConnection(3);
  assert.equal(requests.length, 2);
  assert.ok(!requests.some((url) => url.endsWith("/liabilities/get")));
});

test("a successful liability response missing a credit account retains cached dues as stale", async (t) => {
  bankEnvironment(t, async (url) => url.endsWith("/liabilities/get")
    ? response({liabilities: {credit: []}}) : creditBankResponse(url));
  const {api, queries} = syncBackend();
  await api.syncFinanceConnection(3);
  assert.ok(queries.some(({sql}) => sql.includes("credit_card_due_status = IF(credit_card_due_json IS NULL, 'unavailable', 'stale')")));
  assert.ok(!queries.some(({sql}) => sql.includes("SET credit_card_due_json = ?")));
});

test("resync preserves an explicitly removed account and skips importing its new transactions", async (t) => {
  bankEnvironment(t, async (url) =>
    bankSyncResponse(url, {
      added: [
        {
          transaction_id: "new-transaction",
          account_id: "account-new",
          amount: 25,
          iso_currency_code: "USD",
          date: "2026-11-02",
          name: "Coffee",
        },
      ],
    }),
  );
  const { api, queries } = syncBackend({ excluded: true });
  const result = await api.syncFinanceConnection(3);
  assert.equal(result.transactions.added, 0);
  assert.ok(
    queries.some((query) =>
      query.sql.includes("is_archived = IF(is_sync_excluded = 1, 1, 0)"),
    ),
  );
  assert.ok(
    !queries.some((query) =>
      query.sql.startsWith("INSERT INTO personal_finance_accounts"),
    ),
  );
  assert.ok(
    !queries.some((query) =>
      query.sql.startsWith("INSERT INTO personal_finance_transactions"),
    ),
  );
});

test("primary Item removal tombstones the whole known duplicate cluster instead of reviving a stale copy", async (t) => {
  bankEnvironment(t, async (url) =>
    bankSyncResponse(url, { removed: [{ transaction_id: "removed-copy" }] }),
  );
  const { api, queries } = syncBackend();
  const result = await api.syncFinanceConnection(3);
  assert.equal(result.transactions.removed, 1);
  const tombstone = queries.find((query) =>
    query.sql.includes("is_provider_removed = 1"),
  );
  assert.ok(tombstone.sql.includes("WHERE id = ? OR duplicate_of_id = ?"));
  assert.deepEqual(tombstone.params, [10, 10]);
  assert.ok(
    queries.some(
      (query) =>
        query.sql.startsWith("SELECT *, DATE_FORMAT") &&
        query.sql.includes("is_provider_removed = 0"),
    ),
  );
  assert.ok(!queries.some((query) => /^DELETE/.test(query.sql)));
});

test("nonprimary Item removal suppresses only its own copy and retains the current bank source", async (t) => {
  bankEnvironment(t, async (url) =>
    bankSyncResponse(url, {
      removed: [{ transaction_id: "removed-old-copy" }],
    }),
  );
  const { api, queries } = syncBackend({ removedOwner: 4 });
  await api.syncFinanceConnection(3);
  const tombstone = queries.find((query) =>
    query.sql.includes("is_provider_removed = 1"),
  );
  assert.ok(!tombstone.sql.includes("OR duplicate_of_id"));
  assert.deepEqual(tombstone.params, [20]);
});

const importedPageTransaction = (id) => ({
  transaction_id: id,
  account_id: "account-new",
  amount: 25,
  iso_currency_code: "USD",
  date: "2026-11-02",
  name: "Coffee",
});

test("bank sync preserves the provider's pending-to-posted identity across a replacement and later updates", async (t) => {
  let posted = false;
  bankEnvironment(t, (url) => bankSyncResponse(url, {
    added: [{ ...importedPageTransaction(posted ? "settled-charge" : "authorization"), pending: !posted,
      pending_transaction_id: posted ? "authorization" : null, amount: posted ? 26.5 : 25,
      date: posted ? "2026-11-09" : "2026-11-02", name: posted ? "Final merchant label" : "Original merchant label" }],
    removed: posted ? [{ transaction_id: "authorization" }] : [],
  }));
  const { api, queries } = syncBackend();
  await api.syncFinanceConnection(3);
  posted = true;
  await api.syncFinanceConnection(3);
  const inserted = queries.filter(({ sql }) => sql.startsWith("INSERT INTO personal_finance_transactions"));
  assert.equal(inserted.length, 2);
  assert.equal(inserted[0].params[7], "authorization");
  assert.equal(inserted[0].params[8], 1);
  assert.equal(inserted[0].params[11], null);
  assert.equal(inserted[1].params[7], "settled-charge");
  assert.equal(inserted[1].params[8], 0);
  assert.equal(inserted[1].params[11], "authorization");
  assert.equal(inserted[1].params[5], 26.5);
  assert.equal(inserted[1].params[0], "2026-11-09");
  assert.ok(inserted.every((query) => query.inTransaction));
  assert.match(inserted[1].sql, /external_pending_transaction_id = COALESCE\(VALUES\(external_pending_transaction_id\), external_pending_transaction_id\)/,
    "a later provider update without the original pending ID must not erase the link");
  assert.ok(queries.some(({ sql }) => sql.includes("ADD COLUMN external_pending_transaction_id VARCHAR(180) NULL")));
  assert.ok(!queries.some(({ sql }) => sql.startsWith("DELETE FROM personal_finance_transactions")));
});

test("all sync pages and duplicate suppression publish atomically with the final cursor", async (t) => {
  let harness;
  let page = 0;
  const requestCursors = [];
  bankEnvironment(t, async (url, options) => {
    const openTransactions =
      harness.lifecycle.filter((event) => event === "begin").length -
      harness.lifecycle.filter((event) =>
        ["commit", "rollback"].includes(event),
      ).length;
    assert.equal(
      openTransactions,
      0,
      "provider I/O runs outside database transactions",
    );
    if (url.endsWith("/accounts/balance/get")) return bankSyncResponse(url);
    assert.equal(harness.queries.filter(({ sql }) => sql.startsWith("INSERT INTO personal_finance_transactions")).length, 0,
      "no transaction page is published before the complete update has been fetched");
    requestCursors.push(JSON.parse(options.body).cursor);
    page++;
    return bankSyncResponse(url, {
      added: [importedPageTransaction(`page-${page}`)],
      next_cursor: `cursor-${page}`,
      has_more: page === 1,
    });
  });
  harness = syncBackend();
  const result = await harness.api.syncFinanceConnection(3);
  assert.equal(result.transactions.added, 2);
  assert.deepEqual(requestCursors, [null, "cursor-1"]);
  assert.deepEqual(harness.lifecycle, [
    "begin",
    "commit",
    "release",
    "begin",
    "commit",
    "release",
    "begin",
    "commit",
    "release",
  ]);
  let chunk = [];
  let pageCommits = 0;
  for (const event of harness.events) {
    if (event.type === "begin") chunk = [];
    else if (event.type === "query") chunk.push(event);
    else if (
      event.type === "commit" &&
      chunk.some((query) =>
        query.sql.startsWith("INSERT INTO personal_finance_transactions"),
      )
    ) {
      pageCommits++;
      assert.ok(chunk.every((query) => query.inTransaction));
      assert.ok(
        chunk.some(
          (query) =>
            query.sql.startsWith(
              "SELECT a.id FROM personal_finance_accounts a",
            ) && query.sql.endsWith("FOR UPDATE"),
        ),
      );
      const inserted = chunk.findIndex((query) =>
        query.sql.startsWith("INSERT INTO personal_finance_transactions"),
      );
      const collapsed = chunk.findIndex((query) =>
        query.sql.startsWith(
          "UPDATE personal_finance_transactions SET duplicate_of_id",
        ),
      );
      assert.ok(
        collapsed > inserted,
        "copy suppression completes inside the transaction",
      );
    }
  }
  assert.equal(pageCommits, 1);
  const cursors = harness.queries.filter((query) =>
    query.sql.startsWith("UPDATE personal_finance_connections SET sync_cursor"),
  );
  assert.equal(cursors.length, 1);
  assert.equal(cursors[0].params[0], "cursor-2");
  assert.equal(cursors[0].inTransaction, true);
});

test("failed duplicate suppression rolls back the complete update and retains the saved cursor", async (t) => {
  let page = 0;
  bankEnvironment(t, async (url) => {
    if (url.endsWith("/accounts/balance/get")) return bankSyncResponse(url);
    page++;
    return bankSyncResponse(url, {
      added: [importedPageTransaction(`page-${page}`)],
      next_cursor: `cursor-${page}`,
      has_more: page === 1,
    });
  });
  let collapses = 0;
  const harness = syncBackend({
    onQuery(sql) {
      if (
        sql.startsWith(
          "UPDATE personal_finance_transactions SET duplicate_of_id",
        ) &&
        ++collapses === 1
      )
        throw new Error("Simulated deduplication failure");
    },
  });
  await assert.rejects(
    harness.api.syncFinanceConnection(3),
    /Simulated deduplication failure/,
  );
  assert.deepEqual(harness.lifecycle, [
    "begin",
    "commit",
    "release",
    "begin",
    "rollback",
    "release",
  ]);
  assert.equal(
    harness.queries.filter((query) =>
      query.sql.startsWith(
        "UPDATE personal_finance_connections SET sync_cursor",
      ),
    ).length,
    0,
  );
});

test("a changing bank feed restarts the complete pagination update from the saved cursor", async (t) => {
  const requestedCursors = [];
  bankEnvironment(t, async (url, options) => {
    if (url.endsWith("/accounts/balance/get")) return bankSyncResponse(url);
    const { cursor } = JSON.parse(options.body);
    requestedCursors.push(cursor);
    if (requestedCursors.length === 2) return response({
      error_code: "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION",
      error_message: "Underlying transaction data changed during pagination.",
    }, 400);
    const complete = requestedCursors.length === 4;
    return bankSyncResponse(url, {
      added: [importedPageTransaction(requestedCursors.length === 1 ? "vanished-authorization"
        : complete ? "second-charge" : "first-charge")],
      next_cursor: complete ? "completed-cursor" : "first-page-cursor",
      has_more: !complete,
    });
  });
  const { api, queries } = syncBackend({ onQuery(sql) {
    if (sql.startsWith("SELECT id, institution_name, status")) return [{
      id: 3, status: "active", institution_name: "Bank",
      encrypted_access_token: encryptedToken("sync-token"), sync_cursor: "saved-cursor",
    }];
    if (sql.startsWith("SELECT status, sync_cursor FROM personal_finance_connections"))
      return [{ status: "active", sync_cursor: "saved-cursor" }];
  } });
  const result = await api.syncFinanceConnection(3);
  assert.deepEqual(requestedCursors, ["saved-cursor", "first-page-cursor", "saved-cursor", "first-page-cursor"]);
  assert.deepEqual(result.transactions, { added: 2, modified: 0, removed: 0 },
    "replayed pages are not counted twice");
  const insertedIds = queries.filter(({ sql }) => sql.startsWith("INSERT INTO personal_finance_transactions"))
    .map(({ params }) => params[7]);
  assert.deepEqual(insertedIds, ["first-charge", "second-charge"],
    "transactions from a discarded update cannot leak into saved history");
  const published = queries.filter(({ sql }) => sql.startsWith("UPDATE personal_finance_connections SET sync_cursor"));
  assert.equal(published.length, 1);
  assert.equal(published[0].params[0], "completed-cursor");
  assert.equal(published[0].inTransaction, true);
  assert.ok(!queries.some(({ sql }) => sql.includes("status = 'needs_sync'")));
});

test("repeated pagination mutations are bounded and leave the last complete cursor unchanged", async (t) => {
  let requests = 0;
  bankEnvironment(t, async (url) => {
    if (url.endsWith("/accounts/balance/get")) return bankSyncResponse(url);
    requests += 1;
    return response({
      error_code: "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION",
      error_message: "Feed keeps changing.",
    }, 400);
  });
  const { api, queries } = syncBackend();
  await assert.rejects(api.syncFinanceConnection(3), (error) =>
    error.providerCode === "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION");
  assert.equal(requests, 3);
  assert.ok(!queries.some(({ sql }) => sql.startsWith("UPDATE personal_finance_connections SET sync_cursor")));
  assert.ok(queries.some(({ sql }) => sql.includes("status = 'needs_sync'")));
});

test("non-pagination transaction errors are not automatically replayed", async (t) => {
  let requests = 0;
  bankEnvironment(t, async (url) => {
    if (url.endsWith("/accounts/balance/get")) return bankSyncResponse(url);
    requests += 1;
    if (requests === 1) return bankSyncResponse(url, {
      added: [importedPageTransaction("uncommitted-first-page")], next_cursor: "page-1", has_more: true,
    });
    return response({ error_code: "ITEM_LOGIN_REQUIRED", error_message: "Reconnect your bank." }, 400);
  });
  const { api, queries } = syncBackend();
  await assert.rejects(api.syncFinanceConnection(3), (error) => error.providerCode === "ITEM_LOGIN_REQUIRED");
  assert.equal(requests, 2);
  assert.ok(!queries.some(({ sql }) => sql.startsWith("INSERT INTO personal_finance_transactions")),
    "a later provider failure cannot leave partial transaction imports behind");
  assert.ok(!queries.some(({ sql }) => sql.startsWith("UPDATE personal_finance_connections SET sync_cursor")));
});

test("a concurrent completed sync cannot be overwritten by an older fetched update", async (t) => {
  bankEnvironment(t, (url) => bankSyncResponse(url, {
    added: [importedPageTransaction("stale-charge")],
  }));
  const { api, queries, lifecycle } = syncBackend({ onQuery(sql) {
    if (sql.startsWith("SELECT status, sync_cursor FROM personal_finance_connections"))
      return [{ status: "active", sync_cursor: "newer-completed-cursor" }];
  } });
  await assert.rejects(api.syncFinanceConnection(3), /synced by another request/);
  assert.ok(!queries.some(({ sql }) => sql.startsWith("INSERT INTO personal_finance_transactions")));
  assert.ok(!queries.some(({ sql }) => sql.startsWith("UPDATE personal_finance_connections SET sync_cursor")));
  assert.equal(lifecycle.at(-2), "rollback");
});

test("excessive provider pagination is bounded without changing saved transactions", async (t) => {
  let requests = 0;
  bankEnvironment(t, (url) => {
    if (url.endsWith("/accounts/balance/get")) return bankSyncResponse(url);
    requests += 1;
    return bankSyncResponse(url, { next_cursor: `page-${requests}`, has_more: true });
  });
  const { api, queries } = syncBackend();
  await assert.rejects(api.syncFinanceConnection(3), /exceeds the import limit/);
  assert.equal(requests, 1001);
  assert.ok(!queries.some(({ sql }) => sql.startsWith("INSERT INTO personal_finance_transactions")));
  assert.ok(!queries.some(({ sql }) => sql.startsWith("UPDATE personal_finance_connections SET sync_cursor")));
});

function planRefreshBackend(connections) {
  return syncBackend({
    onQuery(sql, params) {
      if (sql.startsWith("SELECT status, sync_cursor FROM personal_finance_connections"))
        return [{ status: "active", sync_cursor: `cursor-${params[0]}` }];
      if (
        sql.startsWith(
          "SELECT id, provider, status FROM personal_finance_connections",
        )
      )
        return connections;
      if (
        sql.startsWith("SELECT id, provider, status, encrypted_access_token") ||
        sql.startsWith("SELECT id, institution_name, status")
      ) {
        const connection = connections.find(
          (item) => Number(item.id) === Number(params[0]),
        );
        return connection
          ? [
              {
                ...connection,
                institution_name: "Example Bank",
                encrypted_access_token: encryptedToken(
                  `refresh-token-${connection.id}`,
                ),
                sync_cursor: `cursor-${connection.id}`,
              },
            ]
          : [];
      }
    },
  });
}

test("plan bank refresh updates all active links with balances and incremental transactions and caches attempts for 60 seconds", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const requests = [];
  bankEnvironment(t, async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) });
    return bankSyncResponse(url);
  });
  const { api, queries } = planRefreshBackend([
    { id: 2, provider: "plaid", status: "active" },
    { id: 3, provider: "plaid", status: "needs_sync" },
    { id: 4, provider: "plaid", status: "disconnected" },
    { id: 5, provider: "plaid", status: "superseded" },
  ]);
  const result = await api.refreshFinancePlanBankData();
  assert.deepEqual(result.syncedConnections, [2, 3]);
  assert.deepEqual(result.errors, []);
  assert.equal(result.cached, false);
  assert.match(result.refreshedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(requests.length, 4);
  assert.equal(
    requests.filter(({ url }) => url.endsWith("/accounts/balance/get")).length,
    2,
  );
  assert.deepEqual(
    requests
      .filter(({ url }) => url.endsWith("/transactions/sync"))
      .map(({ body }) => body.cursor),
    ["cursor-2", "cursor-3"],
  );
  const selection = queries.find(({ sql }) =>
    sql.startsWith(
      "SELECT id, provider, status FROM personal_finance_connections",
    ),
  );
  assert.match(selection.sql, /status NOT IN \('disconnected', 'superseded'\)/);
  assert.match(
    selection.sql,
    /encrypted_access_token IS NOT NULL AND encrypted_access_token <> ''/,
  );
  assert.doesNotMatch(selection.sql.split("FROM")[0], /encrypted_access_token/);
  now += 59_999;
  assert.deepEqual(await api.refreshFinancePlanBankData(), {
    ...result,
    cached: true,
  });
  assert.equal(requests.length, 4);
  now += 1;
  assert.equal((await api.refreshFinancePlanBankData()).cached, false);
  assert.equal(requests.length, 8);
  assert.ok(
    !queries.some(
      ({ sql }) => /^DELETE/.test(sql) || /^(?:UPDATE|INSERT INTO|DELETE FROM) personal_finance_planner/.test(sql),
    ),
  );
});

test("simultaneous plan refreshes share one in-flight request even when forced and manual refresh bypasses the cooldown", async (t) => {
  let release;
  let started;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const entered = new Promise((resolve) => {
    started = resolve;
  });
  let requests = 0;
  bankEnvironment(t, async (url) => {
    requests++;
    if (url.endsWith("/accounts/balance/get")) {
      started();
      await gate;
    }
    return bankSyncResponse(url);
  });
  const { api } = planRefreshBackend([
    { id: 3, provider: "plaid", status: "active" },
  ]);
  const first = api.refreshFinancePlanBankData();
  const second = api.refreshFinancePlanBankData({ force: true });
  assert.equal(second, first);
  await entered;
  assert.equal(requests, 1);
  release();
  const [firstResult, secondResult] = await Promise.all([first, second]);
  assert.equal(firstResult, secondResult);
  assert.equal(requests, 2);
  assert.equal((await api.refreshFinancePlanBankData()).cached, true);
  assert.equal(requests, 2);
  assert.equal(
    (await api.refreshFinancePlanBankData({ force: true })).cached,
    false,
  );
  assert.equal(requests, 4);
});

test("one failed bank link does not prevent another refresh and safe errors retain no provider secrets", async (t) => {
  bankEnvironment(t, async (url, options) => {
    const body = JSON.parse(options.body);
    if (body.access_token === "refresh-token-2")
      return response(
        {
          error_code: "INTERNAL_ERROR",
          error_message:
            "refresh-token-2 mock-secret encrypted_access_token provider details",
        },
        503,
      );
    return bankSyncResponse(url);
  });
  const { api, queries } = planRefreshBackend([
    { id: 2, provider: "plaid", status: "active" },
    { id: 3, provider: "plaid", status: "active" },
  ]);
  const result = await api.refreshFinancePlanBankData();
  assert.deepEqual(result.syncedConnections, [3]);
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0].connectionId, 2);
  assert.match(
    result.errors[0].message,
    /last known balances and transactions are still shown/,
  );
  assert.match(result.refreshedAt, /^\d{4}-/);
  assert.doesNotMatch(
    JSON.stringify(result),
    /refresh-token|mock-secret|encrypted_access_token|provider details/,
  );
  assert.ok(
    queries.some(
      ({ sql, params }) =>
        sql.includes("status = 'needs_sync'") && params.at(-1) === 2,
    ),
  );
  const cached = await api.refreshFinancePlanBankData();
  assert.equal(cached.cached, true);
  assert.deepEqual(cached.errors, result.errors);
});

test("Brankas and failed plan refreshes explicitly retain last known data and never claim refreshed balances", async (t) => {
  let requests = 0;
  bankEnvironment(t, async () => {
    requests++;
    throw new Error("Network request with refresh-token-3 failed");
  });
  const { api } = planRefreshBackend([
    { id: 3, provider: "plaid", status: "needs_sync" },
    { id: 6, provider: "brankas", status: "linked" },
  ]);
  const result = await api.refreshFinancePlanBankData();
  assert.equal(requests, 1);
  assert.equal(result.refreshedAt, null);
  assert.deepEqual(result.syncedConnections, []);
  assert.deepEqual(
    result.errors.map(({ connectionId }) => connectionId),
    [3, 6],
  );
  assert.match(
    result.errors[1].message,
    /Brankas balance and transaction syncing is not available yet/,
  );
  assert.doesNotMatch(JSON.stringify(result), /refresh-token|Network request/);
});

test("plans with no connected bank accounts skip providers and return a cacheable empty refresh", async (t) => {
  bankEnvironment(t);
  const { api, queries } = planRefreshBackend([]);
  assert.deepEqual(await api.refreshFinancePlanBankData(), {
    refreshedAt: null,
    syncedConnections: [],
    errors: [],
    cached: false,
  });
  const count = queries.length;
  assert.equal((await api.refreshFinancePlanBankData()).cached, true);
  assert.equal(queries.length, count);
});

test("the private finance API protects bank refresh, account names and credit card payment settings", async () => {
  const { code: routeCode } = transformSync(
    await readFile(
      new URL("../app/api/finance/route.js", import.meta.url),
      "utf8",
    ),
    {
      jsc: { parser: { syntax: "ecmascript" }, target: "es2022" },
      module: { type: "commonjs" },
    },
  );
  const calls = [];
  const autopayCalls = [];
  const manualCalls = [];
  const renameCalls = [];
  let authorized = true;
  let allowedOrigin = true;
  const module = { exports: {} };
  new Function("require", "module", "exports", routeCode)(
    (specifier) => {
      if (specifier === "next/server")
        return {
          NextResponse: { json: (value, options) => ({ value, options }) },
        };
      if (specifier === "../../lib/financeAuth")
        return {
          requireFinanceAccess: async () =>
            authorized ? { email: "owner@example.com" } : null,
        };
      if (specifier === "../utils/origin")
        return { isAllowedOrigin: () => allowedOrigin };
      if (specifier === "../../lib/financeStore")
        return {
          updateFinanceCreditCardAutopay: async (data) => {
            autopayCalls.push(data);
            return data;
          },
          updateFinanceManualCreditCardDetails: async (data) => {
            manualCalls.push(data);
            return data;
          },
          renameFinanceAccount: async (id, data) => {
            renameCalls.push({ id, data });
            return { id, name: data.name };
          },
          refreshFinancePlanBankData: async (options) => {
            calls.push(options);
            return {
              refreshedAt: null,
              syncedConnections: [],
              errors: [],
              cached: false,
            };
          },
        };
      return require(specifier);
    },
    module,
    module.exports,
  );
  const request = (force) => ({
    headers: new Headers(),
    text: async () =>
      JSON.stringify({ action: "refreshPlanBankData", data: { force } }),
  });
  const result = await module.exports.POST(request(true));
  assert.equal(result.value.ok, true);
  assert.equal(
    result.options.headers["Cache-Control"],
    "private, no-store, max-age=0",
  );
  await module.exports.POST(request("true"));
  assert.deepEqual(calls, [{ force: true }, { force: false }]);
  const autopayRequest = {
    headers: new Headers(),
    text: async () => JSON.stringify({ action: "updateCreditCardAutopay", data: { accountId: 7, enabled: true, daysBeforeDue: 7 } }),
  };
  const autopayResult = await module.exports.POST(autopayRequest);
  assert.equal(autopayResult.value.ok, true);
  assert.deepEqual(autopayResult.value.result, { accountId: 7, enabled: true, daysBeforeDue: 7 });
  const manualData = { accountId: 9, statementBalance: 14930.79, dueDate: "2026-11-25", minimumPayment: null, lastStatementDate: null };
  const manualRequest = { headers: new Headers(), text: async () => JSON.stringify({ action: "updateManualCreditCardDetails", data: manualData }) };
  const manualResult = await module.exports.POST(manualRequest);
  assert.equal(manualResult.value.ok, true);
  assert.deepEqual(manualResult.value.result, manualData);
  const renameData = { id: 7, name: "Daily spending" };
  const renameRequest = { headers: new Headers(), text: async () => JSON.stringify({ action: "renameAccount", data: renameData }) };
  const renameResult = await module.exports.POST(renameRequest);
  assert.equal(renameResult.value.ok, true);
  assert.deepEqual(renameResult.value.result, renameData);
  authorized = false;
  assert.equal((await module.exports.POST(request(true))).options.status, 401);
  assert.equal((await module.exports.POST(autopayRequest)).options.status, 401);
  assert.equal((await module.exports.POST(manualRequest)).options.status, 401);
  assert.equal((await module.exports.POST(renameRequest)).options.status, 401);
  authorized = true;
  allowedOrigin = false;
  assert.equal((await module.exports.POST(request(true))).options.status, 403);
  assert.equal((await module.exports.POST(autopayRequest)).options.status, 403);
  assert.equal((await module.exports.POST(manualRequest)).options.status, 403);
  assert.equal((await module.exports.POST(renameRequest)).options.status, 403);
  assert.equal(calls.length, 2);
  assert.equal(autopayCalls.length, 1);
  assert.equal(manualCalls.length, 1);
  assert.deepEqual(renameCalls, [{ id: 7, data: renameData }]);
});

const planPaymentRecord = (id, date, overrides = {}) => ({
  id, transaction_date: date, kind: "income", amount: 100, currency: "USD",
  account_id: 2, account_name: "Credit card", account_type: "credit",
  merchant: "Payment thank you", category: "Transfer", pending: 0,
  external_provider: "plaid", ...overrides,
});
const planCardCache = (overrides = {}) => ({
  id: 2, credit_card_due_json: JSON.stringify({
    statementBalance: 500, dueDate: "2026-11-25", lastStatementDate: "2026-10-31", ...overrides,
  }),
});

test("bill boundary receipts stay separate from visible flows and extend native balance evidence", async (t) => {
  bankEnvironment(t);
  const early = planPaymentRecord(11, "2026-11-14", { kind: "expense", amount: 1.99, merchant: "GOOGLE *Google One" });
  const visible = planPaymentRecord(12, "2026-11-15");
  const late = planPaymentRecord(13, "2026-11-16", { kind: "expense", amount: 2 });
  const { api, queries } = backend((sql) => {
    if (sql.startsWith("SELECT t.*") && sql.includes("t.transaction_date < ? OR t.transaction_date > ?"))
      return [early, visible, late, planPaymentRecord(14, "2026-11-13", { pending: 1 })];
    if (sql.startsWith("SELECT t.*")) return [visible];
    if (sql.startsWith("SELECT t.id, DATE_FORMAT")) return [early, visible, late];
    return [];
  });
  const result = await api.getFinancePlanActivity({ startDate: "2026-11-15", endDate: "2026-11-15" });
  assert.deepEqual(result.transactions.map((row) => row.id), [12]);
  assert.deepEqual(result.matchingTransactions.map((row) => [row.id, row.amount, row.merchant]),
    [[14, 100, "Payment thank you"], [11, 1.99, "GOOGLE *Google One"], [13, 2, "Payment thank you"]]);
  assert.equal(result.matchingTransactions[0].pending, true, "outstanding holds remain separate evidence without extending posted history");
  assert.equal(result.matchingWarning, "");
  assert.equal(result.matchingLimitHit, false);
  assert.equal(result.balanceHistoryFrom, "2026-11-14");
  const matching = queries.find(({ sql }) => sql.includes("t.transaction_date < ? OR t.transaction_date > ?"));
  assert.deepEqual(matching.params, ["2026-11-09", "2026-11-18", "2026-11-15", "2026-11-15"]);
  assert.match(matching.sql, /duplicate_of_id IS NULL AND t.is_provider_removed = 0/);
  assert.match(matching.sql, /t.currency IN \('USD', 'PHP'\) AND t.pending = 0/);
  const balances = queries.find(({ sql }) => sql.startsWith("SELECT t.id, DATE_FORMAT"));
  assert.equal(balances.params[0], "2026-11-14", "a matched early receipt remains available to reconstruct its account snapshot");
});

test("bill matching evidence failures and limits preserve visible transactions with separate warnings", async (t) => {
  bankEnvironment(t);
  for (const failed of [false, true]) {
    const { api } = backend((sql) => {
      if (sql.startsWith("SELECT t.*") && sql.includes("t.transaction_date < ? OR t.transaction_date > ?")) {
        if (failed) throw new Error("Boundary evidence unavailable");
        return Array.from({ length: 10001 }, (_, index) => planPaymentRecord(index + 1, "2026-11-14"));
      }
      if (sql.startsWith("SELECT t.*")) return [planPaymentRecord(22, "2026-11-15")];
      return [];
    });
    const result = await api.getFinancePlanActivity({ startDate: "2026-11-15", endDate: "2026-11-15" });
    assert.equal(result.configured, true);
    assert.deepEqual(result.transactions.map((row) => row.id), [22]);
    assert.equal(result.matchingTransactions.length, failed ? 0 : 10000);
    assert.equal(result.matchingLimitHit, !failed);
    assert.match(result.matchingWarning, failed ? /could not be loaded/ : /10,000/);
    assert.equal(result.warning, undefined);
  }
});

test("plans return earlier partial card payments as separate evidence without expanding visible flows", async (t) => {
  bankEnvironment(t);
  const {api, queries} = backend((sql) => {
    if (sql.startsWith("SELECT a.id, a.credit_card_due_json")) return [planCardCache()];
    if (sql.startsWith("SELECT t.*")) return sql.includes("t.pending = 0")
      ? [planPaymentRecord(1, "2026-11-01"), planPaymentRecord(2, "2026-11-07"), planPaymentRecord(3, "2026-11-20")]
      : [planPaymentRecord(3, "2026-11-20")];
    return [];
  });
  const result = await api.getFinancePlanActivity({startDate: "2026-11-15", endDate: "2026-11-30"});
  assert.equal(result.configured, true);
  assert.equal(result.from, "2026-11-15");
  assert.equal(result.to, "2026-11-30");
  assert.deepEqual(result.transactions.map(({id}) => id), [3]);
  assert.deepEqual(result.creditCardPaymentTransactions.map(({id}) => id), [1, 2, 3]);
  assert.equal(result.creditCardPaymentWarning, "");
  const history = queries.find(({sql}) => sql.startsWith("SELECT t.*") && sql.includes("t.pending = 0"));
  assert.equal(history.params[0], "2026-08-24");
  assert.ok(history.params[1] >= "2026-11-30");
  assert.match(history.sql, /duplicate_of_id IS NULL AND t.is_provider_removed = 0/);
  assert.match(history.sql, /currency IN \('USD', 'PHP'\)/);
});

test("manual card statements include earlier payment evidence without requiring a bank connection", async (t) => {
  bankEnvironment(t);
  const { api, queries } = backend((sql) => {
    if (sql.startsWith("SELECT a.id, a.credit_card_due_json")) return [{
      ...planCardCache(), credit_card_due_status: "manual", external_provider: null, external_account_id: null,
    }];
    if (sql.startsWith("SELECT t.*")) return sql.includes("t.pending = 0")
      ? [planPaymentRecord(15, "2026-11-07", { external_provider: null })] : [];
    return [];
  });
  const result = await api.getFinancePlanActivity({ startDate: "2026-11-15", endDate: "2026-11-30" });
  assert.deepEqual(result.transactions, []);
  assert.deepEqual(result.creditCardPaymentTransactions.map(({ id }) => id), [15]);
  assert.equal(result.creditCardPaymentWarning, "");
  const cards = queries.find(({ sql }) => sql.startsWith("SELECT a.id, a.credit_card_due_json"));
  assert.match(cards.sql, /OR \(\(a.external_provider IS NULL OR a.external_provider = ''\)/);
  assert.match(cards.sql, /a.credit_card_due_status = 'manual'/);
  assert.match(cards.sql, /a.is_archived = 0 AND a.is_sync_excluded = 0 AND a.merged_into_account_id IS NULL/);
  assert.match(cards.sql, /c.status NOT IN \('disconnected', 'superseded'\)/);
});

test("payment evidence without statement dates also covers the plan boundary for posted transfer matching", async (t) => {
  bankEnvironment(t);
  const {api, queries} = backend((sql) => sql.startsWith("SELECT a.id, a.credit_card_due_json")
    ? [planCardCache({dueDate: "2020-01-25", lastStatementDate: null})] : []);
  const result = await api.getFinancePlanActivity({startDate: "2020-01-15", endDate: "2020-01-31"});
  assert.equal(result.creditCardPaymentWarning, "");
  const history = queries.find(({sql}) => sql.startsWith("SELECT t.*") && sql.includes("t.pending = 0"));
  assert.deepEqual(history.params, ["2019-10-24", activity.financeActivityWindow().today]);
});

test("plans retain statement payment history even when the current due is outside the selected range", async (t) => {
  bankEnvironment(t);
  const {api, queries} = backend((sql) => {
    if (sql.startsWith("SELECT a.id, a.credit_card_due_json"))
      return [planCardCache({dueDate: "2026-11-25"}), planCardCache({dueDate: null})];
    if (sql.startsWith("SELECT t.*") && sql.includes("t.pending = 0"))
      return [planPaymentRecord(1, "2026-11-01"), planPaymentRecord(2, "2026-11-07")];
    return [];
  });
  const result = await api.getFinancePlanActivity({startDate: "2026-12-01", endDate: "2026-12-31"});
  assert.deepEqual(result.transactions, []);
  assert.deepEqual(result.creditCardPaymentTransactions.map(({id}) => id), [1, 2]);
  const history = queries.find(({sql}) => sql.startsWith("SELECT t.*") && sql.includes("t.pending = 0"));
  assert.equal(history.params[0], "2026-08-24");
});

test("annual card charges before a plan remain separate evidence with an unknown or newly issued statement close", async (t) => {
  bankEnvironment(t);
  const fee = planPaymentRecord(2506, "2026-11-01", {
    kind: "expense", amount: 395, account_id: 32, account_name: "Venture X",
    merchant: "CAPITAL ONE MEMBER FEE", category: "Bank Fees",
  });
  const payment = planPaymentRecord(2510, "2026-11-18", { account_id: 32 });
  for (const lastStatementDate of [null, "2026-11-17"]) {
    const {api, queries} = backend((sql, params) => {
      if (sql.startsWith("SELECT a.id, a.credit_card_due_json")) return [{
        id: 32, credit_card_due_json: JSON.stringify({
          statementBalance: lastStatementDate ? 1658.16 : 0,
          dueDate: "2026-12-18", lastStatementDate,
        }),
      }];
      if (sql.startsWith("SELECT t.*"))
        return [fee, payment].filter((row) => row.transaction_date >= params[0] && row.transaction_date <= params[1]);
      return [];
    });
    const result = await api.getFinancePlanActivity({startDate: "2026-12-01", endDate: "2026-12-31"});
    assert.deepEqual(result.transactions, [], String(lastStatementDate));
    const recordedFee = result.creditCardPaymentTransactions.find(({id}) => id === 2506);
    assert.equal(recordedFee.date, "2026-11-01");
    assert.equal(recordedFee.amount, 395);
    assert.equal(recordedFee.kind, "expense");
    assert.equal(recordedFee.accountId, 32);
    assert.equal(recordedFee.merchant, "CAPITAL ONE MEMBER FEE");
    assert.deepEqual(result.creditCardPaymentTransactions.map(({id}) => id), [2506, 2510]);
    const history = queries.find(({sql}) => sql.startsWith("SELECT t.*") && sql.includes("t.pending = 0"));
    assert.equal(history.params[0], "2026-09-16", String(lastStatementDate));
    assert.equal(result.creditCardPaymentWarning, "");
  }
});

test("plans skip the payment-history query when cached cards have no usable due date", async (t) => {
  bankEnvironment(t);
  const {api, queries} = backend((sql) => sql.startsWith("SELECT a.id, a.credit_card_due_json")
    ? [planCardCache({dueDate: null})] : []);
  const result = await api.getFinancePlanActivity({startDate: "2026-11-15", endDate: "2026-11-30"});
  assert.deepEqual(result.creditCardPaymentTransactions, []);
  assert.equal(queries.filter(({sql}) => sql.startsWith("SELECT t.*")).length, 3, "visible, boundary and outstanding-pending queries still run");
});

test("payment-history failures retain visible plan transactions with a separate evidence warning", async (t) => {
  bankEnvironment(t);
  for (const failCards of [false, true]) {
    const {api} = backend((sql) => {
      if (sql.startsWith("SELECT a.id, a.credit_card_due_json")) {
        if (failCards) throw new Error("Cache read failed");
        return [planCardCache()];
      }
      if (sql.startsWith("SELECT t.*")) {
        if (sql.includes("t.pending = 0")) throw new Error("Evidence read failed");
        return [planPaymentRecord(3, "2026-11-20")];
      }
      return [];
    });
    const result = await api.getFinancePlanActivity({startDate: "2026-11-15", endDate: "2026-11-30"});
    assert.equal(result.configured, true);
    assert.deepEqual(result.transactions.map(({id}) => id), [3]);
    assert.deepEqual(result.creditCardPaymentTransactions, []);
    assert.match(result.creditCardPaymentWarning, /payment history could not be loaded/);
    assert.equal(result.warning, undefined);
  }
});

test("payment evidence has its own 10,000-row cap and warns about clamped statement history", async (t) => {
  bankEnvironment(t);
  const {api} = backend((sql) => {
    if (sql.startsWith("SELECT a.id, a.credit_card_due_json")) return [planCardCache({lastStatementDate: "1900-01-01"})];
    if (sql.startsWith("SELECT t.*")) return sql.includes("t.pending = 0")
      ? Array.from({length: 10001}, (_, index) => planPaymentRecord(index + 1, "2026-11-01"))
      : [planPaymentRecord(3, "2026-11-20")];
    return [];
  });
  const result = await api.getFinancePlanActivity({startDate: "2026-11-15", endDate: "2026-11-30"});
  assert.equal(result.transactions.length, 1);
  assert.equal(result.limitHit, false);
  assert.equal(result.creditCardPaymentTransactions.length, 10000);
  assert.equal(result.creditCardPaymentLimitHit, true);
  assert.match(result.creditCardPaymentWarning, /two years/);
  assert.match(result.creditCardPaymentWarning, /10,000/);
});
