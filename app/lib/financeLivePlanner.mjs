import { addDays, getBankPendingBalanceReconciliations, getProviderCardPaymentHistory, localDate, roundMoney } from "./financePlanner.mjs";
import { reconcileHistoricalBankBalances } from "./financeHistoricalBankBalances.mjs";

const DAY = 86_400_000;
const CURRENCIES = ["USD", "PHP"];
const invalid = (message) => Object.assign(new Error(message), { status: 400 });
const dateTime = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "1900-01-01" || value > "2200-12-31") return NaN;
  const parsed = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value ? parsed : NaN;
};
const nativeMoney = (value) => ["number", "string"].includes(typeof value) && String(value).trim() !== "" && Number.isFinite(Number(value))
  ? roundMoney(Number(value)) : null;
const isDebt = (account) => ["credit", "loan"].includes(account.type || account.account_type);
const active = (account) => !account.isArchived && !account.is_archived && !account.isSyncExcluded && !account.is_sync_excluded &&
  !account.mergedIntoAccountId && !account.merged_into_account_id;
const unreportedCardActivity = (rows, byId, today) => {
  const seen = new Set();
  return rows.flatMap((row) => row.unreportedCardActivity || []).filter((activity) => {
    const key = String(activity.transactionId ?? "");
    const account = byId.get(Number(activity.accountId));
    if (!key || seen.has(key) || !account?.isLinked || !active(account) ||
        (account.type || account.account_type) !== "credit" || account.currency !== activity.currency ||
        nativeMoney(activity.amount) == null || !Number.isFinite(dateTime(activity.date)) || activity.date > today) return false;
    seen.add(key);
    return true;
  });
};
const orderedPastRows = (rows, range, today) => rows.filter((row) => row.date >= range.startDate && row.date < today &&
  row.date <= range.endDate && !row.bankPending && !row.bankPendingRemoved && !row.completed && !row.pending && row.source !== "transaction").length;

/** A viewing window never changes the planner's saved entries or account openings. */
export function getLivePlannerRange({ startDate, endDate, today = localDate(), minDate } = {}) {
  if (!Number.isFinite(dateTime(today))) throw invalid("Choose a valid current date.");
  if (minDate != null && !Number.isFinite(dateTime(minDate))) throw invalid("Choose a valid planner start date.");
  let start = startDate ?? addDays(today, -14);
  let end = endDate ?? addDays(today, 90);
  if (!Number.isFinite(dateTime(start)) || !Number.isFinite(dateTime(end)))
    throw invalid("Choose valid start and end dates between 1900 and 2200.");
  if (minDate && start < minDate) start = minDate;
  if (minDate && end < minDate) end = addDays(today < minDate ? minDate : today, 90);
  if (end < start) throw invalid("The end date must be on or after the start date.");
  if ((dateTime(end) - dateTime(start)) / DAY > 731)
    throw invalid("Choose a date range of up to two years.");
  if (end >= today && (dateTime(end) - dateTime(start < today ? start : today)) / DAY > 731)
    throw invalid("Future projections can extend up to two years from today.");
  return { startDate: start, endDate: end };
}

/** Include hidden earlier future flows so narrowing the view cannot change a projection. */
export function getLivePlannerComputationRange(range, today = localDate()) {
  const safe = getLivePlannerRange({ ...range, today });
  return safe.endDate < today ? safe : {
    startDate: safe.startDate < today ? safe.startDate : today,
    endDate: safe.endDate,
  };
}

export function filterLivePlannerRows(rows = [], range) {
  return rows.filter((row) => row.date >= range.startDate && row.date <= range.endDate);
}

const sumBalances = (accounts, balances, currency, debt) => {
  const selected = accounts.filter((account) => account.currency === currency && isDebt(account) === debt);
  if (selected.some((account) => balances.get(Number(account.id)) == null)) return null;
  return roundMoney(selected.reduce((sum, account) => sum + balances.get(Number(account.id)), 0));
};

