const MAX_AMOUNT = 999_999_999;
const CURRENCIES = new Set(["USD", "PHP"]);

function invalid(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function today() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const part = (type) => parts.find((item) => item.type === type).value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export function financeActivityWindow(value) {
  const month =
    value === null || value === undefined || value === ""
      ? today().slice(0, 7)
      : value;
  if (
    typeof month !== "string" ||
    !/^(19\d{2}|20\d{2}|21\d{2}|2200)-(0[1-9]|1[0-2])$/.test(month)
  ) {
    throw invalid("Choose a valid month between 1900 and 2200.");
  }
  const [year, number] = month.split("-").map(Number);
  const iso = (date) => date.toISOString().slice(0, 10);
  return {
    month,
    today: today(),
    historyStart: iso(new Date(Date.UTC(year, number - 6, 1))),
    historyEnd: iso(new Date(Date.UTC(year, number, 0))),
    nextMonthStart: iso(new Date(Date.UTC(year, number, 1))),
  };
}

export function validateFinanceTransactionInput(value) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw invalid("Enter a transaction.");
  const date = value.date;
  if (
    typeof date !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    date < "1900-01-01" ||
    date > "2200-12-31"
  )
    throw invalid("Enter a valid transaction date.");
  const parsed = Date.parse(`${date}T00:00:00Z`);
  if (
    !Number.isFinite(parsed) ||
    new Date(parsed).toISOString().slice(0, 10) !== date
  )
    throw invalid("Enter a valid transaction date.");
  if (!["income", "expense"].includes(value.kind))
    throw invalid("Choose income or expense.");
  if (!CURRENCIES.has(value.currency))
    throw invalid("Choose USD or PHP for this transaction.");
  if (
    typeof value.amount !== "number" ||
    !Number.isFinite(value.amount) ||
    value.amount <= 0 ||
    value.amount > MAX_AMOUNT
  )
    throw invalid("Amount must be greater than zero and below one billion.");
  const amount = Math.round((value.amount + Number.EPSILON) * 100) / 100;
  if (amount <= 0) throw invalid("Amount must be at least 0.01.");
  const accountId =
    value.accountId === undefined ||
    value.accountId === null ||
    value.accountId === ""
      ? null
      : Number(value.accountId);
  if (
    accountId !== null &&
    (!Number.isSafeInteger(accountId) || accountId <= 0)
  )
    throw invalid("Choose a valid account.");
  const clean = (input, label, max, fallback = "") => {
    if (input === undefined || input === null) return fallback;
    if (typeof input !== "string" || input.length > max)
      throw invalid(`${label} must be text of at most ${max} characters.`);
    return input.trim().replace(/\s+/g, " ") || fallback;
  };
  const merchant = clean(value.merchant, "Description", 120);
  if (!merchant) throw invalid("Enter a transaction description.");
  return {
    date,
    kind: value.kind,
    amount,
    currency: value.currency,
    accountId,
    merchant,
    category: clean(value.category, "Category", 80, "Uncategorized"),
    note: clean(value.note, "Note", 300),
  };
}

export function financeProviderStatus(env = process.env) {
  const environment = String(env.PLAID_ENV || "sandbox").toLowerCase();
  const hasTokenSecret = Boolean(
    env.FINANCE_TOKEN_SECRET || env.AUTH_SECRET || env.NEXTAUTH_SECRET,
  );
  let brankasConfigured = false;
  try {
    const url = new URL(
      env.BRANKAS_LINK_URL || env.BRANKAS_STATIC_LINK_URL || "",
    );
    brankasConfigured = hasTokenSecret && url.protocol === "https:";
  } catch {
    /* Provider setup is optional. */
  }
  return {
    plaid: {
      configured: Boolean(
        hasTokenSecret &&
        env.PLAID_CLIENT_ID &&
        env.PLAID_SECRET &&
        ["sandbox", "development", "production"].includes(environment),
      ),
      environment,
    },
    brankas: { configured: brankasConfigured, syncSupported: false },
  };
}

// Statement details are separate from the current revolving balance. Unknown
// fields stay unknown, including a missing due date or a missing statement.
export function normalizeFinanceCreditCardDue(value) {
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return null; }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const amount = (input) =>
    ["number", "string"].includes(typeof input) && String(input).trim() &&
    Number.isFinite(Number(input)) && Math.abs(Number(input)) <= MAX_AMOUNT
      ? Math.round(Number(input) * 100) / 100 : null;
  const date = (input) => {
    if (typeof input !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(input)) return null;
    const parsed = Date.parse(`${input}T00:00:00Z`);
    return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === input
      ? input : null;
  };
  const timestamp = typeof value.syncedAt === "string" ? Date.parse(value.syncedAt) : NaN;
  return {
    statementBalance: amount(value.statementBalance),
    minimumPayment: amount(value.minimumPayment),
    dueDate: date(value.dueDate),
    lastStatementDate: date(value.lastStatementDate),
    lastPaymentDate: date(value.lastPaymentDate),
    lastPaymentAmount: amount(value.lastPaymentAmount),
    syncedAt: Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null,
  };
}

