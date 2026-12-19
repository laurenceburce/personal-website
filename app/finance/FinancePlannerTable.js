"use client";

import { useEffect, useRef, useState } from "react";
import { formatDate, localDate, money, roundMoney } from "../lib/financePlanner.mjs";
import { getPlanRowCategory, getPlannerAccountLabel, getPlannerTransactionLabel, PLAN_ROW_CATEGORIES } from "../lib/financePlanPresentation.mjs";
import { DEFAULT_PLANNER_FILTERS, filterPlannerTransactions, getPlannerFilterCount, getPlannerRowAccountIds, getPlannerAccountFilterSelection } from "../lib/financePlannerFilters.mjs";
import { SourceLabel } from "./FinancePlanLedger";
import usePlannerFullscreen from "./usePlannerFullscreen";
import usePlannerZoom, { MIN_PLANNER_ZOOM, MAX_PLANNER_ZOOM } from "./usePlannerZoom";
import FinancePlannerToolbar from "./FinancePlannerToolbar";
import FinancePlannerRowActions from "./FinancePlannerRowActions";
import "./finance-planner-table.css";

const fundingPending = (row) => Boolean(row.bankPaymentInTransit && row.fundingDebitPending);
const bankFeedCatchingUp = (row) => Boolean(row.bankIncomeReconciliation ||
  (row.bankPendingReconciliation && !row.unexplainedBankPendingFunds));
const recorded = (row, today) => !fundingPending(row) && !row.bankPending && !row.bankPendingRemoved && Boolean(row.completed || row.recordedInAccounts ||
  (row.source === "transaction" && !row.scheduled && row.date <= today));
const accountRecorded = (row, today) => !row.bankPending && !row.bankPendingRemoved && Boolean(row.recordedInAccounts ||
  ["plan", "transaction"].includes(row.completionSource) ||
  (row.source === "transaction" && !row.scheduled && row.date <= today));
const pastDue = (row, today) => !fundingPending(row) && !row.bankPending && !row.bankPendingRemoved && !recorded(row, today) && (row.source === "creditCardDue"
  ? row.paymentOverdue ?? (row.dueDate || row.date) < today : row.date < today);
const signed = (amount, currency) => `${amount > 0 ? "+" : ""}${money(amount, currency)}`;
const balance = (value, currency) => Number.isFinite(value) ? money(value, currency) : "Unavailable";
const accountName = (account) => account
  ? `${account.name || "Account"}${account.mask ? ` · ••${account.mask}` : ""}` : "Choose an account";
const accountTypeOrder = (account) => ({ checking: 0, savings: 1, credit: 2 }[account.type || account.account_type] ?? 3);
const ACCOUNT_COLUMN_TYPES = [["checking", "Checking"], ["savings", "Savings"], ["credit", "Credit cards"]];
const ACCOUNT_COLUMN_STORAGE_KEY = "finance:planner:account-columns:v1";
const defaultAccountColumns = () => ({ checking: true, savings: true, credit: true });
const defaultAccountCurrencies = () => ({ USD: true, PHP: true });
const FILTER_SECTIONS = [["transactions", "Transactions"], ["columns", "Columns"], ["timeline", "Timeline"]];

function hasNegativeDepositBalance(row, account, snapshot = row.accountBalanceSnapshot?.find((item) => Number(item.accountId) === Number(account.id))) {
  return !row.isOpeningBalance && ["recorded", "projected"].includes(row.accountBalanceSnapshotKind) &&
    ["checking", "savings"].includes(account.type || account.account_type) &&
    (!snapshot?.currency || snapshot.currency === account.currency) && Number.isFinite(snapshot?.balance) && snapshot.balance < 0;
}

function hasBelowMinimumDepositBalance(row, account, snapshot = row.accountBalanceSnapshot?.find((item) => Number(item.accountId) === Number(account.id))) {
  return ["recorded", "projected"].includes(row.accountBalanceSnapshotKind) &&
    ["checking", "savings"].includes(account.type || account.account_type) &&
    Number.isFinite(account.minimumBalance) && account.minimumBalance >= 0 &&
    (!snapshot?.currency || snapshot.currency === account.currency) &&
    Number.isFinite(snapshot?.balance) && snapshot.balance < account.minimumBalance;
}

function creditCardBalances(row, accounts) {
  const snapshots = new Map((row.accountBalanceSnapshot || []).map((item) => [Number(item.accountId), item]));
  return ["USD", "PHP"].map((currency) => {
    const cards = accounts.filter((account) => account.currency === currency);
    if (!cards.length) return [currency, 0];
    if (!["recorded", "projected"].includes(row.accountBalanceSnapshotKind)) return [currency, null];
    const balances = cards.map((account) => snapshots.get(Number(account.id)));
    if (balances.some((item) => !Number.isFinite(item?.balance) || (item.currency && item.currency !== currency)))
      return [currency, null];
    return [currency, roundMoney(balances.reduce((total, item) => total + item.balance, 0))];
  });
}

function RunningTotals({ values, label, debt = false }) {
  return <dl className="fpt-running-totals" aria-label={label}>
    {values.map(([currency, value]) => <div key={currency}><dt>{currency}</dt>
      <dd className={debt ? value > 0 ? "fpt-negative" : value < 0 ? "fpt-positive" : "" : value < 0 ? "fpt-negative" : ""}
        title={debt && Number.isFinite(value) ? value < 0 ? "Credit balance" : "Balance owed" : undefined}>
        {balance(value, currency)}
      </dd></div>)}
  </dl>;
}

function CardPaymentDetails({ row }) {
  if (row.source !== "creditCardDue") return null;
  const paid = Number.isFinite(row.confirmedPaidAmount) ? row.confirmedPaidAmount : row.paidAmount;
  const remaining = row.grossAmount ?? row.amount;
  const scheduled = row.scheduledPaymentDate || row.date;
  return <div className="fpt-card-payment-details">
    <small><strong>{row.estimated ? "Estimated payment" : row.statementStatus === "stale" ? "Last known statement" : row.manualStatement ? "Entered statement" : "Issued statement"}</strong>
      {row.autopayEnabled && <> · Scheduled {formatDate(scheduled)}</>}
      {row.dueDate && <> · {row.estimated && !row.estimateDateIsReported ? "Estimated due" : "Due"} {formatDate(row.dueDate)}</>}
    </small>
    <small>{!row.estimated && Number.isFinite(row.statementBalance) && <>Statement {money(row.statementBalance, row.currency)} · </>}
      {paid > 0 && <>Paid {money(paid, row.currency)} · </>}
      {row.committedPaymentAmount > 0 && <>Awaiting bank match {money(row.committedPaymentAmount, row.currency)} · </>}
      {row.plannedPaymentAmount > 0 && <>Other planned payments {money(row.plannedPaymentAmount, row.currency)} · </>}
      {row.estimated ? "Estimated amount" : "Remaining"} {balance(remaining, row.currency)}
    </small>
    {row.carriedPayment && <small className="fpt-card-payment-review">Payment not recorded for {formatDate(scheduled)}. Unpaid amount remains in the projection.</small>}
  </div>;
}

function PendingCardFundingDetails({ row, accounts }) {
  if (!fundingPending(row)) return null;
  const find = (id) => accounts.find((account) => Number(account.id) === Number(id));
  const card = find(row.toAccountId || row.creditAccountId);
  const funding = find(row.fromAccountId);
  return <small className="fpt-pending-evidence">
    Payment posted to {card ? getPlannerAccountLabel(card, accounts) : "the card"}
    {row.cardPaymentPostedDate && <> on {formatDate(row.cardPaymentPostedDate)}</>}.
    {" "}Withdrawal from {funding ? getPlannerAccountLabel(funding, accounts) : "the funding account"} has not posted yet.
    {" "}{money(row.amount, row.currency)} remains committed in the planner.
  </small>;
}

function BankBalanceReconciliationDetails({ row }) {
  if (row.bankIncomeReconciliation) return <small className="fpt-pending-evidence">
    The bank reports {money(row.bankIncomeReconciliation.increase, row.currency)} more than recorded activity explains.
    {" "}This deposit may already be included, so the planner skips it in projections.
  </small>;
  return <small className="fpt-pending-evidence">
    Bank balances and pending transactions are out of sync. Projections use the bank’s available funds while transactions catch up.
  </small>;
}

