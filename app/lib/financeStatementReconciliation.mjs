import crypto from "node:crypto";
import { localDate } from "./financePlanner.mjs";

const AUDIT_TABLE = "personal_finance_statement_imports";
const CATEGORY = "Statement reconciliation";
const fail = (message, code = "INVALID_RECONCILIATION") => {
  throw Object.assign(new Error(message), { status: 409, code });
};
const canonical = (value) => value instanceof Date ? value.toISOString()
  : Array.isArray(value) ? value.map(canonical)
    : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])])) : value;
const serialized = (value) => JSON.stringify(canonical(value));
const hash = (value) => crypto.createHash("sha256").update(serialized(value)).digest("hex");
const name = (value) => String(value || "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
const validDate = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  value >= "1900-01-01" && value <= "2200-12-31" && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) &&
  new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const id = (value) => Number.isSafeInteger(value) && value > 0;
function cents(value, stored = false) {
  if ((!stored && typeof value !== "number") || !["number", "string"].includes(typeof value) || !String(value).trim() ||
      !Number.isFinite(Number(value)) || Math.abs(Number(value)) > 999999999 || (!stored && Number(value) < 0) ||
      Math.abs(Number(value) * 100 - Math.round(Number(value) * 100)) > 0.00001) fail("Invalid reconciliation amount.");
  return Math.round(Number(value) * 100);
}
function json(value) {
  try {
    const result = typeof value === "string" ? JSON.parse(value) : value;
    if (result != null && (typeof result !== "object" || Array.isArray(result))) fail("Invalid saved statement.");
    return result || {};
  } catch { fail("Invalid saved statement."); }
}
function validate(operation, today) {
  const target = operation?.target;
  const statement = operation?.statement;
  if (typeof operation?.id !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(operation.id) || !id(target?.accountId) ||
      typeof target.name !== "string" || !name(target.name) || target.name.length > 80 || /[\u0000-\u001f\u007f]/.test(target.name) ||
      !["USD", "PHP"].includes(target.currency) || !/^\d{4}$/.test(target.mask || "") ||
      !validDate(today) || !validDate(statement?.lastStatementDate) || !validDate(statement?.dueDate) ||
      statement.lastStatementDate > today || statement.lastStatementDate > statement.dueDate ||
      !Array.isArray(operation.uncoveredTransactionIds) || operation.uncoveredTransactionIds.some((value) => !id(value)) ||
      new Set(operation.uncoveredTransactionIds).size !== operation.uncoveredTransactionIds.length ||
      (operation.expectedSnapshot != null && !/^[a-f0-9]{64}$/.test(operation.expectedSnapshot))) fail("Invalid statement reconciliation request.");
  const statementBalance = cents(statement.statementBalance) / 100;
  const minimumPayment = cents(statement.minimumPayment) / 100;
  if (minimumPayment > statementBalance) fail("Minimum payment exceeds the statement balance.");
  return { id: operation.id, target: { ...target, name: name(target.name) },
    statement: { statementBalance, minimumPayment, lastStatementDate: statement.lastStatementDate, dueDate: statement.dueDate },
    uncoveredTransactionIds: [...operation.uncoveredTransactionIds].sort((a, b) => a - b),
    ...(operation.expectedSnapshot ? { expectedSnapshot: operation.expectedSnapshot } : {}) };
}
const protectedAccount = ({ credit_card_due_json, credit_card_due_status, updated_at, ...rest }) => rest;
const posted = (row, currency, through) => row.currency === currency && !Number(row.pending || 0) &&
  row.duplicate_of_id == null && !Number(row.is_provider_removed || 0) &&
  validDate(row.statement_import_date) && row.statement_import_date <= through && ["income", "expense"].includes(row.kind);
