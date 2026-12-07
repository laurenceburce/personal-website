import { localDate } from "./financePlanner.mjs";
import { getPlanRowCategory, getPlannerAccountLabel, getPlannerTransactionLabel } from "./financePlanPresentation.mjs";

export const DEFAULT_PLANNER_FILTERS = Object.freeze({
  search: "", status: "all", account: "all", fromDate: "", throughDate: "",
  category: "all", currency: "all", recurrence: "all",
});

const accountId = (value) => Number.isSafeInteger(Number(value)) && Number(value) > 0
  ? String(Number(value)) : null;

/** An empty selection means all accounts, including legacy single-account filters. */
export function getPlannerAccountFilterSelection(value) {
  const values = Array.isArray(value) ? value : [value];
  if (values.some((item) => typeof item === "string" && item.trim() === "all")) return [];
  return [...new Set(values.map((item) => {
    if (typeof item === "string") {
      item = item.trim();
      if (item === "unassigned") return item;
      if (!/^\d+$/.test(item)) return null;
    } else if (typeof item !== "number") return null;
    return accountId(item);
  }).filter(Boolean))];
}
const accountRecorded = (row, today) => !row.bankPaymentInTransit && !row.bankPending && !row.bankPendingRemoved && Boolean(row.recordedInAccounts ||
  ["plan", "transaction"].includes(row.completionSource) ||
  (row.source === "transaction" && !row.scheduled && row.date <= today));
const completed = (row, today) => !row.bankPaymentInTransit && !row.bankPending && !row.bankPendingRemoved && Boolean(row.completed || row.recordedInAccounts ||
  (row.source === "transaction" && !row.scheduled && row.date <= today));
const pastDue = (row, today) => !row.bankPaymentInTransit && !row.bankPending && !row.bankPendingRemoved && !completed(row, today) &&
  (row.source === "creditCardDue" ? row.paymentOverdue ?? (row.dueDate || row.date) < today : row.date < today);
const sourceOf = (row) => row.source === "transaction"
  ? row.scheduledSource || row.matchedForecast?.source || row.source : row.source;
const linkedAccount = (plan, role, currency) => plan.accountLinks?.[
  `${role}${currency === "PHP" ? "Php" : "Usd"}AccountId`
];
function sourceCurrency(row) {
  if (row.currency) return row.currency;
  if (row.kind === "conversion") return row.php < 0 || (row.usd > 0 && !(row.php > 0)) ? "PHP" : "USD";
  return row.php ? "PHP" : "USD";
}

/** Transaction identities only: balance snapshots contain every account. */
export function getPlannerRowAccountIds(row, plan = {}, accounts = []) {
  if (row.isOpeningBalance) return [];
  const found = new Set();
  const add = (value) => { const id = accountId(value); if (id) found.add(id); };
  const normalize = (name) => String(name || "").trim().toLowerCase().replace(/•+/g, "•");
  const addLegacyName = (name) => {
    if (!name) return;
    const matches = new Set(accounts.filter((account) => [account.name, getPlannerAccountLabel(account, accounts),
      `${account.name || "Account"}${account.mask ? ` · ••${account.mask}` : ""}`]
      .some((alias) => normalize(alias) === normalize(name))).map((account) => accountId(account.id)).filter(Boolean));
    if (matches.size === 1) add([...matches][0]);
  };
  const direct = (item) => {
    for (const key of ["accountId", "fromAccountId", "toAccountId", "creditAccountId",
      "fundingAccountId", "transferAccountId", "creditCardPaymentFor"]) add(item[key]);
  };
  direct(row);
  for (const move of row.accountMovements || []) {
    add(move.accountId);
    if (!accountId(move.accountId)) addLegacyName(move.accountName);
  }
  for (const transaction of [...(row.recordedTransactions || []), ...(row.pendingTransactions || [])]) {
    direct(transaction);
    if (!accountId(transaction.accountId)) addLegacyName(transaction.accountName);
  }
  for (const id of row.postedTransferAccountIds || []) add(id);

  const source = sourceOf(row);
  const currency = sourceCurrency(row);
  // Ordinary bills also carry salary and reserve associations which do not
  // necessarily move money for that transaction.
  if (source === "reserve" || source === "reserveRelease") {
    add(row.sourceAccountId);
    add(row.reserveAccountId);
    for (const allocation of row.reserveAllocations || []) {
      if (allocation.amount != null && Number(allocation.amount) === 0) continue;
      add(allocation.sourceAccountId);
      add(allocation.reserveAccountId);
    }
  } else if (source === "allocation" && row.allocationKind === "savings") {
    add(row.sourceAccountId || linkedAccount(plan, "available", currency));
    add(row.accountId || linkedAccount(plan, "savings", currency));
  } else if (!["bill", "transaction", "allocation"].includes(source)) add(row.sourceAccountId);

  if (row.annualPayment && Number(row.reserveUsed) > 0) add(row.reserveAccountId);
  if (source === "creditCardDue") {
    add(row.sourceAccountId || row.fundingAccountId || linkedAccount(plan, "available", currency));
    for (const coverage of row.annualBillCoverage || [])
      if (Number(coverage.reserveUsed) > 0) add(coverage.reserveAccountId);
  }
  if (row.kind === "conversion") {
    add(row.fromAccountId || linkedAccount(plan, "available", currency));
    add(row.toAccountId || linkedAccount(plan, "available", currency === "USD" ? "PHP" : "USD"));
  } else if (!row.accountId && row.kind !== "transfer" && row.source !== "transaction" &&
    !["transaction", "reserve", "reserveRelease", "creditCardDue"].includes(source) &&
    !(source === "allocation" && row.allocationKind === "savings")) {
    add(linkedAccount(plan, "available", currency));
  }
  if (!found.size) for (const name of [row.accountName, ...(row.accountNames || [])]) addLegacyName(name);
  return [...found];
}

