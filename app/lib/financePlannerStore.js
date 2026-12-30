import mysql from "mysql2/promise";
import { ensureFinanceSchema, FINANCE_ACCOUNT_TYPES } from "./financeStore.js";
import { financePlanPendingMovementSql, freezeFinancePlanRestartHistory, synchronizeFinancePlanPostings } from "./financePlanPostings.mjs";
import { entryOccurrences } from "./financePlanner.mjs";
import { mapFinanceActivityAccount } from "./financeActivity.mjs";
import { capturePlanAccountOpenings, planOpeningAccountIds } from "./financePlanOpening.mjs";
import { ensurePrimaryFinancePlanner } from "./financePrimaryPlanner.mjs";
import { createRestartedFinancePlanner } from "./financePlannerRestart.mjs";

const MAX_BYTES = 1_000_000;
const RATE_CACHE_MS = 60 * 60 * 1000;
const MAX_AMOUNT = 999_999_999;
const DAY_MS = 86_400_000;
const PLAN_ACCOUNT_LINKS = [
  ["availableUsdAccountId", "Available USD account", "USD"],
  ["availablePhpAccountId", "Available PHP account", "PHP"],
  ["annualReserveUsdAccountId", "Annual reserve USD account", "USD"],
  ["annualReservePhpAccountId", "Annual reserve PHP account", "PHP"],
  ["savingsUsdAccountId", "Savings USD account", "USD"],
  ["savingsPhpAccountId", "Savings PHP account", "PHP"],
];
let pool;
let schemaPromise;
let rateCache;
let rateRequest;
let lastRateAttempt = 0;

function plannerError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function databaseUrl() {
  return (
    process.env.FINANCE_DATABASE_URL ||
    process.env.DATABASE_URL ||
    process.env.MYSQL_URL ||
    process.env.MYSQL_PUBLIC_URL ||
    ""
  );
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

export function createDefaultFinancePlanner() {
  return ensurePrimaryFinancePlanner({
    salary: {
      amount: 0,
      currency: "USD",
      payFrequency: "biweekly",
      firstPayDate: today(),
      accountId: null,
    },
    bills: [],
    allocations: [],
    plans: [],
  });
}

function object(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw plannerError(`${label} is required.`);
  return value;
}

function text(value, label, max, optional = false) {
  if (typeof value !== "string" || value.length > max)
    throw plannerError(`${label} must be text of at most ${max} characters.`);
  const clean = value.trim();
  if (!optional && !clean) throw plannerError(`${label} is required.`);
  return clean;
}

function amount(value, label, signed = false) {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    Math.abs(value) > MAX_AMOUNT ||
    (!signed && value < 0)
  ) {
    throw plannerError(
      `${label} must be a ${signed ? "valid" : "non-negative"} amount below one billion.`,
    );
  }
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function receivedAmount(value, label) {
  const clean = amount(value, label);
  if (clean <= 0) throw plannerError(`${label} must be a positive amount below one billion.`);
  return clean;
}

function oneOf(value, allowed, label) {
  if (!allowed.includes(value)) throw plannerError(`${label} is invalid.`);
  return value;
}

function date(value, label) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw plannerError(`${label} must be a valid date.`);
  const timestamp = Date.parse(`${value}T00:00:00Z`);
  if (
    !Number.isFinite(timestamp) ||
    new Date(timestamp).toISOString().slice(0, 10) !== value ||
    value < "1900-01-01" ||
    value > "2200-12-31"
  ) {
    throw plannerError(`${label} must be a valid date between 1900 and 2200.`);
  }
  return value;
}

function boolean(value, label) {
  if (typeof value !== "boolean")
    throw plannerError(`${label} must be true or false.`);
  return value;
}

function rows(value, label, max, mapper) {
  if (!Array.isArray(value) || value.length > max)
    throw plannerError(`${label} must contain at most ${max} rows.`);
  const ids = new Set();
  return value.map((item, index) => {
    const entry = object(item, `${label} row ${index + 1}`);
    const id = text(entry.id, `${label} row ID`, 100);
    if (!/^[A-Za-z0-9_-]+$/.test(id) || ids.has(id))
      throw plannerError(
        `${label} row IDs must be unique letters, numbers, dashes or underscores.`,
      );
    ids.add(id);
    return { id, ...mapper(entry, index) };
  });
}

function accountId(value, label = "Account") {
  if (value === undefined || value === null || value === "") return null;
  if (
    (typeof value !== "number" && typeof value !== "string") ||
    !/^\d+$/.test(String(value)) ||
    !Number.isSafeInteger(Number(value)) ||
    Number(value) < 1
  ) {
    throw plannerError(`${label} must be a valid account.`);
  }
  return Number(value);
}

function openingAccounts(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 1000)
    throw plannerError("Choose at most 1000 account opening balances.");
  const seen = new Set();
  return value.map((row) => {
    object(row, "Account opening balance");
    const id = accountId(row.accountId, "Opening balance account");
    if (!id || seen.has(id))
      throw plannerError("Account opening balances must use unique accounts.");
    seen.add(id);
    return {
      accountId: id,
      balance: amount(row.balance, "Account opening balance", true),
    };
  });
}