const debt = (row) => (row.kind === "expense" ? 1 : -1) * cents(row.amount, true);
async function history(connection, accountId) {
  const [rows] = await connection.query(`SELECT t.*, DATE_FORMAT(t.transaction_date, '%Y-%m-%d') AS statement_import_date
    FROM personal_finance_transactions t WHERE t.account_id = ? ORDER BY t.id LIMIT 10001 FOR UPDATE`, [accountId]);
  if (rows.length > 10000) fail("Card history exceeds the reconciliation limit.");
  return rows;
}
function plan(request, account, rows, planners, today) {
  const target = request.target;
  const storedMask = String(account?.account_mask || "").trim();
  if (!account || Number(account.id) !== target.accountId || account.account_type !== "credit" || account.currency !== target.currency ||
      name(account.custom_name || account.name) !== target.name || Number(account.is_archived || 0) ||
      Number(account.is_sync_excluded || 0) || account.merged_into_account_id != null || account.connection_id != null ||
      String(account.external_provider || "").trim() || String(account.external_account_id || "").trim() ||
      (storedMask && /^[*xX•·\s-]*(\d{4})$/.exec(storedMask)?.[1] !== target.mask)) fail("The exact active manual card was not found.");
  const previous = json(account.credit_card_due_json);
  for (const field of ["lastStatementDate", "dueDate"]) if (previous[field] != null &&
    (!validDate(previous[field]) || previous[field] > request.statement[field])) fail("A newer or invalid statement is already saved.", "NEWER_STATEMENT");
  const creditCardDue = { ...previous, ...request.statement, lastPaymentDate: null, lastPaymentAmount: null, syncedAt: null };
  if (previous.lastPaymentDate != null) {
    if (!validDate(previous.lastPaymentDate)) fail("Saved card payment evidence needs review.");
    if (previous.lastPaymentDate > request.statement.lastStatementDate) {
      if (previous.lastPaymentDate > today || previous.lastPaymentAmount == null || cents(previous.lastPaymentAmount, true) < 0)
        fail("Saved card payment evidence needs review.");
      creditCardDue.lastPaymentDate = previous.lastPaymentDate;
      creditCardDue.lastPaymentAmount = cents(previous.lastPaymentAmount, true) / 100;
    }
  } else if (previous.lastPaymentAmount != null) fail("Saved card payment evidence needs review.");
  const excluded = new Set(request.uncoveredTransactionIds);
  const closingRows = rows.filter((row) => posted(row, target.currency, request.statement.lastStatementDate));
  if (request.uncoveredTransactionIds.some((value) => !closingRows.some((row) => Number(row.id) === value)))
    fail("Every uncovered entry must identify an existing posted transaction on this card by the closing date.");
  const covered = closingRows.filter((row) => !excluded.has(Number(row.id)));
  const currentRows = rows.filter((row) => posted(row, target.currency, today));
  const uncovered = currentRows.filter((row) => excluded.has(Number(row.id)) || row.statement_import_date > request.statement.lastStatementDate);
  const opening = cents(account.opening_balance, true);
  const balanceBefore = opening + currentRows.reduce((sum, row) => sum + debt(row), 0);
  const coveredBalance = opening + covered.reduce((sum, row) => sum + debt(row), 0);
  const adjustmentCents = cents(request.statement.statementBalance) - coveredBalance;
  cents(Math.abs(adjustmentCents) / 100);
  const currentBalance = balanceBefore + adjustmentCents;
  const outsideStatementBalance = uncovered.reduce((sum, row) => sum + debt(row), 0);
  if (currentBalance !== cents(request.statement.statementBalance) + outsideStatementBalance)
    fail("The statement reconciliation does not balance.");
  const { expectedSnapshot: ignored, ...desired } = request;
  const expectedSnapshot = hash({ account, rows, planners, desired, today });
  return { operationId: request.id, mode: "preview", expectedSnapshot,
    account: { id: target.accountId, name: account.custom_name || account.name, currency: target.currency,
      currentBalance: balanceBefore / 100, creditCardDue: previous },
    proposed: { creditCardDue, currentBalance: currentBalance / 100,
      outsideStatementBalance: outsideStatementBalance / 100,
      uncoveredTransactionIds: uncovered.map((row) => Number(row.id)),
      adjustment: adjustmentCents ? { date: request.statement.lastStatementDate, kind: adjustmentCents > 0 ? "expense" : "income",
        amount: Math.abs(adjustmentCents) / 100, debtChange: adjustmentCents / 100, category: CATEGORY } : null } };
}

