import crypto from "node:crypto";
import { mapFinanceActivityAccount } from "./financeActivity.mjs";
import { localDate } from "./financePlanner.mjs";

const TABLE = "personal_finance_statement_imports";
const fail = (message, code = "INVALID_CONFIRMATION") => {
  throw Object.assign(new Error(message), { status: 409, code });
};
const canonical = (value) => value instanceof Date ? value.toISOString() : Array.isArray(value) ? value.map(canonical)
  : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])])) : value;
const serialized = (value) => JSON.stringify(canonical(value));
const hash = (value) => crypto.createHash("sha256").update(serialized(value)).digest("hex");
const date = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= "1900-01-01" && value <= "2200-12-31" &&
  Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const normalized = (value) => String(value || "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
const validId = (value) => Number.isSafeInteger(value) && value > 0;
function cents(value, stored = false, signed = false) {
  if ((!stored && typeof value !== "number") || !["number", "string"].includes(typeof value) || !String(value).trim() ||
      !Number.isFinite(Number(value)) || Math.abs(Number(value)) > 999999999 || (!signed && Number(value) < 0) ||
      Math.abs(Number(value) * 100 - Math.round(Number(value) * 100)) > 0.00001) fail("Invalid card confirmation amount.");
  return Math.round(Number(value) * 100);
}
function json(value) {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    if (parsed != null && (typeof parsed !== "object" || Array.isArray(parsed))) fail("Invalid saved card metadata.");
    return parsed || {};
  } catch { fail("Invalid saved card metadata."); }
}
function validate(value, today) {
  const target = value?.target;
  const statement = value?.statement;
  if (typeof value?.id !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(value.id) || !validId(target?.accountId) ||
      typeof target.name !== "string" || !normalized(target.name) || target.name.length > 80 || /[\u0000-\u001f\u007f]/.test(target.name) ||
      !["USD", "PHP"].includes(target.currency) || typeof target.mask !== "string" || !/^\d{4}$/.test(target.mask) ||
      !date(today) || !date(statement?.statementDate) || !date(statement?.dueDate) || statement.statementDate > today ||
      statement.statementDate > statement.dueDate ||
      (value.expectedSnapshot != null && !/^[a-f0-9]{64}$/.test(value.expectedSnapshot))) fail("Invalid card statement confirmation.");
  if (cents(statement.statementBalance) <= 0) fail("Confirm a positive unpaid statement balance.");
  return { id: value.id, target: { accountId: target.accountId, name: normalized(target.name), currency: target.currency, mask: target.mask },
    statement: { statementDate: statement.statementDate, dueDate: statement.dueDate, statementBalance: cents(statement.statementBalance) / 100 },
    expectedBankBalance: cents(value.expectedBankBalance, false, true) / 100,
    expectedTrackedBalance: cents(value.expectedTrackedBalance, false, true) / 100,
    ...(value.expectedSnapshot ? { expectedSnapshot: value.expectedSnapshot } : {}) };
}
async function history(connection, accountId) {
  const [rows] = await connection.query(`SELECT t.*, DATE_FORMAT(t.transaction_date, '%Y-%m-%d') AS confirmation_date
    FROM personal_finance_transactions t WHERE t.account_id = ? ORDER BY t.id LIMIT 10001 FOR UPDATE`, [accountId]);
  if (rows.length > 10000) fail("Card history exceeds the confirmation limit.");
  return rows;
}
const protectedAccount = ({ credit_card_balance_reconciliation_json, updated_at, ...rest }) => rest;
function preview(request, account, rows, planners, today) {
  const target = request.target;
  const mask = /^[*xX•·\s-]*(\d{4})$/.exec(String(account?.account_mask || "").trim())?.[1];
  if (!account || Number(account.id) !== target.accountId || account.account_type !== "credit" || account.currency !== target.currency ||
      normalized(account.custom_name || account.name) !== target.name || mask !== target.mask ||
      Number(account.is_archived || 0) || Number(account.is_sync_excluded || 0) || account.merged_into_account_id != null ||
      !String(account.external_provider || "").trim() || !String(account.external_account_id || "").trim() || !account.connection_id)
    fail("The exact active linked card was not found.");
  const due = json(account.credit_card_due_json);
  if (due.lastStatementDate !== request.statement.statementDate || due.dueDate !== request.statement.dueDate ||
      cents(due.statementBalance, true) !== cents(request.statement.statementBalance)) fail("The saved statement differs from the confirmed cycle.");
  if (cents(account.current_balance, true, true) !== cents(request.expectedBankBalance, false, true))
    fail("The bank balance changed. Review a fresh confirmation.", "BANK_BALANCE_CONFLICT");
  const confirmation = { version: 1, operationId: request.id, ...request.statement, confirmedAt: today };
  const posted = rows.filter((row) => row.external_provider && row.external_transaction_id && !Number(row.pending || 0) && row.duplicate_of_id == null &&
    !Number(row.is_provider_removed || 0) && !Number(row.plan_provisional || 0) && !Number(row.plan_generated || 0) && row.currency === account.currency &&
    date(row.confirmation_date) && row.confirmation_date > confirmation.statementDate && row.confirmation_date <= today &&
    ["income", "expense"].includes(row.kind));
  const movement = posted.reduce((sum, row) => sum + (row.kind === "expense" ? 1 : -1) * cents(row.amount, true), 0) / 100;
  const lastPaymentMatched = date(due.lastPaymentDate) && posted.some((row) => row.kind === "income" &&
    Math.abs(Date.parse(`${row.confirmation_date}T00:00:00Z`) - Date.parse(`${due.lastPaymentDate}T00:00:00Z`)) <= 3 * 86400000 &&
    cents(row.amount, true) === cents(due.lastPaymentAmount, true));
  const mapped = mapFinanceActivityAccount({ ...account, credit_card_balance_reconciliation_json: JSON.stringify(confirmation),
    credit_card_reconciliation_movement: movement, credit_card_reconciliation_payment_matched: lastPaymentMatched ? 1 : 0,
    credit_card_reconciliation_as_of: today });
  if (!mapped?.balanceReconciliation || mapped.nativeCurrentBalance !== request.expectedTrackedBalance)
    fail("The confirmed statement and recorded activity do not match the reviewed total.");
  const { expectedSnapshot: ignored, ...desired } = request;
  return { operationId: request.id, mode: "preview", expectedSnapshot: hash({ desired, today, account, rows, planners }),
    account: { id: Number(account.id), name: account.custom_name || account.name, currency: account.currency,
      bankReportedBalance: Number(account.current_balance), statementBalance: request.statement.statementBalance },
    proposed: { currentBalance: mapped.nativeCurrentBalance, balanceReconciliation: mapped.balanceReconciliation, confirmation } };
}