function plannerRestart(value) {
  if (value === undefined) return undefined;
  object(value, "Planner restart");
  if (value.version !== 1) throw plannerError("Planner restart version is invalid.");
  if (!Number.isSafeInteger(value.transactionId) || value.transactionId < 0)
    throw plannerError("Planner restart transaction must be a valid ledger identifier.");
  if (!Array.isArray(value.balances) || value.balances.length > 1000)
    throw plannerError("Planner restart must contain at most 1000 account balances.");
  const seen = new Set();
  const balances = value.balances.map((row) => {
    object(row, "Planner restart account");
    const id = accountId(row.accountId, "Restart account");
    if (!id || seen.has(id)) throw plannerError("Planner restart accounts must be unique.");
    seen.add(id);
    return { accountId: id,
      currency: oneOf(row.currency, ["USD", "PHP"], "Restart account currency"),
      type: oneOf(row.type, FINANCE_ACCOUNT_TYPES, "Restart account type"),
      balance: row.balance === null ? null : amount(row.balance, "Restart account balance", true) };
  });
  if (!Array.isArray(value.coveredEntryIds) || value.coveredEntryIds.length > 1000)
    throw plannerError("Planner restart must contain at most 1000 covered entries.");
  const coveredEntryIds = [...new Set(value.coveredEntryIds.map((entry) => {
    const id = text(entry, "Restart entry ID", 100);
    if (!/^[A-Za-z0-9_-]+$/.test(id)) throw plannerError("Planner restart entry IDs are invalid.");
    return id;
  }))];
  return { version: 1, date: date(value.date, "Planner restart date"),
    transactionId: value.transactionId, balances, coveredEntryIds };
}

function startingAccounts(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 300)
    throw plannerError("Choose at most 300 live starting balance accounts.");
  const seen = new Set();
  return value.map((row) => {
    object(row, "Live starting balance account");
    const id = accountId(row.accountId, "Starting balance account");
    if (!id || seen.has(id))
      throw plannerError("Starting balances must use unique accounts.");
    seen.add(id);
    if (typeof row.percentage !== "number" || !Number.isFinite(row.percentage) ||
        row.percentage < 0 || row.percentage > 100)
      throw plannerError("Starting balance percentage must be between 0 and 100.");
    return { accountId: id, percentage: Math.round((row.percentage + Number.EPSILON) * 100) / 100 };
  });
}

function planAccountLinks(value) {
  object(value, "Budget column account links");
  const seen = new Set();
  return Object.fromEntries(PLAN_ACCOUNT_LINKS.map(([field, label]) => {
    const id = accountId(value[field], label);
    if (id !== null && seen.has(id))
      throw plannerError("Budget columns must use different accounts.");
    if (id !== null) seen.add(id);
    return [field, id];
  }));
}

function planEntries(value, startDate, endDate, salary, continuous = false) {
  const entries = rows(value, "Plan entries", 1000, (entry) => {
    const entryDate = date(entry.date, "Entry date");
    if (entryDate < startDate || entryDate > endDate)
      throw plannerError("Entry dates must be within the plan's date range.");
    const recurrence = entry.recurrence === undefined
      ? "once"
      : oneOf(entry.recurrence, ["once", "daily", "monthly", "payday"], "Entry recurrence");
    const repeatUntil = recurrence === "once" || entry.repeatUntil == null
      ? null
      : date(entry.repeatUntil, "Entry repeat end date");
    if (repeatUntil !== null && (repeatUntil < entryDate || repeatUntil > endDate))
      throw plannerError("Entry repeat end dates must be on or after the entry start and within the plan's date range.");
    const kind = oneOf(
      entry.kind,
      ["income", "expense", "conversion", "transfer"],
      "Entry kind",
    );
    const amountMode = oneOf(entry.amountMode ?? "fixed", ["fixed", "cardBalance"], "Entry amount mode");
    if (amountMode === "cardBalance" && kind !== "transfer")
      throw plannerError("A live card balance must be a credit card payment transfer.");
    const scheduledRowId = entry.scheduledRowId == null ? null : text(entry.scheduledRowId, "Scheduled payment row", 240);
    if (scheduledRowId !== null) {
      const match = /^(?:salary:(\d{4}-\d{2}-\d{2})|(?:bill|allocation):[A-Za-z0-9_-]{1,100}:(\d{4}-\d{2}-\d{2})|reserve:(?:USD|PHP):(\d{4}-\d{2}-\d{2})|creditCardDue:[1-9]\d{0,15}:(\d{4}-\d{2}-\d{2})|entry:[A-Za-z0-9_-]{1,100}(?::(\d{4}-\d{2}-\d{2}))?)$/.exec(scheduledRowId);
      if (!match) throw plannerError("Choose a valid scheduled payment row.");
      for (const day of match.slice(1).filter(Boolean)) date(day, "Scheduled payment date");
    }
    const fromAccountId = ["conversion", "transfer"].includes(kind)
      ? accountId(entry.fromAccountId, "From account")
      : null;
    const toAccountId = ["conversion", "transfer"].includes(kind)
      ? accountId(entry.toAccountId, "To account")
      : null;
    if (kind === "transfer" && (!fromAccountId || !toAccountId || fromAccountId === toAccountId))
      throw plannerError("Choose two different accounts for a transfer.");
    if (kind === "conversion" &&
        ((fromAccountId === null) !== (toAccountId === null) ||
          (fromAccountId !== null && fromAccountId === toAccountId)))
      throw plannerError("Choose two different conversion accounts, or leave both unassigned.");
    return {
      date: entryDate,
      description: text(entry.description, "Entry description", 160),
      kind,
      ...(entry.amountMode === undefined ? {} : { amountMode }),
      ...(scheduledRowId === null ? {} : { scheduledRowId }),
      recurrence,
      repeatUntil,
      accountId: ["income", "expense"].includes(kind)
        ? accountId(entry.accountId, "Entry account")
        : null,
      fromAccountId,
      toAccountId,
      amount: amount(entry.amount, "Entry amount"),
      ...(kind === "conversion" && entry.receivedAmount != null &&
        !(typeof entry.receivedAmount === "string" && !entry.receivedAmount.trim())
        ? { receivedAmount: receivedAmount(entry.receivedAmount, "Entry received amount") } : {}),
      currency: oneOf(entry.currency, ["USD", "PHP"], "Entry currency"),
    };
  });
  if (continuous) return entries;
  let occurrences = 0;
  for (const entry of entries) {
    occurrences += entryOccurrences(entry, startDate, endDate, salary).length;
    if (occurrences > 10000)
      throw plannerError("A plan can contain at most 10000 entry occurrences. Shorten the schedule or reduce recurring entries.");
  }
  return entries;
}