/** Explicit, audited statement correction; no HTTP authorization is provided here.
 * Existing rows and account baselines stay intact. Pre-close activity omitted
 * from the issued statement must be identified explicitly, rather than guessed.
 */
export async function reconcileFinanceCardStatement(pool, operation, { apply = false, today = localDate() } = {}) {
  if (typeof apply !== "boolean") fail("Choose preview or apply.");
  const request = validate(operation, today);
  if (apply && !request.expectedSnapshot) fail("Preview the current account before applying its reconciliation.");
  if (apply) await pool.query(`CREATE TABLE IF NOT EXISTS ${AUDIT_TABLE} (
    operation_id VARCHAR(80) PRIMARY KEY, request_hash CHAR(64) NOT NULL,
    account_id BIGINT UNSIGNED NULL, before_json LONGTEXT NULL, after_json LONGTEXT NULL,
    status VARCHAR(16) NOT NULL, created_at DATETIME(3) NOT NULL, completed_at DATETIME(3) NULL
  )`);
  const connection = await pool.getConnection();
  let committed = false;
  try {
    await connection.beginTransaction();
    // Match the planner-save lock order so refresh cannot regenerate a receipt
    // between the balance calculation and publishing the correction.
    const [planners] = await connection.query("SELECT document, revision, exchange_rate FROM personal_finance_planner WHERE id = 1 FOR UPDATE");
    if (planners.length !== 1) fail("The saved planner is unavailable.");
    if (apply) {
      const [inserted] = await connection.query(`INSERT IGNORE INTO ${AUDIT_TABLE}
        (operation_id, request_hash, status, created_at) VALUES (?, ?, 'pending', NOW(3))`, [request.id, hash(request)]);
      const [audits] = await connection.query(`SELECT * FROM ${AUDIT_TABLE} WHERE operation_id = ? FOR UPDATE`, [request.id]);
      const audit = audits[0];
      if (!audit || audit.request_hash !== hash(request)) fail("This operation identifier belongs to a different correction.", "OPERATION_CONFLICT");
      if (audit.status === "applied") {
        const recorded = json(audit.after_json);
        const [savedAccounts] = await connection.query("SELECT * FROM personal_finance_accounts WHERE id = ? FOR UPDATE", [audit.account_id]);
        if (!savedAccounts[0]) fail("The reconciled account is unavailable.");
        const saved = savedAccounts[0];
        const savedRows = await history(connection, saved.id);
        const currentBalance = (cents(saved.opening_balance, true) + savedRows.filter((row) => posted(row, saved.currency, today))
          .reduce((sum, row) => sum + debt(row), 0)) / 100;
        await connection.commit();
        committed = true;
        return { ...recorded, mode: "already-applied", account: { ...recorded.account, currentBalance,
          creditCardDue: json(saved.credit_card_due_json) } };
      }
      if (audit.status !== "pending" || !inserted.affectedRows) fail("This reconciliation needs an audit review.", "OPERATION_CONFLICT");
    }
    const [accounts] = await connection.query("SELECT * FROM personal_finance_accounts WHERE id = ? FOR UPDATE", [request.target.accountId]);
    const account = accounts[0];
    if (!account) fail("The card is unavailable.");
    const rows = await history(connection, account.id);
    const result = plan(request, account, rows, planners, today);
    if (!apply) {
      await connection.commit();
      committed = true;
      return result;
    }
    if (request.expectedSnapshot !== result.expectedSnapshot) fail("The card or planner changed after preview. Review a fresh preview.", "SNAPSHOT_CONFLICT");
    const [updated] = await connection.query(`UPDATE personal_finance_accounts
      SET credit_card_due_json = ?, credit_card_due_status = 'manual', updated_at = NOW(3) WHERE id = ?`,
    [JSON.stringify(result.proposed.creditCardDue), account.id]);
    if (updated.affectedRows !== 1) fail("The statement update failed verification.");
    let adjustmentId = null;
    if (result.proposed.adjustment) {
      const adjustment = result.proposed.adjustment;
      const [inserted] = await connection.query(`INSERT INTO personal_finance_transactions
        (transaction_date, kind, account_id, category, merchant, note, amount, currency, pending, plan_record_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NOW(3), NOW(3))`,
      [adjustment.date, adjustment.kind, account.id, CATEGORY, "Statement balance adjustment",
        "Reconciles the issued statement; activity outside its coverage remains separate.", adjustment.amount, account.currency,
        JSON.stringify({ statementReconciliation: { operationId: request.id, statementDate: request.statement.lastStatementDate } })]);
      adjustmentId = Number(inserted.insertId);
      if (!id(adjustmentId)) fail("The adjustment could not be verified.");
    }
    const [afterAccounts] = await connection.query("SELECT * FROM personal_finance_accounts WHERE id = ? FOR UPDATE", [account.id]);
    const after = afterAccounts[0];
    const afterRows = await history(connection, account.id);
    const originalRows = afterRows.filter((row) => Number(row.id) !== adjustmentId);
    const savedAdjustment = adjustmentId == null ? null : afterRows.find((row) => Number(row.id) === adjustmentId);
    if (!after || serialized(protectedAccount(account)) !== serialized(protectedAccount(after)) || hash(rows) !== hash(originalRows) ||
        serialized(json(after.credit_card_due_json)) !== serialized(result.proposed.creditCardDue) || after.credit_card_due_status !== "manual" ||
        (adjustmentId != null && (!savedAdjustment || savedAdjustment.kind !== result.proposed.adjustment.kind ||
          savedAdjustment.statement_import_date !== result.proposed.adjustment.date || savedAdjustment.category !== CATEGORY ||
          savedAdjustment.currency !== account.currency || cents(savedAdjustment.amount, true) !== cents(result.proposed.adjustment.amount) ||
          savedAdjustment.source_plan_id != null || Number(savedAdjustment.pending || 0) ||
          json(savedAdjustment.plan_record_json).statementReconciliation?.operationId !== request.id))) fail("Reconciliation read-back failed.");
    const currentBalance = (cents(after.opening_balance, true) + afterRows.filter((row) => posted(row, after.currency, today))
      .reduce((sum, row) => sum + debt(row), 0)) / 100;
    if (currentBalance !== result.proposed.currentBalance) fail("The saved card balance does not match the preview.");
    const receipt = { ...result, mode: "applied", auditId: request.id, adjustmentId,
      account: { ...result.account, currentBalance, creditCardDue: result.proposed.creditCardDue } };
    const [audited] = await connection.query(`UPDATE ${AUDIT_TABLE}
      SET account_id = ?, before_json = ?, after_json = ?, status = 'applied', completed_at = NOW(3)
      WHERE operation_id = ? AND status = 'pending'`, [account.id,
      JSON.stringify({ account, history: rows, historyHash: hash(rows), plannerHash: hash(planners), uncoveredTransactionIds: request.uncoveredTransactionIds }),
      JSON.stringify(receipt), request.id]);
    if (audited.affectedRows !== 1) fail("The reconciliation audit could not be saved.");
    await connection.commit();
    committed = true;
    return receipt;
  } finally {
    if (!committed) await connection.rollback().catch(() => {});
    connection.release();
  }
}