export function getPlannerRowAccountNames(row, accounts = [], plan = {}) {
  if (row.isOpeningBalance) return [];
  const ids = new Set(getPlannerRowAccountIds(row, plan, accounts));
  const names = accounts.filter((account) => ids.has(accountId(account.id))).flatMap((account) => [
    getPlannerAccountLabel(account, accounts),
    `${account.name || "Account"}${account.mask ? ` · ••${account.mask}` : ""}`,
  ]);
  names.push(row.accountName, ...(row.accountNames || []));
  for (const item of [...(row.accountMovements || []), ...(row.recordedTransactions || []), ...(row.pendingTransactions || [])])
    names.push(item.accountName);
  return [...new Set(names.filter((name) => typeof name === "string" && name.trim()))];
}

const recurringSources = new Set(["salary", "bill", "allocation", "reserve", "reserveRelease", "creditCardDue"]);
export function plannerRowIsRecurring(row) {
  if (row.isOpeningBalance) return false;
  return Boolean(row.recurring || (row.recurrence && row.recurrence !== "once") ||
    row.matchedForecast?.recurring ||
    (row.matchedForecast?.recurrence && row.matchedForecast.recurrence !== "once") ||
    recurringSources.has(sourceOf(row)));
}

function rowHasCurrency(row, currency) {
  return row.currency === currency || (Number.isFinite(row[currency.toLowerCase()]) && row[currency.toLowerCase()] !== 0) ||
    (row.accountMovements || []).some((move) => move.currency === currency && Number(move.amount) !== 0) ||
    [...(row.recordedTransactions || []), ...(row.pendingTransactions || [])].some((transaction) => transaction.currency === currency);
}

/** Display-only filtering preserves row references, chronology and computed balances. */
export function filterPlannerTransactions(rows = [], filters = {}, { accounts = [], plan = {}, today = localDate() } = {}) {
  const selected = { ...DEFAULT_PLANNER_FILTERS, ...filters };
  const query = String(selected.search || "").trim().toLowerCase();
  const selectedAccounts = new Set(getPlannerAccountFilterSelection(selected.account));
  const filtered = getPlannerFilterCount(selected) > 0;
  return rows.filter((row) => {
    // Starting balances describe the unfiltered timeline, never a transaction.
    if (row.isOpeningBalance) return !filtered;
    const done = completed(row, today);
    const isRecorded = accountRecorded(row, today);
    if ((selected.status === "pending" && ((!row.bankPending && !row.bankPaymentInTransit) || row.bankPendingRemoved)) ||
      (selected.status === "removed" && !row.bankPendingRemoved) ||
      (selected.status === "recorded" && !isRecorded) ||
      (selected.status === "upcoming" && (row.bankPendingRemoved || (!row.bankPending && !row.bankPaymentInTransit && (done || row.date < today || pastDue(row, today))))) ||
      (selected.status === "overdue" && !pastDue(row, today)) ||
      (selected.status === "done" && (!done || isRecorded))) return false;
    if (selected.fromDate && row.date < selected.fromDate) return false;
    if (selected.throughDate && row.date > selected.throughDate) return false;
    if (selected.category !== "all" && getPlanRowCategory(row).key !== selected.category) return false;
    if (selected.currency !== "all" && !rowHasCurrency(row, selected.currency)) return false;
    if ((selected.recurrence === "recurring" && !plannerRowIsRecurring(row)) ||
      (selected.recurrence === "once" && plannerRowIsRecurring(row))) return false;
    if (selectedAccounts.size) {
      const ids = getPlannerRowAccountIds(row, plan, accounts);
      if (!ids.some((id) => selectedAccounts.has(id)) && !(ids.length === 0 && selectedAccounts.has("unassigned"))) return false;
    }
    if (!query) return true;
    return [row.description, getPlannerTransactionLabel(row, accounts), row.merchant, row.originalDescription, row.category, getPlanRowCategory(row).label,
      row.matchedForecast?.description, ...getPlannerRowAccountNames(row, accounts, plan),
      ...[...(row.recordedTransactions || []), ...(row.pendingTransactions || [])]
        .flatMap((transaction) => [transaction.description, transaction.merchant])]
      .filter(Boolean).join(" ").toLowerCase().includes(query);
  });
}

export function getPlannerFilterCount(filters = {}) {
  const selected = { ...DEFAULT_PLANNER_FILTERS, ...filters };
  return Number(Boolean(String(selected.search || "").trim())) +
    Number(Boolean(selected.fromDate || selected.throughDate)) +
    Number(getPlannerAccountFilterSelection(selected.account).length > 0) +
    ["status", "category", "currency", "recurrence"].filter((key) => selected[key] !== "all").length;
}