function rowOverrides(value, startDate, endDate, entries) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 10000)
    throw plannerError("A plan can contain at most 10000 row overrides.");
  const seen = new Set();
  const conversions = new Set(entries.filter((entry) => entry.kind === "conversion").map((entry) => entry.id));
  return value.map((row) => {
    object(row, "Plan row override");
    const rowId = text(row.rowId, "Overridden row ID", 240);
    const match = /^(?:salary:(\d{4}-\d{2}-\d{2})|bill:[A-Za-z0-9_-]{1,100}:(\d{4}-\d{2}-\d{2})|allocation:[A-Za-z0-9_-]{1,100}:(\d{4}-\d{2}-\d{2})|reserve:(?:USD|PHP):(\d{4}-\d{2}-\d{2})|entry:[A-Za-z0-9_-]{1,100}(?::(\d{4}-\d{2}-\d{2}))?)$/.exec(rowId);
    if (!match || seen.has(rowId))
      throw plannerError("Overridden row IDs must be unique scheduled plan row identifiers.");
    for (const day of match.slice(1).filter(Boolean)) date(day, "Original row date");
    seen.add(rowId);
    const overrideDate = date(row.date, "Overridden row date");
    if (overrideDate < startDate || overrideDate > endDate)
      throw plannerError("Overridden row dates must be within the plan's date range.");
    return {
      rowId,
      date: overrideDate,
      description: text(row.description, "Overridden row description", 160),
      amount: amount(row.amount, "Overridden row amount"),
      ...(rowId.startsWith("entry:") && conversions.has(rowId.split(":")[1]) && row.receivedAmount !== undefined
        ? { receivedAmount: row.receivedAmount === null ? null : receivedAmount(row.receivedAmount, "Overridden received amount") } : {}),
    };
  });
}

function completedRows(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 10000)
    throw plannerError("A plan can contain at most 10000 completed rows.");
  const seen = new Set();
  return value.map((row) => {
    object(row, "Completed plan row");
    const rowId = text(row.rowId, "Completed row ID", 240);
    const match = /^(?:salary:(\d{4}-\d{2}-\d{2})|bill:[A-Za-z0-9_-]{1,100}:(\d{4}-\d{2}-\d{2})|allocation:[A-Za-z0-9_-]{1,100}:(\d{4}-\d{2}-\d{2})|reserve:(?:USD|PHP):(\d{4}-\d{2}-\d{2})|creditCardDue:[1-9]\d{0,15}:(\d{4}-\d{2}-\d{2})|entry:[A-Za-z0-9_-]{1,100}(?::(\d{4}-\d{2}-\d{2}))?|transaction:[A-Za-z0-9_-]{1,200})$/.exec(rowId);
    if (!match || seen.has(rowId))
      throw plannerError("Completed row IDs must be unique valid plan row identifiers.");
    for (const day of match.slice(1).filter(Boolean)) date(day, "Completed row date");
    seen.add(rowId);
    const timestamp = row.completedAt;
    if (typeof timestamp !== "string" ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(timestamp) ||
        !Number.isFinite(Date.parse(timestamp)) ||
        new Date(timestamp).toISOString() !== timestamp)
      throw plannerError("Completed row time must be a valid timestamp.");
    date(timestamp.slice(0, 10), "Completed row time");
    return { rowId, completedAt: timestamp };
  });
}

function planRowOrder(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 2000)
    throw plannerError("Row order must contain at most 2000 dates.");
  const dates = new Set();
  let count = 0;
  return value.map((row) => {
    object(row, "Row order");
    const day = date(row.date, "Row order date");
    if (dates.has(day)) throw plannerError("Row order dates must be unique.");
    dates.add(day);
    if (!Array.isArray(row.rowIds) || (count += row.rowIds.length) > 10000)
      throw plannerError("Row order must contain at most 10000 row identifiers.");
    const ids = new Set();
    const rowIds = row.rowIds.map((value) => {
      const id = text(value, "Row order identifier", 240);
      if (/[\u0000-\u001f\u007f]/.test(id))
        throw plannerError("Row order identifiers must not contain control characters.");
      if (ids.has(id)) throw plannerError("Row order identifiers must be unique within each date.");
      ids.add(id);
      return id;
    });
    return { date: day, rowIds };
  });
}

function monthlyBillPeriods(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 100)
    throw plannerError("A monthly bill can have at most 100 pricing periods.");
  let previous = "";
  return value.map((item) => {
    const period = object(item, "Monthly bill period");
    const through = date(period.through, "Bill period end date");
    if (through <= previous)
      throw plannerError("Bill period end dates must be in increasing order.");
    previous = through;
    if (!Number.isInteger(period.dueDay) || period.dueDay < 1 || period.dueDay > 31)
      throw plannerError("Bill period due day must be between 1 and 31.");
    return {
      through,
      amount: amount(period.amount, "Bill period amount"),
      dueDay: period.dueDay,
      ...(period.name === undefined ? {} : { name: text(period.name, "Bill period name", 120) }),
    };
  });
}

