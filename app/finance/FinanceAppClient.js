"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { signOut } from "next-auth/react";
import {
  buildPlanRows,
  convert,
  formatDate,
  getSummary,
  getCreditCardObligations,
  getBankPaymentFundingRows,
  withBankPendingFundingRows,
  localDate,
  addDays,
  money,
  salaryOccurrences,
} from "../lib/financePlanner.mjs";
import {
  buildAccountPlan,
  getFinanceAccountAllocations,
} from "../lib/financeAccountPlan.mjs";
import FinanceAccountSelect, {
  financeAccountLabel,
} from "./FinanceAccountSelect";
import { AccountAllocationSummary } from "./FinanceAccountPlanView";
import FinanceInstall from "./FinanceInstall";
import Modal from "./FinanceModal";
import FinanceNumberInput from "./FinanceNumberInput";
import PlanForm from "./FinancePlanForm";
import PlanOccurrenceForm from "./FinancePlanOccurrenceForm";
import EntryForm from "./FinancePlanEntryForm";
import FinanceOverview from "./FinanceOverview";
import FinanceCreditCardDuesNotice from "./FinanceCreditCardDuesNotice";
import Ledger from "./FinancePlannerTable";
import FinancePlannerRange from "./FinancePlannerRange";
import FinancePlannerAnalytics from "./FinancePlannerAnalytics";
import { ensurePrimaryFinancePlanner } from "../lib/financePrimaryPlanner.mjs";
import { getPlanRowOrderId, orderPlanRows } from "../lib/financePlanRowOrder.mjs";
import { createFinanceCardPaymentDraft } from "../lib/financeCreditCardContext.mjs";
import { getLivePlannerRange, getLivePlannerComputationRange, filterLivePlannerRows, getLivePlannerAnalytics, getLivePlannerOpeningRow, withLivePlannerBalances, withLivePlannerAccountSnapshots } from "../lib/financeLivePlanner.mjs";
import { BillForm, BillsTable } from "./FinanceBills";
import {
  QuickTransactionForm,
  TransactionsPanel,
  BankAccountsPanel,
} from "./FinanceActivity";
import "./finance.css";
import "./finance-workspace.css";
import "./finance-live-planner.css";
import "./finance-design.css";

const NAV = [
  { id: "home", label: "Overview", icon: "grid", group: "Everyday", description: "Your money at a glance" },
  { id: "transactions", label: "Transactions", icon: "exchange", description: "Track income & spending" },
  { id: "accounts", label: "Bank accounts", icon: "bank", description: "Balances & connections" },
  { id: "bills", label: "Bills", icon: "receipt", group: "Plan ahead", description: "Payments & annual reserves" },
  { id: "spending", label: "Spending plan", icon: "chart", description: "Give each payday a purpose" },
  { id: "plans", label: "Live planner", icon: "calendar", description: "See your upcoming cash flow" },
  { id: "settings", label: "Salary & settings", icon: "settings", group: "Workspace", description: "Income & payday schedule" },
];
const TAB_ALIASES = {
  profile: "accounts",
  budget: "plans",
  add: "transactions",
};
const MONTH_PATTERN = /^(19\d{2}|20\d{2}|21\d{2}|2200)-(0[1-9]|1[0-2])$/;
const normalizeTab = (value) => {
  const tab = TAB_ALIASES[value] || value;
  return NAV.some((item) => item.id === tab) ? tab : "home";
};
const rowReceiptIds = (row) => [...new Set([row.transactionId, ...(row.matchedTransactionIds || []),
  ...(row.recordedTransactions || []).map((transaction) => transaction.transactionId ?? transaction.id)]
  .filter((value) => value != null).map((value) => String(value).replace(/^transaction:/, "")))];
const PAGE_COPY = {
  home: [
    "Your financial overview",
    "See what came in, what went out, and where your plan stands.",
  ],
  bills: [
    "Bills & subscriptions",
    "Keep track of what’s due and set money aside for what’s ahead.",
  ],
  spending: [
    "Your spending plan",
    "Know what to set aside and what’s yours to spend.",
  ],
  plans: [
    "Your live planner",
    "Today’s balances. Upcoming payments. A clearer view of what’s next.",
  ],
  transactions: [
    "Transactions",
    "Quickly record one-time income and expenses, alongside your bank activity.",
  ],
  accounts: [
    "Your accounts, together",
    "See your balances, manage connections, and track manual accounts.",
  ],
  settings: [
    "Salary & settings",
    "Update your salary, payday schedule, and conversion settings.",
  ],
};
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const uid = () => globalThis.crypto.randomUUID();
const recurringEntryLabel = (recurrence) =>
  ({ daily: "Daily", monthly: "Monthly", payday: "Every payday" })[recurrence] || "Once";
const amount = (value) => Number(value || 0);
const signed = (value, currency) =>
  `${value > 0 ? "+" : ""}${money(value, currency)}`;
const fundingMoney = (usd, php) =>
  usd > 0 || !(php > 0) ? money(usd) : money(php, "PHP");
const rateMoney = (value) =>
  new Intl.NumberFormat("en-PH", {
    style: "currency",
    currency: "PHP",
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  }).format(value);

function Icon({ name, size = 20 }) {
  const paths = {
    grid: (
      <>
        <rect x="3" y="3" width="7" height="7" rx="1.5" />
        <rect x="14" y="3" width="7" height="7" rx="1.5" />
        <rect x="3" y="14" width="7" height="7" rx="1.5" />
        <rect x="14" y="14" width="7" height="7" rx="1.5" />
      </>
    ),
    receipt: (
      <>
        <path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3Z" />
        <path d="M9 7h6M9 11h6M9 15h3" />
      </>
    ),
    chart: <path d="M4 20V10m8 10V4m8 16v-7M2 21h20" />,
    calendar: (
      <>
        <rect x="3" y="5" width="18" height="16" rx="3" />
        <path d="M7 3v4m10-4v4M3 11h18M8 15h2m4 0h2" />
      </>
    ),
    wallet: (
      <>
        <path d="M20 8V5a2 2 0 0 0-2-2L5 6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h15V8H5" />
        <path d="M20 12h-5v5h5M17 14.5h.01" />
      </>
    ),
    arrow: <path d="M5 12h14m-5-5 5 5-5 5" />,
    plus: <path d="M12 5v14M5 12h14" />,
    menu: <path d="M4 6h16M4 12h16M4 18h16" />,
    edit: (
      <>
        <path d="m15 5 4 4M4 20l5-1L20 8a2.8 2.8 0 0 0-4-4L5 15l-1 5Z" />
      </>
    ),
    trash: <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7" />,
    close: <path d="m6 6 12 12M6 18 18 6" />,
    refresh: (
      <>
        <path d="M20 7v5h-5M4 17v-5h5" />
        <path d="M6 7a7 7 0 0 1 12-2l2 3M4 16l2 3a7 7 0 0 0 12-2" />
      </>
    ),
    lock: (
      <>
        <rect x="5" y="10" width="14" height="11" rx="2" />
        <path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2" />
      </>
    ),
    exit: <path d="M9 4H4v16h5m6-13 5 5-5 5M8 12h12" />,
    globe: (
      <>
        <circle cx="12" cy="12" r="9" />
        <ellipse cx="12" cy="12" rx="4" ry="9" />
        <path d="M3 12h18" />
      </>
    ),
    check: <path d="m5 12 4 4L19 6" />,
    coin: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M15 8h-4a2 2 0 0 0 0 4h2a2 2 0 0 1 0 4H9m3-10v12" />
      </>
    ),
    exchange: <path d="M4 7h16m-4-4 4 4-4 4M20 17H4m4-4-4 4 4 4" />,
    bank: (
      <>
        <path d="m3 8 9-5 9 5H3Zm0 13h18M5 11v7m7-7v7m7-7v7" />
      </>
    ),
    settings: (
      <>
        <path d="M4 7h16M4 17h16" />
        <circle cx="9" cy="7" r="3" fill="currentColor" />
        <circle cx="15" cy="17" r="3" fill="currentColor" />
      </>
    ),
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name] || paths.wallet}
    </svg>
  );
}

