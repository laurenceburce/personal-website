import { localDate, roundMoney } from "./financePlanner.mjs";

const day = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const money = (value) => ["number", "string"].includes(typeof value) && String(value).trim() !== "" &&
  Number.isFinite(Number(value)) ? roundMoney(Number(value)) : null;
const cents = (value) => Number.isSafeInteger(Math.round(Number(value) * 100)) ? Math.round(Number(value) * 100) : null;
const id = (value) => /^\d+$/.test(String(value ?? "").replace(/^transaction:/, ""))
  ? BigInt(String(value).replace(/^transaction:/, "")).toString() : null;
const active = (account) => account.isLinked && !["credit", "loan"].includes(account.type || account.account_type) &&
  !account.isArchived && !account.is_archived && !account.isSyncExcluded && !account.is_sync_excluded &&
  !account.mergedIntoAccountId && !account.merged_into_account_id;
const aliases = (row) => [...new Set([row.id, row.completionKey, row.planRowId, row.linkedPlanRowId,
  row.matchedForecast?.id].filter((value) => value != null).map(String))];

// A unique amount match avoids deciding arbitrarily which authorization settled.
// Bound the search; a large or ambiguous feed remains unproven.
function uniqueSubset(rows, target) {
  const amounts = rows.map((row) => cents(row.amount));
  if (amounts.some((amount) => amount == null || amount <= 0)) return null;
  if (amounts.reduce((sum, amount) => sum + amount, 0) === target) return rows;
  if (rows.length > 40) return null;
  const sums = new Map([[0, { count: 1, indexes: [] }]]);
  for (let index = 0; index < rows.length; index++) {
    for (const [sum, previous] of [...sums]) {
      const next = sum + amounts[index];
      if (next > target) continue;
      const current = sums.get(next);
      const count = Math.min(2, (current?.count || 0) + previous.count);
      sums.set(next, { count, indexes: count === 1 ? [...previous.indexes, index] : [] });
      if (sums.size > 30000) return null;
    }
  }
  const match = sums.get(target);
  return match?.count === 1 ? match.indexes.map((index) => rows[index]) : null;
}

/**
 * Explain bank-reflected withdrawals while its feed still calls them pending.
 * These are read-only historical estimates, never posted ledger transactions.
 */
export function reconcileHistoricalBankBalances({ accounts = [], transactions = [], restart, rows = [],
  today = localDate(), historyFrom, historyThrough, historyComplete = false } = {}) {
  const empty = { transactions: [], reconciliations: [], reconciledAccountIds: [], verifiedAccountIds: [] };
  if (restart?.version !== 1 || !day(restart.date) || !day(today) || !historyComplete ||
      !day(historyFrom) || historyFrom > restart.date || !day(historyThrough) || historyThrough < today) return empty;
  const openings = new Map((restart.balances || []).map((row) => [Number(row.accountId), row]));
  const records = new Map();
  for (const transaction of transactions) {
    const key = id(transaction.id);
    const amount = money(transaction.amount);
    if (!key || key === "0" || !day(transaction.date) || transaction.date <= restart.date || transaction.date > today ||
        transaction.is_provider_removed || transaction.duplicate_of_id != null || !["income", "expense"].includes(transaction.kind) || !(amount > 0)) continue;
    const previous = records.get(key);
    // A posted replacement wins over a stale duplicate in another loaded slice.
    if (!previous || (previous.pending && !transaction.pending)) records.set(key, transaction);
  }
  const result = { transactions: [], reconciliations: [], reconciledAccountIds: [], verifiedAccountIds: [] };
  for (const account of accounts.filter(active)) {
    const accountId = Number(account.id);
    const opening = openings.get(accountId);
    const openingBalance = money(opening?.balance);
    const current = money(Object.hasOwn(account, "nativeCurrentBalance") ? account.nativeCurrentBalance : account.currentBalance);
    if (opening?.currency !== account.currency || openingBalance == null || current == null) continue;
    const native = [...records.values()].filter((row) => Number(row.accountId) === accountId && row.currency === account.currency);
    const posted = native.filter((row) => !row.pending && !row.awaitingBankSync);
    const expected = roundMoney(openingBalance + posted.reduce((sum, row) => sum +
      (row.kind === "income" ? 1 : -1) * Number(row.amount), 0));
    const missing = cents(roundMoney(expected - current));
    if (missing === 0) {
      result.verifiedAccountIds.push(accountId);
      continue;
    }
    if (!(missing > 0)) continue;
    const candidates = native.filter((row) => row.pending && row.kind === "expense" &&
      Boolean(row.provider || row.external_provider) && !row.bankPendingRemoved);
    const matched = uniqueSubset(candidates, missing);
    if (!matched?.length) continue;
    const receiptIds = [];
    for (const receipt of matched) {
      const key = id(receipt.id);
      const matchingPlanRows = receipt.planRowId == null ? [] : rows.filter((row) => aliases(row).includes(String(receipt.planRowId)));
      const planOwner = matchingPlanRows.find((row) => [row.id, row.completionKey].some((value) =>
        value != null && String(value) === String(receipt.planRowId))) || matchingPlanRows.find((row) =>
        row.source !== "bankPending" && !String(row.id || "").startsWith("bank-pending-funding:"));
      const owner = planOwner || rows.find((row) => [...(row.pendingTransactionIds || []), ...(row.pendingFundingTransactionIds || [])]
        .some((value) => id(value) === key)) || matchingPlanRows[0];
      const scheduledDate = /(?:^|:)(\d{4}-\d{2}-\d{2})$/.exec(String(receipt.planRowId || ""))?.[1];
      const logicalDate = owner?.bankPaymentInTransit ? receipt.date
        : [owner?.pendingOriginalDate, scheduledDate, owner?.date, receipt.date]
          .find((value) => day(value) && value > restart.date && value <= today);
      receiptIds.push(receipt.id);
      result.transactions.push({ ...receipt, date: logicalDate || receipt.date, pending: false, bankPending: false,
        awaitingBankSync: false, reflectedBankPending: true, estimatedPostingDate: true,
        bankPendingOriginalDate: receipt.date, historicalBankRowIds: owner ? aliases(owner) : [] });
    }
    result.reconciliations.push({ accountId, amount: roundMoney(missing / 100), transactionIds: receiptIds });
    result.reconciledAccountIds.push(accountId);
    result.verifiedAccountIds.push(accountId);
  }
  result.transactions.sort((first, second) => first.date.localeCompare(second.date) ||
    (BigInt(id(first.id)) < BigInt(id(second.id)) ? -1 : BigInt(id(first.id)) > BigInt(id(second.id)) ? 1 : 0));
  return result;
}