/** Normalize only known fields; never persist arbitrary caller properties. */
export function validateFinancePlanner(value) {
  const source = object(value, "Planner");
  if (Buffer.byteLength(JSON.stringify(source), "utf8") > MAX_BYTES)
    throw plannerError(
      "The planner is too large. Export or remove older plans first.",
      413,
    );
  const salary = object(source.salary, "Salary");
  return {
    salary: {
      amount: amount(salary.amount, "Monthly salary"),
      currency: oneOf(salary.currency, ["USD", "PHP"], "Salary currency"),
      payFrequency: oneOf(
        salary.payFrequency,
        ["semimonthly", "biweekly"],
        "Pay frequency",
      ),
      firstPayDate: date(salary.firstPayDate, "First payday"),
      accountId: accountId(salary.accountId, "Salary account"),
    },
    bills: rows(source.bills, "Bills", 300, (bill) => {
      const cadence = oneOf(
        bill.cadence,
        ["monthly", "annual", "payday"],
        "Bill frequency",
      );
      // Payday bills follow the salary schedule; discard any old fixed-date fields.
      const legacyDueDay = cadence === "payday" ? null : (bill.dueDay ?? null);
      if (
        legacyDueDay !== null &&
        (!Number.isInteger(legacyDueDay) ||
          legacyDueDay < 1 ||
          legacyDueDay > 31)
      )
        throw plannerError(
          "Bill due day must be between 1 and 31, or left open.",
        );
      let dueDays = [];
      if (cadence === "monthly") {
        const inputDays =
          bill.dueDays === undefined
            ? legacyDueDay === null
              ? []
              : [legacyDueDay]
            : bill.dueDays;
        if (
          !Array.isArray(inputDays) ||
          inputDays.length > 31 ||
          inputDays.some((day) => !Number.isInteger(day) || day < 1 || day > 31)
        ) {
          throw plannerError(
            "Choose up to two monthly due days between 1 and 31.",
          );
        }
        dueDays = [...new Set(inputDays)].sort((a, b) => a - b);
        if (dueDays.length > 2)
          throw plannerError(
            "Choose up to two monthly due days between 1 and 31.",
          );
      }
      const dueDay =
        cadence === "monthly" ? (dueDays[0] ?? null) : legacyDueDay;
      if (
        cadence !== "payday" &&
        (!Array.isArray(bill.dueMonths) ||
          bill.dueMonths.length > 12 ||
          bill.dueMonths.some(
            (month) => !Number.isInteger(month) || month < 1 || month > 12,
          ))
      ) {
        throw plannerError("Bill due months must be between 1 and 12.");
      }
      const dueMonths =
        cadence === "payday"
          ? []
          : [...new Set(bill.dueMonths)].sort((a, b) => a - b);
      if (cadence === "annual" && !dueMonths.length)
        throw plannerError("Choose at least one due month for annual bills.");
      const monthlyPeriods = cadence === "monthly" ? monthlyBillPeriods(bill.monthlyPeriods) : [];
      return {
        name: text(bill.name, "Bill item", 120),
        amount: amount(bill.amount, "Bill amount"),
        currency: oneOf(bill.currency, ["USD", "PHP"], "Bill currency"),
        cadence,
        dueDay,
        dueDays,
        ...(monthlyPeriods.length ? { monthlyPeriods } : {}),
        savedAmount:
          cadence === "annual"
            ? amount(
                bill.savedAmount === undefined ? 0 : bill.savedAmount,
                "Saved amount",
              )
            : 0,
        dueMonths: cadence === "annual" ? dueMonths : [],
        paymentMethod: text(bill.paymentMethod, "Payment method", 80, true),
        accountId: accountId(bill.accountId, "Bill payment account"),
        reserveAccountId:
          cadence === "annual"
            ? accountId(bill.reserveAccountId, "Annual reserve account")
            : null,
        sourceAccountId:
          cadence === "annual"
            ? accountId(bill.sourceAccountId, "Annual funding source account")
            : null,
        isAutopay: boolean(bill.isAutopay, "Automatic payment"),
      };
    }),
    allocations: rows(
      source.allocations,
      "Spending allocations",
      300,
      (allocation) => ({
        name: text(allocation.name, "Allocation name", 120),
        amount: amount(allocation.amount, "Allocation amount"),
        currency: oneOf(
          allocation.currency,
          ["USD", "PHP"],
          "Allocation currency",
        ),
        kind: oneOf(allocation.kind, ["savings", "expense"], "Allocation kind"),
        accountId: accountId(allocation.accountId, "Allocation account"),
        sourceAccountId:
          allocation.kind === "savings"
            ? accountId(allocation.sourceAccountId, "Savings funding account")
            : null,
      }),
    ),
    plans: rows(source.plans, "Budget plans", 50, (plan, index) => {
      const startDate = date(plan.startDate, "Plan start date");
      const endDate = date(plan.endDate, "Plan end date");
      if (plan.continuous !== undefined && typeof plan.continuous !== "boolean")
        throw plannerError("Continuous planner must be true or false.");
      if (plan.continuous === true && index !== 0)
        throw plannerError("Only the primary planner can be continuous.");
      const continuous = plan.continuous === true;
      if (
        endDate < startDate ||
        (!continuous && (Date.parse(endDate) - Date.parse(startDate)) / DAY_MS > 731)
      ) {
        throw plannerError(
          "Plan dates must be in order and no more than two years apart.",
        );
      }
      const entries = planEntries(plan.entries, startDate, endDate, salary, continuous);
      return {
        name: text(plan.name, "Plan name", 120),
        ...(plan.continuous === undefined ? {} : { continuous }),
        ...(plan.restart === undefined ? {} : { restart: plannerRestart(plan.restart) }),
        balanceMode: oneOf(plan.balanceMode ?? "live", ["live", "snapshot"], "Plan balance mode"),
        startDate,
        endDate,
        openingUsd: amount(plan.openingUsd, "Opening USD balance", true),
        openingPhp: amount(plan.openingPhp, "Opening PHP balance", true),
        accountOpeningBalances: openingAccounts(plan.accountOpeningBalances),
        startingAccounts: startingAccounts(plan.startingAccounts),
        ...(plan.accountLinks === undefined ? {} : { accountLinks: planAccountLinks(plan.accountLinks) }),
        completedRows: completedRows(plan.completedRows),
        rowOverrides: rowOverrides(plan.rowOverrides, startDate, endDate, entries),
        rowOrder: planRowOrder(plan.rowOrder),
        openingReserveUsd: amount(
          plan.openingReserveUsd === undefined ? 0 : plan.openingReserveUsd,
          "Opening annual reserve USD",
        ),
        openingReservePhp: amount(
          plan.openingReservePhp === undefined ? 0 : plan.openingReservePhp,
          "Opening annual reserve PHP",
        ),
        includeIncome: boolean(plan.includeIncome, "Include salary"),
        includeTransactions:
          plan.includeTransactions === undefined
            ? true
            : boolean(
                plan.includeTransactions,
                "Include recorded transactions",
              ),
        includeAllocations:
          plan.includeAllocations === undefined
            ? true
            : boolean(plan.includeAllocations, "Include payday allocations"),
        includeAnnualReserve:
          plan.includeAnnualReserve === undefined
            ? true
            : boolean(plan.includeAnnualReserve, "Include annual reserves"),
        entries,
      };
    }),
  };
}