/** The reset's known values are an opening point, never another money movement. */
export function getLivePlannerOpeningRow(plan, { accounts = [] } = {}) {
  const restart = plan?.restart;
  if (!restart || !Number.isFinite(dateTime(restart.date))) return null;
  const selected = accounts.filter((account) => active(account) && CURRENCIES.includes(account.currency));
  const captured = new Map((restart.balances || []).map((account) => [Number(account.accountId), account]));
  const balances = new Map(selected.map((account) => {
    const saved = captured.get(Number(account.id));
    return [Number(account.id), saved?.currency === account.currency ? nativeMoney(saved.balance) : null];
  }));
  const usd = sumBalances(selected, balances, "USD", false);
  const php = sumBalances(selected, balances, "PHP", false);
  return {
    id: `opening:${restart.date}`, date: restart.date, description: "Starting balances", source: "opening", kind: "opening",
    isOpeningBalance: true, completed: true, completionSource: "transaction", currency: "USD", amount: 0, usd: 0, php: 0,
    accountBalanceSnapshotKind: "recorded",
    accountBalanceSnapshotNote: `Known account balances when this planner started on ${restart.date}.`,
    projectedBalanceUsd: usd, projectedBalancePhp: php, balanceUsd: usd, balancePhp: php,
    accountBalanceSnapshot: selected.map((account) => ({ accountId: Number(account.id), name: account.name || "Account",
      type: account.type || account.account_type, currency: account.currency, balance: balances.get(Number(account.id)), isDebt: isDebt(account) })),
  };
}
const projectedAccountMoves = (row, byId, today) => {
  if (row.bankIncomeReconciliation) return { moves: [], unfundedCardPayment: false };
  const validMoves = (row.accountMovements || []).filter((move) => {
    const account = byId.get(Number(move.accountId));
    return account && account.currency === move.currency && (!move.recordedDate || move.recordedDate > today);
  });
  const paymentAmount = nativeMoney(row.amount);
  if (row.source !== "creditCardDue" || !(paymentAmount > 0))
    return { moves: validMoves, unfundedCardPayment: false };
  const paymentCredit = (move) => {
    const account = byId.get(Number(move.accountId));
    return isDebt(account) && nativeMoney(move.balanceDelta ?? -Number(move.amount)) < 0 &&
      (row.creditAccountId == null || Number(row.creditAccountId) === Number(move.accountId));
  };
  const funding = new Map();
  for (const move of validMoves) {
    const delta = nativeMoney(move.balanceDelta ?? move.amount);
    if (!isDebt(byId.get(Number(move.accountId))) && delta < 0)
      funding.set(move.currency, roundMoney((funding.get(move.currency) || 0) - delta));
  }
  const currencies = row.currency ? [row.currency] : [...new Set(validMoves.filter(paymentCredit).map((move) => move.currency))];
  const knownFunding = roundMoney(currencies.reduce((total, currency) => total + (funding.get(currency) || 0), 0));
  const unfundedCardPayment = knownFunding < paymentAmount;
  let remainingPayment = paymentAmount;
  // A reserve can fund part of a due while its remaining funding account is
  // unavailable. Only the known native cash debits can reduce projected debt.
  const moves = validMoves.flatMap((move) => {
    if (!paymentCredit(move)) return [move];
    const reduction = -nativeMoney(move.balanceDelta ?? -Number(move.amount));
    const available = !row.currency || row.currency === move.currency ? funding.get(move.currency) || 0 : 0;
    const funded = roundMoney(Math.min(reduction, available, remainingPayment));
    if (!(funded > 0)) return [];
    funding.set(move.currency, roundMoney(available - funded));
    remainingPayment = roundMoney(remainingPayment - funded);
    return [funded === reduction ? move : { ...move, amount: funded, balanceDelta: -funded }];
  });
  return { moves, unfundedCardPayment };
};

/** Table totals use the same native account funds as the summary. */
export function withLivePlannerBalances({ accounts = [], rows = [], today = localDate() } = {}) {
  const selected = accounts.filter((account) => active(account) && CURRENCIES.includes(account.currency) && !isDebt(account));
  const byId = new Map(selected.map((account) => [Number(account.id), account]));
  const balances = new Map(selected.map((account) => [Number(account.id), nativeMoney(
    Object.hasOwn(account, "nativeCurrentBalance") ? account.nativeCurrentBalance : account.currentBalance,
  )]));
  return rows.map((row) => {
    if ((row.date >= today || row.bankPending) && !row.bankPendingRemoved && !row.completed && !row.pending && !(row.source === "transaction" && row.date <= today))
      for (const move of projectedAccountMoves(row, byId, today).moves) {
        const account = byId.get(Number(move.accountId));
        if (!account || account.currency !== move.currency || (move.recordedDate && move.recordedDate <= today)) continue;
        const value = balances.get(Number(move.accountId));
        const delta = nativeMoney(move.balanceDelta ?? move.amount);
        if (value != null && delta != null) balances.set(Number(move.accountId), roundMoney(value + delta));
      }
    return { ...row, projectedBalanceUsd: sumBalances(selected, balances, "USD", false),
      projectedBalancePhp: sumBalances(selected, balances, "PHP", false) };
  });
}