function transactionAmount(row, currency) {
  const amount = row.grossAmount ?? row.amount;
  // Show the full transaction even when cards or reserves cover its cash impact.
  if (["income", "expense"].includes(row.kind) &&
      ["USD", "PHP"].includes(row.currency) && Number.isFinite(amount)) {
    return row.currency === currency && amount !== 0 ? amount * (row.kind === "income" ? 1 : -1) : 0;
  }
  return Number(currency === "USD" ? row.usd : row.php) || 0;
}

/** Keep chronological rows intact while locating the most relevant activity. */
export function selectCurrentPlannerRow(rows = [], today = localDate()) {
  const dated = rows.filter((row) => typeof row.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row.date));
  const current = dated.filter((row) => row.date === today);
  if (current.length) return current.at(-1);
  const pastDate = dated.filter((row) => row.date < today).map((row) => row.date).sort().at(-1);
  if (pastDate) return dated.filter((row) => row.date === pastDate).at(-1);
  const nextDate = dated.map((row) => row.date).sort()[0];
  return dated.find((row) => row.date === nextDate) || null;
}

/** Scroll only the table's own viewport, leaving the surrounding page in place. */
function positionCurrentRow(scroller, row, behavior = "auto") {
  if (!scroller || !row) return false;
  const headerHeight = scroller.querySelector("thead")?.getBoundingClientRect().height || 0;
  const top = scroller.scrollTop + row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - headerHeight - 16;
  scroller.scrollTo({ top: Math.max(0, top), left: 0, behavior });
  return true;
}

function rowAccounts(row, accounts, plan) {
  const byId = (id) => accounts.find((account) => Number(account.id) === Number(id));
  const from = row.fromAccountId || (row.source === "creditCardDue"
    ? row.sourceAccountId || plan.accountLinks?.[`available${row.currency === "PHP" ? "Php" : "Usd"}AccountId`] : null);
  const to = row.toAccountId || row.creditAccountId;
  if (from || to) return { from: accountName(byId(from)), to: accountName(byId(to)) };
  if (row.accountId) return { names: [accountName(byId(row.accountId))] };
  const names = row.accountNames?.length ? row.accountNames
    : [...new Set((row.accountMovements || []).map((move) => move.accountName || accountName(byId(move.accountId))))];
  return { names: names.length ? names : [row.accountName || "Not assigned"] };
}

const validAccountId = (id) => id != null && Number.isFinite(Number(id)) && Number(id) > 0;
const sameAccount = (id, account) => validAccountId(id) && Number(id) === Number(account.id);
const normalizedName = (name) => String(name || "").trim().toLowerCase().replace(/•+/g, "•");

function legacyAccountMatch(name, account, accounts) {
  if (!name) return false;
  const normalized = normalizedName(name);
  const matches = accounts.filter((item) => normalized === normalizedName(item.name) ||
    normalized === normalizedName(accountName(item)));
  return new Set(matches.map((item) => Number(item.id))).size === 1 &&
    matches.some((item) => sameAccount(item.id, account));
}

function rowAccountContext(row, accounts, plan) {
  if (row.isOpeningBalance) return "";
  const byId = (id) => id == null ? null : accounts.find((account) => Number(account.id) === Number(id));
  const accountLabel = (id) => byId(id) ? getPlannerAccountLabel(byId(id), accounts) : "Choose an account";
  const from = row.fromAccountId || (row.source === "creditCardDue"
    ? row.sourceAccountId || plan.accountLinks?.[`available${row.currency === "PHP" ? "Php" : "Usd"}AccountId`] : null);
  const to = row.toAccountId || row.creditAccountId;
  if (from || to) return `${accountLabel(from)} → ${accountLabel(to)}`;
  if (byId(row.accountId)) return accountLabel(row.accountId);
  const assigned = rowAccounts(row, accounts, plan);
  const label = (name) => {
    const account = accounts.find((item) => legacyAccountMatch(name, item, accounts));
    return account ? getPlannerAccountLabel(account, accounts) : name;
  };
  return assigned.from || assigned.to ? `${label(assigned.from)} → ${label(assigned.to)}`
    : (assigned.names || []).filter((name) => name !== "Not assigned").map(label).join(" · ");
}

function activityInAccount(activity, account, accounts) {
  return validAccountId(activity.accountId) ? sameAccount(activity.accountId, account)
    : legacyAccountMatch(activity.accountName, account, accounts);
}

function accountInvolved(row, account, accounts, plan) {
  const ids = [row.accountId, row.fromAccountId, row.toAccountId, row.creditAccountId,
    row.sourceAccountId, row.fundingAccountId, row.reserveAccountId, row.creditCardPaymentFor,
    ...(row.reserveAllocations || []).flatMap((item) => [item.sourceAccountId, item.reserveAccountId]),
    ...(row.accountMovements || []).map((move) => move.accountId),
    ...(row.recordedTransactions || []).map((item) => item.accountId)].filter(validAccountId);
  if (ids.some((id) => sameAccount(id, account))) return true;
  if ([...(row.accountMovements || []), ...(row.recordedTransactions || [])]
    .some((item) => activityInAccount(item, account, accounts))) return true;
  if (ids.length) return false;
  const assigned = rowAccounts(row, accounts, plan);
  return [assigned.from, assigned.to, ...(assigned.names || [])]
    .some((name) => legacyAccountMatch(name, account, accounts));
}

function fallbackAccountAmount(row, account) {
  const amount = row.grossAmount ?? row.amount;
  if (!Number.isFinite(amount)) return null;
  if (row.kind === "transfer" || row.kind === "conversion") {
    if (sameAccount(row.fromAccountId, account)) return row.currency === account.currency ? -amount : null;
    if (sameAccount(row.toAccountId || row.creditAccountId, account)) {
      if (row.currency === account.currency) return amount;
      const converted = account.currency === "USD" ? row.usd : row.php;
      return Number.isFinite(converted) ? converted : null;
    }
    return null;
  }
  // Secondary reserve/funding accounts may own only part of the native total.
  // When their posted legs are absent, do not invent a movement for them.
  if (validAccountId(row.accountId) && !sameAccount(row.accountId, account)) return null;
  if (!validAccountId(row.accountId) && (row.reserveAllocations?.length ||
    [row.sourceAccountId, row.reserveAccountId, row.fundingAccountId].some(validAccountId))) return null;
  return row.currency === account.currency ? (row.kind === "income" ? amount : -amount) : null;
}

function AccountChangeTag({ amount, balanceDelta, currency, debt, note }) {
  if (!Number.isFinite(amount)) return null;
  const delta = Number.isFinite(balanceDelta) ? balanceDelta : debt ? -amount : amount;
  const positive = debt ? delta < 0 : delta > 0;
  const change = `${delta > 0 ? "+" : ""}${(delta || 0).toLocaleString("en-US", {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  })}`;
  return <span className={`fpt-info-tag fpt-change-tag${delta ? positive ? " fpt-change-positive" : " fpt-change-negative" : ""}`}
    title={[note, debt ? `Transaction ${signed(amount, currency)}` : null].filter(Boolean).join(" · ")}>
    {change}
  </span>;
}