/** Validate only newly selected account links; removed accounts can remain in historical plans. */
export function validateFinancePlannerAccounts(
  document,
  accounts,
  previous = {},
) {
  const collect = (planner) => {
    const refs = [];
    const add = (key, id, currency, label, asset = false) => {
      if (id != null)
        refs.push({ key, id: Number(id), currency, label, asset });
    };
    add(
      "salary",
      planner.salary?.accountId,
      planner.salary?.currency,
      "Salary account",
      true,
    );
    for (const bill of planner.bills || []) {
      add(
        `bill:${bill.id}:payment`,
        bill.accountId,
        bill.currency,
        "Bill payment account",
      );
      add(
        `bill:${bill.id}:reserve`,
        bill.reserveAccountId,
        bill.currency,
        "Annual reserve account",
        true,
      );
      add(
        `bill:${bill.id}:source`,
        bill.sourceAccountId,
        bill.currency,
        "Annual funding source account",
      );
    }
    for (const allocation of planner.allocations || []) {
      add(
        `allocation:${allocation.id}:account`,
        allocation.accountId,
        allocation.currency,
        "Allocation account",
        allocation.kind === "savings",
      );
      add(
        `allocation:${allocation.id}:source`,
        allocation.sourceAccountId,
        allocation.currency,
        "Savings funding account",
      );
    }
    for (const plan of planner.plans || []) {
      for (const [field, label, currency] of PLAN_ACCOUNT_LINKS)
        add(`plan:${plan.id}:column:${field}`, plan.accountLinks?.[field], currency, label, true);
      for (const selected of plan.startingAccounts || [])
        add(
          `plan:${plan.id}:starting:${selected.accountId}`,
          selected.accountId,
          null,
          "Starting balance account",
          true,
        );
      for (const opening of plan.accountOpeningBalances || [])
        add(
          `plan:${plan.id}:opening:${opening.accountId}`,
          opening.accountId,
          null,
          "Opening balance account",
        );
      for (const entry of plan.entries || []) {
        add(
          `entry:${plan.id}:${entry.id}:account`,
          entry.accountId,
          entry.currency,
          "Entry account",
        );
        add(
          `entry:${plan.id}:${entry.id}:from`,
          entry.fromAccountId,
          entry.currency,
          "From account",
        );
        add(
          `entry:${plan.id}:${entry.id}:to`,
          entry.toAccountId,
          entry.kind === "conversion"
            ? entry.currency === "USD"
              ? "PHP"
              : "USD"
            : entry.currency,
          "To account",
        );
      }
    }
    return refs;
  };
  const byId = new Map(
    accounts.map((account) => [Number(account.id), account]),
  );
  const old = new Map(collect(previous).map((ref) => [ref.key, ref]));
  const refs = collect(document);
  for (const ref of refs) {
    const account = byId.get(ref.id);
    if (
      !account ||
      account.is_archived ||
      account.isArchived ||
      account.merged_into_account_id ||
      account.mergedIntoAccountId
    ) {
      const prior = old.get(ref.key);
      if (
        prior?.id === ref.id &&
        prior.currency === ref.currency &&
        prior.asset === ref.asset
      )
        continue;
      throw plannerError(
        `${ref.label} is unavailable. Choose an active account or leave it unassigned.`,
      );
    }
    if (ref.currency && account.currency !== ref.currency)
      throw plannerError(
        `${ref.label} currency must match ${ref.currency}. Use a conversion entry to move between currencies.`,
      );
    if (ref.asset && !["USD", "PHP"].includes(account.currency))
      throw plannerError(`${ref.label} must use USD or PHP.`);
    if (
      ref.asset &&
      ["credit", "loan"].includes(account.account_type || account.type)
    )
      throw plannerError(
        `${ref.label} must hold funds, rather than a credit or loan balance.`,
      );
  }
  for (const plan of document.plans || []) for (const entry of plan.entries || []) {
    if (entry.amountMode !== "cardBalance") continue;
    const target = byId.get(Number(entry.toAccountId));
    if (!target || target.is_archived || target.isArchived || target.merged_into_account_id || target.mergedIntoAccountId ||
        (target.account_type || target.type) !== "credit")
      throw plannerError("A live card balance payment must target an active credit card account.");
  }
  return [...new Set(refs.map((ref) => ref.id))];
}

function referencedAccountIds(document) {
  const ids = new Set();
  const visit = (value) => {
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      if (
        [
          "accountId",
          "reserveAccountId",
          "sourceAccountId",
          "fromAccountId",
          "toAccountId",
          ...PLAN_ACCOUNT_LINKS.map(([field]) => field),
        ].includes(key) &&
        child != null
      )
        ids.add(Number(child));
      else if (child && typeof child === "object") visit(child);
    }
  };
  visit(document);
  return [...ids];
}

async function optionalQuery(connection, sql, params = []) {
  try {
    const [result] = await connection.query(sql, params);
    return result;
  } catch (error) {
    if (error?.errno === 1146) return [];
    throw error;
  }
}