function Button({
  children,
  icon,
  variant = "secondary",
  className = "",
  ...props
}) {
  return (
    <button
      type="button"
      className={`fp-button fp-${variant} ${className}`}
      {...props}
    >
      {icon && <Icon name={icon} size={16} />}
      {children}
    </button>
  );
}
function Field({ label, children, hint }) {
  return (
    <label className="fp-field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}
function CurrencySelect({ value, onChange }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="USD">USD · US dollar</option>
      <option value="PHP">PHP · Philippine peso</option>
    </select>
  );
}
function Empty({ icon = "receipt", title, children, action }) {
  return (
    <div className="fp-empty">
      <span className="fp-empty-icon">
        <Icon name={icon} size={27} />
      </span>
      <h3>{title}</h3>
      <p>{children}</p>
      {action}
    </div>
  );
}
function SpendingTable({
  document,
  summary,
  rate,
  onAdd,
  onEdit,
  onDelete,
  compact = false,
  accounts = [],
}) {
  const rows = [
    [
      "Income",
      summary.incomePerPeriodUsd,
      "Your salary per pay period",
      "income",
    ],
    [
      "Bills in USD",
      -summary.billsUsdPerPeriod,
      "Monthly bills spread across pay periods, plus every-payday payments",
      "usd",
    ],
    [
      "Bills in PHP",
      -summary.billsPhpPerPeriodUsd,
      `${money(summary.billsPhpPerPeriod, "PHP")} per period`,
      "php",
    ],
    [
      "Annual bills",
      -summary.annualPerPeriodUsd,
      "Monthly funding total for upcoming payments",
      "annual",
    ],
  ];
  return (
    <div className="fp-spending-table">
      {rows.map(([label, value, detail, color]) => (
        <div className={`fp-spending-row fp-spending-${color}`} key={label}>
          <span className={`fp-dot fp-dot-${color}`} />
          <div>
            <strong>{label}</strong>
            {!compact && <small>{detail}</small>}
          </div>
          {color === "annual" ? (
            <b className="fp-annual-monthly-total">
              {money(summary.annualMonthlyUsd)} <span>/ month</span>
              <small>{signed(value, "USD")} per payday</small>
            </b>
          ) : (
            <b className={value > 0 ? "fp-positive" : ""}>
              {signed(value, "USD")}
            </b>
          )}
        </div>
      ))}
      {!compact && summary.annualFunding?.length > 0 && (
        <details className="fp-annual-funding-details">
          <summary>Annual funding breakdown · monthly totals</summary>
          <ul>
            {summary.annualFunding.map((funding) => (
              <li key={funding.billId}>
                <div>
                  <strong>{funding.name}</strong>
                  <small>
                    {funding.immediateAmount > 0
                      ? `${money(funding.immediateAmount, funding.currency)} needed before the next payday`
                      : funding.estimated
                        ? "Estimate · add a due date and salary schedule"
                        : `${funding.paydaysRemaining} payday${funding.paydaysRemaining === 1 ? "" : "s"} left · ${money(funding.remainingForNextPayment, funding.currency)} to fund by ${formatDate(funding.nextDueDate, { year: "numeric" })}`}
                  </small>
                </div>
                <b className="fp-annual-breakdown-total">
                  {money(funding.monthlyAmount, funding.currency)} / month
                  <small>
                    {money(funding.perPeriodAmount, funding.currency)} / payday
                  </small>
                </b>
              </li>
            ))}
          </ul>
        </details>
      )}
      {(summary.annualImmediateUsd > 0 || summary.annualImmediatePhp > 0) && (
        <p className="fp-inline-note" role="status">
          Annual payments need{" "}
          {fundingMoney(summary.annualImmediateUsd, summary.annualImmediatePhp)}{" "}
          before the next eligible payday. This amount needs available cash in
          addition to regular payday contributions; budget plans show it on the
          payment date.
        </p>
      )}
      {summary.annualEstimatedCount > 0 && (
        <p className="fp-inline-note" role="status">
          {summary.annualEstimatedCount} annual bill
          {summary.annualEstimatedCount === 1 ? " uses" : "s use"} an estimate.
          Add a due date and a valid salary schedule to calculate contributions
          by payment date.
        </p>
      )}
      <div className="fp-spending-subtotal">
        <span>Remaining after bills</span>
        <b className={summary.remainingPerPeriodUsd < 0 ? "fp-negative" : ""}>
          {money(summary.remainingPerPeriodUsd)}
        </b>
      </div>
      {document.allocations.map((row) => (
        <div className="fp-spending-row fp-allocation" key={row.id}>
          <span
            className={`fp-dot fp-dot-${row.kind === "savings" ? "annual" : "php"}`}
          />
          <div>
            <strong>{row.name}</strong>
            {!compact && (
              <small>
                {row.kind === "savings" ? "Savings" : "Expense"} ·{" "}
                {money(row.amount, row.currency)} per period
                {row.accountId && (
                  <>
                    {" "}
                    ·{" "}
                    {financeAccountLabel(
                      accounts.find(
                        (account) =>
                          Number(account.id) === Number(row.accountId),
                      ),
                    )}
                  </>
                )}
              </small>
            )}
          </div>
          <b>−{money(convert(row.amount, row.currency, "USD", rate))}</b>
          {!compact && (
            <div className="fp-row-actions">
              <Button
                icon="edit"
                className="fp-icon-button"
                aria-label={`Edit ${row.name}`}
                onClick={() => onEdit(row)}
              />
              <Button
                icon="trash"
                className="fp-icon-button"
                aria-label={`Delete ${row.name}`}
                onClick={() => onDelete(row)}
              />
            </div>
          )}
        </div>
      ))}
      <div
        className={`fp-spending-total ${summary.unallocatedPerPeriodUsd < 0 ? "fp-total-negative" : ""}`}
      >
        <div>
          <span>Left to spend</span>
          <small>After bills & your allocations</small>
        </div>
        <strong>{money(summary.unallocatedPerPeriodUsd)}</strong>
      </div>
      {!compact && (
        <Button icon="plus" variant="text" onClick={onAdd}>
          Add savings or expense
        </Button>
      )}
    </div>
  );
}

function SalaryEditor({
  salary,
  rate,
  accounts = [],
  onSave,
  busy,
  configured,
}) {
  const [draft, setDraft] = useState(salary);
  useEffect(() => setDraft(salary), [salary]);
  const changed = JSON.stringify(draft) !== JSON.stringify(salary);
  const set = (key, value) =>
    setDraft((current) => ({ ...current, [key]: value }));
  const previewStart =
    draft.firstPayDate > localDate() ? draft.firstPayDate : localDate();
  const upcomingPaydays = salaryOccurrences(
    draft,
    previewStart,
    addDays(previewStart, 75),
  ).slice(0, 4);
  return (
    <form
      className="fp-salary-editor"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ ...draft, amount: amount(draft.amount) });
      }}
    >
      <fieldset className="fp-settings-fieldset">
        <legend>Income details</legend>
        <div className="fp-salary-inputs">
          <Field label="Monthly salary">
            <div className="fp-money-input">
              <span>{draft.currency === "PHP" ? "₱" : "$"}</span>
              <FinanceNumberInput
                aria-label="Monthly salary"
                inputMode="decimal"
                min="0"
                max="999999999"
                step="0.01"
                required
                value={draft.amount}
                onChange={(e) => set("amount", e.target.value)}
              />
            </div>
          </Field>
          <Field label="Paid in">
            <CurrencySelect
              value={draft.currency}
              onChange={(value) =>
                setDraft((current) => ({
                  ...current,
                  currency: value,
                  accountId: null,
                }))
              }
            />
          </Field>
        </div>
        <Field label="Salary receiving account">
          <FinanceAccountSelect
            accounts={accounts.filter(
              (account) => !["credit", "loan"].includes(account.type),
            )}
            value={draft.accountId}
            currency={draft.currency}
            onChange={(value) => set("accountId", value)}
          />
        </Field>
        <div className="fp-salary-converted">
          <Icon name="refresh" size={16} />
          <span>
            That’s{" "}
            <strong>
              {money(
                convert(
                  draft.amount,
                  draft.currency,
                  draft.currency === "USD" ? "PHP" : "USD",
                  rate,
                ),
                draft.currency === "USD" ? "PHP" : "USD",
              )}
            </strong>{" "}
            per month
          </span>
        </div>
      </fieldset>
      <fieldset className="fp-settings-fieldset">
        <legend>Payday schedule</legend>
        <div className="fp-form-grid">
          <Field label="Pay frequency">
            <select
              value={draft.payFrequency}
              onChange={(e) => set("payFrequency", e.target.value)}
            >
              <option value="biweekly">Every 2 weeks · 14 days apart</option>
              <option value="semimonthly">Twice a month · fixed dates</option>
            </select>
          </Field>
          <Field
            label="First payday / schedule anchor"
            hint="Every-two-weeks schedules repeat exactly 14 days from this date."
          >
            <input
              type="date"
              required
              value={draft.firstPayDate}
              onChange={(e) => set("firstPayDate", e.target.value)}
            />
          </Field>
        </div>
        <div className="fp-payday-preview" aria-live="polite">
          <strong>Next paydays</strong>
          <div>
            {upcomingPaydays.map((payday) => (
              <span key={payday.date}>
                {formatDate(payday.date, { year: "numeric" })}
                <small>{money(payday.amount, payday.currency)}</small>
              </span>
            ))}
          </div>
          {changed && (
            <small>
              Save your salary and schedule to apply these dates to every budget
              plan.
            </small>
          )}
        </div>
      </fieldset>
      <div className="fp-form-footer">
        <small>
          {draft.payFrequency === "biweekly"
            ? "Per-pay income = monthly salary × 12 ÷ 26."
            : "Per-pay income = monthly salary ÷ 2. Two fixed paydays per month, 15 days apart."}
        </small>
        <Button
          variant="primary"
          type="submit"
          icon="check"
          disabled={busy || !changed || !configured}
        >
          {busy ? "Saving…" : "Save salary"}
        </Button>
      </div>
    </form>
  );
}

function AllocationForm({
  row,
  accounts = [],
  salary,
  onSave,
  busy,
  disabled,
}) {
  const [draft, setDraft] = useState(
    row || { name: "", amount: "", currency: "USD", kind: "savings" },
  );
  const set = (key, value) =>
    setDraft((current) => ({ ...current, [key]: value }));
  return (
    <form
      className="fp-form"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({
          ...draft,
          id: draft.id || uid(),
          amount: amount(draft.amount),
        });
      }}
    >
      <Field label="Name">
        <input
          autoFocus
          required
          maxLength={120}
          placeholder="e.g. Emergency fund, groceries"
          value={draft.name}
          onChange={(e) => set("name", e.target.value)}
        />
      </Field>
      <div className="fp-form-grid">
        <Field label="Amount per pay period">
          <FinanceNumberInput
            required
            min="0.01"
            step="0.01"
            max="999999999"
            value={draft.amount}
            onChange={(e) => set("amount", e.target.value)}
          />
        </Field>
        <Field label="Currency">
          <CurrencySelect
            value={draft.currency}
            onChange={(value) =>
              setDraft((current) => ({
                ...current,
                currency: value,
                accountId: null,
                sourceAccountId: null,
              }))
            }
          />
        </Field>
      </div>
      <Field label="Type">
        <select
          value={draft.kind}
          onChange={(e) => set("kind", e.target.value)}
        >
          <option value="savings">Savings</option>
          <option value="expense">Expense</option>
        </select>
      </Field>
      <Field
        label={
          draft.kind === "savings" ? "Save to account" : "Pay from account"
        }
      >
        <FinanceAccountSelect
          accounts={
            draft.kind === "savings"
              ? accounts.filter(
                  (account) => !["credit", "loan"].includes(account.type),
                )
              : accounts
          }
          value={draft.accountId}
          currency={draft.currency}
          onChange={(value) => set("accountId", value)}
        />
      </Field>
      {draft.kind === "savings" && (
        <Field
          label="Transfer from"
          hint="Defaults to your salary receiving account when it uses the same currency."
        >
          <FinanceAccountSelect
            accounts={accounts}
            value={draft.sourceAccountId}
            currency={draft.currency}
            emptyLabel={
              salary?.accountId ? "Salary receiving account" : "Unassigned"
            }
            onChange={(value) => set("sourceAccountId", value)}
          />
        </Field>
      )}
      <p className="fp-inline-note">
        This allocation is deducted from each pay period’s remaining funds.
        Budget plans project the movement between the selected accounts each
        payday. Assignments do not initiate bank transfers.
      </p>
      <Button type="submit" variant="primary" disabled={busy || disabled}>
        {busy ? "Saving…" : "Save allocation"}
      </Button>
    </form>
  );
}