/** Retain coherent cached details when a provider returns an incomplete record. */
export function mergeFinanceCreditCardDue(previous, value) {
  const cached = normalizeFinanceCreditCardDue(previous);
  const due = normalizeFinanceCreditCardDue(value);
  if (!due) return { due: cached, status: cached ? "stale" : "unavailable" };
  const statementFields = ["statementBalance", "minimumPayment", "dueDate", "lastStatementDate"];
  const sameDue = due.dueDate != null && due.dueDate === cached?.dueDate;
  const sameClose = due.lastStatementDate != null && due.lastStatementDate === cached?.lastStatementDate;
  const conflictingDue = due.dueDate != null && cached?.dueDate != null && due.dueDate !== cached.dueDate;
  const conflictingClose = due.lastStatementDate != null && cached?.lastStatementDate != null && due.lastStatementDate !== cached.lastStatementDate;
  const sameCycle = cached && !conflictingDue && !conflictingClose && (sameDue || sameClose);
  const missingCycle = due.statementBalance == null && due.dueDate == null && due.lastStatementDate == null;
  let retained = false;
  if (cached && missingCycle && statementFields.some((field) => cached[field] != null)) {
    // Without a new cycle identity, keep the previous statement as last known
    // rather than attaching a lone new field to an unidentified statement.
    for (const field of statementFields) due[field] = cached[field];
    retained = true;
  } else if (sameCycle) {
    for (const field of statementFields) if (due[field] == null && cached[field] != null) {
      due[field] = cached[field];
      retained = true;
    }
  }
  if ((due.lastPaymentDate == null || due.lastPaymentAmount == null) &&
      cached?.lastPaymentDate != null && cached.lastPaymentAmount != null) {
    // A new date cannot inherit an older payment's amount, or vice versa.
    due.lastPaymentDate = cached.lastPaymentDate;
    due.lastPaymentAmount = cached.lastPaymentAmount;
    retained = true;
  }
  if (retained) due.syncedAt = cached.syncedAt;
  return { due, status: retained || due.statementBalance == null || due.dueDate == null ? "stale" : "current" };
}

/** Evidence for an explicitly confirmed statement omitted from a bank balance. */
export function financeCreditCardReconciliationSql(alias = "a", asOf = today()) {
  if (!/^[a-zA-Z_]\w*$/.test(alias) || !validReconciliationDate(asOf)) throw invalid("Invalid balance evidence query.");
  const confirmation = `${alias}.credit_card_balance_reconciliation_json`;
  const statement = `${alias}.credit_card_due_json`;
  const field = (source, key) => `CASE WHEN JSON_VALID(${source}) THEN JSON_UNQUOTE(JSON_EXTRACT(${source}, '$.${key}')) ELSE NULL END`;
  const eligible = `${alias}.account_type = 'credit' AND JSON_VALID(${confirmation})`;
  const providerRows = `t.account_id = ${alias}.id AND t.currency = ${alias}.currency
    AND t.external_provider IS NOT NULL AND t.external_provider <> ''
    AND t.external_transaction_id IS NOT NULL AND t.external_transaction_id <> ''
    AND t.pending = 0 AND t.duplicate_of_id IS NULL AND t.is_provider_removed = 0
    AND COALESCE(t.plan_provisional, 0) = 0 AND COALESCE(t.plan_generated, 0) = 0
    AND t.transaction_date > (${field(confirmation, "statementDate")}) AND t.transaction_date <= '${asOf}'`;
  return `CASE WHEN ${eligible} THEN (SELECT COALESCE(SUM(CASE WHEN t.kind = 'expense' THEN t.amount ELSE -t.amount END), 0)
    FROM personal_finance_transactions t WHERE ${providerRows} AND t.kind IN ('income', 'expense')) ELSE NULL END AS credit_card_reconciliation_movement,
    CASE WHEN ${eligible} THEN EXISTS(SELECT 1 FROM personal_finance_transactions t WHERE ${providerRows}
      AND t.kind = 'income' AND ABS(t.amount - CAST((${field(statement, "lastPaymentAmount")}) AS DECIMAL(13,2))) < 0.005
      AND ABS(DATEDIFF(t.transaction_date, (${field(statement, "lastPaymentDate")}))) <= 3) ELSE NULL END AS credit_card_reconciliation_payment_matched,
    '${asOf}' AS credit_card_reconciliation_as_of`;
}