/** Persist opening funds once, independently of later account synchronizations. */
export async function captureFinancePlannerOpenings(connection, document, previous = {}, currentDate = today()) {
  const oldPlans = new Map((previous.plans || []).map((plan) => [plan.id, plan]));
  const preserved = {
    ...document,
    plans: document.plans.map((plan) => plan.balanceMode !== "snapshot" ? plan : capturePlanAccountOpenings(
      plan, document, [], [], currentDate, oldPlans.get(plan.id),
    )),
  };
  const pending = preserved.plans.filter((plan) => {
    if (plan.balanceMode !== "snapshot") return false;
    const known = new Set(plan.accountOpeningBalances.map((row) => Number(row.accountId)));
    return planOpeningAccountIds(plan, preserved).some((id) => !known.has(id));
  });
  if (!pending.length) return preserved;
  const ids = [...new Set(pending.flatMap((plan) => planOpeningAccountIds(plan, preserved)))];
  const earliestDate = pending.map((plan) => plan.startDate).sort()[0];
  const accountRows = await optionalQuery(connection, `
    SELECT a.*,
      ${financePlanPendingMovementSql("a", currentDate)} AS plan_pending_movement,
      (SELECT COALESCE(SUM(CASE WHEN t.kind = 'income' THEN t.amount ELSE -t.amount END), 0)
       FROM personal_finance_transactions t
       WHERE t.account_id = a.id AND t.currency = a.currency AND t.pending = 0
         AND t.duplicate_of_id IS NULL AND t.is_provider_removed = 0
         AND t.transaction_date <= ?) AS native_movement
    FROM personal_finance_accounts a WHERE a.id IN (?)
  `, [currentDate, ids]);
  const transactionRows = await optionalQuery(connection, `
    SELECT account_id, currency, kind, amount,
      DATE_FORMAT(transaction_date, '%Y-%m-%d') AS transaction_date
    FROM personal_finance_transactions
    WHERE account_id IN (?) AND pending = 0 AND duplicate_of_id IS NULL
      AND is_provider_removed = 0 AND transaction_date >= ? AND transaction_date <= ?
  `, [ids, earliestDate, currentDate]);
  const accounts = accountRows.map(mapFinanceActivityAccount).filter(Boolean);
  const transactions = transactionRows.map((row) => ({
    accountId: Number(row.account_id), date: row.transaction_date,
    kind: row.kind, amount: row.amount, currency: row.currency,
  }));
  return {
    ...preserved,
    plans: preserved.plans.map((plan) => plan.balanceMode !== "snapshot" ? plan : capturePlanAccountOpenings(
      plan, preserved, accounts, transactions, currentDate,
    )),
  };
}

function legacyRate(settings) {
  const rate = Number(settings.exchangeRate);
  if (!Number.isFinite(rate) || rate <= 0 || rate > 1000) return null;
  return {
    rate,
    date: /^\d{4}-\d{2}-\d{2}$/.test(settings.exchangeRateDate || "")
      ? settings.exchangeRateDate
      : "",
    fetchedAt: settings.exchangeRateUpdatedAt || null,
    source: settings.exchangeRateSource || "Previously saved rate",
    stale: true,
    error: null,
  };
}

async function importLegacy(connection) {
  const document = createDefaultFinancePlanner();
  const settingsRows = await optionalQuery(
    connection,
    "SELECT setting_key, setting_value FROM personal_finance_settings",
  );
  const settings = Object.fromEntries(
    settingsRows.map((row) => [row.setting_key, row.setting_value]),
  );
  const monthlyIncome = Number(settings.monthlyIncomeUsd);
  if (
    Number.isFinite(monthlyIncome) &&
    monthlyIncome >= 0 &&
    monthlyIncome <= MAX_AMOUNT
  )
    document.salary.amount = monthlyIncome;
  const bills = await optionalQuery(
    connection,
    "SELECT id, name, amount_usd, amount_php, due_label, payment_account, is_autopay FROM personal_finance_recurring_bills ORDER BY display_order, id LIMIT 300",
  );
  document.bills = bills
    .filter((bill) => !/^annual(?:\s+bills?)?$/i.test(bill.name.trim()))
    .map((bill) => {
      const phpNative =
        /rcbc|gcash/i.test(bill.payment_account) ||
        /^(spotify|globe|converge|house)$/i.test(bill.name.trim()) ||
        Number(bill.amount_usd) <= 0;
      const dayMatch = String(bill.due_label || "").match(
        /^([1-9]|[12][0-9]|3[01])(?:st|nd|rd|th)?$/i,
      );
      return {
        id: `legacy-${bill.id}`,
        name: bill.name,
        amount: Number(phpNative ? bill.amount_php : bill.amount_usd),
        currency: phpNative ? "PHP" : "USD",
        cadence: "monthly",
        dueDay: dayMatch ? Number(dayMatch[1]) : null,
        dueMonths: [],
        paymentMethod: bill.payment_account || "",
        isAutopay: Boolean(bill.is_autopay),
      };
    });
  return {
    document: validateFinancePlanner(document),
    exchangeRate: legacyRate(settings),
  };
}

async function ensureSchema() {
  const url = databaseUrl();
  if (!url) return null;
  if (!pool)
    pool = mysql.createPool({
      uri: url,
      connectionLimit: 3,
      connectTimeout: 5000,
      waitForConnections: true,
      enableKeepAlive: true,
    });
  if (!schemaPromise) {
    schemaPromise = (async () => {
      await ensureFinanceSchema();
      await pool.query(`CREATE TABLE IF NOT EXISTS personal_finance_planner (
        id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
        document LONGTEXT NOT NULL,
        restart_backup LONGTEXT NULL,
        revision INT UNSIGNED NOT NULL DEFAULT 1,
        exchange_rate TEXT NULL,
        created_at DATETIME(3) NOT NULL,
        updated_at DATETIME(3) NOT NULL
      )`);
      try {
        await pool.query("ALTER TABLE personal_finance_planner ADD COLUMN restart_backup LONGTEXT NULL");
      } catch (error) {
        if (error?.errno !== 1060 && error?.code !== "ER_DUP_FIELDNAME") throw error;
      }
      const [existing] = await pool.query(
        "SELECT id FROM personal_finance_planner WHERE id = 1",
      );
      if (!existing.length) {
        const imported = await importLegacy(pool);
        await pool.execute(
          "INSERT IGNORE INTO personal_finance_planner (id, document, revision, exchange_rate, created_at, updated_at) VALUES (1, ?, 1, ?, NOW(3), NOW(3))",
          [
            JSON.stringify(imported.document),
            imported.exchangeRate
              ? JSON.stringify(imported.exchangeRate)
              : null,
          ],
        );
      }
    })().catch((error) => {
      schemaPromise = null;
      throw error;
    });
  }
  await schemaPromise;
  return pool;
}