function AccountCell({ row, account, accounts, plan, groupStart }) {
  const snapshot = row.accountBalanceSnapshot?.find((item) => Number(item.accountId) === Number(account.id));
  const recordedSnapshot = row.recordedAccountBalanceSnapshot?.find((item) => Number(item.accountId) === Number(account.id));
  const value = row.accountBalanceSnapshotKind === "unavailable" ? null : snapshot?.balance;
  const involved = accountInvolved(row, account, accounts, plan);
  const moves = (row.accountMovements || []).filter((move) => activityInAccount(move, account, accounts));
  const receipts = (row.recordedTransactions || []).filter((item) => activityInAccount(item, account, accounts));
  const extraReceipts = receipts.filter((item) => !moves.some((move) => move.transactionId != null &&
    String(move.transactionId) === String(item.transactionId ?? item.id)));
  const fallbackAmount = fallbackAccountAmount(row, account);
  const debt = ["credit", "loan"].includes(account.type || account.account_type);
  const pendingFunding = fundingPending(row);
  const receivingCard = pendingFunding && sameAccount(row.toAccountId || row.creditAccountId, account);
  const fundingAccount = pendingFunding && sameAccount(row.fromAccountId, account);
  const reconciliation = row.bankIncomeReconciliation || row.bankPendingReconciliation;
  const reconciledFunding = bankFeedCatchingUp(row) && sameAccount(reconciliation.accountId, account);
  const negative = Number.isFinite(value) && (debt ? value > 0 : value < 0);
  const overdrawn = hasNegativeDepositBalance(row, account, snapshot);
  const belowMinimum = hasBelowMinimumDepositBalance(row, account, snapshot);
  return <td className={`fpt-account-balance${negative ? " fpt-negative" : ""}${belowMinimum ? " fpt-account-below-minimum" : ""}${overdrawn ? " fpt-account-overdrawn" : ""}`} data-account-id={account.id}
    data-currency={account.currency} data-group-start={groupStart || undefined}
    title={`${row.accountBalanceSnapshotNote || "Account balance after this transaction"}${overdrawn ? " Negative account balance." : ""}${belowMinimum ? ` Below the ${money(account.minimumBalance, account.currency)} minimum balance by ${money(account.minimumBalance - value, account.currency)}.` : ""}${Number.isFinite(value) && debt ? value < 0 ? " Credit balance." : " Balance owed." : ""}${Number.isFinite(recordedSnapshot?.balance) ? ` Recorded balance: ${money(recordedSnapshot.balance, account.currency)}.` : ""}`}>
    <span>{Number.isFinite(value) ? <>{snapshot?.estimated && <abbr title="Estimated historical balance while bank transactions finish updating" aria-label="Estimated">≈ </abbr>}{money(value, account.currency)}</> : "\u2014"}</span>
    {Number.isFinite(value) && debt && <small className="fp-sr-only">{value < 0 ? "Credit balance" : "Balance owed"}</small>}
    {involved && <div className="fpt-account-tags" role="group" aria-label={`Activity in ${getPlannerAccountLabel(account, accounts)} for ${getPlannerTransactionLabel(row, accounts)}`}>
      {!reconciledFunding && moves.map((move, index) => <AccountChangeTag key={`move-${index}`} amount={move.amount}
        balanceDelta={move.balanceDelta} currency={move.currency || account.currency} debt={debt}
        note={move.label || row.description}/>)}
      {!reconciledFunding && !receivingCard && !moves.length && !receipts.length && fallbackAmount != null &&
        <AccountChangeTag amount={fallbackAmount} currency={account.currency} debt={debt} note={row.description}/>}
      {receivingCard && <span className="fpt-info-tag">Payment posted</span>}
      {fundingAccount && !reconciledFunding && <span className="fpt-info-tag">Withdrawal pending</span>}
      {reconciledFunding ? <span className="fpt-info-tag">Bank feed catching up</span>
        : row.bankPending ? <span className="fpt-info-tag" title={(row.pendingTransactions || []).map((item) => item.merchant).filter(Boolean).join(" · ")}>Pending at bank</span>
        : row.bankPendingRemoved ? <span className="fpt-info-tag">Pending charge removed</span>
        : row.awaitingBankSync && <span className="fpt-info-tag">Awaiting bank match</span>}
      {!reconciledFunding && extraReceipts.map((item, index) => <AccountChangeTag key={`receipt-${index}`}
        amount={(item.kind === "income" ? 1 : -1) * item.amount} currency={item.currency || account.currency} debt={debt}
        note={`${item.description || item.merchant || "Bank transaction"} · ${formatDate(item.date || row.date)}`}/>)}
    </div>}
  </td>;
}