/** Explicit user-confirmed debt coverage. Raw bank balances and ledger rows are never rewritten. */
export async function confirmFinanceCardOutstandingStatement(pool, operation, { apply = false, today = localDate() } = {}) {
  if (typeof apply !== "boolean") fail("Choose preview or apply.");
  const request = validate(operation, today);
  if (apply && !request.expectedSnapshot) fail("Preview the confirmation before applying it.");
  if (apply) await pool.query(`CREATE TABLE IF NOT EXISTS ${TABLE} (
    operation_id VARCHAR(80) PRIMARY KEY, request_hash CHAR(64) NOT NULL, account_id BIGINT UNSIGNED NULL,
    before_json LONGTEXT NULL, after_json LONGTEXT NULL, status VARCHAR(16) NOT NULL,
    created_at DATETIME(3) NOT NULL, completed_at DATETIME(3) NULL
  )`);
  const connection = await pool.getConnection();
  let committed = false;
  try {
    await connection.beginTransaction();
    const [planners] = await connection.query("SELECT document, revision, exchange_rate FROM personal_finance_planner WHERE id = 1 FOR UPDATE");
    if (planners.length !== 1) fail("The saved planner is unavailable.");
    if (apply) {
      const [inserted] = await connection.query(`INSERT IGNORE INTO ${TABLE}
        (operation_id, request_hash, status, created_at) VALUES (?, ?, 'pending', NOW(3))`, [request.id, hash(request)]);
      const [audits] = await connection.query(`SELECT * FROM ${TABLE} WHERE operation_id = ? FOR UPDATE`, [request.id]);
      const audit = audits[0];
      if (!audit || audit.request_hash !== hash(request)) fail("This confirmation identifier belongs to another request.", "OPERATION_CONFLICT");
      if (audit.status === "applied") {
        await connection.commit();
        committed = true;
        return { ...json(audit.after_json), mode: "already-applied" };
      }
      if (audit.status !== "pending" || !inserted.affectedRows) fail("This confirmation requires an audit review.");
    }
    const [accounts] = await connection.query("SELECT * FROM personal_finance_accounts WHERE id = ? FOR UPDATE", [request.target.accountId]);
    if (!accounts[0]) fail("The linked card is unavailable.");
    const account = accounts[0];
    const rows = await history(connection, account.id);
    const result = preview(request, account, rows, planners, today);
    if (!apply) {
      await connection.commit();
      committed = true;
      return result;
    }
    if (request.expectedSnapshot !== result.expectedSnapshot) fail("The card or reviewed request changed. Preview it again.", "SNAPSHOT_CONFLICT");
    const [updated] = await connection.query(`UPDATE personal_finance_accounts
      SET credit_card_balance_reconciliation_json = ?, updated_at = NOW(3) WHERE id = ?`,
    [JSON.stringify(result.proposed.confirmation), account.id]);
    if (updated.affectedRows !== 1) fail("The confirmed statement could not be saved.");
    const [afterAccounts] = await connection.query("SELECT * FROM personal_finance_accounts WHERE id = ? FOR UPDATE", [account.id]);
    const after = afterAccounts[0];
    const afterRows = await history(connection, account.id);
    if (!after || serialized(protectedAccount(account)) !== serialized(protectedAccount(after)) || hash(rows) !== hash(afterRows) ||
        serialized(json(after.credit_card_balance_reconciliation_json)) !== serialized(result.proposed.confirmation))
      fail("Confirmation read-back failed.");
    const receipt = { ...result, mode: "applied", auditId: request.id };
    const [audited] = await connection.query(`UPDATE ${TABLE}
      SET account_id = ?, before_json = ?, after_json = ?, status = 'applied', completed_at = NOW(3)
      WHERE operation_id = ? AND status = 'pending'`, [account.id, JSON.stringify({ account, transactionHash: hash(rows), transactionCount: rows.length }),
      JSON.stringify(receipt), request.id]);
    if (audited.affectedRows !== 1) fail("The confirmation audit could not be saved.");
    await connection.commit();
    committed = true;
    return receipt;
  } finally {
    if (!committed) await connection.rollback().catch(() => {});
    connection.release();
  }
}