function parseStoredRate(value) {
  if (!value) return null;
  try {
    const stored = JSON.parse(value);
    if (!Number.isFinite(stored.rate) || stored.rate <= 0 || stored.rate > 1000)
      return null;
    return {
      rate: stored.rate,
      date: typeof stored.date === "string" ? stored.date : "",
      fetchedAt: typeof stored.fetchedAt === "string" ? stored.fetchedAt : null,
      source:
        typeof stored.source === "string"
          ? stored.source
          : "Previously saved rate",
      stale:
        !stored.fetchedAt ||
        Date.now() - Date.parse(stored.fetchedAt) >= RATE_CACHE_MS,
      error: null,
    };
  } catch {
    return null;
  }
}

const estimateRate = () => ({
  rate: 58,
  date: "",
  fetchedAt: null,
  source: "Planning estimate",
  stale: true,
  error:
    "A current exchange rate is unavailable. Conversions use an estimate until a refresh succeeds.",
});

async function latestRate(connection = null, storedRate = null, force = false) {
  if (!rateCache && storedRate) rateCache = parseStoredRate(storedRate);
  if (
    !force &&
    rateCache?.fetchedAt &&
    !rateCache.stale &&
    Date.now() - Date.parse(rateCache.fetchedAt) < RATE_CACHE_MS
  )
    return rateCache;
  if (rateRequest) return rateRequest;
  // An unavailable provider should not delay every keystroke or page reload.
  if (!force && Date.now() - lastRateAttempt < 60_000)
    return rateCache || estimateRate();
  rateRequest = (async () => {
    lastRateAttempt = Date.now();
    try {
      const response = await fetch(
        "https://api.frankfurter.dev/v2/rate/usd/php",
        {
          cache: "no-store",
          signal: AbortSignal.timeout(6000),
          headers: { Accept: "application/json" },
        },
      );
      if (!response.ok) throw new Error("Rate provider unavailable");
      const result = await response.json();
      if (
        result.base !== "USD" ||
        result.quote !== "PHP" ||
        typeof result.rate !== "number" ||
        !Number.isFinite(result.rate) ||
        result.rate <= 0 ||
        result.rate > 1000 ||
        !/^\d{4}-\d{2}-\d{2}$/.test(result.date || "")
      )
        throw new Error("Invalid exchange rate");
      rateCache = {
        rate: result.rate,
        date: result.date,
        fetchedAt: new Date().toISOString(),
        source: "Frankfurter · daily reference rate",
        stale: false,
        error: null,
      };
      if (connection)
        await connection
          .execute(
            "UPDATE personal_finance_planner SET exchange_rate = ? WHERE id = 1",
            [JSON.stringify(rateCache)],
          )
          .catch(() => {});
      return rateCache;
    } catch {
      rateCache = rateCache
        ? {
            ...rateCache,
            stale: true,
            error:
              "Rate refresh failed. Conversions use the last available reference rate.",
          }
        : estimateRate();
      return rateCache;
    } finally {
      rateRequest = null;
    }
  })();
  return rateRequest;
}

async function restartFinancePlanner(connection, document, currentDate) {
  const primary = ensurePrimaryFinancePlanner(document, currentDate).plans[0];
  const [watermark] = await connection.query(
    "SELECT COALESCE(MAX(id), 0) AS transaction_id FROM personal_finance_transactions",
  );
  const transactionId = Number(watermark[0]?.transaction_id ?? 0);
  if (!Number.isSafeInteger(transactionId) || transactionId < 0)
    throw new Error("Planner restart ledger identifier is unavailable");
  await freezeFinancePlanRestartHistory(connection, { planId: primary.id, date: currentDate, transactionId, allPlans: true });
  const [rows] = await connection.query(`SELECT a.*,
    (SELECT COALESCE(SUM(CASE WHEN t.kind = 'income' THEN t.amount ELSE -t.amount END), 0)
      FROM personal_finance_transactions t WHERE t.account_id = a.id AND t.currency = a.currency
        AND t.pending = 0 AND t.duplicate_of_id IS NULL AND t.is_provider_removed = 0
        AND t.transaction_date <= ?) AS native_movement
    FROM personal_finance_accounts a`, [currentDate]);
  return createRestartedFinancePlanner(document, rows.map(mapFinanceActivityAccount).filter(Boolean),
    { date: currentDate, transactionId });
}