export default function FinanceAppClient({
  snapshot,
  initialTab,
  initialActivity,
  initialPlanActivity = null,
  initialPlannerRange,
  today: initialToday = localDate(),
}) {
  const [state, setState] = useState(() => ({ ...snapshot, document: ensurePrimaryFinancePlanner(snapshot.document, initialToday) }));
  const [tab, setTab] = useState(normalizeTab(initialTab));
  const [activity, setActivity] = useState(initialActivity);
  const today = /^\d{4}-\d{2}-\d{2}$/.test(activity.balanceAsOf || "") ? activity.balanceAsOf : initialToday;
  const [selectedMonth, setSelectedMonth] = useState(initialActivity.month);
  const [displayCurrency, setDisplayCurrency] = useState("USD");
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityError, setActivityError] = useState("");
  const [planActivity, setPlanActivity] = useState(initialPlanActivity);
  const [planActivityLoading, setPlanActivityLoading] = useState(false);
  const [planActivityError, setPlanActivityError] = useState("");
  const [recordRefreshVersion, setRecordRefreshVersion] = useState(0);
  const [cadence, setCadence] = useState("monthly");
  const [modal, setModal] = useState(null);
  const [plannerRange, setPlannerRange] = useState(() => getLivePlannerRange({ ...initialPlannerRange, today,
    minDate: snapshot.document.plans[0]?.restart?.date }));
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [bankRefreshing, setBankRefreshing] = useState(false);
  const [bankRefreshError, setBankRefreshError] = useState("");
  const [bankRefreshedAt, setBankRefreshedAt] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const document = state.document;
  const rate = state.exchangeRate.rate;
  const accounts = activity.accounts || [];
  const hasBankConnections = (activity.connections || []).some(
    (connection) => ["plaid", "brankas"].includes(connection.provider) &&
      !["disconnected", "superseded"].includes(connection.status),
  );
  const accountAllocations = useMemo(
    () => getFinanceAccountAllocations(document, accounts, rate, today),
    [document, accounts, rate, today],
  );
  const summary = useMemo(
    () => getSummary(document, rate, today),
    [document, rate, today],
  );
  const plan = document.plans[0];
  const plannerStartDate = plan?.restart?.date;
  const computationRange = getLivePlannerComputationRange(plannerRange, today);
  const projectionPlan = useMemo(() => ({ ...plan, ...computationRange, balanceMode: "live", includeTransactions: true }),
    [plan, computationRange.startDate, computationRange.endDate]);
  const recordsDateMatches = !activity.balanceAsOf || planActivity?.balanceHistoryThrough >= today;
  const planRecordsMatch = Boolean(plan && planActivity?.configured && recordsDateMatches &&
    planActivity?.from === projectionPlan.startDate && planActivity?.to === projectionPlan.endDate);
  const paymentEvidenceComplete = typeof activity.bankPaymentEvidenceComplete === "boolean" ? activity.bankPaymentEvidenceComplete
    : Boolean(planRecordsMatch && !planActivity.creditCardPaymentLimitHit && !planActivity.creditCardPaymentWarning);
  const paymentEvidence = useMemo(() => [
    ...(activity.bankPaymentTransactions || []),
    ...(activity.transactions || []),
    ...(planRecordsMatch ? planActivity.creditCardPaymentTransactions || [] : []),
    ...(planRecordsMatch ? planActivity.transactions || [] : []),
    ...(planRecordsMatch ? planActivity.matchingTransactions || [] : []),
  ], [activity.bankPaymentTransactions, activity.transactions, planActivity, planRecordsMatch]);
  const pendingBankPayments = useMemo(() => plan && paymentEvidenceComplete
    ? getBankPaymentFundingRows({ ...plan, startDate: today, endDate: today }, accounts, paymentEvidence, { today }) : [],
    [plan, accounts, paymentEvidence, paymentEvidenceComplete, today]);
  const planRows = useMemo(
    () =>
      plan
        ? buildPlanRows(projectionPlan, document, rate, {
            today,
            accounts,
            transactions: planRecordsMatch ? planActivity.transactions : [],
            matchingTransactions: planRecordsMatch ? planActivity.matchingTransactions || [] : [],
            creditCardPaymentTransactions: planRecordsMatch ? planActivity.creditCardPaymentTransactions || [] : [],
          })
        : [],
    [projectionPlan, document, rate, planActivity, accounts, today, planRecordsMatch],
  );
  const accountPlan = useMemo(
    () =>
      plan
        ? buildAccountPlan(projectionPlan, document, rate, {
            accounts,
            rows: orderPlanRows(paymentEvidenceComplete && projectionPlan.endDate >= today
              ? withBankPendingFundingRows(projectionPlan, [...planRows, ...pendingBankPayments.filter((row) =>
                row.date >= projectionPlan.startDate && row.date <= projectionPlan.endDate)], accounts, paymentEvidence, { today })
              : planRows, plan),
            today,
          })
        : null,
    [projectionPlan, document, rate, accounts, planRows, pendingBankPayments, paymentEvidence, paymentEvidenceComplete, today],
  );
  const futurePlan = useMemo(() => ({ ...projectionPlan, startDate: today,
    endDate: plannerRange.endDate < today ? today : plannerRange.endDate }), [projectionPlan, today, plannerRange.endDate]);
  const billMatchAssignments = useMemo(() => {
    const assignments = new Map();
    for (const row of planRows) {
      const billRowId = row.source === "bill" ? row.id : row.matchedForecast?.source === "bill" ? row.matchedForecast.id : null;
      if (billRowId == null) continue;
      for (const id of [...rowReceiptIds(row), ...(row.source === "bill" ? row.paymentTransactionIds || [] : []).map(String)])
        assignments.set(id, String(billRowId));
    }
    return assignments;
  }, [planRows]);
  const futurePlanRows = useMemo(() => buildPlanRows(futurePlan, document, rate, { today, accounts,
    transactions: planRecordsMatch ? planActivity.transactions : [],
    matchingTransactions: planRecordsMatch ? planActivity.matchingTransactions || [] : [],
    creditCardPaymentTransactions: planRecordsMatch ? planActivity.creditCardPaymentTransactions || [] : [],
    billMatchAssignments,
  }), [futurePlan, document, rate, today, accounts, planActivity, planRecordsMatch, billMatchAssignments]);
  const futureAccountPlan = useMemo(() => buildAccountPlan(futurePlan, document, rate, { accounts,
    rows: orderPlanRows(paymentEvidenceComplete && futurePlan.endDate >= today
      ? withBankPendingFundingRows(futurePlan, [...futurePlanRows, ...pendingBankPayments.filter((row) =>
        row.date >= futurePlan.startDate && row.date <= futurePlan.endDate)], accounts, paymentEvidence, { today, matchingRows: planRows })
      : futurePlanRows, plan), today }),
    [futurePlan, document, rate, accounts, futurePlanRows, planRows, pendingBankPayments, paymentEvidence, paymentEvidenceComplete, today]);
  const pastPlanRows = (accountPlan?.rows || planRows).filter((row) => row.date < today);
  const pastReceiptIds = new Set(pastPlanRows.filter((row) => row.source !== "creditCardDue").flatMap(rowReceiptIds));
  // A paid bill's boundary evidence may already have its own visible history row.
  // Keep one owner for those receipts while retaining genuinely unpaid remainders.
  const futureDisplayRows = futureAccountPlan.rows.filter((row) => {
    const receipts = rowReceiptIds(row);
    return !(row.source === "bill" && row.completed && row.matchedOutsideWindow && receipts.length &&
      receipts.every((id) => pastReceiptIds.has(id)));
  });
  const carriedPendingIds = new Set(futureDisplayRows.filter((row) => row.bankPending && row.pendingOriginalDate < today).map((row) => row.id));
  const displayedFutureRows = futureDisplayRows.map((row) => row.bankPending && row.pendingOriginalDate < today
    ? { ...row, projectionDate: row.date, date: row.pendingOriginalDate } : row);
  const rowsWithBalances = withLivePlannerBalances({ accounts, today,
    rows: orderPlanRows([...pastPlanRows.filter((row) => !carriedPendingIds.has(row.id)), ...displayedFutureRows]
      .filter((row) => row.source !== "salary" || Number(row.amount) > 0), plan) });
  const balanceHistoryMatches = planRecordsMatch;
  const displayedPlanRows = withLivePlannerAccountSnapshots({ accounts, rows: rowsWithBalances, today,
    includePlannedInRecordedSnapshots: true,
    bankPendingTransactions: paymentEvidence,
    restart: plan?.restart,
    historyTransactions: balanceHistoryMatches ? planActivity.balanceTransactions || [] : [],
    historyFrom: planActivity?.balanceHistoryFrom, historyThrough: planActivity?.balanceHistoryThrough,
    historyComplete: Boolean(balanceHistoryMatches && planActivity?.balanceHistoryComplete) });
  const openingRow = getLivePlannerOpeningRow(plan, { accounts });
  const visiblePlanRows = filterLivePlannerRows(openingRow ? [openingRow, ...displayedPlanRows] : displayedPlanRows, plannerRange);
  const plannerAnalytics = getLivePlannerAnalytics({ accounts, rows: displayedPlanRows, range: plannerRange, today });
  const creditCardObligations = useMemo(
    () => getCreditCardObligations(accounts, {
      today,
      carryPastPayments: plannerRange.endDate >= today,
      transactions: planRecordsMatch
        ? [...(planActivity.transactions || []), ...(planActivity.creditCardPaymentTransactions || [])]
        : [],
    }),
    [accounts, today, planRecordsMatch, planActivity, plannerRange.endDate],
  );
  const planWaitingForRecords = Boolean(
    plan &&
    plan.includeTransactions !== false &&
    !planRecordsMatch &&
    (!planActivityError || !recordsDateMatches || accounts.some((account) => account.balanceSource === "livePlanner")),
  );
  const isBiweekly = document.salary.payFrequency === "biweekly";
  const activeNav = NAV.find((item) => item.id === tab);
  const undated = document.bills.filter(
    (bill) => bill.cadence !== "payday" && !bill.dueDay,
  );
  const recurringEntries = (plan?.entries || []).filter(
    (entry) => entry.recurrence && entry.recurrence !== "once",
  );
  const saveLock = useRef(false);
  const activityRequest = useRef(0);
  const planActivityRequest = useRef(0);
  const bankRefreshRequest = useRef(null);
  const activePlanRef = useRef(projectionPlan);
  activePlanRef.current = projectionPlan;
  const selectedMonthRef = useRef(selectedMonth);
  const pageCopy = PAGE_COPY[tab];
  useEffect(() => {
    if (tab !== "plans" || !plan) return;
    if (
      recordRefreshVersion === 0 &&
      planActivity?.configured &&
      planRecordsMatch
    )
      return;
    loadPlanActivity(projectionPlan);
  }, [
    tab,
    plan?.id,
    projectionPlan.startDate,
    projectionPlan.endDate,
    plan?.includeTransactions,
    recordRefreshVersion,
    today,
  ]);

  useEffect(() => {
    if (!activity.configured) return;
    const refreshVisible = () => {
      if (window.document.visibilityState === "visible")
        return refreshActivity();
    };
    refreshVisible();
    window.addEventListener("focus", refreshVisible);
    window.document.addEventListener("visibilitychange", refreshVisible);
    const timer = setInterval(refreshVisible, 5 * 60 * 1000);
    return () => {
      window.removeEventListener("focus", refreshVisible);
      window.document.removeEventListener("visibilitychange", refreshVisible);
      clearInterval(timer);
    };
  }, [tab, plan?.id, activity.configured, hasBankConnections]);

  useEffect(() => {
    const onPop = () => {
      const params = new URL(window.location.href).searchParams;
      setTab(normalizeTab(params.get("tab")));
      try { setPlannerRange(getLivePlannerRange({ startDate: params.get("from") || undefined, endDate: params.get("to") || undefined, today,
        minDate: plannerStartDate })); } catch { /* Keep the last valid timeline. */ }
      const month = params.get("month") || localDate().slice(0, 7);
      if (MONTH_PATTERN.test(month) && month !== selectedMonthRef.current) {
        selectedMonthRef.current = month;
        setSelectedMonth(month);
        loadActivity(month);
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [today, plannerStartDate]);
  useEffect(() => {
    const url = new URL(window.location.href);
    if (
      url.searchParams.get("quick") === "1" &&
      !url.searchParams.has("oauth_state_id") &&
      initialActivity.configured
    ) {
      setModal({ type: "transaction" });
      url.searchParams.delete("quick");
      window.history.replaceState({}, "", url);
    }
  }, [initialActivity.configured]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    const timer = setInterval(
      () => {
        if (window.document.visibilityState === "visible") refreshRate(true);
      },
      60 * 60 * 1000,
    );
    return () => clearInterval(timer);
  }, []);

  function navigate(next) {
    setTab(normalizeTab(next));
    const url = new URL(window.location.href);
    url.searchParams.set("tab", next);
    window.history.pushState({}, "", url);
    setError("");
  }
  function open(next) {
    setError("");
    setModal(next);
  }
  async function loadActivity(month = selectedMonthRef.current) {
    const requestId = ++activityRequest.current;
    setActivityLoading(true);
    setActivityError("");
    try {
      const response = await fetch(
        `/api/finance/activity?month=${encodeURIComponent(month)}`,
        { cache: "no-store" },
      );
      const result = await response.json();
      if (!response.ok)
        throw new Error(
          result.error || "Could not refresh your transactions and accounts.",
        );
      if (!result.configured)
        throw new Error(
          result.warning ||
            "Account balances are temporarily unavailable. Keeping the last loaded data.",
        );
      if (requestId === activityRequest.current) {
        setActivity(result);
        setRecordRefreshVersion((version) => version + 1);
      }
      return true;
    } catch (err) {
      if (requestId === activityRequest.current) setActivityError(err.message);
      return false;
    } finally {
      if (requestId === activityRequest.current) setActivityLoading(false);
    }
  }
  async function loadPlanActivity(targetPlan = projectionPlan) {
    if (!targetPlan) return true;
    const requestId = ++planActivityRequest.current;
    setPlanActivityLoading(true);
    setPlanActivityError("");
    try {
      const query = new URLSearchParams({
        start: targetPlan.startDate,
        end: targetPlan.endDate,
      });
      const response = await fetch(`/api/finance/plan-activity?${query}`, {
        cache: "no-store",
      });
      const result = await response.json();
      if (!response.ok)
        throw new Error(
          result.error ||
            "Recorded money flows could not be loaded for these dates.",
        );
      if (requestId === planActivityRequest.current) {
        setPlanActivity(result);
        if (!result.configured)
          setPlanActivityError(
            result.warning ||
              "Recorded money flows are unavailable. The plan currently contains scheduled flows and your plan entries only.",
          );
      }
      return result.configured;
    } catch (err) {
      if (requestId === planActivityRequest.current)
        setPlanActivityError(err.message);
      return false;
    } finally {
      if (requestId === planActivityRequest.current)
        setPlanActivityLoading(false);
    }
  }
  async function refreshPlanBanks(force = false) {
    if (bankRefreshRequest.current) return bankRefreshRequest.current;
    const request = (async () => {
      setBankRefreshing(true);
      setBankRefreshError("");
      try {
        const result = await performAction("refreshPlanBankData", { force });
        if (result?.refreshedAt) setBankRefreshedAt(result.refreshedAt);
        if (result?.errors?.length)
          setBankRefreshError(
            result.errors.map((error) => error.message).join(" "),
          );
      } catch (error) {
        setBankRefreshError(
          error.message ||
            "Bank data could not be refreshed. Showing the last known balances.",
        );
      }
      try {
        const [accountsLoaded, recordsLoaded] = await Promise.all([
          loadActivity(),
          loadPlanActivity(activePlanRef.current),
        ]);
        if (!accountsLoaded || !recordsLoaded)
          setBankRefreshError((current) =>
            [
              current,
              "The latest account balances or transaction matches could not be loaded. Keeping the last available data.",
            ]
              .filter(Boolean)
              .join(" "),
          );
      } finally {
        setBankRefreshing(false);
      }
    })();
    bankRefreshRequest.current = request;
    try {
      await request;
    } finally {
      bankRefreshRequest.current = null;
    }
  }
  function refreshActivity(force = false) {
    return tab === "plans" || hasBankConnections
      ? refreshPlanBanks(force)
      : loadActivity();
  }
  function changeMonth(month) {
    if (!MONTH_PATTERN.test(month)) return;
    setSelectedMonth(month);
    selectedMonthRef.current = month;
    const url = new URL(window.location.href);
    url.searchParams.set("month", month);
    window.history.pushState({}, "", url);
    loadActivity(month);
  }
  function changePlannerRange(nextRange) {
    const checked = getLivePlannerRange({ ...nextRange, today, minDate: plannerStartDate });
    setPlanActivityError("");
    setPlannerRange(checked);
    const url = new URL(window.location.href);
    url.searchParams.set("from", checked.startDate);
    url.searchParams.set("to", checked.endDate);
    window.history.pushState({}, "", url);
  }
  async function performAction(action, data = {}) {
    const response = await fetch("/api/finance", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, data }),
    });
    const result = await response.json();
    if (!response.ok)
      throw new Error(
        result.error || "The finance action could not be completed.",
      );
    return result.result;
  }
  async function saveTransaction(transaction) {
    if (saveLock.current || !activity.configured) return;
    saveLock.current = true;
    setBusy(true);
    setError("");
    try {
      await performAction(
        transaction.id ? "updateTransaction" : "createTransaction",
        transaction,
      );
      setModal(null);
      setNotice(
        transaction.id ? "Transaction updated." : "Transaction recorded.",
      );
      const month = transaction.date.slice(0, 7);
      if (month !== selectedMonthRef.current) {
        selectedMonthRef.current = month;
        setSelectedMonth(month);
        const url = new URL(window.location.href);
        url.searchParams.set("month", month);
        window.history.replaceState({}, "", url);
      }
      await loadActivity(month);
    } catch (err) {
      setError(err.message);
    } finally {
      saveLock.current = false;
      setBusy(false);
    }
  }
  async function deleteTransaction(transaction) {
    if (saveLock.current) return;
    saveLock.current = true;
    setBusy(true);
    setError("");
    try {
      await performAction("deleteTransaction", { id: transaction.id });
      setModal(null);
      setNotice("Transaction deleted.");
      await loadActivity();
    } catch (err) {
      setError(err.message);
    } finally {
      saveLock.current = false;
      setBusy(false);
    }
  }
  async function refreshRate(quiet = false) {
    setRefreshing(true);
    try {
      const response = await fetch("/api/finance/planner", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "refreshRate" }),
      });
      const result = await response.json();
      if (!response.ok)
        throw new Error(result.error || "Could not refresh the exchange rate.");
      setState((current) => ({
        ...current,
        exchangeRate: result.exchangeRate,
      }));
      if (!quiet)
        setNotice(
          result.exchangeRate.stale
            ? "The rate provider is unavailable. Using the last reference rate."
            : "Exchange rate is up to date.",
        );
    } catch (err) {
      if (!quiet) setError(err.message);
    } finally {
      setRefreshing(false);
    }
  }
  async function save(next, message = "Changes saved.") {
    if (saveLock.current || !state.configured) return false;
    saveLock.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/finance/planner", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ document: next, revision: state.revision }),
      });
      const result = await response.json();
      if (!response.ok)
        throw new Error(
          response.status === 409
            ? "This planner changed on another device. Reload the page before saving again; your current edits are still open."
            : result.error || "Could not save your changes.",
        );
      setState({ ...result, document: ensurePrimaryFinancePlanner(result.document, today) });
      setNotice(message);
      setModal(null);
      await Promise.all([loadActivity(), loadPlanActivity(projectionPlan)]);
      return true;
    } catch (err) {
      setError(err.message);
      return false;
    } finally {
      saveLock.current = false;
      setBusy(false);
    }
  }
  const upsert = (list, row) =>
    list.some((item) => item.id === row.id)
      ? list.map((item) => (item.id === row.id ? row : item))
      : [...list, row];
  async function saveBill(row) {
    if (
      await save(
        { ...document, bills: upsert(document.bills, row) },
        "Bill saved. Your plans have been updated.",
      )
    )
      setCadence(row.cadence);
  }
  const saveAllocation = (row) =>
    save({ ...document, allocations: upsert(document.allocations, row) });
  async function savePlan(row) {
    return save(
        { ...document, plans: upsert(document.plans, row) },
        "Planner updated.",
      );
  }
  async function movePlanRow(row, direction) {
    if (!plan || busy || row.isOpeningBalance || ![-1, 1].includes(direction)) return;
    const sameDay = displayedPlanRows.filter((item) => item.date === row.date && !item.isOpeningBalance);
    const rowIds = [...new Set(sameDay.map(getPlanRowOrderId))];
    const index = rowIds.indexOf(getPlanRowOrderId(row));
    const target = index + direction;
    if (index < 0 || target < 0 || target >= rowIds.length) return;
    [rowIds[index], rowIds[target]] = [rowIds[target], rowIds[index]];
    await savePlan({ ...plan, rowOrder: [
      ...(plan.rowOrder || []).filter((order) => order.date !== row.date),
      { date: row.date, rowIds },
    ] });
  }
  async function togglePlanCompletion(row) {
    if (!plan || busy || row.completionSource === "transaction") return;
    if (!row.completed && row.source === "creditCardDue") {
      recordScheduledRow(row);
      return;
    }
    const entry = row.entryId && plan.entries.find((item) => item.id === row.entryId);
    if (!row.completed && entry && (["transfer", "conversion"].includes(entry.kind)
      ? !entry.fromAccountId || !entry.toAccountId : !entry.accountId)) {
      if (!entry.recurrence || entry.recurrence === "once") open({ type: "entry", recording: true,
        entry: { ...entry, date: row.date > today ? today : row.date, amount: row.amount, amountMode: "fixed" } });
      else setError("Choose the accounts in this recurring entry before recording an occurrence.");
      return;
    }
    if (!row.completed && row.amountMode === "cardBalance" && row.amount > 0) {
      recordScheduledRow(row);
      return;
    }
    if (!row.completed && row.date > today) {
      recordScheduledRow(row);
      return;
    }
    const rowId = row.completionKey || row.id;
    const completedRows = (plan.completedRows || []).filter(
      (item) => item.rowId !== rowId,
    );
    if (!row.completed)
      completedRows.push({ rowId, completedAt: new Date().toISOString() });
    await savePlan({ ...plan, completedRows });
  }
  const saveEntry = (row) => {
    const { recordNow, ...entry } = row;
    const rowId = `entry:${entry.id}`;
    const completedRows = (plan.completedRows || []).filter((item) => item.rowId !== rowId);
    if (recordNow) completedRows.push({ rowId, completedAt: new Date().toISOString() });
    return savePlan({ ...plan, entries: upsert(plan.entries, entry),
      completedRows: entry.recurrence && entry.recurrence !== "once" ? plan.completedRows : completedRows });
  };
  function recordScheduledRow(row) {
    const entry = row.entryId && plan.entries.find((item) => item.id === row.entryId);
    if (entry && row.amountMode !== "cardBalance") {
      const suffix = row.currency === "PHP" ? "Php" : "Usd";
      const accountId = row.accountId || plan.accountLinks?.[`available${suffix}AccountId`];
      const missingAccounts = ["transfer", "conversion"].includes(row.kind)
        ? !row.fromAccountId || !row.toAccountId : !accountId;
      if (missingAccounts) {
        if (!entry.recurrence || entry.recurrence === "once") open({ type: "entry", recording: true,
          entry: { ...entry, date: row.date > today ? today : row.date, amount: row.amount, amountMode: "fixed" } });
        else setError("Choose the accounts in this recurring entry before recording an occurrence.");
        return;
      }
      open({ type: "occurrence", planId: plan.id, recording: true, row });
      return;
    }
    if (["allocation", "reserve"].includes(row.source)) {
      open({ type: "occurrence", planId: plan.id, recording: true, row });
      return;
    }
    const cardPayment = row.source === "creditCardDue" || (row.kind === "transfer" &&
      accounts.some((account) => Number(account.id) === Number(row.toAccountId) && account.type === "credit"));
    const suffix = row.currency === "PHP" ? "Php" : "Usd";
    const fundingAccountId = row.fromAccountId || row.sourceAccountId || plan.accountLinks?.[`available${suffix}AccountId`] ||
      (document.salary.currency === row.currency ? document.salary.accountId : null);
    open({ type: "entry", recording: true, entry: {
      id: uid(), date: today, description: row.description,
      kind: cardPayment ? "transfer" : row.kind === "income" ? "income" : "expense",
      amount: row.grossAmount ?? row.amount,
      currency: row.currency, recurrence: "once", amountMode: "fixed",
      accountId: cardPayment ? null : row.accountId,
      fromAccountId: cardPayment ? fundingAccountId : null,
      toAccountId: cardPayment ? row.creditAccountId || row.toAccountId : null,
      scheduledRowId: row.id,
    } });
  }
  const removePlanEntry = (entry) => {
    const belongsToEntry = (row) =>
      row.rowId === `entry:${entry.id}` || row.rowId.startsWith(`entry:${entry.id}:`);
    return savePlan({
      ...plan,
      entries: plan.entries.filter((item) => item.id !== entry.id),
      rowOverrides: (plan.rowOverrides || []).filter((row) => !belongsToEntry(row)),
      completedRows: (plan.completedRows || []).filter((row) => !belongsToEntry(row)),
    });
  };

  async function savePlanOccurrence(override) {
    const target = document.plans.find((item) => item.id === modal?.planId);
    if (!target) return;
    const { recordNow, ...changes } = override;
    await savePlan({
      ...target,
      rowOverrides: [
        ...(target.rowOverrides || []).filter(
          (item) => item.rowId !== override.rowId,
        ),
        changes,
      ],
      completedRows: modal?.row?.kind === "conversion" && !recordNow
        ? target.completedRows || []
        : (target.completedRows || []).filter(
          (item) => item.rowId !== override.rowId,
        ).concat(recordNow ? [{ rowId: override.rowId, completedAt: new Date().toISOString() }] : []),
    });
  }

  async function resetPlanOccurrence(row) {
    const target = document.plans.find(
      (item) => item.id === (modal?.planId || plan?.id),
    );
    if (!target || busy) return;
    await savePlan({
      ...target,
      rowOverrides: (target.rowOverrides || []).filter(
        (item) => item.rowId !== row.id,
      ),
      completedRows: row.kind === "conversion" ? target.completedRows || [] : (target.completedRows || []).filter(
        (item) => item.rowId !== row.id,
      ),
    });
  }

  async function loadExample() {
    const monthly = [
      ["Google", 2, "USD", 18, "US Bank Credit"],
      ["Discord", 10, "USD", 6, "US Bank Credit"],
      ["ChatGPT", 20, "USD", 29, "US Bank Credit"],
      ["Railway (webapp)", 30, "USD", 4, "US Bank Credit"],
      ["Spotify", 169, "PHP", 28, "RCBC Gold Flex"],
      ["Globe", 1500, "PHP", 11, "RCBC Gold Flex"],
      ["Converge", 2500, "PHP", 28, "Cash"],
      ["House", 37800, "PHP", null, "Cash"],
    ].map(([name, value, currency, dueDay, paymentMethod]) => ({
      id: uid(),
      name,
      amount: value,
      currency,
      cadence: "monthly",
      dueDay,
      dueMonths: [],
      paymentMethod,
      isAutopay: paymentMethod !== "Cash",
    }));
    const annual = [
      ["Microsoft", 100, "USD", 9, [9], "US Bank Credit"],
      ["Namecheap (Domain)", 20, "USD", 4, [6], "US Bank Credit"],
      ["Car", 31500, "PHP", null, [3, 9], "Cash"],
      ["Venture X", 395, "USD", null, [11], "Venture X"],
    ].map(([name, value, currency, dueDay, dueMonths, paymentMethod]) => ({
      id: uid(),
      name,
      amount: value,
      currency,
      cadence: "annual",
      dueDay,
      dueMonths,
      paymentMethod,
      isAutopay: paymentMethod !== "Cash",
    }));
    await save(
      {
        ...document,
        bills: [...monthly, ...annual],
        allocations: [
          ...document.allocations,
          {
            id: uid(),
            name: "Savings",
            amount: 500,
            currency: "USD",
            kind: "savings",
          },
        ],
      },
      "Example bills added. You can edit every amount and date.",
    );
  }

  const referenceRate = <>
    <div className="fp-rate-bar">
      <div>
        <span className={`fp-live-dot ${state.exchangeRate.stale ? "fp-stale" : ""}`} />
        <strong>1 USD = {rateMoney(rate)}</strong>
        <span>{state.exchangeRate.stale ? "Fallback reference rate" : "Latest reference rate"}
          {state.exchangeRate.date ? ` · ${formatDate(state.exchangeRate.date)}` : ""}
        </span>
      </div>
      <Button variant="text" icon="refresh" disabled={refreshing} onClick={() => refreshRate()}>
        {refreshing ? "Refreshing…" : "Refresh rate"}
      </Button>
    </div>
    {state.exchangeRate.stale && <p className="fp-rate-warning">
      {state.exchangeRate.error || "The rate provider is unavailable. Conversions use the last available rate."}
    </p>}
  </>;

  return (
    <div className="fp-app" data-view={tab}>
      <a className="fp-skip-link" href="#finance-main">Skip to main content</a>
      <aside className="fp-sidebar">
        <a
          className="fp-brand"
          href="/finance"
          aria-label="Personal Finance overview"
        >
          <span>
            <Icon name="wallet" size={24} />
          </span>
          <div>Personal Finance<span>PRIVATE WORKSPACE</span></div>
        </a>
        <nav aria-label="Finance navigation">
          {NAV.map((item) => (
            <div className="fp-nav-item" key={item.id}>
              {item.group && <p className="fp-nav-label">{item.group}</p>}
              <button
                type="button"
                aria-current={tab === item.id ? "page" : undefined}
                className={tab === item.id ? "active" : ""}
                onClick={() => navigate(item.id)}
              >
                <Icon name={item.icon} />
                <span className="fp-nav-copy"><span>{item.label}</span><small>{item.description}</small></span>
              </button>
            </div>
          ))}
        </nav>
        <div className="fp-sidebar-bottom">
          <FinanceInstall />
          <div className="fp-private">
            <Icon name="lock" size={15} />
            <span>Just for you. Always private.</span>
          </div>
          <div className="fp-owner">
            <span className="fp-avatar">LB</span>
            <div>
              <strong>Personal workspace</strong>
              <small>Owner access only</small>
            </div>
            <Button
              icon="exit"
              className="fp-icon-button"
              aria-label="Sign out"
              onClick={() => signOut({ callbackUrl: "/finance/login" })}
            />
          </div>
          <a className="fp-back-link" href="/">
            <Icon name="globe" size={16} /> Back to portfolio
          </a>
        </div>
      </aside>
      <div className="fp-main">
        <header className="fp-topbar">
          <details className="fp-mobile-menu" onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.currentTarget.removeAttribute("open");
              event.currentTarget.querySelector("summary").focus();
            }
          }}>
            <summary aria-label={`Navigate finance: ${activeNav.label}`}><Icon name="menu" size={20} /><span>{activeNav.label}</span></summary>
            <nav aria-label="Mobile finance navigation">
              {NAV.map((item) => (
                <div key={item.id}>
                  {item.group && <p>{item.group}</p>}
                  <button type="button" aria-current={tab === item.id ? "page" : undefined}
                    onClick={(event) => {
                      navigate(item.id);
                      const menu = event.currentTarget.closest("details");
                      menu.removeAttribute("open");
                      menu.querySelector("summary").focus();
                    }}>
                    <Icon name={item.icon} size={20} /><span>{item.label}</span>
                  </button>
                </div>
              ))}
            </nav>
          </details>
          <span className="fp-breadcrumb">
            <span className="fp-breadcrumb-prefix">My workspace /</span>{" "}
            <strong>{activeNav.label}</strong>
          </span>
          <div>
            {tab !== "plans" && <Button
              icon="plus"
              className="fp-quick-add"
              onClick={() => open({ type: "transaction" })}
              disabled={!activity.configured}
            >
              <span className="fp-quick-label-desktop">Add transaction</span>
              <span className="fp-quick-label-mobile">Quick add</span>
            </Button>}
            <span className="fp-private-badge">
              <Icon name="lock" size={12} /> Private
            </span>
            <Button
              icon="exit"
              className="fp-icon-button fp-mobile-signout"
              aria-label="Sign out"
              onClick={() => signOut({ callbackUrl: "/finance/login" })}
            />
            <span className="fp-topbar-date">
              {formatDate(today, {
                month: "short",
                day: "numeric",
                year: "numeric",
              })}
            </span>
          </div>
        </header>
        <main className="fp-content" id="finance-main" tabIndex={-1}>
          {tab !== "plans" && <div className="fp-page-heading">
            <div>
              <p className="fp-eyebrow">{tab === "plans" || tab === "spending" || tab === "bills" ? "PLAN WITH CONFIDENCE" : "YOUR PERSONAL WORKSPACE"}</p>
              <h1>{pageCopy[0]}</h1>
              <p>{pageCopy[1]}</p>
            </div>
            {tab === "bills" ? (
              <Button
                icon="plus"
                variant="primary"
                onClick={() => open({ type: "bill" })}
              >
                Add bill
              </Button>
            ) : tab === "spending" ? (
              <Button icon="plus" variant="primary" onClick={() => open({ type: "allocation" })} disabled={!state.configured}>
                Add allocation
              </Button>
            ) : (
              <span className="fp-heading-icon">
                <Icon name={activeNav.icon} size={28} />
              </span>
            )}
          </div>}
          {!state.configured && (
            <div className="fp-alert fp-alert-warning" role="status">
              <strong>Storage isn’t connected yet.</strong>{" "}
              {state.warning ||
                "Connect your finance MySQL database to save across devices."}{" "}
              Saving needs the database.
            </div>
          )}
          {error && !modal && (
            <div className="fp-alert fp-alert-error" role="alert">
              {error}
              <Button variant="text" onClick={() => window.location.reload()}>
                Reload data
              </Button>
            </div>
          )}
          {tab !== "plans" && referenceRate}

          {["home", "transactions", "accounts"].includes(tab) && (
            <>
              <div className="fp-workspace-toolbar">
                <div className="fp-data-controls">
                  {tab !== "accounts" && (
                    <Field label="Month">
                      <input
                        type="month"
                        min="1900-01"
                        max="2200-12"
                        value={selectedMonth}
                        onChange={(event) => changeMonth(event.target.value)}
                      />
                    </Field>
                  )}
                  <div className="fp-currency-control">
                    <span>Display currency</span>
                    <div className="fp-display-currency" role="group" aria-label="Display currency">
                      {["USD", "PHP"].map((currency) => (
                        <button
                          key={currency}
                          type="button"
                          aria-pressed={displayCurrency === currency}
                          onClick={() => setDisplayCurrency(currency)}
                        >
                          {currency}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
                <Button
                  icon="refresh"
                  onClick={() => refreshActivity(true)}
                  disabled={activityLoading || bankRefreshing}
                >
                  {activityLoading || bankRefreshing ? "Refreshing…" : "Refresh activity"}
                </Button>
              </div>
              {hasBankConnections && (
                <p className="fp-inline-note" role="status">
                  {bankRefreshing
                    ? "Syncing connected banks and importing available transactions…"
                    : "Connected banks sync on open, when you return, and every five minutes. New charges appear when the bank makes them available to the connection."}
                </p>
              )}
              {activity.warning && (
                <div className="fp-alert fp-alert-warning" role="status">
                  {activity.warning}
                </div>
              )}
              {(activityError || bankRefreshError) && (
                <div className="fp-alert fp-alert-error" role="alert">
                  {activityError || bankRefreshError}
                  <Button variant="text" onClick={() => refreshActivity(true)} disabled={activityLoading || bankRefreshing}>
                    Try again
                  </Button>
                </div>
              )}
            </>
          )}
          {tab === "home" && (
            <div aria-busy={activityLoading}>
              {selectedMonth !== activity.month ? (
                <div className="fp-card fp-loading-state" role="status">
                  {activityLoading
                    ? "Loading your overview…"
                    : "Your overview could not be refreshed. Try again above."}
                </div>
              ) : (
                <>
                  <FinanceOverview
                    document={document}
                    activity={activity}
                    rate={rate}
                    month={selectedMonth}
                    currency={displayCurrency}
                    today={today}
                    onAddTransaction={() => open({ type: "transaction" })}
                    onNavigate={navigate}
                  />
                  <AccountAllocationSummary
                    allocations={accountAllocations}
                    accounts={accounts}
                    onNavigate={navigate}
                  />
                </>
              )}
            </div>
          )}
          {tab === "transactions" && (
            <div aria-busy={activityLoading}>
              {selectedMonth !== activity.month ? (
                <div className="fp-card fp-loading-state" role="status">
                  {activityLoading
                    ? "Loading transactions…"
                    : "Your transactions could not be refreshed. Try again above."}
                </div>
              ) : (
                <TransactionsPanel
                  activity={activity}
                  month={selectedMonth}
                  currency={displayCurrency}
                  rate={rate}
                  onAdd={() => open({ type: "transaction" })}
                  onEdit={(transaction) =>
                    open({ type: "transaction", transaction })
                  }
                  onDelete={(row) => open({ type: "deleteTransaction", row })}
                  onReviewPlan={() => navigate("plans")}
                />
              )}
            </div>
          )}
          {tab === "accounts" && (
            <BankAccountsPanel
              activity={activity}
              document={document}
              today={today}
              accountAllocations={accountAllocations}
              pendingBankPayments={pendingBankPayments}
              rate={rate}
              currency={displayCurrency}
              busy={busy}
              onAction={performAction}
              onRefresh={async () => {
                const [loaded, response] = await Promise.all([
                  loadActivity(),
                  fetch("/api/finance/planner", { cache: "no-store" }),
                ]);
                if (!loaded || !response.ok)
                  throw new Error(
                    "Your connection was saved, but account data could not be refreshed. Use Refresh activity to try again.",
                  );
                const result = await response.json();
                if (!result.configured)
                  throw new Error(
                    result.warning ||
                      "The planner is temporarily unavailable. Keeping the last loaded data. Try refreshing again.",
                  );
                setState((current) => result.revision >= current.revision ? result : current);
              }}
              onNotice={setNotice}
              onError={setError}
              onReviewPlan={() => navigate("plans")}
              onPlanCardPayment={(account) => open({ type: "entry", entry: {
                ...createFinanceCardPaymentDraft(account, { document, accounts, today }), id: uid(),
              } })}
            />
          )}
          {tab === "settings" && (
            <div className="fp-settings-grid">
              <section className="fp-card fp-salary-card">
                <div className="fp-card-heading">
                  <div>
                    <span className="fp-panel-icon"><Icon name="wallet" size={20} /></span>
                    <h2>Your monthly salary</h2>
                  </div>
                  <span className="fp-label-pill">USD ⇄ PHP</span>
                </div>
                <p className="fp-card-intro">
                  Your salary drives spending plans and budget forecasts.
                  Recorded income on the overview comes from transactions.
                </p>
                <SalaryEditor
                  salary={document.salary}
                  accounts={accounts}
                  rate={rate}
                  busy={busy}
                  configured={state.configured}
                  onSave={(salary) =>
                    save(
                      { ...document, salary },
                      "Salary and forecast settings updated.",
                    )
                  }
                />
              </section>
              <section className="fp-card fp-settings-notes">
                <h2>One place to plan. One place to track.</h2>
                <p>
                  Bills, spending allocations, and budget plans describe what
                  you expect. One-time transactions and bank imports show what
                  actually happened.
                </p>
                <p>
                  Reference rates update automatically. USD and PHP totals use
                  the same rate so your charts and plans stay consistent.
                </p>
                <Button icon="bank" onClick={() => navigate("accounts")}>
                  Manage bank connections
                </Button>
                <div className="fp-settings-links" aria-label="Related finance settings">
                  <Button icon="receipt" onClick={() => navigate("bills")}>
                    <span>Manage your bills<small>Due dates, payment accounts & annual reserves</small></span>
                  </Button>
                  <Button icon="chart" onClick={() => navigate("spending")}>
                    <span>Review your spending plan<small>Set aside money for each payday</small></span>
                  </Button>
                  <Button icon="calendar" onClick={() => navigate("plans")}>
                    <span>Open your live planner<small>See how your upcoming balances change</small></span>
                  </Button>
                </div>
                {!document.bills.length && (
                  <div className="fp-settings-example">
                    <h3>Start with your workbook</h3>
                    <p>
                      Add editable bills from your original workbook, then
                      adjust the details to your current needs.
                    </p>
                    <Button onClick={() => open({ type: "example" })}>
                      Use workbook example
                    </Button>
                  </div>
                )}
              </section>
            </div>
          )}

          {tab === "bills" && (
            <>
              <section className="fp-card">
                <div className="fp-card-heading fp-bill-heading">
                  <div className="fp-segmented" aria-label="Bill frequency">
                    {[
                      ["monthly", "Monthly"],
                      ["payday", "Every payday"],
                      ["annual", "Annual"],
                    ].map(([item, label]) => (
                      <button
                        key={item}
                        className={cadence === item ? "active" : ""}
                        aria-pressed={cadence === item}
                        onClick={() => setCadence(item)}
                      >
                        {label}
                        <span>
                          {
                            document.bills.filter(
                              (bill) => bill.cadence === item,
                            ).length
                          }
                        </span>
                      </button>
                    ))}
                  </div>
                  <div className="fp-currency-legend">
                    <span>
                      <i className="fp-dot fp-dot-usd" /> Paid in USD
                    </span>
                    <span>
                      <i className="fp-dot fp-dot-php" /> Paid in PHP
                    </span>
                  </div>
                </div>
                <BillsTable
                  bills={document.bills.filter(
                    (bill) => bill.cadence === cadence,
                  )}
                  cadence={cadence}
                  summary={summary}
                  rate={rate}
                  salary={document.salary}
                  asOf={today}
                  accounts={accounts}
                  onAdd={() => open({ type: "bill" })}
                  onEdit={(bill) => open({ type: "bill", bill })}
                  onDelete={(row) =>
                    open({ type: "delete", collection: "bills", row })
                  }
                />
                {cadence === "monthly" &&
                  summary.paydayBillsUsd + summary.paydayBillsPhp > 0 && (
                    <p className="fp-inline-note">
                      Payday bills appear as a monthly average here. Their full
                      payment is due on each salary payday, including months
                      with three paydays on a biweekly schedule.
                    </p>
                  )}
              </section>
              <div className="fp-bills-bottom">
                <div className="fp-info-card">
                  <span>
                    <Icon name="calendar" />
                  </span>
                  <div>
                    <h3>A head start on annual bills</h3>
                    <p>
                      {summary.annualImmediateUsd > 0 ||
                      summary.annualImmediatePhp > 0 ? (
                        <>
                          Annual payments need{" "}
                          <strong>
                            {fundingMoney(
                              summary.annualImmediateUsd,
                              summary.annualImmediatePhp,
                            )}
                          </strong>{" "}
                          before the next eligible payday. Review the spending
                          plan breakdown and dated budget flows.
                        </>
                      ) : summary.annualPerPeriodUsd > 0 ||
                        summary.annualPerPeriodPhp > 0 ? (
                        <>
                          Set aside{" "}
                          <strong>
                            {fundingMoney(
                              summary.annualPerPeriodUsd,
                              summary.annualPerPeriodPhp,
                            )}
                          </strong>{" "}
                          each payday toward upcoming payments. Its monthly
                          equivalent is{" "}
                          <strong>{money(summary.annualMonthlyUsd)}</strong>,
                          included in monthly commitments. Your full annual
                          balance still to fund is{" "}
                          <strong>{money(summary.annualRemainingUsd)}</strong>
                          after saved balances.
                        </>
                      ) : summary.annualRemainingUsd > 0 ? (
                        <>
                          Your next annual payments are funded. Contributions
                          resume after those payments use the reserve.
                        </>
                      ) : summary.annualUsd > 0 ? (
                        <>
                          Your annual bills are fully funded. No additional
                          monthly set-aside is needed until a payment uses those
                          savings.
                        </>
                      ) : (
                        <>
                          Add annual bills and any amount already saved to
                          calculate your monthly set-aside.
                        </>
                      )}
                    </p>
                  </div>
                </div>
                <div className="fp-bill-remaining">
                  <span>Monthly salary − all monthly commitments</span>
                  <strong
                    className={
                      summary.monthlyRemainingUsd < 0 ? "fp-negative" : ""
                    }
                  >
                    {money(summary.monthlyRemainingUsd)}
                  </strong>
                  <small>
                    {money(summary.monthlyRemainingPhp, "PHP")} remaining
                  </small>
                </div>
              </div>
            </>
          )}

          {tab === "spending" && (
            <>
              <div className="fp-payday-snapshot" aria-label="Payday summary">
                <div>
                  <span>Income each payday</span>
                  <strong>{money(summary.incomePerPeriodUsd)}</strong>
                  <small>{isBiweekly ? "Every 2 weeks · 26 paydays a year" : "Twice a month · 24 paydays a year"}</small>
                </div>
                <div>
                  <span>Bills & allocations</span>
                  <strong>{money(summary.incomePerPeriodUsd - summary.unallocatedPerPeriodUsd)}</strong>
                  <small>Including annual bill contributions</small>
                </div>
                <div className={summary.unallocatedPerPeriodUsd < 0 ? "fp-payday-over-budget" : "fp-payday-available"}>
                  <span>Left to spend each payday</span>
                  <strong>{money(summary.unallocatedPerPeriodUsd)}</strong>
                  <small>{summary.unallocatedPerPeriodUsd < 0 ? "Review your bills or allocations" : "After your planned commitments"}</small>
                </div>
              </div>
              <div className="fp-spending-layout">
                <section className="fp-card fp-spending-card">
                  <div className="fp-card-heading">
                    <div>
                      <span className="fp-panel-icon"><Icon name="chart" size={20} /></span>
                      <h2>
                        {isBiweekly ? "Biweekly" : "Twice-monthly"} spending plan
                      </h2>
                    </div>
                    <span className="fp-label-pill">All totals in USD</span>
                  </div>
                  <SpendingTable
                    document={document}
                    accounts={accounts}
                    summary={summary}
                    rate={rate}
                    onAdd={() => open({ type: "allocation" })}
                    onEdit={(row) => open({ type: "allocation", row })}
                    onDelete={(row) =>
                      open({ type: "delete", collection: "allocations", row })
                    }
                  />
                </section>
                <aside className="fp-spending-notes">
                  <div className="fp-info-card">
                    <span>
                      <Icon name="chart" />
                    </span>
                    <div>
                      <h3>Built around your payday</h3>
                      <p>
                        {isBiweekly
                          ? "Your monthly salary and bills are annualized, then divided across 26 pay periods."
                          : "Your monthly salary and bills are split across 2 pay periods each month (24 per year)."}{" "}
                        Every-payday bills use the full amount you enter on each
                        payday.
                      </p>
                      <Button variant="text" onClick={() => navigate("settings")}>Change pay frequency</Button>
                    </div>
                  </div>
                  <div className="fp-info-card">
                    <span>
                      <Icon name="globe" />
                    </span>
                    <div>
                      <h3>Two currencies, one clear total</h3>
                      <details className="fp-spending-explanation">
                        <summary>How annual contributions work</summary>
                        <p>
                        PHP bills are converted at {rateMoney(rate)} per dollar.
                        Annual set-asides use only the amount still to fund after
                        your saved balances for the next payment, divided across
                        the salary paydays left before it is due. Meeting today’s
                        savings target keeps you on track; contributions continue
                        until the next payment is funded. The annual row shows the
                        monthly total, with the payday deduction underneath.
                        Remaining funds use the payday deduction.
                        </p>
                      </details>
                    </div>
                  </div>
                  <div className="fp-mini-summary">
                    <span>Allocated each payday</span>
                    <strong>
                      {money(
                        summary.incomePerPeriodUsd -
                          summary.unallocatedPerPeriodUsd,
                      )}
                    </strong>
                    <div className="fp-progress">
                      <span
                        style={{
                          width: `${Math.max(0, Math.min(100, summary.incomePerPeriodUsd ? ((summary.incomePerPeriodUsd - summary.unallocatedPerPeriodUsd) / summary.incomePerPeriodUsd) * 100 : 0))}%`,
                        }}
                      />
                    </div>
                    <small>
                      {summary.unallocatedPerPeriodUsd < 0
                        ? "Your plan exceeds your income. Adjust bills or allocations."
                        : `${money(summary.unallocatedPerPeriodUsd)} available for everything else.`}
                    </small>
                  </div>
                </aside>
              </div>
            </>
          )}

          {tab === "plans" && (
            <section className="fp-live-workspace" aria-label="Live planner">
              <section className="fp-card fp-live-transactions" aria-label="Planner transactions">
                <div className="fp-live-section-heading">
                  <div><h1>{pageCopy[0]}</h1><p>Transactions & payments · Planned rows show estimates.</p></div>
                </div>
                {planWaitingForRecords && <div className="fp-loading-state" role="status">{planActivityError
                  ? "Refresh transactions to show balances for the current date." : "Loading transactions for these dates…"}</div>}
                <Ledger today={today} plan={plan} accounts={accounts} rows={planWaitingForRecords ? [] : visiblePlanRows}
                  viewKey={`${plannerRange.startDate}:${plannerRange.endDate}`}
                  loading={planWaitingForRecords || planActivityLoading} inlineTimeline
                  onAddTransaction={() => open({ type: "entry" })} addTransactionDisabled={!state.configured}
                  busy={busy} onToggleComplete={togglePlanCompletion} onRecord={recordScheduledRow}
                  onEditOccurrence={(row) => open({ type: "occurrence", row, planId: plan.id })}
                  onResetOccurrence={resetPlanOccurrence}
                  onMoveRow={movePlanRow}
                  onEdit={(entry) => open({ type: "entry", entry })}
                  onDelete={(row) => open({ type: "deleteEntry", row })}>
                  <FinancePlannerRange compact range={plannerRange} today={today} minDate={plannerStartDate} onChange={changePlannerRange} loading={planActivityLoading} />
                </Ledger>
              </section>
              <div className="fp-live-toolbar">
                <div className="fp-live-sync" role="status">
                  <span className={`fp-live-dot${bankRefreshing ? " fp-live-dot-busy" : ""}`} />
                  {bankRefreshing ? "Updating account balances…" : !activity.configured ? "Account data unavailable"
                    : !accounts.length ? "Add or connect an account to see balances"
                      : bankRefreshError ? "Showing last available balances"
                        : accounts.some((account) => account.isLinked) ? "Bank and planner balances loaded" : "Manual balances follow your planner"}
                  {bankRefreshedAt && <small>Checked {new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" }).format(new Date(bankRefreshedAt))}</small>}
                </div>
                <div className="fp-button-row">
                  <Button icon="refresh" disabled={bankRefreshing || !activity.configured} onClick={() => refreshPlanBanks(true)}>
                    {bankRefreshing ? "Refreshing…" : "Refresh"}
                  </Button>
                  <Button icon="settings" onClick={() => open({ type: "plan", plan })}>Planner settings</Button>
                </div>
              </div>
              {(bankRefreshError || planActivityError) && <div className="fp-alert fp-alert-warning" role="status">
                {bankRefreshError || planActivityError} Showing the last available data.
                <Button variant="text" onClick={() => refreshPlanBanks(true)}>Try again</Button>
              </div>}
              {planRecordsMatch && planActivity?.warning && !planActivityError && <div className="fp-alert fp-alert-warning" role="status">{planActivity.warning}</div>}
              {planRecordsMatch && planActivity?.matchingWarning && !planActivityError && <div className="fp-alert fp-alert-warning" role="status">{planActivity.matchingWarning}</div>}
              <FinancePlannerAnalytics analytics={plannerAnalytics} loading={planWaitingForRecords || planActivityLoading} onReviewAccounts={() => navigate("accounts")} />
              <div className="fp-live-reference-rate">{referenceRate}</div>
              <div className="fp-live-support">
                {recurringEntries.length > 0 && <details className="fp-plan-recurring-entries">
                  <summary>Repeating transactions <span>{recurringEntries.length}</span></summary>
                  <ul>{recurringEntries.map((entry) => <li key={entry.id}>
                    <div><strong>{entry.description}</strong><small>{recurringEntryLabel(entry.recurrence)} · {money(entry.amount, entry.currency)}</small></div>
                    <div className="fp-button-row">
                      <Button disabled={busy || !state.configured} aria-label={`Edit recurring entry: ${entry.description}`} onClick={() => open({ type: "entry", entry })}>Edit series</Button>
                      <Button disabled={busy || !state.configured} aria-label={`Delete recurring entry: ${entry.description}`} onClick={() => open({ type: "deleteEntry", row: entry })}>Delete series</Button>
                    </div>
                  </li>)}</ul>
                </details>}
                <details className="fp-live-setup"><summary>Payment setup & details</summary>
                  <FinanceCreditCardDuesNotice accounts={accounts} obligations={creditCardObligations} plan={projectionPlan}
                    onReviewAccounts={() => navigate("accounts")} onEditPlan={() => open({ type: "plan", plan })}
                    onChangeRange={(next) => { try { changePlannerRange(next); } catch (reason) { setError(reason.message); } }}
                    paymentHistoryWarning={planRecordsMatch ? planActivity?.creditCardPaymentWarning : ""} />
                  {undated.length > 0 && <p className="fp-plan-warning">{undated.map((bill) => bill.name).join(", ")} {undated.length === 1 ? "needs a due date" : "need due dates"} to appear in the projection. <button onClick={() => navigate("bills")}>Edit bills</button></p>}
                  <p className="fp-inline-note">Balances refresh when you open this planner, return to it, and every five minutes while visible. Manual accounts follow planner activity through today. Linked accounts follow recorded transactions and bank imports. Future payments stay projected.</p>
                </details>
              </div>
            </section>
          )}
          <footer className="fp-footer">
            <a className="fp-mobile-back" href="/">
              ← Back to portfolio
            </a>
            <span>
              <Icon name="lock" size={12} /> Your personal finance space
            </span>
            <span>
              USD & PHP · Reference rates{" "}
              {state.exchangeRate.source
                ? `via ${state.exchangeRate.source}`
                : "pending"}
            </span>
          </footer>
        </main>
      </div>
      {notice && (
        <div className="fp-toast" role="status">
          <Icon name="check" size={17} />
          {notice}
        </div>
      )}
      {modal && (
        <Modal
          title={
            modal.type === "transaction"
              ? modal.transaction
                ? "Edit transaction"
                : "Quick add transaction"
              : modal.type === "deleteTransaction"
                ? "Delete this transaction?"
                : modal.type === "bill"
                  ? modal.bill
                    ? "Edit bill"
                    : cadence === "payday"
                      ? "Add payday bill"
                      : `Add ${cadence} bill`
                  : modal.type === "allocation"
                    ? modal.row
                      ? "Edit allocation"
                      : "Add an allocation"
                    : modal.type === "plan"
                      ? "Planner settings"
                      : modal.type === "occurrence"
                        ? "Edit this plan occurrence"
                        : modal.type === "entry"
                          ? modal.entry
                            ? modal.entry.recurrence && modal.entry.recurrence !== "once"
                              ? "Edit recurring entry"
                              : "Edit entry"
                            : "Add a plan entry"
                          : modal.type === "example"
                            ? "Start with your workbook"
                            : "Delete this item?"
          }
          onClose={() => setModal(null)}
          busy={busy}
        >
          {error && (
            <div className="fp-alert fp-alert-error" role="alert">
              {error}
            </div>
          )}
          {modal.type === "transaction" && (
            <QuickTransactionForm
              transaction={modal.transaction}
              accounts={activity.accounts}
              categories={activity.categories}
              rate={rate}
              onSave={saveTransaction}
              busy={busy}
              disabled={!activity.configured}
            />
          )}
          {modal.type === "deleteTransaction" && (
            <div className="fp-form">
              <p>
                Delete{" "}
                <strong>{modal.row.merchant || modal.row.category}</strong> for{" "}
                <strong>{money(modal.row.amount, modal.row.currency)}</strong>?
                Your recorded totals and any manually tracked account balance
                will update. This cannot be undone.
              </p>
              <div className="fp-button-row">
                <Button onClick={() => setModal(null)}>Keep it</Button>
                <Button
                  variant="danger"
                  disabled={busy || !activity.configured}
                  onClick={() => deleteTransaction(modal.row)}
                >
                  {busy ? "Deleting…" : "Delete transaction"}
                </Button>
              </div>
            </div>
          )}
          {!(
            modal.type === "transaction" || modal.type === "deleteTransaction"
          ) &&
            !state.configured && (
              <div className="fp-alert fp-alert-warning">
                Database storage is required to save changes. Connect MySQL
                using the setup in README.md.
              </div>
            )}
          {modal.type === "bill" && (
            <BillForm
              bill={modal.bill}
              cadence={cadence}
              rate={rate}
              salary={document.salary}
              asOf={today}
              accounts={accounts}
              onSave={saveBill}
              busy={busy}
              disabled={!state.configured}
            />
          )}
          {modal.type === "allocation" && (
            <AllocationForm
              row={modal.row}
              accounts={accounts}
              salary={document.salary}
              onSave={saveAllocation}
              busy={busy}
              disabled={!state.configured}
            />
          )}
          {modal.type === "plan" && (
            <PlanForm
              plan={modal.plan}
              document={document}
              accounts={accounts}
              onSave={savePlan}
              refreshingAccounts={bankRefreshing}
              accountRefreshError={bankRefreshError}
              onRefreshAccounts={() => refreshPlanBanks(true)}
              busy={busy}
              disabled={!state.configured}
            />
          )}
          {modal.type === "entry" && (
            <EntryForm
              entry={modal.entry}
              plan={plan}
              accounts={accounts}
              salary={document.salary}
              onSave={saveEntry}
              busy={busy}
              disabled={!state.configured}
              rate={rate}
              today={today}
              manualAccountsFromPlanner
              completed={Boolean(modal.recording || (modal.entry && plan.completedRows?.some((row) => row.rowId === `entry:${modal.entry.id}`)))}
            />
          )}
          {modal.type === "occurrence" && (
            <PlanOccurrenceForm
              row={modal.row}
              plan={document.plans.find((item) => item.id === modal.planId)}
              onSave={savePlanOccurrence}
              onReset={resetPlanOccurrence}
              busy={busy}
              disabled={!state.configured}
              recording={Boolean(modal.recording)}
              today={today}
            />
          )}
          {(modal.type === "delete" || modal.type === "deleteEntry") && (
            <div className="fp-form">
              <p>
                Remove{" "}
                <strong>{modal.row?.name || modal.row?.description}</strong>?{" "}
                {modal.collection === "bills"
                  ? "It will also be removed from every budget forecast."
                  : modal.collection === "plans"
                    ? "Recorded account transactions remain in your history."
                  : modal.type === "deleteEntry" && modal.row?.recurrence && modal.row.recurrence !== "once"
                    ? "All occurrences of this recurring entry will be removed from this plan, including their recorded manual transactions. Imported bank transactions stay in your history."
                  : modal.type === "deleteEntry"
                    ? "Its recorded manual transactions will be removed from accounts. Imported bank transactions stay in your history."
                  : "This cannot be undone."}
              </p>
              <div className="fp-button-row">
                <Button onClick={() => setModal(null)}>Keep it</Button>
                <Button
                  variant="danger"
                  disabled={busy || !state.configured}
                  onClick={() =>
                    modal.type === "deleteEntry"
                      ? removePlanEntry(modal.row)
                      : save(
                          {
                            ...document,
                            [modal.collection]: document[
                              modal.collection
                            ].filter((item) => item.id !== modal.row.id),
                          },
                          "Item deleted.",
                        )
                  }
                >
                  {busy ? "Deleting…" : "Delete"}
                </Button>
              </div>
            </div>
          )}
          {modal.type === "example" && (
            <div className="fp-form">
              <p>
                Add the monthly and annual bills from your screenshots, plus a
                $500 savings allocation. Amounts will use the current exchange
                rate.
              </p>
              <p className="fp-inline-note">
                House, Car, and Venture X need a specific due day before they
                can appear in dated budget plans. You can edit every example
                after adding it.
              </p>
              <Button
                variant="primary"
                disabled={
                  busy || !state.configured || document.bills.length > 0
                }
                onClick={loadExample}
              >
                {busy ? "Adding…" : "Add example bills"}
              </Button>
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}