const transactionKey = (value) => {
  const key = String(value ?? "").replace(/^transaction:/, "");
  if (/^provider-payment:\d+:\d{4}-\d{2}-\d{2}:\d+$/.test(key)) return key;
  return /^\d+$/.test(key) && BigInt(key) > 0n ? BigInt(key).toString() : null;
};
const compareRecorded = (first, second) => first.date.localeCompare(second.date) ||
  (/^\d+$/.test(first.key) && /^\d+$/.test(second.key)
    ? BigInt(first.key) < BigInt(second.key) ? -1 : BigInt(first.key) > BigInt(second.key) ? 1 : 0
    : first.key.localeCompare(second.key));

// A bank can refresh its balance before delivering the corresponding receipt.
// Build yesterday's close from the saved opening and the same dated events the
// table will walk backwards. Never spread a difference at today's bank across
// every earlier row. The captured opening already covers its own bank day.
function linkedBankHistory(openings, start, history, byId, current, rows, today) {
  const previousClose = new Map(openings);
  const expected = new Map(openings);
  for (const transaction of history) {
    const id = Number(transaction.accountId);
    if (!expected.has(id) || transaction.date <= start || transaction.currency !== byId.get(id).currency) continue;
    const delta = (transaction.kind === "income" ? 1 : -1) * Number(transaction.amount);
    expected.set(id, roundMoney(expected.get(id) + delta));
    if (transaction.date < today) previousClose.set(id, expected.get(id));
  }

  // A balance increase may cover several missing credits. Don't infer a
  // receipt, split the difference, or pick winners among competing deposits.
  // Hold back projections only when the full group fits in the unexplained
  // increase. Leave the original plan and bank transactions untouched.
  const deposits = new Map();
  for (const [id, balance] of expected) {
    const increase = roundMoney(current.get(id) - balance);
    if (increase <= 0) continue;
    const candidates = rows.filter((row) => row.kind === "income" && !row.completed && !row.recordedInAccounts &&
      !row.bankPendingRemoved && !row.pending && row.source !== "transaction" && row.date > start &&
      (row.date === today || (row.bankPending && row.date < today)) &&
      Number(row.accountId) === id && row.currency === byId.get(id).currency && nativeMoney(row.amount) > 0);
    const total = roundMoney(candidates.reduce((sum, row) => sum + Number(row.amount), 0));
    if (total > increase) continue;
    for (const row of candidates) if (row.source === "salary" || row.bankPending)
      deposits.set(row, { accountId: id, increase });
  }
  return { previousClose, deposits };
}