export async function getFinancePlanner() {
  let connection;
  try {
    const database = await ensureSchema();
    if (!database)
      return {
        configured: false,
        document: createDefaultFinancePlanner(),
        revision: 0,
        exchangeRate: await latestRate(),
        warning:
          "Connect MySQL to save your finance data and sync it across devices.",
      };
    connection = await database.getConnection();
    for (let attempt = 0; attempt < 3; attempt++) {
      // One repeatable-read view keeps balances and posted movements consistent
      // if a bank sync commits while historical openings are being captured.
      await connection.beginTransaction();
      const [rows] = await connection.query(
        "SELECT document, revision, exchange_rate FROM personal_finance_planner WHERE id = 1 FOR UPDATE",
      );
      if (!rows.length) throw new Error("Planner row unavailable");
      const stored = typeof rows[0].document === "string"
        ? JSON.parse(rows[0].document) : rows[0].document;
      const original = validateFinancePlanner(stored);
      const currentDate = today();
      const restarting = original.plans[0]?.restart?.version !== 1;
      // Capture the existing ledger before any old automatic planner can post
      // again. A committed restart is applied once under this same row lock.
      const prepared = restarting ? await restartFinancePlanner(connection, original, currentDate)
        : ensurePrimaryFinancePlanner(original, currentDate);
      const document = validateFinancePlanner(await captureFinancePlannerOpenings(connection, prepared, original, currentDate));
      if (!restarting) await synchronizeFinancePlanPostings(connection, document,
        { today: currentDate, rate: Number(parseStoredRate(rows[0].exchange_rate)?.rate) || 58 });
      let revision = Number(rows[0].revision);
      // Persist the complete normalized shape once, including fields that the
      // validator supplies. Comparing only normalized objects can return a new
      // primary planner shape without ever saving it or advancing its revision.
      if (JSON.stringify(document) !== JSON.stringify(stored)) {
        const [result] = await connection.execute(
          restarting
            ? "UPDATE personal_finance_planner SET document = ?, restart_backup = COALESCE(restart_backup, ?), revision = revision + 1, updated_at = NOW(3) WHERE id = 1 AND revision = ?"
            : "UPDATE personal_finance_planner SET document = ?, revision = revision + 1, updated_at = NOW(3) WHERE id = 1 AND revision = ?",
          restarting ? [JSON.stringify(document), typeof rows[0].document === "string" ? rows[0].document : JSON.stringify(stored), revision]
            : [JSON.stringify(document), revision],
        );
        // Another editor or migration won the race. Read its latest document
        // rather than overwriting changes or returning a stale revision.
        if (!result.affectedRows) {
          await connection.rollback();
          continue;
        }
        revision++;
      }
      await connection.commit();
      connection.release();
      connection = null;
      return {
        configured: true,
        document,
        revision,
        exchangeRate: await latestRate(database, rows[0].exchange_rate),
      };
    }
    throw new Error("Planner changed while opening balances were saved");
  } catch {
    if (connection) await connection.rollback().catch(() => {});
    return {
      configured: false,
      document: createDefaultFinancePlanner(),
      revision: 0,
      exchangeRate: await latestRate(),
      warning:
        "Your finance database is temporarily unavailable. Your saved data has not been changed. Reconnect MySQL and reload to continue.",
    };
  } finally {
    connection?.release();
  }
}

export async function saveFinancePlanner(value, revision) {
  // Restart state belongs to the locked server document. Old tabs can omit it,
  // and edited client copies cannot move its date, opening or receipt watermark.
  const incoming = value && typeof value === "object" && !Array.isArray(value) && Array.isArray(value.plans)
    ? { ...value, plans: value.plans.map((plan) => {
      if (!plan || typeof plan !== "object" || Array.isArray(plan)) return plan;
      const { restart, ...fields } = plan;
      return fields;
    }) } : value;
  let document = validateFinancePlanner(incoming);
  if (!Number.isInteger(revision) || revision < 1 || revision > 4_294_967_294)
    throw plannerError("Reload the planner before saving.", 409);
  let database;
  try {
    database = await ensureSchema();
  } catch {
    throw plannerError(
      "Your finance database is unavailable. Reconnect MySQL and try again.",
      503,
    );
  }
  if (!database)
    throw plannerError(
      "Connect MySQL before saving your finance planner.",
      503,
    );
  let connection;
  try {
    connection = await database.getConnection();
    await connection.beginTransaction();
    const [rows] = await connection.query(
      "SELECT document, revision, exchange_rate FROM personal_finance_planner WHERE id = 1 FOR UPDATE",
    );
    if (!rows.length || Number(rows[0].revision) !== revision)
      throw plannerError(
        "This planner changed on another device. Reload to get the latest data before saving.",
        409,
      );
    const previous = typeof rows[0].document === "string"
      ? JSON.parse(rows[0].document) : rows[0].document;
    const previousPrimary = previous.plans?.[0];
    if (previousPrimary?.restart?.version !== 1)
      throw plannerError("Reload the planner to start its new timeline before saving.", 409);
    const currentDate = today();
    document = validateFinancePlanner(ensurePrimaryFinancePlanner({ ...document, plans: [{
      ...(document.plans[0] || previousPrimary), id: previousPrimary.id, restart: previousPrimary.restart,
    }, ...document.plans.slice(1)] }, currentDate));
    const ids = referencedAccountIds(document);
    if (ids.length) {
      const [accounts] = await connection.query(
        "SELECT id, currency, account_type, is_archived, merged_into_account_id FROM personal_finance_accounts WHERE id IN (?)",
        [ids],
      );
      validateFinancePlannerAccounts(document, accounts, previous);
    }
    document = validateFinancePlanner(await captureFinancePlannerOpenings(connection, document, previous, currentDate));
    await synchronizeFinancePlanPostings(connection, document, { today: currentDate, rate: Number(parseStoredRate(rows[0].exchange_rate)?.rate) || 58 });
    await connection.execute(
      "UPDATE personal_finance_planner SET document = ?, revision = revision + 1, updated_at = NOW(3) WHERE id = 1",
      [JSON.stringify(document)],
    );
    await connection.commit();
    connection.release();
    connection = null;
    return {
      configured: true,
      document,
      revision: revision + 1,
      exchangeRate: await latestRate(database, rows[0].exchange_rate),
    };
  } catch (error) {
    if (connection) await connection.rollback().catch(() => {});
    if (error.status) throw error;
    throw plannerError(
      "Your changes could not be saved. Check the database connection and try again.",
      503,
    );
  } finally {
    connection?.release();
  }
}

export async function refreshPlannerExchangeRate() {
  let database;
  let storedRate;
  try {
    database = await ensureSchema();
    if (database) {
      const [rows] = await database.query(
        "SELECT exchange_rate FROM personal_finance_planner WHERE id = 1",
      );
      storedRate = rows[0]?.exchange_rate;
    }
  } catch {
    /* Reference-rate refresh also works while MySQL is unavailable. */
  }
  return latestRate(database, storedRate, true);
}