function validReconciliationDate(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= "1900-01-01" && value <= "2200-12-31" &&
    Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

export function normalizeFinanceCreditCardBalanceReconciliation(value) {
  try { if (typeof value === "string") value = JSON.parse(value); } catch { return null; }
  if (!value || typeof value !== "object" || Array.isArray(value) || value.version !== 1 ||
      typeof value.operationId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(value.operationId) ||
      !validReconciliationDate(value.statementDate) || !validReconciliationDate(value.dueDate) ||
      !validReconciliationDate(value.confirmedAt) || value.statementDate > value.dueDate || value.statementDate > value.confirmedAt ||
      typeof value.statementBalance !== "number" || !Number.isFinite(value.statementBalance) || value.statementBalance <= 0 ||
      value.statementBalance > MAX_AMOUNT || Math.abs(value.statementBalance * 100 - Math.round(value.statementBalance * 100)) > 0.00001) return null;
  return { version: 1, operationId: value.operationId, statementDate: value.statementDate, dueDate: value.dueDate,
    statementBalance: Math.round(value.statementBalance * 100) / 100, confirmedAt: value.confirmedAt };
}

export function mapFinanceActivityAccount(row) {
  const currency = String(row.currency || "USD").toUpperCase();
  if (!CURRENCIES.has(currency)) return null;
  const money = (value) =>
    value === null || value === undefined
      ? null
      : Math.round(Number(value) * 100) / 100;
  const isLinked = Boolean(row.external_provider && row.external_account_id);
  const isActiveManual = !row.external_provider && !row.external_account_id && !row.connection_id &&
    !row.is_archived && !row.is_sync_excluded && !row.merged_into_account_id;
  const liability = ["credit", "loan"].includes(row.account_type);
  const opening = Number(row.opening_balance || 0);
  const movement = Number(row.native_movement || 0);
  const pendingMovement = Number(row.plan_pending_movement || 0);
  const bankBalance = money(row.current_balance);
  const creditCardDue = row.account_type === "credit" &&
    (isLinked || (!row.external_provider && !row.external_account_id))
    ? normalizeFinanceCreditCardDue(row.credit_card_due_json) : null;
  const confirmation = normalizeFinanceCreditCardBalanceReconciliation(row.credit_card_balance_reconciliation_json);
  const evidenceDate = row.credit_card_reconciliation_as_of;
  const statementMovement = row.credit_card_reconciliation_movement == null ? null : money(row.credit_card_reconciliation_movement);
  let balanceReconciliation = null;
  if (isLinked && row.account_type === "credit" && confirmation && creditCardDue && bankBalance != null &&
      Number.isFinite(bankBalance) && Number.isFinite(statementMovement) &&
      validReconciliationDate(evidenceDate) && confirmation.confirmedAt <= evidenceDate &&
      creditCardDue.lastStatementDate === confirmation.statementDate && creditCardDue.dueDate === confirmation.dueDate &&
      creditCardDue.statementBalance === confirmation.statementBalance) {
    const paymentDate = creditCardDue.lastPaymentDate;
    const paymentAmount = creditCardDue.lastPaymentAmount;
    const unmatchedPaymentAmount = validReconciliationDate(paymentDate) && paymentDate > confirmation.statementDate &&
      paymentDate <= evidenceDate && paymentAmount != null && paymentAmount > 0 && !Number(row.credit_card_reconciliation_payment_matched)
      ? paymentAmount : 0;
    const floor = money(confirmation.statementBalance + statementMovement - unmatchedPaymentAmount);
    const trackedBalance = Math.max(bankBalance, floor);
    balanceReconciliation = { ...confirmation, bankReportedBalance: bankBalance, trackedBalance,
      adjustmentAmount: money(trackedBalance - bankBalance), postStatementMovement: statementMovement,
      unmatchedPaymentAmount, asOf: evidenceDate };
  }
  return {
    id: Number(row.id),
    name: row.name,
    type: row.account_type,
    currency,
    openingBalance: money(opening),
    balanceSource: isLinked ? "bank" : isActiveManual ? "livePlanner" : "ledger",
    nativeCurrentBalance: isLinked
      ? balanceReconciliation?.trackedBalance ?? bankBalance
      : money(opening + (liability ? -movement : movement)),
    ...(balanceReconciliation ? { bankReportedBalance: bankBalance, balanceReconciliation } : {}),
    ...(isLinked && pendingMovement ? { bankReportedBalance: bankBalance, planPendingMovement: pendingMovement,
      awaitingBankSync: true } : {}),
    nativeAvailableBalance: isLinked ? money(row.available_balance) : null,
    provider: row.external_provider || "",
    institutionName: row.institution_name || "",
    connectionId: row.connection_id ? Number(row.connection_id) : null,
    isLinked,
    mask: row.account_mask || "",
    officialName: row.official_name || "",
    isArchived: Boolean(row.is_archived || row.merged_into_account_id),
    isSyncExcluded: Boolean(row.is_sync_excluded),
    mergedIntoAccountId: row.merged_into_account_id
      ? Number(row.merged_into_account_id)
      : null,
    connectionStatus: row.connection_status || "",
    color: row.color || "#34d399",
    creditCardDue,
    creditCardAutopayEnabled: row.account_type === "credit" && Number(row.credit_card_autopay_enabled) === 1,
    creditCardAutopayDaysBeforeDue: Number.isInteger(Number(row.credit_card_autopay_days_before_due)) &&
      row.credit_card_autopay_days_before_due != null && Number(row.credit_card_autopay_days_before_due) >= 0 &&
      Number(row.credit_card_autopay_days_before_due) <= 31 ? Number(row.credit_card_autopay_days_before_due) : 7,
    creditCardDueStatus: creditCardDue
      ? !isLinked ? "manual" : row.credit_card_due_status === "current" ? "current" : "stale"
      : "unavailable",
  };
}