/** Reconstruct dated account snapshots, with optional same-day running projections for the table. */
export function withLivePlannerAccountSnapshots({ accounts = [], rows = [], today = localDate(),
  historyTransactions = [], historyFrom, historyThrough, historyComplete = false,
  bankPendingTransactions = [],
  restart,
  includePlannedInRecordedSnapshots = false } = {}) {
  const selected = accounts.filter((account) => active(account) && CURRENCIES.includes(account.currency));
  const byId = new Map(selected.map((account) => [Number(account.id), account]));
  const unreported = unreportedCardActivity(rows, byId, today);
  const unreportedIds = new Set(unreported.map((activity) => transactionKey(activity.transactionId)));
  const current = new Map(selected.map((account) => [Number(account.id), nativeMoney(
    Object.hasOwn(account, "nativeCurrentBalance") ? account.nativeCurrentBalance : account.currentBalance,
  )]));
  const restoredHistory = reconcileHistoricalBankBalances({ accounts: selected,
    transactions: [...historyTransactions, ...bankPendingTransactions], restart, rows, today,
    historyFrom, historyThrough, historyComplete });
  const restoredHistoryAccountIds = new Set(restoredHistory.reconciledAccountIds);
  const verifiedHistoryAccountIds = new Set(restoredHistory.verifiedAccountIds);
  const uncertainHistoryAccounts = new Set([
    ...getBankPendingBalanceReconciliations(selected, [...historyTransactions, ...bankPendingTransactions], { today }).keys(),
    ...rows.filter((row) => row.bankPendingBalanceReconciled)
      .map((row) => Number(row.bankPendingReconciliation?.accountId)),
  ].filter((id) => byId.get(id)?.isLinked && !isDebt(byId.get(id)) && !verifiedHistoryAccountIds.has(id)));
  const uncertainPastAccounts = new Set([...uncertainHistoryAccounts].filter((id) => !restoredHistory.openingBalances.has(id)));
  const historicalBalances = (balances, uncertain = uncertainHistoryAccounts) => {
    if (!uncertain.size) return balances;
    const known = new Map(balances);
    for (const id of uncertain) known.set(id, null);
    return known;
  };
  const withCurrentBankAnchors = (balances) => {
    if (!uncertainHistoryAccounts.size) return balances;
    const anchored = new Map(balances);
    for (const id of uncertainHistoryAccounts) anchored.set(id, current.get(id));
    return anchored;
  };
  const snapshot = (balances, estimated = false) => selected.map((account) => ({ accountId: Number(account.id), name: account.name || "Account",
    mask: account.mask || "", type: account.type || account.account_type, currency: account.currency,
    balance: balances.get(Number(account.id)) ?? null, isDebt: isDebt(account),
    ...(estimated && restoredHistoryAccountIds.has(Number(account.id)) ? { estimated: true } : {}) }));
  const seen = new Set();
  const pendingOwners = new Set(rows.filter((row) => row.bankPending || row.bankPendingRemoved)
    .flatMap((row) => [row.id, row.completionKey, row.linkedPlanRowId, row.matchedForecast?.id]).filter(Boolean).map(String));
  const history = [...historyTransactions, ...restoredHistory.transactions,
    ...getProviderCardPaymentHistory(selected, historyTransactions, { today })].flatMap((transaction) => {
    const key = transactionKey(transaction.id);
    if (!key || seen.has(key) || unreportedIds.has(key) || transaction.pending || (transaction.awaitingBankSync &&
        byId.get(Number(transaction.accountId))?.isLinked && pendingOwners.has(String(transaction.planRowId))) || !Number.isFinite(dateTime(transaction.date)) ||
        transaction.date > today || !["income", "expense"].includes(transaction.kind) ||
        !Number.isFinite(Number(transaction.amount)) || Number(transaction.amount) <= 0) return [];
    seen.add(key);
    return [{ ...transaction, key }];
  }).sort(compareRecorded);
  const { previousClose, deposits } = linkedBankHistory(restoredHistory.openingBalances, restart?.date,
    history, byId, current, rows, today);
  const historyById = new Map(history.map((transaction) => [transaction.key, transaction]));
  const prepared = rows.map((row, index) => {
    if (deposits.has(row)) row = { ...row, bankIncomeReconciliation: deposits.get(row) };
    const restoredIds = restoredHistory.transactions.filter((transaction) =>
      transaction.historicalBankRowIds?.length ? String(transaction.historicalBankRowIds[0]) === String(row.id) :
      [...(row.pendingTransactionIds || []), ...(row.pendingFundingTransactionIds || [])]
        .some((id) => transactionKey(id) === transactionKey(transaction.id))).map((transaction) => transaction.id);
    const bankHistoryReflected = restoredIds.length > 0;
    const isRecorded = !row.bankPending && !row.bankPendingRemoved && Boolean(row.recordedInAccounts || ["plan", "transaction"].includes(row.completionSource) ||
      (row.source === "transaction" && row.date <= today && !row.scheduled));
    const ids = (row.bankPending || row.bankPendingRemoved) && !bankHistoryReflected ? [] : [...new Set([...restoredIds,
      row.transactionId, ...(row.matchedTransactionIds || []),
      ...(row.recordedTransactions || []).map((transaction) => transaction.transactionId ?? transaction.id),
      ...(row.source === "transaction" ? [row.id] : [])].map(transactionKey).filter(Boolean))];
    const records = ids.map((id) => historyById.get(id));
    const cutoff = records.filter(Boolean).sort(compareRecorded).at(-1);
    const complete = historyComplete && historyThrough >= today && cutoff &&
      records.length > 0 && records.every((transaction) => transaction && historyFrom <= transaction.date);
    // Statement payment IDs explain the due; their transaction rows own the movements.
    return { row, index, isRecorded, bankHistoryReflected, hasEvidence: ids.length > 0, evidenceOnly: row.source === "creditCardDue",
      unreportedOnly: ids.length > 0 && ids.every((id) => unreportedIds.has(id)),
      complete, cutoff, records };
  });
  const claims = new Map();
  for (const item of prepared.filter((item) => item.complete && !item.evidenceOnly)) for (const transaction of item.records) {
    const owners = claims.get(transaction.key) || [];
    owners.push(item);
    claims.set(transaction.key, owners);
  }
  // Ambiguous evidence cannot identify a unique logical balance after either row.
  for (const owners of claims.values()) if (owners.length > 1) for (const owner of owners) owner.complete = false;
  const owners = new Map(prepared.filter((item) => item.complete && !item.evidenceOnly).flatMap((item) =>
    item.records.map((transaction) => [transaction.key, item])));
  const grouped = new Map();
  for (const transaction of history) {
    const owner = owners.get(transaction.key);
    const key = owner ? `row:${owner.index}:${transaction.date}` : `transaction:${transaction.key}`;
    const event = grouped.get(key) || { date: transaction.date, records: [], owner };
    event.key = transaction.key;
    event.records.push(transaction);
    grouped.set(key, event);
  }
  const savedEvents = [...grouped.values()].sort(compareRecorded);
  const logicalByDate = new Map();
  const followsPlannerOrder = (event) => event.owner && event.owner.row.date === event.date;
  for (const event of savedEvents) if (followsPlannerOrder(event)) {
    const logical = logicalByDate.get(event.date) || [];
    logical.push(event);
    logicalByDate.set(event.date, logical);
  }
  for (const logical of logicalByDate.values()) logical.sort((first, second) => first.owner.index - second.owner.index);
  const dayCursors = new Map();
  // Posting IDs reflect write order, so use planner order in the represented slots.
  // Hidden history keeps its saved slot; cross-date transfer legs keep their actual dates.
  const events = savedEvents.map((event) => {
    if (!followsPlannerOrder(event)) return event;
    const index = dayCursors.get(event.date) || 0;
    dayCursors.set(event.date, index + 1);
    return logicalByDate.get(event.date)[index];
  });
  const historical = new Map();
  const beforeRecorded = new Map();
  const dateClosings = new Map();
  const reversed = new Map(current);
  const dates = [...new Set([today, ...events.map((event) => event.date),
    ...prepared.map(({ row }) => row.date).filter((date) => date <= today && Number.isFinite(dateTime(date)))])].sort().reverse();
  let cursor = events.length - 1;
  for (const date of dates) {
    dateClosings.set(date, new Map(reversed));
    while (cursor >= 0 && events[cursor].date === date) {
      const event = events[cursor--];
      const finalLeg = event.owner?.cutoff.date === event.date;
      if (finalLeg) historical.set(event.owner.index, new Map(reversed));
      for (const transaction of [...event.records].reverse()) {
        const account = byId.get(Number(transaction.accountId));
        const value = reversed.get(Number(transaction.accountId));
        if (!account || account.currency !== transaction.currency || value == null) continue;
        const delta = (transaction.kind === "income" ? 1 : -1) * (isDebt(account) ? -1 : 1) * Number(transaction.amount);
        reversed.set(Number(transaction.accountId), roundMoney(value - delta));
      }
      if (finalLeg) beforeRecorded.set(event.owner.index, new Map(reversed));
    }
    if (date === today) for (const [id, balance] of previousClose) reversed.set(id, balance);
  }
  const displayBases = new Map();
  const nextByDate = new Map();
  for (const item of [...prepared].reverse()) {
    const { row, index, complete, cutoff, evidenceOnly } = item;
    if (row.date > today) continue;
    if (complete && !evidenceOnly && cutoff.date === row.date && beforeRecorded.has(index))
      nextByDate.set(row.date, beforeRecorded.get(index));
    displayBases.set(index, nextByDate.get(row.date) || dateClosings.get(row.date));
  }
  const todayEvidence = prepared.filter(({ row, isRecorded, hasEvidence, evidenceOnly, unreportedOnly, records }) => !evidenceOnly && !unreportedOnly &&
    (isRecorded || hasEvidence) && (row.date === today || records.some((transaction) => transaction?.date === today)));
  const todayComplete = !todayEvidence.length || (historyComplete && historyFrom <= today && historyThrough >= today &&
    todayEvidence.every((item) => item.complete));
  const projectedDeltas = new Map();
  for (const activity of unreported) {
    const accountId = Number(activity.accountId);
    projectedDeltas.set(accountId, roundMoney((projectedDeltas.get(accountId) || 0) - Number(activity.amount)));
  }
  let hasProjectedActivity = [...projectedDeltas.values()].some((delta) => delta !== 0);
  const withProjections = (balances) => new Map([...balances].map(([id, value]) =>
    [id, value == null ? null : roundMoney(value + (projectedDeltas.get(id) || 0))]));
  const result = (row, balances, kind, note, reconstructed = false) => {
    const missing = row.date < today ? uncertainPastAccounts : uncertainHistoryAccounts;
    const uncertain = kind !== "unavailable" && reconstructed && missing.size > 0;
    const known = uncertain ? historicalBalances(balances, missing) : balances;
    const estimated = reconstructed && kind !== "unavailable" && restoredHistoryAccountIds.size > 0;
    return { ...row, accountBalanceSnapshot: snapshot(known, estimated),
      accountBalanceSnapshotKind: estimated ? "projected" : kind,
      accountBalanceSnapshotNote: uncertain
        ? `${note} Historical balances for ${selected.filter((account) => missing.has(Number(account.id))).map((account) => account.name || "Account").join(", ")} are unavailable while bank balances and pending transactions reconcile. Current balances remain available in the summary.`
        : estimated ? `${note} Historical balances include pending withdrawals reconciled to the bank's current balance. Their posting dates are estimated until the bank supplies posted transactions.` : note,
      projectedBalanceUsd: kind === "unavailable" ? null : sumBalances(selected, known, "USD", false),
      projectedBalancePhp: kind === "unavailable" ? null : sumBalances(selected, known, "PHP", false) };
  };
  return prepared.map(({ row, index, isRecorded, bankHistoryReflected, hasEvidence, evidenceOnly, unreportedOnly, complete, cutoff }) => {
    if ((row.date >= today || row.bankPending) && !row.bankPendingRemoved && !row.completed && !row.pending && !(row.source === "transaction" && row.date <= today))
      for (const move of projectedAccountMoves(row, byId, today).moves) {
        const account = byId.get(Number(move.accountId));
        if (!account || account.currency !== move.currency || (move.recordedDate && move.recordedDate <= today)) continue;
        const delta = nativeMoney(move.balanceDelta ?? (isDebt(account) ? -Number(move.amount) : Number(move.amount)));
        if (delta != null && delta !== 0) {
          projectedDeltas.set(Number(move.accountId), roundMoney((projectedDeltas.get(Number(move.accountId)) || 0) + delta));
          hasProjectedActivity = true;
        }
      }
    if (unreportedOnly && row.date <= today && (row.date === today ||
        (historyComplete && historyFrom <= row.date && historyThrough >= today))) {
      const balances = new Map(row.date === today ? current : displayBases.get(index));
      for (const activity of unreported.filter((activity) => activity.date <= row.date)) {
        const accountId = Number(activity.accountId);
        const value = balances.get(accountId);
        if (value != null) balances.set(accountId, roundMoney(value - Number(activity.amount)));
      }
      return result(row, balances, "projected",
        "Completed card activity awaiting a bank match is included once in estimated debt; the reported bank balance is unchanged.", row.date < today);
    }
    if (bankHistoryReflected && complete && row.date <= today) return result(row,
      withProjections(historical.get(index) || displayBases.get(index)), "projected",
      "Running balance after this withdrawal, which is already reflected in the bank balance; it is counted once.", true);
    if (row.bankIncomeReconciliation) return result(row, withProjections(displayBases.get(index)), "projected",
      "The bank balance may already include this deposit. Projections exclude it while the transaction feed catches up.", row.date < today);
    if (row.bankPending) {
      const dated = row.date < today && historyComplete && historyFrom <= row.date && historyThrough >= today;
      return result(row, withProjections(dated ? displayBases.get(index) : current), "projected",
        "Pending at the bank. Estimated balance includes this outstanding transaction once; the reported bank balance is unchanged.", dated);
    }
    if (row.date <= today && (isRecorded || hasEvidence)) {
      if (!complete || (evidenceOnly && row.date === today && !todayComplete)) return result(row, new Map(), "unavailable",
        "Recorded balance history is incomplete for this row. Current balances are available in the summary above.");
      const base = !evidenceOnly && (isRecorded || cutoff.date === row.date) && historical.has(index)
        ? historical.get(index) : displayBases.get(index);
      // Actual history retains the dated bank/ledger anchor. The live table can
      // include earlier outstanding plans in today's running display so a later
      // recorded row does not appear to undo an unrelated planned movement.
      if (isRecorded || row.completed) {
        if (includePlannedInRecordedSnapshots && row.date === today &&
            [...projectedDeltas.values()].some((delta) => delta !== 0))
          return { ...result(row, withProjections(base), "projected",
            "Running balance includes earlier planned movements. The recorded account balance is retained separately; recorded movements are counted once.", true),
            recordedAccountBalanceSnapshot: snapshot(historicalBalances(base), restoredHistoryAccountIds.size > 0) };
        return result(row, base, "recorded",
          `After recorded activity on ${cutoff.date}. Reconstructed from dated account balances and recorded movements. Planned entries are excluded.`, true);
      }
      return result(row, withProjections(base), hasProjectedActivity ? "projected" : "recorded", hasProjectedActivity
        ? "Account balances after this row, including earlier planned movements. Recorded transactions are counted once."
        : `After recorded activity on ${cutoff.date}. Reconstructed from dated account balances and recorded movements in planner order.`, true);
    }
    if (row.date >= today && (!row.completed || hasEvidence || isRecorded)) {
      if (row.date === today && !todayComplete) return result(row, new Map(), "unavailable",
        "Recorded balance history is incomplete for this day. Current balances are available in the summary above.");
      return result(row, withProjections(row.date === today ? withCurrentBankAnchors(displayBases.get(index)) : current), "projected",
        "Projected account balances after this transaction in planner order. Card and loan balances show the amount owed.");
    }
    if (row.date < today && historyComplete && historyFrom <= row.date && historyThrough >= today)
      return result(row, displayBases.get(index), "recorded",
        "Account balances carried forward from recorded history. This unrecorded row does not change any account balance.", true);
    return result(row, new Map(), "unavailable",
      "This past row has no linked recorded transaction. Record or reschedule it to update account balances.");
  });
}