/** Display filters never alter stored entries, row order, or projected balances. */
export default function FinancePlannerTable({
  plan, rows = [], accounts = [], today = localDate(), busy = false, loading = false,
  viewKey, children, inlineTimeline = false, onAddTransaction, addTransactionDisabled = false,
  onEdit, onDelete, onEditOccurrence, onResetOccurrence, onToggleComplete, onRecord, onMoveRow,
}) {
  const [filters, setFilters] = useState(DEFAULT_PLANNER_FILTERS);
  const [filterSection, setFilterSection] = useState("transactions");
  const [accountsExpanded, setAccountsExpanded] = useState(false);
  const [visibleAccountTypes, setVisibleAccountTypes] = useState(defaultAccountColumns);
  const [visibleAccountCurrencies, setVisibleAccountCurrencies] = useState(defaultAccountCurrencies);
  const [showRunningBalance, setShowRunningBalance] = useState(true);
  const [columnSearch, setColumnSearch] = useState("");
  const [accountFilterSearch, setAccountFilterSearch] = useState("");
  const [hiddenAccountIds, setHiddenAccountIds] = useState([]);
  const [jumpRequest, setJumpRequest] = useState(0);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const { fullscreen, panelRef, toggleRef, closeRef, enter, close, onKeyDown } = usePlannerFullscreen();
  const scrollerRef = useRef(null);
  const { zoom, setZoom, resetZoom } = usePlannerZoom({ fullscreen, scrollerRef });
  const rowRefs = useRef(new Map());
  const positionedView = useRef(null);
  const handledJump = useRef(0);
  const columnAnchor = useRef(null);
  const current = selectCurrentPlannerRow(rows, today);
  const allAccountColumns = accounts.filter((account, index) => !account.isArchived && !account.is_archived &&
    !account.isSyncExcluded && !account.is_sync_excluded &&
    !account.mergedIntoAccountId && !account.merged_into_account_id && ["USD", "PHP"].includes(account.currency) &&
    accounts.findIndex((item) => Number(item.id) === Number(account.id)) === index)
    .sort((a, b) => ["USD", "PHP"].indexOf(a.currency) - ["USD", "PHP"].indexOf(b.currency) ||
      accountTypeOrder(a) - accountTypeOrder(b));
  const creditAccounts = allAccountColumns.filter((account) => (account.type || account.account_type) === "credit");
  const accountColumns = allAccountColumns.filter((account) => visibleAccountTypes[account.type || account.account_type] !== false &&
    visibleAccountCurrencies[account.currency] !== false && !hiddenAccountIds.includes(String(account.id)));
  const matchingAccountColumns = allAccountColumns.filter((account) => {
    const type = account.type || account.account_type || "";
    const text = `${accountName(account)} ${getPlannerAccountLabel(account, allAccountColumns)} ${account.currency} ${type} ${ACCOUNT_COLUMN_TYPES.find(([value]) => value === type)?.[1] || ""}`.toLowerCase();
    return columnSearch.trim().toLowerCase().split(/\s+/).every((term) => text.includes(term));
  });
  const involvedIds = new Set(rows.flatMap((row) => getPlannerRowAccountIds(row, plan, accounts)));
  const filterAccounts = accounts.filter((account, index) =>
    (allAccountColumns.includes(account) || involvedIds.has(String(account.id))) &&
    accounts.findIndex((item) => String(item.id) === String(account.id)) === index);
  const selectedAccountFilters = getPlannerAccountFilterSelection(filters.account);
  const unknownAccountIds = [...new Set([...involvedIds, ...selectedAccountFilters])].filter((id) => id !== "unassigned" &&
    !filterAccounts.some((account) => String(account.id) === id));
  const matchingFilterAccounts = filterAccounts.filter((account) =>
    `${accountName(account)} ${getPlannerAccountLabel(account, accounts)} ${account.currency}`.toLowerCase().includes(accountFilterSearch.trim().toLowerCase()));
  const matchingUnknownAccounts = unknownAccountIds.filter((id) => `account #${id}`.includes(accountFilterSearch.trim().toLowerCase()));
  const expanded = accountsExpanded && allAccountColumns.length > 0;
  const hasAccountColumns = expanded && accountColumns.length > 0;
  const columnLayout = `${expanded ? accountColumns.map((account) => account.id).join(":") : "compact"}:${showRunningBalance}`;
  const rowOrderKey = JSON.stringify(plan.rowOrder || []);
  const sameDayRows = new Map();
  for (const row of rows) if (!row.isOpeningBalance) {
    const group = sameDayRows.get(row.date) || [];
    group.push(row);
    sameDayRows.set(row.date, group);
  }
  const hasMovableRows = onMoveRow && [...sameDayRows.values()].some((group) => group.length > 1);
  const accountGroups = ["USD", "PHP"].map((currency) => ({
    currency, accounts: accountColumns.filter((account) => account.currency === currency),
  })).filter((group) => group.accounts.length);
  const currentId = current == null ? null : String(current.id);
  const tableId = `planner-transactions-${encodeURIComponent(String(plan.id || "live"))}`;
  const windowKey = `${viewKey ?? `${plan.id}:${plan.startDate}:${plan.endDate}`}:${today}`;
  const visible = filterPlannerTransactions(rows, filters, { accounts, plan, today });
  // Group only consecutive visible dates so filters keep valid row spans.
  const dateSpans = new Map();
  for (let index = 0; index < visible.length;) {
    let end = index + 1;
    while (end < visible.length && visible[end].date === visible[index].date) end++;
    dateSpans.set(index, end - index);
    index = end;
  }
  const filterCount = getPlannerFilterCount(filters);
  const filtered = filterCount > 0;
  const invalidDates = Boolean(filters.fromDate && filters.throughDate && filters.fromDate > filters.throughDate);
  const transactionCount = visible.filter((row) => !row.isOpeningBalance).length;
  const totalTransactionCount = rows.filter((row) => !row.isOpeningBalance).length;
  const setFilter = (key, value) => setFilters((current) => ({ ...current, [key]: value }));
  const clear = () => { setFilters(DEFAULT_PLANNER_FILTERS); setAccountFilterSearch(""); };
  const selectTransactionAccount = (id, checked) => setFilters((current) => {
    const selected = getPlannerAccountFilterSelection(current.account);
    const next = checked ? [...new Set([...selected, id])] : selected.filter((value) => value !== id);
    return { ...current, account: next.length ? next : "all" };
  });
  useEffect(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(ACCOUNT_COLUMN_STORAGE_KEY));
      if (!saved || typeof saved !== "object" || Array.isArray(saved)) return;
      const types = Object.fromEntries(ACCOUNT_COLUMN_TYPES.map(([type]) =>
        [type, typeof saved[type] === "boolean" ? saved[type] : true]));
      const currencies = Object.fromEntries(["USD", "PHP"].map((currency) =>
        [currency, typeof saved.currencies?.[currency] === "boolean" ? saved.currencies[currency] : true]));
      const hidden = Array.isArray(saved.hiddenAccountIds) ? [...new Set(saved.hiddenAccountIds
        .filter((id) => ["string", "number"].includes(typeof id) && /^[1-9]\d*$/.test(String(id)) &&
          Number.isSafeInteger(Number(id))).map(String))].slice(0, 1000) : [];
      setVisibleAccountTypes(types);
      setVisibleAccountCurrencies(currencies);
      setHiddenAccountIds(hidden);
      setShowRunningBalance(typeof saved.runningBalance === "boolean" ? saved.runningBalance : true);
      // Older saved filters predate the expanded-state setting. Reveal those
      // selections, while browsers without saved filters keep running totals.
      setAccountsExpanded(typeof saved.accountsExpanded === "boolean" ? saved.accountsExpanded
        : hidden.some((id) => allAccountColumns.some((account) => String(account.id) === id)) ||
          Object.values(types).includes(false) || Object.values(currencies).includes(false));
    } catch { /* Storage is optional; every account type remains visible by default. */ }
  }, []);
  useEffect(() => {
    if (loading || currentId == null || positionedView.current === windowKey) return;
    if (positionCurrentRow(scrollerRef.current, rowRefs.current.get(currentId))) positionedView.current = windowKey;
  }, [windowKey, currentId, loading, rows.length]);
  useEffect(() => {
    if (!jumpRequest || handledJump.current === jumpRequest || loading || currentId == null) return;
    if (positionCurrentRow(scrollerRef.current, rowRefs.current.get(currentId))) handledJump.current = jumpRequest;
  }, [jumpRequest, loading, currentId, filters]);
  useEffect(() => {
    const anchor = columnAnchor.current;
    const scroller = scrollerRef.current;
    const row = anchor && rowRefs.current.get(anchor.id);
    if (scroller && row) {
      const headerHeight = scroller.querySelector("thead")?.getBoundingClientRect().height || 0;
      scroller.scrollTo({ top: Math.max(0, scroller.scrollTop + row.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top - headerHeight - anchor.offset), left: hasAccountColumns ? scroller.scrollLeft : 0 });
    }
    columnAnchor.current = null;
  }, [expanded, columnLayout, rowOrderKey]);
  const captureColumnAnchor = () => {
    columnAnchor.current = null;
    const scroller = scrollerRef.current;
    if (scroller) {
      const top = scroller.getBoundingClientRect().top + (scroller.querySelector("thead")?.getBoundingClientRect().height || 0);
      let firstVisible = null;
      for (const [id, row] of rowRefs.current) {
        const rect = row.getBoundingClientRect();
        if (rect.bottom <= top) continue;
        const anchor = { id, offset: rect.top - top };
        firstVisible ||= anchor;
        if (rect.top >= top) { columnAnchor.current = anchor; break; }
      }
      columnAnchor.current ||= firstVisible;
    }
  };
  const toggleAccountColumns = () => {
    captureColumnAnchor();
    setAccountsExpanded(!accountsExpanded);
    saveColumnPreferences(visibleAccountTypes, visibleAccountCurrencies, showRunningBalance, hiddenAccountIds, !accountsExpanded);
  };
  const saveColumnPreferences = (types, currencies, runningBalance = showRunningBalance,
    hidden = hiddenAccountIds, accountsExpandedValue = accountsExpanded) => {
    try { window.localStorage.setItem(ACCOUNT_COLUMN_STORAGE_KEY, JSON.stringify({ ...types, currencies, runningBalance,
      hiddenAccountIds: hidden, accountsExpanded: accountsExpandedValue })); }
    catch { /* Keep column controls usable when browser storage is unavailable. */ }
  };
  const changeAccountTypeVisibility = (type, checked) => {
    captureColumnAnchor();
    const next = { ...visibleAccountTypes, [type]: checked };
    setVisibleAccountTypes(next);
    setAccountsExpanded(true);
    saveColumnPreferences(next, visibleAccountCurrencies, showRunningBalance, hiddenAccountIds, true);
  };
  const changeAccountCurrencyVisibility = (currency, checked) => {
    captureColumnAnchor();
    const next = { ...visibleAccountCurrencies, [currency]: checked };
    setVisibleAccountCurrencies(next);
    setAccountsExpanded(true);
    saveColumnPreferences(visibleAccountTypes, next, showRunningBalance, hiddenAccountIds, true);
  };
  const changeRunningBalanceVisibility = (checked) => {
    captureColumnAnchor();
    setShowRunningBalance(checked);
    saveColumnPreferences(visibleAccountTypes, visibleAccountCurrencies, checked);
  };
  const chooseAccountColumn = (id, checked) => {
    captureColumnAnchor();
    const hidden = checked ? hiddenAccountIds.filter((value) => value !== id) : [...hiddenAccountIds, id];
    setHiddenAccountIds(hidden);
    const account = allAccountColumns.find((item) => String(item.id) === id);
    const type = account && (account.type || account.account_type);
    const nextTypes = checked && type ? { ...visibleAccountTypes, [type]: true } : visibleAccountTypes;
    const nextCurrencies = checked && account ? { ...visibleAccountCurrencies, [account.currency]: true } : visibleAccountCurrencies;
    if (nextTypes !== visibleAccountTypes || nextCurrencies !== visibleAccountCurrencies) {
      setVisibleAccountTypes(nextTypes);
      setVisibleAccountCurrencies(nextCurrencies);
    }
    setAccountsExpanded(true);
    saveColumnPreferences(nextTypes, nextCurrencies, showRunningBalance, hidden, true);
  };
  const jumpToCurrent = () => { clear(); setJumpRequest((request) => request + 1); };
  const chooseFilterSection = (id, event) => {
    setFilterSection(id);
    event?.currentTarget?.closest?.(".fpt-tools-panel-body")?.scrollTo({ top: 0, behavior: "instant" });
  };
  const tableStyle = expanded ? { width: `${470 + (showRunningBalance ? 290 : 0) + accountColumns.length * 140}px`, minWidth: "100%" } : {};
  if (fullscreen) tableStyle.zoom = zoom / 100;
  return <section className={`fpt-planner-table${expanded ? " fpt-accounts-expanded" : ""}${showRunningBalance ? "" : " fpt-running-hidden"}${fullscreen ? " fpt-fullscreen" : ""}`}
    ref={panelRef} role={fullscreen ? "dialog" : undefined} aria-modal={fullscreen || undefined}
    aria-label={fullscreen ? "Live planner full screen" : "Planner transactions"} aria-busy={loading} onKeyDown={onKeyDown}>
    {fullscreen && <header className="fpt-fullscreen-header">
      <div className="fpt-fullscreen-titlebar">
      <strong>Live planner</strong>
      <span className="fpt-fullscreen-count">{transactionCount} {transactionCount === 1 ? "transaction" : "transactions"}</span>
      <button type="button" className="fpt-jump-current" disabled={loading || currentId == null}
        aria-controls={tableId} onClick={jumpToCurrent}>Jump to current</button>
      <button type="button" ref={closeRef} className="fpt-fullscreen-toggle" onClick={close}>Exit full screen</button>
      </div>
      <div className="fpt-fullscreen-zoom" role="group" aria-label="Table zoom">
        <button type="button" aria-label="Zoom out" aria-controls={tableId} disabled={zoom <= MIN_PLANNER_ZOOM}
          onClick={() => setZoom(zoom - 10)}>
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M5 12h14"/></svg>
        </button>
        <input type="range" min={MIN_PLANNER_ZOOM} max={MAX_PLANNER_ZOOM} step="1" value={zoom}
          aria-label="Table zoom" aria-valuetext={`${zoom}%`} aria-controls={tableId}
          onChange={(event) => setZoom(Number(event.target.value))} />
        <button type="button" aria-label="Zoom in" aria-controls={tableId} disabled={zoom >= MAX_PLANNER_ZOOM}
          onClick={() => setZoom(zoom + 10)}>
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M5 12h14M12 5v14"/></svg>
        </button>
        <output aria-label="Current table zoom">{zoom}%</output>
        <button type="button" className="fpt-zoom-reset" aria-label="Reset table zoom" title="Reset table zoom to 75%"
          onClick={resetZoom}>Reset</button>
      </div>
    </header>}
    {inlineTimeline && !fullscreen && <div className="fpt-inline-timeline">{children}</div>}
    <div className="fpt-table-actions" hidden={fullscreen}>
      <span className="fpt-count" aria-live="polite">{transactionCount}{filtered ? ` of ${totalTransactionCount}` : ""} {transactionCount === 1 ? "transaction" : "transactions"}</span>
      {filtered && <button type="button" className="fpt-more-filters" onClick={() => setFiltersOpen(true)}>
        {filterCount} active {filterCount === 1 ? "filter" : "filters"}
      </button>}
      <button type="button" className="fpt-jump-current" disabled={loading || currentId == null}
        aria-controls={tableId} onClick={jumpToCurrent}>Jump to current</button>
      <button type="button" ref={toggleRef} className="fpt-fullscreen-toggle" hidden={fullscreen}
        aria-haspopup="dialog" onClick={enter}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/></svg>
        Full screen
      </button>
    </div>
    <FinancePlannerToolbar filtersOpen={filtersOpen} onToggleFilters={() => setFiltersOpen((value) => !value)}
      onCloseFilters={() => setFiltersOpen(false)} filterCount={filterCount}
      onAddTransaction={onAddTransaction} busy={busy || addTransactionDisabled}
      footer={<>
        <span className="fpt-filter-result-count">{transactionCount}{filtered ? ` of ${totalTransactionCount}` : ""} {transactionCount === 1 ? "transaction" : "transactions"}</span>
        <button type="button" className="fp-button fp-primary" onClick={() => setFiltersOpen(false)}>Done</button>
      </>}>
      <div className="fpt-filter-navigation" role="tablist" aria-label="Planner filter sections" onKeyDown={(event) => {
        const index = FILTER_SECTIONS.findIndex(([id]) => id === filterSection);
        const next = event.key === "Home" ? 0 : event.key === "End" ? FILTER_SECTIONS.length - 1
          : event.key === "ArrowRight" ? (index + 1) % FILTER_SECTIONS.length
            : event.key === "ArrowLeft" ? (index - 1 + FILTER_SECTIONS.length) % FILTER_SECTIONS.length : null;
        if (next === null) return;
        event.preventDefault();
        chooseFilterSection(FILTER_SECTIONS[next][0], event);
        event.currentTarget.querySelectorAll('[role="tab"]')[next]?.focus();
      }}>
        {FILTER_SECTIONS.map(([id, label]) => <button key={id} type="button" className="fpt-filter-tab"
          role="tab" id={`${tableId}-${id}-tab`} aria-controls={`${tableId}-${id}-panel`}
          aria-selected={filterSection === id} tabIndex={filterSection === id ? 0 : -1}
          onClick={(event) => chooseFilterSection(id, event)}>{label}</button>)}
      </div>
      <section className="fpt-filter-section" role="tabpanel" id={`${tableId}-transactions-panel`}
        aria-labelledby={`${tableId}-transactions-tab`} hidden={filterSection !== "transactions"}>
        <div className="fpt-filter-section-heading"><h3>Filter transactions</h3>
          <button type="button" className="fpt-clear-filters" disabled={loading || !filtered} onClick={clear}>Clear filters</button>
        </div>
        <div className="fpt-transaction-fields">
          <label className="fpt-filter-field fpt-filter-wide"><span>Search</span>
            <div className="fpt-filter-search">
              <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>
              <input type="search" aria-label="Search transactions" placeholder="Name, merchant, category or account" value={filters.search} disabled={loading}
                onChange={(event) => setFilter("search", event.target.value)} />
            </div>
          </label>
          <div className="fpt-filter-field fpt-filter-wide"><span>Accounts</span>
            <details className="fpt-transaction-account-picker">
              <summary>{!selectedAccountFilters.length ? "All accounts" : selectedAccountFilters.length === 1 && selectedAccountFilters[0] === "unassigned"
                ? "Unassigned accounts" : `${selectedAccountFilters.length} ${selectedAccountFilters.length === 1 ? "account" : "accounts"} selected`}</summary>
              <div className="fpt-transaction-account-options">
                <label className="fpt-filter-field"><span>Find an account</span>
                  <input type="search" aria-label="Find transaction accounts" placeholder="Name or currency" value={accountFilterSearch} disabled={loading}
                    onChange={(event) => setAccountFilterSearch(event.target.value)} />
                </label>
                <fieldset role="group" aria-label="Filter transactions by accounts" disabled={loading}>
                  <legend className="fp-sr-only">Transaction accounts</legend>
                  <label><input type="checkbox" aria-label="All transaction accounts" checked={!selectedAccountFilters.length} disabled={loading}
                    onChange={() => setFilter("account", "all")} /><span>All accounts</span></label>
                  <label><input type="checkbox" aria-label="Unassigned transaction accounts" checked={selectedAccountFilters.includes("unassigned")} disabled={loading}
                    onChange={(event) => selectTransactionAccount("unassigned", event.target.checked)} /><span>Unassigned accounts</span></label>
                  {matchingFilterAccounts.map((account) => <label key={account.id}>
                    <input type="checkbox" aria-label={`Include transactions for ${accountName(account)}`} disabled={loading}
                      checked={selectedAccountFilters.includes(String(account.id))}
                      onChange={(event) => selectTransactionAccount(String(account.id), event.target.checked)} />
                    <span>{getPlannerAccountLabel(account, accounts)}<small>{account.currency}</small></span>
                  </label>)}
                  {matchingUnknownAccounts.map((id) => <label key={id}>
                    <input type="checkbox" aria-label={`Include transactions for account #${id}`} disabled={loading}
                      checked={selectedAccountFilters.includes(id)} onChange={(event) => selectTransactionAccount(id, event.target.checked)} />
                    <span>Account #{id}</span>
                  </label>)}
                </fieldset>
                {!matchingFilterAccounts.length && !matchingUnknownAccounts.length && <p className="fpt-filter-hint" role="status">No accounts match your search.</p>}
                <p className="fpt-filter-hint">Shows activity involving any selected account.</p>
              </div>
            </details>
          </div>
          <label className="fpt-filter-field"><span>Status</span>
            <select aria-label="Filter by status" value={filters.status} disabled={loading}
              onChange={(event) => setFilter("status", event.target.value)}>
              {[["all", "All statuses"], ["upcoming", "Upcoming"], ["pending", "Pending"], ["recorded", "Recorded"], ["overdue", "Overdue"], ["done", "Done"], ["removed", "Removed"]]
                .map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="fpt-filter-field"><span>Currency</span>
            <select aria-label="Filter by currency" value={filters.currency} disabled={loading}
              onChange={(event) => setFilter("currency", event.target.value)}>
              <option value="all">All currencies</option><option value="USD">USD</option><option value="PHP">PHP</option>
            </select>
          </label>
          <label className="fpt-filter-field"><span>Category</span>
            <select aria-label="Filter by category" value={filters.category} disabled={loading}
              onChange={(event) => setFilter("category", event.target.value)}>
              <option value="all">All categories</option>
              {PLAN_ROW_CATEGORIES.map((category) => <option key={category.key} value={category.key}>{category.label}</option>)}
            </select>
          </label>
          <label className="fpt-filter-field"><span>Repeats</span>
            <select aria-label="Filter by recurrence" value={filters.recurrence} disabled={loading}
              onChange={(event) => setFilter("recurrence", event.target.value)}>
              <option value="all">All transactions</option><option value="recurring">Repeating</option><option value="once">One-time</option>
            </select>
          </label>
          <label className="fpt-filter-field"><span>From date</span>
            <input type="date" aria-label="Transactions from date" value={filters.fromDate}
              min="1900-01-01" max={filters.throughDate || "2200-12-31"} disabled={loading}
              aria-invalid={invalidDates || undefined} onChange={(event) => setFilter("fromDate", event.target.value)} />
          </label>
          <label className="fpt-filter-field"><span>Through date</span>
            <input type="date" aria-label="Transactions through date" value={filters.throughDate}
              min={filters.fromDate || "1900-01-01"} max="2200-12-31" disabled={loading}
              aria-invalid={invalidDates || undefined} onChange={(event) => setFilter("throughDate", event.target.value)} />
          </label>
        </div>
        {invalidDates && <p className="fpt-filter-error" role="alert">Through date must be on or after From date.</p>}
        <p className="fpt-filter-hint">Filters narrow the loaded activity. Use Timeline to load a different date range.</p>
      </section>
      <section className="fpt-filter-section" role="tabpanel" id={`${tableId}-columns-panel`}
        aria-labelledby={`${tableId}-columns-tab`} hidden={filterSection !== "columns"}>
        <div className="fpt-filter-section-heading"><h3>Balance columns</h3>
          <span>{accountColumns.length} of {allAccountColumns.length} visible</span>
        </div>
        <div className="fpt-column-view-mode"><span>{expanded ? "Individual account columns" : showRunningBalance ? "Compact balance totals" : "Transaction columns"}</span>
          <button type="button" className="fpt-account-columns-toggle" disabled={loading || !allAccountColumns.length}
            aria-controls={tableId} aria-expanded={expanded} onClick={toggleAccountColumns}>
            {expanded ? "Collapse accounts" : "Expand accounts"}
          </button>
        </div>
        <div className="fpt-column-groups">
          <fieldset className="fpt-column-totals" disabled={loading}>
            <legend>Totals</legend>
            <div><label>
              <input type="checkbox" aria-label="Show running balance column" checked={showRunningBalance} disabled={loading}
                aria-controls={tableId} onChange={(event) => changeRunningBalanceVisibility(event.target.checked)} />
              <span>Running balance</span>
            </label></div>
          </fieldset>
          <fieldset className="fpt-column-currencies" disabled={loading || !allAccountColumns.length}>
            <legend>Currency</legend>
            <div>{["USD", "PHP"].map((currency) => <label key={currency}>
              <input type="checkbox" checked={visibleAccountCurrencies[currency]} disabled={loading}
                aria-label={`Show ${currency} balance columns`} aria-controls={tableId}
                onChange={(event) => changeAccountCurrencyVisibility(currency, event.target.checked)} />
              <span>{currency}</span>
            </label>)}</div>
          </fieldset>
          <fieldset className="fpt-column-types" disabled={loading || !allAccountColumns.length}>
            <legend>Account type</legend>
            <div>{ACCOUNT_COLUMN_TYPES.map(([type, label]) => <label key={type}>
              <input type="checkbox" checked={visibleAccountTypes[type]} aria-controls={tableId}
                onChange={(event) => changeAccountTypeVisibility(type, event.target.checked)}/><span>{label}</span>
            </label>)}</div>
          </fieldset>
        </div>
        <label className="fpt-filter-field"><span>Find an account</span>
          <input type="search" aria-label="Find accounts in column picker" placeholder="Name, currency or account type"
            value={columnSearch} disabled={loading} onChange={(event) => setColumnSearch(event.target.value)} />
        </label>
        <fieldset className="fpt-column-account-list" disabled={loading || !allAccountColumns.length}>
          <legend>Accounts</legend>
          {matchingAccountColumns.map((account) => <label key={account.id}>
            <input type="checkbox" checked={!hiddenAccountIds.includes(String(account.id)) &&
              visibleAccountTypes[account.type || account.account_type] !== false && visibleAccountCurrencies[account.currency] !== false}
              disabled={loading} aria-label={`Show ${accountName(account)} balance column`}
              onChange={(event) => chooseAccountColumn(String(account.id), event.target.checked)} />
            <span>{getPlannerAccountLabel(account, allAccountColumns)}<small>{account.currency}</small></span>
          </label>)}
        </fieldset>
        {!allAccountColumns.length && <p className="fpt-filter-hint">No active accounts available.</p>}
        {allAccountColumns.length > 0 && !matchingAccountColumns.length && <p className="fpt-filter-hint" role="status">No accounts match your search.</p>}
        {expanded && !accountColumns.length && <p className="fpt-filter-hint" role="status">All account columns are hidden. Choose an individual account or use Show all accounts.</p>}
        <button type="button" className="fpt-column-reset" disabled={loading || !allAccountColumns.length} onClick={() => {
          captureColumnAnchor(); setHiddenAccountIds([]); setVisibleAccountTypes(defaultAccountColumns());
          setVisibleAccountCurrencies(defaultAccountCurrencies()); setColumnSearch(""); setAccountsExpanded(true);
          saveColumnPreferences(defaultAccountColumns(), defaultAccountCurrencies(), showRunningBalance, [], true);
        }}>Show all accounts</button>
        <p className="fpt-filter-hint">Running totals include all accounts.</p>
      </section>
      <section className="fpt-filter-section fpt-timeline-section" role="tabpanel" id={`${tableId}-timeline-panel`}
        aria-labelledby={`${tableId}-timeline-tab`} hidden={filterSection !== "timeline"}>
        {inlineTimeline && !fullscreen ? <>
          <p className="fpt-filter-hint">Choose a preset or custom dates above the table.</p>
          <button type="button" className="fpt-jump-current" onClick={() => {
            setFiltersOpen(false);
            const timeline = panelRef.current?.querySelector(".fpt-inline-timeline");
            timeline?.scrollIntoView({ block: "nearest", behavior: "smooth" });
            timeline?.querySelector("button, select, input, summary")?.focus();
          }}>Choose dates</button>
        </> : children}
      </section>
    </FinancePlannerToolbar>
    {hasMovableRows && <p className="fpt-order-hint">{filtered
      ? "Clear filters to reorder transactions within the same date."
      : "Use each transaction’s ••• menu to move it up or down within the same date."}</p>}
    {!visible.length ? <div className="fpt-empty" role="status">
      <strong>{loading ? "Loading transactions…" : filtered ? "No transactions match your filters" : "No transactions in this date range"}</strong>
      <p>{filtered ? "Adjust the account, dates or other filters, or clear them to see all transactions in your timeline." : "Open Planner tools to change the timeline dates or add a transaction."}</p>
    </div> : <div className="fpt-table-wrap" id={tableId} ref={scrollerRef} role="region"
      aria-label="Scrollable transaction table" aria-describedby={`${tableId}-hint`} tabIndex={0}>
      <table className="fpt-table" style={expanded || fullscreen ? tableStyle : undefined}>
        <caption className="fp-sr-only">Opening balances and recorded and planned transactions in date order. Expanded account columns are grouped by currency.{showRunningBalance && " Running balance at the far right shows account funds and credit cards side by side in USD and PHP."}</caption>
        <colgroup><col style={{ width: expanded ? "64px" : showRunningBalance ? "7%" : "13%" }}/><col style={{ width: expanded ? "230px" : showRunningBalance ? "27%" : "50%" }}/>
          <col style={{ width: expanded ? "88px" : showRunningBalance ? "10%" : "18.5%" }}/><col style={{ width: expanded ? "88px" : showRunningBalance ? "10%" : "18.5%" }}/></colgroup>
        {expanded && accountGroups.map((group) => <colgroup key={group.currency}>
          {group.accounts.map((account) => <col key={account.id} style={{ width: "140px" }}/>)}</colgroup>)}
        {showRunningBalance && <colgroup><col style={{ width: expanded ? "290px" : "46%" }}/></colgroup>}
        <thead><tr><th scope="col" rowSpan={hasAccountColumns ? 2 : undefined}>Date</th>
          <th scope="col" rowSpan={hasAccountColumns ? 2 : undefined}>Description</th>
          <th scope="col" rowSpan={hasAccountColumns ? 2 : undefined}>USD</th><th scope="col" rowSpan={hasAccountColumns ? 2 : undefined}>PHP</th>
          {expanded && accountGroups.map((group) => <th key={group.currency} scope="colgroup"
            className="fpt-currency-heading" colSpan={group.accounts.length} data-currency={group.currency}>{group.currency} accounts</th>)}
          {showRunningBalance && <th scope="col" rowSpan={hasAccountColumns ? 2 : undefined} className="fpt-projection-heading"><span>Running balance</span>
            <button type="button" className="fpt-balance-expand" disabled={loading || !allAccountColumns.length}
              aria-controls={tableId} aria-expanded={expanded} onClick={toggleAccountColumns}>
              {expanded ? "Collapse accounts" : "Expand accounts"}
            </button>
            <div className="fpt-balance-sections"><span>Account funds</span><span title="Positive balances are owed; negative balances are credit. Loans are shown in individual account columns.">Credit cards</span></div>
          </th>}
        </tr>{hasAccountColumns && <tr>{accountColumns.map((account, index) => <th key={account.id} scope="col" className="fpt-account-balance-heading" data-account-id={account.id}
          data-currency={account.currency} data-group-start={index === 0 || accountColumns[index - 1].currency !== account.currency || undefined}>
          <strong>{getPlannerAccountLabel(account, allAccountColumns)}</strong><small className="fp-sr-only">{({ checking: "Checking", savings: "Savings", credit: "Credit card", loan: "Loan", cash: "Cash" })[account.type || account.account_type] || "Account"}</small>
        </th>)}</tr>}</thead>
        <tbody>{visible.map((row, index) => {
          const pendingFunding = fundingPending(row);
          const category = getPlanRowCategory(row);
          const description = getPlannerTransactionLabel(row, accounts);
          const accountContext = rowAccountContext(row, accounts, plan);
          const dayRows = sameDayRows.get(row.date) || [];
          const dayIndex = dayRows.findIndex((item) => String(item.id) === String(row.id));
          const canReorder = !pendingFunding && onMoveRow && !row.isOpeningBalance && dayRows.length > 1;
          const manualEntry = !pendingFunding && (row.source === "manual" || row.planGenerated) && plan.entries?.find((entry) => entry.id === row.entryId);
          const entryToEdit = manualEntry?.kind === "conversion" && (!manualEntry.recurrence || manualEntry.recurrence === "once") && row.recordedConversionAmount > 0
            ? { ...manualEntry, receivedAmount: row.recordedConversionAmount } : manualEntry;
          const editableOccurrence = !pendingFunding && row.editable && (["salary", "bill", "allocation", "reserve"].includes(row.source) ||
            (row.source === "manual" && (row.recurring || row.isOverride)));
          const canRecord = !pendingFunding && !row.bankPending && !row.bankPendingRemoved && !recorded(row, today) && onRecord &&
            (["salary", "bill", "allocation", "reserve", "creditCardDue"].includes(row.source) || Boolean(manualEntry));
          const recordLabel = row.kind === "conversion" ? "Record conversion" : row.kind === "transfer" ? "Record transfer"
            : row.kind === "income" ? "Record receipt" : "Record payment";
          const canToggle = !pendingFunding && !row.bankPending && !row.bankPendingRemoved && onToggleComplete && row.source !== "creditCardDue" && row.completionSource !== "transaction" &&
            !(row.manualPlannerSource && recorded(row, today));
          const canEdit = manualEntry || editableOccurrence;
          const actions = !pendingFunding && (canEdit || canToggle || (row.isOverride && onResetOccurrence));
          const inCurrentBalance = plan.balanceMode !== "snapshot" && accountRecorded(row, today) && row.date <= today;
          const hasRowBalances = ["recorded", "projected"].includes(row.accountBalanceSnapshotKind) &&
            Object.hasOwn(row, "projectedBalanceUsd") && Object.hasOwn(row, "projectedBalancePhp");
          const currentRow = String(row.id) === currentId;
          const isToday = row.date === today;
          const done = recorded(row, today);
          const negativeAccounts = allAccountColumns.filter((account) => hasNegativeDepositBalance(row, account));
          const belowMinimumAccounts = allAccountColumns.filter((account) => hasBelowMinimumDepositBalance(row, account));
          const awaitingBankMatch = !pendingFunding && row.awaitingBankSync && !row.bankPending && !row.bankPendingRemoved;
          const overdue = pastDue(row, today);
          const reviewPayment = !done && !overdue && row.source === "creditCardDue" && !row.estimated && row.missedPayment;
          return <tr key={row.id} ref={(node) => {
            if (node) rowRefs.current.set(String(row.id), node); else rowRefs.current.delete(String(row.id));
          }} aria-current={currentRow ? "true" : undefined} data-row-id={row.id}
            className={`fpt-row fpt-category-${category.key}${dateSpans.has(index) ? " fpt-date-start" : ""}${recorded(row, today) ? " fpt-row-recorded" : ""}${overdue ? " fpt-row-overdue" : ""}${isToday ? " fpt-row-today" : ""}${currentRow ? " fpt-row-current" : ""}${belowMinimumAccounts.length ? " fpt-row-below-minimum" : ""}${negativeAccounts.length ? " fpt-row-negative-balance" : ""}`}>
            {dateSpans.has(index) && <td className="fpt-date" rowSpan={dateSpans.get(index)}>
              <time dateTime={row.date} title={formatDate(row.date, { year: "numeric" })}>{formatDate(row.date, { month: "short", day: "numeric" })}</time>
            </td>}
            <td className="fpt-transaction">
              {negativeAccounts.length > 0 && <span className="fp-sr-only">Negative account balance: {negativeAccounts.map((account) => getPlannerAccountLabel(account, accounts)).join(", ")}.</span>}
              <div className="fpt-description-line"><div className="fpt-description-title"><strong>{description}</strong>
                {(actions || canRecord || canReorder) && <FinancePlannerRowActions label={description} containerRef={panelRef}>
                {canRecord && <button type="button" className="fpt-record" disabled={busy}
                  aria-label={`${recordLabel}${row.date > today ? " early" : ""}: ${description}`} onClick={() => !busy && onRecord(row)}>
                  {row.date > today ? "Record early" : recordLabel}</button>}
                  {canEdit && <button type="button" disabled={busy || !(editableOccurrence ? onEditOccurrence : onEdit)}
                    aria-label={editableOccurrence ? `Edit this occurrence: ${description}` : `Edit ${description}`}
                    onClick={() => { if (!busy) editableOccurrence ? onEditOccurrence?.(row) : onEdit?.(entryToEdit); }}>Edit</button>}
                  {manualEntry && row.recurring && <button type="button" disabled={busy || !onEdit} onClick={() => !busy && onEdit?.(manualEntry)}>Edit recurring entry</button>}
                  {canToggle && <button type="button" disabled={busy}
                    aria-label={`${recorded(row, today) ? "Reopen" : "Mark done:"} ${description}`}
                    onClick={() => !busy && onToggleComplete(row)}>{recorded(row, today) ? "Reopen" : "Mark done"}</button>}
                  {row.isOverride && onResetOccurrence && <button type="button" disabled={busy} onClick={() => !busy && onResetOccurrence(row)}>Restore default</button>}
                  {canReorder && <div className="fpt-row-order-actions" role="group" aria-label={`Order on ${formatDate(row.date)}`}
                    title={filtered ? "Clear filters to reorder transactions." : undefined}>
                    <button type="button" disabled={busy || loading || Boolean(filtered) || dayIndex <= 0}
                      aria-label={`Move up: ${description}`} onClick={() => {
                        if (busy || loading || filtered || dayIndex <= 0) return;
                        captureColumnAnchor(); onMoveRow(row, -1);
                      }}>Move up</button>
                    <button type="button" disabled={busy || loading || Boolean(filtered) || dayIndex < 0 || dayIndex >= dayRows.length - 1}
                      aria-label={`Move down: ${description}`} onClick={() => {
                        if (busy || loading || filtered || dayIndex < 0 || dayIndex >= dayRows.length - 1) return;
                        captureColumnAnchor(); onMoveRow(row, 1);
                      }}>Move down</button>
                  </div>}
                  {manualEntry && <button type="button" className="fpt-delete" disabled={busy || !onDelete}
                    aria-label={`Delete ${description}`} onClick={() => !busy && onDelete?.(manualEntry)}>Delete{row.recurring ? " recurring entry" : ""}</button>}
                </FinancePlannerRowActions>}
              </div>
                {row.isOpeningBalance ? <span className="fpt-status-pill">Start</span>
                  : bankFeedCatchingUp(row) ? <span className="fpt-status-pill fpt-status-review">Bank feed catching up</span>
                  : pendingFunding ? <span className="fpt-status-pill fpt-status-pending">Funding pending</span>
                  : row.statementReconciliation ? <span className="fpt-status-pill">Balance adjustment</span>
                  : row.bankPending ? <span className="fpt-status-pill fpt-status-pending">Pending</span>
                  : row.bankPendingRemoved ? <span className="fpt-status-pill fpt-status-review">Review</span>
                  : done ? <span className="fpt-status-pill fpt-status-done">{row.source === "creditCardDue" && row.awaitingBankSync ? "Recorded" : "Done"}</span>
                  : overdue ? <span className="fpt-status-pill fpt-status-overdue">Past due</span>
                    : reviewPayment ? <span className="fpt-status-pill fpt-status-review">Review</span>
                    : <span className="fpt-status-pill">Planned</span>}
              </div>
              {belowMinimumAccounts.map((account) => <small key={account.id} className="fpt-minimum-warning">
                {getPlannerAccountLabel(account, accounts)} below {money(account.minimumBalance, account.currency)} minimum
              </small>)}
              {(accountContext || awaitingBankMatch) && <small className="fpt-transaction-accounts">{accountContext}
                {awaitingBankMatch && <span className="fpt-bank-match-tag">Awaiting bank match</span>}
              </small>}
              {bankFeedCatchingUp(row) ? <BankBalanceReconciliationDetails row={row}/> : row.bankPending && <small className="fpt-pending-evidence">
                {[...new Set((row.pendingTransactions || []).map((item) => item.merchant).filter(Boolean))].join(" · ") || "Bank charge"} · Pending at bank
              </small>}
              {row.bankPendingRemoved && <small className="fpt-pending-evidence">The bank removed its pending charge. Review this entry before recording it.</small>}
              {!bankFeedCatchingUp(row) && <PendingCardFundingDetails row={row} accounts={accounts}/>}
              {Number.isFinite(row.amountDifference) && Number.isFinite(row.scheduledAmount) && Math.abs(row.amountDifference) > 0.01 &&
                <small className="fpt-pending-evidence">{row.source === "manual" || row.scheduledSource === "manual" ? "Planned amount" : "Bill estimate"} {money(row.scheduledAmount, row.currency)} · Bank amount {money(row.amount, row.currency)}</small>}
              <CardPaymentDetails row={row}/>
              {!row.isOpeningBalance && currentRow && <span className="fpt-today-tag">{isToday ? "Latest today" : row.date < today ? "Latest activity" : "Next up"}</span>}
            </td>
            {["USD", "PHP"].map((currency) => {
              const value = transactionAmount(row, currency);
              return <td key={currency} className={`fpt-amount ${value < 0 ? "fpt-flow-out" : value > 0 ? "fpt-flow-in" : "fpt-flow-zero"}`}>{row.isOpeningBalance ? "—" : money(value, currency)}</td>;
            })}
            {expanded && accountColumns.map((account, index) => <AccountCell key={account.id} row={row} account={account}
              groupStart={index === 0 || accountColumns[index - 1].currency !== account.currency}
              accounts={accounts} plan={plan} today={today}/>)}
            {showRunningBalance && <td className="fpt-projection" data-label="Running balance" title={row.accountBalanceSnapshotNote}><div className="fpt-running-sections"><div>{!hasRowBalances && inCurrentBalance ? <small className="fpt-balance-note">Included in current balance</small>
                : !hasRowBalances && (row.bankPending || row.bankPendingRemoved) ? <small className="fpt-balance-note">{row.bankPending ? "Pending bank confirmation" : "Review removed pending charge"}</small>
                : !hasRowBalances && plan.continuous && row.date < today ? <small className="fpt-balance-note">{done ? "Marked done · no account record" : "Past due · review payment"}</small>
                  : <RunningTotals label="Account funds" values={[["USD", Object.hasOwn(row, "projectedBalanceUsd") ? row.projectedBalanceUsd : row.balanceUsd],
                    ["PHP", Object.hasOwn(row, "projectedBalancePhp") ? row.projectedBalancePhp : row.balancePhp]]}/>}
              </div><RunningTotals label="Credit cards" values={creditCardBalances(row, creditAccounts)} debt/></div>
            </td>}

          </tr>;
        })}</tbody>
      </table>
    </div>}
    <p className="fpt-footnote" id={`${tableId}-hint`}>{!showRunningBalance
      ? "Balance summaries remain available above the table. Manage visible columns under Filters → Columns." : expanded
      ? "USD accounts are blue and PHP accounts green. Running balances include earlier planned rows; current balances stay in the summary above. Hover a balance for its source. Unavailable history is an em dash."
      : "Running balances include earlier planned rows. Current balances remain above. Card totals show amounts owed; negative totals are credit. Expand accounts for individual balances."}</p>
    {visible.some((row) => row.accountBalanceSnapshot?.some((account) => account.estimated)) &&
      <p className="fpt-footnote">≈ marks estimated historical balances while bank transactions finish updating.</p>}
    {visible.length > 0 && <details className="fpt-notes">
      <summary>Reserves &amp; planning notes</summary>
      <div className="fpt-notes-list">{visible.map((row) => <article key={row.id} data-notes-for={row.id}>
        <header><time dateTime={row.date}>{formatDate(row.date, { year: "numeric" })}</time><strong>{getPlannerTransactionLabel(row, accounts)}</strong></header>
        <dl className="fpt-note-balances">
          {[["Annual reserve", row.reserveUsd, "USD"], ["Annual reserve", row.reservePhp, "PHP"],
            ["Savings", row.savingsUsd, "USD"], ["Savings", row.savingsPhp, "PHP"]]
            .filter(([, value]) => Number.isFinite(value)).map(([label, value, currency]) =>
              <div key={`${label}-${currency}`}><dt>{label} · {currency}</dt><dd>{money(value, currency)}</dd></div>)}
        </dl>
        <div className="fpt-note-content">{bankFeedCatchingUp(row) ? <BankBalanceReconciliationDetails row={row}/> : fundingPending(row) ? <PendingCardFundingDetails row={row} accounts={accounts}/> : <SourceLabel row={row}/>} {row.notes && <p>{row.notes}</p>}</div>
      </article>)}</div>
    </details>}
  </section>;
}