/** Project from today's native account balances, independently of the history viewing window. */
export function getLivePlannerAnalytics({ accounts = [], rows = [], range, today = localDate() } = {}) {
  const safeRange = getLivePlannerRange({ ...range, today });
  const supported = accounts.filter((account) => active(account) && CURRENCIES.includes(account.currency));
  const byId = new Map(supported.map((account) => [Number(account.id), account]));
  const current = new Map(supported.map((account) => [Number(account.id), nativeMoney(
    Object.hasOwn(account, "nativeCurrentBalance") ? account.nativeCurrentBalance : account.currentBalance,
  )]));
  const projected = new Map(current);
  const hasBankAvailability = (account) => account.isLinked && !isDebt(account) && nativeMoney(account.nativeAvailableBalance) != null;
  const available = new Map(supported.map((account) => [Number(account.id), hasBankAvailability(account)
    ? nativeMoney(account.nativeAvailableBalance) : current.get(Number(account.id))]));
  const hasProjection = safeRange.endDate >= today;
  if (hasProjection) for (const activity of unreportedCardActivity(rows, byId, today)) {
    const accountId = Number(activity.accountId);
    const value = projected.get(accountId);
    if (value != null) projected.set(accountId, roundMoney(value - Number(activity.amount)));
  }
  const currentAssets = Object.fromEntries(CURRENCIES.map((currency) => [currency, sumBalances(supported, current, currency, false)]));
  const cashflow = Object.fromEntries(CURRENCIES.map((currency) => [currency, { income: 0, payments: 0, net: 0 }]));
  const points = hasProjection ? [{ date: today, ...currentAssets }] : [];
  const visibleStart = safeRange.startDate > today ? safeRange.startDate : today;
  let upcomingCount = 0;
  const overdueCount = orderedPastRows(rows, safeRange, today);
  let unassignedCount = 0;
  const ordered = rows.map((row, index) => ({ row, index })).sort((first, second) => first.row.date.localeCompare(second.row.date) || first.index - second.index);
  const seen = new Set();
  if (hasProjection) for (const { row } of ordered) {
    if (row.bankIncomeReconciliation || !Number.isFinite(dateTime(row.date)) || (row.date < today && !row.bankPending) || row.bankPendingRemoved || row.date > safeRange.endDate || row.completed || row.pending ||
        (row.source === "transaction" && row.date <= today)) continue;
    if (row.id != null && seen.has(String(row.id))) continue;
    if (row.id != null) seen.add(String(row.id));
    const { moves, unfundedCardPayment } = projectedAccountMoves(row, byId, today);
    const inWindow = (row.bankPending && row.date < today ? today : row.date) >= visibleStart;
    if (inWindow) {
      upcomingCount++;
      if (Number(row.amount) > 0 && (unfundedCardPayment || (!moves.length && ["salary", "bill", "manual"].includes(row.source)))) unassignedCount++;
    }
    const rowCashChange = { USD: 0, PHP: 0 };
    for (const move of moves) {
      const account = byId.get(Number(move.accountId));
      const change = nativeMoney(move.balanceDelta ?? (isDebt(account) ? -Number(move.amount) : Number(move.amount)));
      if (change == null) continue;
      const prior = projected.get(Number(move.accountId));
      if (prior != null) projected.set(Number(move.accountId), roundMoney(prior + change));
      if (!isDebt(account)) rowCashChange[move.currency] = roundMoney(rowCashChange[move.currency] + change);
    }
    if (inWindow && row.kind !== "conversion") for (const currency of CURRENCIES) {
      const change = rowCashChange[currency];
      if (change > 0) cashflow[currency].income = roundMoney(cashflow[currency].income + change);
      if (change < 0) cashflow[currency].payments = roundMoney(cashflow[currency].payments - change);
    }
    if (moves.length) {
      const day = row.date < today ? today : row.date;
      const point = { date: day, ...Object.fromEntries(CURRENCIES.map((currency) => [currency, sumBalances(supported, projected, currency, false)])) };
      if (points.at(-1)?.date === day && points.length > 1) points[points.length - 1] = point;
      else points.push(point);
    }
  }
  if (hasProjection && points.at(-1)?.date !== safeRange.endDate) points.push({ date: safeRange.endDate,
    ...Object.fromEntries(CURRENCIES.map((currency) => [currency, sumBalances(supported, projected, currency, false)])) });
  const summary = (debt) => Object.fromEntries(CURRENCIES.map((currency) => {
    const value = sumBalances(supported, current, currency, debt);
    const end = hasProjection ? sumBalances(supported, projected, currency, debt) : null;
    const hasAvailability = !debt && supported.some((account) => account.currency === currency && hasBankAvailability(account));
    const availableNow = hasAvailability ? sumBalances(supported, available, currency, false) : null;
    return [currency, { current: value, projected: end, change: value == null || end == null ? null : roundMoney(end - value),
      ...(hasAvailability ? { available: availableNow, hasBankAvailability: true,
        availableChange: availableNow == null || end == null ? null : roundMoney(end - availableNow) } : {}) }];
  }));
  for (const currency of CURRENCIES) cashflow[currency].net = roundMoney(cashflow[currency].income - cashflow[currency].payments);
  return {
    range: safeRange, today, throughDate: safeRange.endDate, hasProjection,
    assets: summary(false), debt: summary(true), cashflow, points, upcomingCount, overdueCount, unassignedCount,
    awaitingBankSyncCount: supported.filter((account) => account.awaitingBankSync).length,
    accounts: supported.map((account) => {
      const value = current.get(Number(account.id));
      const end = hasProjection ? projected.get(Number(account.id)) : null;
      return { id: Number(account.id), name: account.name || "Account", mask: account.mask || "", type: account.type || account.account_type,
        currency: account.currency, current: value, projected: end, change: value == null || end == null ? null : roundMoney(end - value), isDebt: isDebt(account),
        ...(hasBankAvailability(account) ? { available: available.get(Number(account.id)), hasBankAvailability: true,
          availableChange: end == null ? null : roundMoney(end - available.get(Number(account.id))) } : {}) };
    }),
  };
}
