import { orderPlanRows } from "./financePlanRowOrder.mjs";
import { pendingPlanMatch } from "./financePendingPlan.mjs";
import { billAmountVarianceMatches, normalizedBillDescription } from "./financeBillMatch.mjs";

// Pure calculations shared by the personal finance views and their tests.
const DAY_MS = 86_400_000;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Audited balance corrections affect the ledger without recording a payment. */
export function isStatementReconciliationTransaction(transaction) {
  if (transaction?.statementReconciliation) return true;
  try {
    const details = typeof transaction?.plan_record_json === "string"
      ? JSON.parse(transaction.plan_record_json) : transaction?.plan_record_json;
    return Boolean(details?.statementReconciliation);
  } catch { return false; }
}

function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function roundMoney(value) {
  const amount = number(value);
  return Math.round((amount + Math.sign(amount) * Number.EPSILON) * 100) / 100;
}

function dateTime(value) {
  if (!DATE_PATTERN.test(String(value || ""))) return Number.NaN;
  const [year, month, day] = value.split("-").map(Number);
  const time = Date.UTC(year, month - 1, day);
  return new Date(time).toISOString().slice(0, 10) === value
    ? time
    : Number.NaN;
}

function isoDate(time) {
  return new Date(time).toISOString().slice(0, 10);
}

function lastDay(year, month) {
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}

function monthDate(year, month, day) {
  return isoDate(Date.UTC(year, month, Math.min(day, lastDay(year, month))));
}

function validRange(start, end) {
  return (
    Number.isFinite(dateTime(start)) &&
    Number.isFinite(dateTime(end)) &&
    start <= end
  );
}

function eachMonth(start, end, visit) {
  if (!validRange(start, end)) return;
  const first = new Date(dateTime(start));
  const last = new Date(dateTime(end));
  for (
    let index = first.getUTCFullYear() * 12 + first.getUTCMonth();
    index <= last.getUTCFullYear() * 12 + last.getUTCMonth();
    index += 1
  ) {
    visit(Math.floor(index / 12), index % 12);
  }
}

export function localDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (type) => parts.find((part) => part.type === type)?.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function addDays(value, days) {
  const time = dateTime(value);
  return Number.isFinite(time)
    ? isoDate(time + Math.trunc(number(days)) * DAY_MS)
    : "";
}

/** Forecast the card's configured bank autopay without changing its actual due date. */
export function getCreditCardPaymentDate(account, dueDate = account?.creditCardDue?.dueDate) {
  if (!Number.isFinite(dateTime(dueDate))) return "";
  if (account?.creditCardAutopayEnabled !== true) return dueDate;
  const days = account.creditCardAutopayDaysBeforeDue;
  const daysBeforeDue = Number.isInteger(days) && days >= 0 && days <= 31 ? days : 7;
  return addDays(dueDate, -daysBeforeDue);
}

export function formatDate(value, options = {}) {
  const time = dateTime(value);
  if (!Number.isFinite(time)) return "—";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    ...options,
    timeZone: "UTC",
  }).format(new Date(time));
}

export function money(value, currency = "USD") {
  return new Intl.NumberFormat(currency === "PHP" ? "en-PH" : "en-US", {
    style: "currency",
    currency: currency === "PHP" ? "PHP" : "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(number(value));
}

export function convert(value, from, to, rate) {
  const safeRate =
    Number.isFinite(Number(rate)) && Number(rate) > 0 ? Number(rate) : 1;
  if (from === to) return roundMoney(value);
  return roundMoney(
    from === "PHP" ? number(value) / safeRate : number(value) * safeRate,
  );
}

/** A conversion can record its native receipt instead of a reference-rate estimate. */
export function conversionReceivedAmount(row, rate) {
  const received = Number(row.receivedAmount);
  return row.receivedAmount != null && Number.isFinite(received) && received > 0
    ? roundMoney(received)
    : convert(row.amount, row.currency, row.currency === "USD" ? "PHP" : "USD", rate);
}

export function billDueDays(bill) {
  if (bill.cadence === "payday") return [];
  const source =
    bill.cadence === "monthly" && Array.isArray(bill.dueDays)
      ? bill.dueDays
      : [bill.dueDay];
  return [
    ...new Set(
      source
        .map(Number)
        .filter((day) => Number.isInteger(day) && day >= 1 && day <= 31),
    ),
  ].sort((a, b) => a - b);
}

function installmentAmount(total, count, index) {
  const totalCents = Math.round(number(total) * 100);
  const installmentCents = Math.floor(totalCents / count);
  return (
    (installmentCents + (index === count - 1 ? totalCents % count : 0)) / 100
  );
}

// Each period ends on its inclusive through date. The bill's regular terms
// apply after the last period, even when the view starts years later.
function withMonthlyPeriod(bill, period) {
  return { ...bill, ...period, dueDays: [period.dueDay] };
}

export function billAtDate(bill, date) {
  const period = bill.cadence === "monthly" && bill.monthlyPeriods?.find((item) => date <= item.through);
  return period ? withMonthlyPeriod(bill, period) : bill;
}

export function billOccurrences(bill, start, end, salary) {
  if (!validRange(start, end)) return [];
  if (bill.cadence !== "monthly" || !bill.monthlyPeriods?.length)
    return fixedBillOccurrences(bill, start, end, salary);

  // Clip by day rather than by month. An upgrade can follow a payment for
  // the old plan in the same month, with both keeping their own row IDs.
  const occurrences = [];
  let from = start;
  for (const period of bill.monthlyPeriods) {
    if (period.through < from) continue;
    const through = period.through < end ? period.through : end;
    const terms = withMonthlyPeriod(bill, period);
    for (const row of fixedBillOccurrences(terms, from, through, salary))
      occurrences.push(period.name ? { ...row, name: period.name } : row);
    if (through === end) return occurrences;
    from = addDays(through, 1);
  }
  return occurrences.concat(fixedBillOccurrences(bill, from, end, salary));
}

function fixedBillOccurrences(bill, start, end, salary) {
  if (bill.cadence === "payday") {
    if (!salary || !["biweekly", "semimonthly"].includes(salary.payFrequency))
      return [];
    return salaryOccurrences(salary, start, end).map(({ date }) => ({
      date,
      amount: roundMoney(bill.amount),
      currency: bill.currency,
      billId: bill.id,
    }));
  }
  const days = billDueDays(bill);
  if (!days.length) return [];
  const months = [
    ...new Set(
      (bill.dueMonths || [])
        .map(Number)
        .filter(
          (month) => Number.isInteger(month) && month >= 1 && month <= 12,
        ),
    ),
  ].sort((a, b) => a - b);
  if (bill.cadence === "annual" && !months.length) return [];
  const occurrences = [];
  eachMonth(start, end, (year, month) => {
    if (bill.cadence === "annual" && !months.includes(month + 1)) return;
    const monthly = new Map();
    for (const [index, day] of days.entries()) {
      const date = monthDate(year, month, day);
      const amount =
        bill.cadence === "annual"
          ? installmentAmount(
              bill.amount,
              months.length,
              months.indexOf(month + 1),
            )
          : installmentAmount(bill.amount, days.length, index);
      // Two selected dates can both become February's last day; combine them.
      monthly.set(date, roundMoney((monthly.get(date) || 0) + amount));
    }
    for (const [date, amount] of monthly) {
      if (date >= start && date <= end)
        occurrences.push({
          date,
          amount,
          currency: bill.currency,
          billId: bill.id,
        });
    }
  });
  return occurrences;
}

/** A plan entry repeats from its original calendar date, in its native currency. */
export function entryOccurrences(entry, start, end, salary) {
  if (!validRange(start, end) || !Number.isFinite(dateTime(entry?.date))) return [];
  const recurrence = entry.recurrence || "once";
  if (!["once", "daily", "monthly", "payday"].includes(recurrence)) return [];
  const occurrence = (date) => ({
    date,
    amount: roundMoney(entry.amount),
    currency: entry.currency,
    entryId: entry.id,
  });
  if (recurrence === "once")
    return entry.date >= start && entry.date <= end ? [occurrence(entry.date)] : [];
  if (entry.repeatUntil && !Number.isFinite(dateTime(entry.repeatUntil))) return [];
  const first = [start, entry.date].sort().at(-1);
  const last = entry.repeatUntil ? [end, entry.repeatUntil].sort()[0] : end;
  if (first > last) return [];
  if (recurrence === "daily") {
    const result = [];
    for (let time = dateTime(first); time <= dateTime(last); time += DAY_MS)
      result.push(occurrence(isoDate(time)));
    return result;
  }
  if (recurrence === "payday") {
    if (!salary || !["biweekly", "semimonthly"].includes(salary.payFrequency)) return [];
    return salaryOccurrences(salary, first, last).map(({ date }) => occurrence(date));
  }
  const result = [];
  const day = Number(entry.date.slice(8));
  eachMonth(first, last, (year, month) => {
    const date = monthDate(year, month, day);
    if (date >= first && date <= last) result.push(occurrence(date));
  });
  return result;
}

/** A suggested reserve target within the current renewal cycle, not a bank balance. */
export function annualSavingsTarget(bill, asOf = localDate()) {
  const missing = {
    target: null,
    currency: bill.currency,
    cycleStart: null,
    nextDueDate: null,
    installmentAmount: null,
    progress: 0,
    needsDate: true,
  };
  if (bill.cadence !== "annual" || !Number.isFinite(dateTime(asOf)))
    return missing;
  const year = Number(asOf.slice(0, 4));
  const payments = billOccurrences(
    bill,
    `${year - 1}-01-01`,
    `${year + 1}-12-31`,
  );
  const previous = payments.filter((payment) => payment.date < asOf).at(-1);
  const next = payments.find((payment) => payment.date >= asOf);
  if (!previous || !next) return missing;
  const cycleDays = (dateTime(next.date) - dateTime(previous.date)) / DAY_MS;
  const elapsedDays = (dateTime(asOf) - dateTime(previous.date)) / DAY_MS;
  const progress =
    cycleDays > 0 ? Math.max(0, Math.min(1, elapsedDays / cycleDays)) : 0;
  return {
    target: Math.min(next.amount, roundMoney(next.amount * progress)),
    currency: bill.currency,
    cycleStart: previous.date,
    nextDueDate: next.date,
    installmentAmount: next.amount,
    progress,
    needsDate: false,
  };
}

/** Current reserve and the contribution needed before the next annual payment. */
export function getAnnualBillFunding(bill, payPeriods = 26, options = {}) {
  const amount =
    bill?.cadence === "annual" ? Math.max(0, roundMoney(bill.amount)) : 0;
  const savedAmount =
    bill?.cadence === "annual" ? Math.max(0, roundMoney(bill.savedAmount)) : 0;
  const remainingAmount = Math.max(0, roundMoney(amount - savedAmount));
  const periods = number(payPeriods) > 0 ? number(payPeriods) : 26;
  const asOf = Number.isFinite(dateTime(options.asOf))
    ? options.asOf
    : localDate();
  const salary = options.salary;
  const needsSchedule =
    !salary ||
    !["biweekly", "semimonthly"].includes(salary.payFrequency) ||
    !Number.isFinite(dateTime(salary.firstPayDate));
  const afterDate = Number.isFinite(dateTime(options.afterDate))
    ? options.afterDate
    : "";
  const payments =
    bill?.cadence === "annual"
      ? billOccurrences(bill, asOf, addDays(asOf, 740))
      : [];
  const next =
    Number.isFinite(dateTime(options.nextPayment?.date)) &&
    options.nextPayment.date >= asOf
      ? options.nextPayment
      : payments.find((payment) => payment.date > afterDate);
  const needsDate = !next;
  const remainingForNextPayment = next
    ? Math.max(0, roundMoney(next.amount - savedAmount))
    : remainingAmount;
  const estimated = needsDate || needsSchedule;
  const paydayDates =
    next && !needsSchedule
      ? Array.isArray(options.paydayDates)
        ? options.paydayDates
        : salaryOccurrences(salary, asOf, next.date).map(
            (payday) => payday.date,
          )
      : [];
  const paydaysRemaining = new Set(
    paydayDates.filter(
      (date) =>
        Number.isFinite(dateTime(date)) && date >= asOf && date <= next.date,
    ),
  ).size;
  const perPeriodAmount = estimated
    ? roundMoney(remainingAmount / periods)
    : paydaysRemaining > 0
      ? Math.ceil(
          Math.round(remainingForNextPayment * 100) / paydaysRemaining,
        ) / 100
      : 0;
  return {
    amount,
    savedAmount,
    remainingAmount,
    monthlyAmount: estimated
      ? roundMoney(remainingAmount / 12)
      : roundMoney((perPeriodAmount * periods) / 12),
    perPeriodAmount,
    fullyFunded: remainingAmount === 0,
    nextDueDate: next?.date || null,
    installmentAmount: next ? roundMoney(next.amount) : null,
    remainingForNextPayment,
    paydaysRemaining,
    needsDate,
    needsSchedule,
    immediateAmount:
      !estimated && paydaysRemaining === 0 ? remainingForNextPayment : 0,
    estimated,
  };
}

export function salaryOccurrences(salary, start, end) {
  if (
    !validRange(start, end) ||
    !Number.isFinite(dateTime(salary.firstPayDate))
  )
    return [];
  const anchor = salary.firstPayDate;
  if (anchor > end) return [];
  const payPeriods = salary.payFrequency === "biweekly" ? 26 : 24;
  const amount = roundMoney((number(salary.amount) * 12) / payPeriods);
  const result = [];
  if (salary.payFrequency === "biweekly") {
    const anchorTime = dateTime(anchor);
    const offset = Math.max(
      0,
      Math.ceil((dateTime(start) - anchorTime) / (14 * DAY_MS)),
    );
    for (
      let time = anchorTime + offset * 14 * DAY_MS;
      time <= dateTime(end);
      time += 14 * DAY_MS
    ) {
      result.push({ date: isoDate(time), amount, currency: salary.currency });
    }
  } else {
    const day = Number(anchor.slice(8));
    const days = day <= 15 ? [day, day + 15] : [day - 15, day];
    eachMonth(start, end, (year, month) => {
      for (const dueDay of days) {
        const date = monthDate(year, month, dueDay);
        if (date >= start && date <= end && date >= anchor)
          result.push({ date, amount, currency: salary.currency });
      }
    });
  }
  return result;
}

export function getSummary(document, rate, asOf = localDate()) {
  const salary = document.salary || {};
  const bills = (document.bills || []).map((bill) => billAtDate(bill, asOf));
  const allocations = document.allocations || [];
  const monthlyUsd = convert(salary.amount, salary.currency, "USD", rate);
  const monthlyPhp = convert(salary.amount, salary.currency, "PHP", rate);
  const payPeriods = salary.payFrequency === "biweekly" ? 26 : 24;
  const monthlyBills = bills.filter(
    (bill) => bill.cadence !== "annual" && bill.cadence !== "payday",
  );
  const paydayBills = bills.filter((bill) => bill.cadence === "payday");
  const annualBills = bills.filter((bill) => bill.cadence === "annual");
  const annualFunding = annualBills.map((bill) => ({
    billId: bill.id,
    name: bill.name,
    currency: bill.currency,
    ...getAnnualBillFunding(bill, payPeriods, { salary, asOf }),
  }));
  const monthlyBillsUsd = roundMoney(
    monthlyBills
      .filter((bill) => bill.currency !== "PHP")
      .reduce((total, bill) => total + number(bill.amount), 0),
  );
  const monthlyBillsPhp = roundMoney(
    monthlyBills
      .filter((bill) => bill.currency === "PHP")
      .reduce((total, bill) => total + number(bill.amount), 0),
  );
  const paydayBillsUsd = roundMoney(
    paydayBills
      .filter((bill) => bill.currency !== "PHP")
      .reduce((total, bill) => total + number(bill.amount), 0),
  );
  const paydayBillsPhp = roundMoney(
    paydayBills
      .filter((bill) => bill.currency === "PHP")
      .reduce((total, bill) => total + number(bill.amount), 0),
  );
  const paydayMonthlyUsd = roundMoney((paydayBillsUsd * payPeriods) / 12);
  const paydayMonthlyPhp = roundMoney((paydayBillsPhp * payPeriods) / 12);
  // Recurring bill totals are monthly equivalents for charts and commitments.
  const billsUsd = roundMoney(monthlyBillsUsd + paydayMonthlyUsd);
  const billsPhp = roundMoney(monthlyBillsPhp + paydayMonthlyPhp);
  function annualTotal(field, currency) {
    const native = annualFunding.reduce(
      (totals, bill) => {
        totals[bill.currency === "PHP" ? "PHP" : "USD"] += bill[field];
        return totals;
      },
      { USD: 0, PHP: 0 },
    );
    // Convert the opposite native total once to retain cents in each currency.
    return currency === "PHP"
      ? roundMoney(native.PHP + convert(native.USD, "USD", "PHP", rate))
      : roundMoney(native.USD + convert(native.PHP, "PHP", "USD", rate));
  }
  const annualUsd = annualTotal("amount", "USD");
  const annualPhp = annualTotal("amount", "PHP");
  const annualSavedUsd = annualTotal("savedAmount", "USD");
  const annualSavedPhp = annualTotal("savedAmount", "PHP");
  const annualRemainingUsd = annualTotal("remainingAmount", "USD");
  const annualRemainingPhp = annualTotal("remainingAmount", "PHP");
  const annualMonthlyUsd = annualTotal("monthlyAmount", "USD");
  const annualMonthlyPhp = annualTotal("monthlyAmount", "PHP");
  const annualPerPeriodUsd = annualTotal("perPeriodAmount", "USD");
  const annualPerPeriodPhp = annualTotal("perPeriodAmount", "PHP");
  const annualImmediateUsd = annualTotal("immediateAmount", "USD");
  const annualImmediatePhp = annualTotal("immediateAmount", "PHP");
  const monthlyCommitmentsUsd = roundMoney(
    billsUsd + convert(billsPhp, "PHP", "USD", rate) + annualMonthlyUsd,
  );
  const monthlyCommitmentsPhp = roundMoney(
    billsPhp + convert(billsUsd, "USD", "PHP", rate) + annualMonthlyPhp,
  );
  const incomePerPeriodUsd = roundMoney((monthlyUsd * 12) / payPeriods);
  // Add native per-payday amounts directly instead of round-tripping monthly averages.
  const billsUsdPerPeriod = roundMoney(
    (monthlyBillsUsd * 12) / payPeriods + paydayBillsUsd,
  );
  const billsPhpPerPeriod = roundMoney(
    (monthlyBillsPhp * 12) / payPeriods + paydayBillsPhp,
  );
  const billsPhpPerPeriodUsd = convert(billsPhpPerPeriod, "PHP", "USD", rate);
  const remainingPerPeriodUsd = roundMoney(
    incomePerPeriodUsd -
      billsUsdPerPeriod -
      billsPhpPerPeriodUsd -
      annualPerPeriodUsd,
  );
  const allocationsPerPeriodUsd = roundMoney(
    allocations.reduce(
      (total, allocation) =>
        total + convert(allocation.amount, allocation.currency, "USD", rate),
      0,
    ),
  );
  return {
    monthlyUsd,
    monthlyPhp,
    billsUsd,
    billsPhp,
    monthlyBillsUsd,
    monthlyBillsPhp,
    paydayBillsUsd,
    paydayBillsPhp,
    paydayMonthlyUsd,
    paydayMonthlyPhp,
    annualUsd,
    annualPhp,
    annualSavedUsd,
    annualSavedPhp,
    annualRemainingUsd,
    annualRemainingPhp,
    annualFunding,
    annualImmediateUsd,
    annualImmediatePhp,
    annualEstimatedCount: annualFunding.filter((funding) => funding.estimated)
      .length,
    annualMonthlyUsd,
    annualMonthlyPhp,
    monthlyCommitmentsUsd,
    monthlyRemainingUsd: roundMoney(monthlyUsd - monthlyCommitmentsUsd),
    monthlyCommitmentsPhp,
    monthlyRemainingPhp: roundMoney(monthlyPhp - monthlyCommitmentsPhp),
    payPeriods,
    incomePerPeriodUsd,
    billsUsdPerPeriod,
    billsPhpPerPeriod,
    billsPhpPerPeriodUsd,
    annualPerPeriodUsd,
    annualPerPeriodPhp,
    remainingPerPeriodUsd,
    allocationsPerPeriodUsd,
    unallocatedPerPeriodUsd: roundMoney(
      remainingPerPeriodUsd - allocationsPerPeriodUsd,
    ),
  };
}

function nativeFlow(amount, currency, kind) {
  const rounded = roundMoney(amount);
  const signed = rounded === 0 ? 0 : (kind === "income" ? 1 : -1) * rounded;
  return {
    amount: roundMoney(amount),
    currency,
    usd: currency === "PHP" ? 0 : signed,
    php: currency === "PHP" ? signed : 0,
  };
}

function normalizedDescription(value) {
  return (
    String(value || "")
      .toLowerCase()
      .match(/[a-z0-9]+/g) || []
  ).join(" ");
}

// Card purchases often post after their purchase date, sometimes with a bank
// suffix added to the merchant. Only one native receipt and one custom task
// may use that evidence; exact matches and explicit ownership keep priority.
function postedManualAssignments(forecasts, transactions, today) {
  const seen = new Set();
  const posted = transactions.filter((transaction) => {
    if (transaction.id == null || seen.has(String(transaction.id)) || transaction.pending ||
        transaction.awaitingBankSync || !transaction.provider || transaction.planId != null || transaction.planRowId != null ||
        transaction.planScheduledRowId != null ||
        !Number.isFinite(dateTime(transaction.date)) || transaction.date > today ||
        isStatementReconciliationTransaction(transaction)) return false;
    seen.add(String(transaction.id));
    return true;
  });
  const custom = forecasts.filter((row) => row.source === "manual" && row.accountId != null &&
    ["income", "expense"].includes(row.kind));
  const exactOwners = new Set(custom.filter((row) => transactions.some((transaction) =>
    !transaction.pending && !transaction.awaitingBankSync && transaction.date <= today &&
    forecastMatchesTransaction(row, transaction))).map((row) => row.id));
  const eligible = (row, transaction) => billMatchAssignmentAllows(row, transaction) &&
    (pendingPlanMatch(row, { ...transaction, pending: true }) ||
      (row.kind === "expense" && billAmountVarianceMatches({ ...row, source: "bill" }, transaction) &&
        pendingPlanMatch({ ...row, amount: transaction.amount }, { ...transaction, pending: true })));
  const matches = posted.map((transaction) => ({ transaction,
    rows: forecasts.some((row) => forecastMatchesTransaction(row, transaction)) ? []
      : custom.filter((row) => !exactOwners.has(row.id) && eligible(row, transaction)),
  }));
  return new Map(matches.filter(({ rows }) => rows.length === 1 &&
    posted.filter((transaction) => eligible(rows[0], transaction)).length === 1)
    .map(({ transaction, rows }) => [String(transaction.id), rows[0].id]));
}

// Pending receipts are evidence of an unsettled task, separate from posted rows.
function pendingBankAssignments(forecasts, transactions, today) {
  const candidates = forecasts.filter((row) => ["manual", "bill"].includes(row.source) && ["income", "expense"].includes(row.kind) &&
    (row.accountId != null || row.source === "bill") && !transactions.some((transaction) => !transaction.pending && transaction.provider &&
      !transaction.awaitingBankSync && (forecastMatchesTransaction(row, transaction) || exactPlanTransaction(row, transaction))));
  const seen = new Set();
  const pending = transactions.filter((transaction) => {
    if (!transaction.pending || transaction.id == null ||
        seen.has(String(transaction.id)) || !Number.isFinite(dateTime(transaction.date)) || transaction.date > today ||
        !["income", "expense"].includes(transaction.kind) || !(Number(transaction.amount) > 0)) return false;
    seen.add(String(transaction.id));
    return true;
  });
  const matches = pending.map((transaction) => {
    const eligible = candidates.filter((row) => pendingPlanMatch(row, transaction));
    const exact = eligible.filter((row) => exactPlanTransaction(row, transaction));
    return { transaction, rows: exact.length ? exact : eligible, exact: exact.length > 0 };
  });
  const reserved = new Set(matches.filter((match) => match.exact).flatMap((match) => match.rows.map((row) => row.id)));
  for (const match of matches) if (!match.exact) match.rows = match.rows.filter((row) => !reserved.has(row.id));
  const counts = new Map();
  for (const match of matches) for (const row of match.rows) counts.set(row.id, (counts.get(row.id) || 0) + 1);
  return new Map(matches.filter((match) => match.rows.length === 1 && counts.get(match.rows[0].id) === 1)
    .map((match) => [match.rows[0].id, match.transaction]));
}

function billMatchAssignmentAllows(forecast, transaction) {
  if (forecast.source === "bill" && Math.abs(forecast.amount - transaction.amount) > 0.0100001 && transaction.billVarianceRowId !== undefined &&
      String(forecast.id) !== String(transaction.billVarianceRowId)) return false;
  const assigned = transaction.billMatchRowId ?? transaction.matchingOnlyForecastId;
  return assigned == null || String(forecast.id) === String(assigned);
}

function exactPlanTransaction(forecast, transaction) {
  return !isStatementReconciliationTransaction(transaction) && forecast.source === "manual" && forecast.planId != null && transaction.planId != null &&
    transaction.planRowId != null && String(forecast.planId) === String(transaction.planId) &&
    String(forecast.id) === String(transaction.planRowId);
}

function scheduledPlanTransaction(forecast, transaction) {
  return !isStatementReconciliationTransaction(transaction) && billMatchAssignmentAllows(forecast, transaction) && forecast.planId != null && transaction.planId != null && transaction.planScheduledRowId != null &&
    String(forecast.planId) === String(transaction.planId) && String(forecast.id) === String(transaction.planScheduledRowId);
}

function unpaidForecastAmount(forecast, paid, amount = forecast.amount) {
  const remaining = Math.max(0, roundMoney(amount - paid));
  // Bill matching already accepts one cent of rounding. Linked receipts and
  // card projections must not create a remainder for that same difference.
  return forecast.source === "bill" && paid > 0 && remaining <= 0.01 ? 0 : remaining;
}

export function forecastMatchesTransaction(forecast, transaction) {
  if (transaction.pending || isStatementReconciliationTransaction(transaction)) return false;
  if (!billMatchAssignmentAllows(forecast, transaction)) return false;
  if (forecast.partialPayment && scheduledPlanTransaction(forecast, transaction)) return false;
  if (
    ["conversion", "transfer"].includes(forecast.kind) ||
    forecast.kind !== transaction.kind ||
    forecast.currency !== transaction.currency
  )
    return false;
  if (
    forecast.accountId != null &&
    Number(forecast.accountId) !== Number(transaction.accountId)
  )
    return false;
  if (forecast.source === "manual" && forecast.manualMatchTransactionId != null &&
      String(forecast.manualMatchTransactionId) !== String(transaction.transactionId ?? transaction.id)) return false;
  if (forecast.source === "manual" && transaction.planRowId != null)
    return exactPlanTransaction(forecast, transaction);
  const assignedManual = forecast.source === "manual" && transaction.manualMatchRowId != null &&
    transaction.manualMatchRowId === forecast.id;
  const amountVariance = Math.abs(forecast.amount - transaction.amount) > 0.0100001;
  if (amountVariance && !assignedManual && !billAmountVarianceMatches(forecast, transaction)) return false;
  const distance =
    Math.abs(dateTime(forecast.date) - dateTime(transaction.date)) / DAY_MS;
  if (!Number.isFinite(distance) || distance > 3) return false;
  const actualDescription = normalizedDescription(
    [transaction.merchant, transaction.category, transaction.note]
      .filter(Boolean)
      .join(" "),
  );
  if (forecast.source === "salary")
    return /\b(salary|payroll|paycheck|wages|direct deposit|electronic deposit)\b/.test(
      actualDescription,
    );
  if (forecast.source === "manual")
    return (
      assignedManual || (distance === 0 &&
      normalizedDescription(forecast.description) ===
        normalizedDescription(transaction.merchant))
    );
  if (forecast.source === "bill") {
    if (amountVariance) return true;
    const billName = normalizedBillDescription(forecast.description);
    const billMerchant = normalizedBillDescription(actualDescription);
    if (!billName) return false;
    if (` ${billMerchant} `.includes(` ${billName} `)) return true;
    const ignored = new Set([
      "bill",
      "annual",
      "monthly",
      "subscription",
      "domain",
      "webapp",
    ]);
    const tokens = billName
      .split(" ")
      .filter((token) => token.length >= 3 && !ignored.has(token));
    const actualTokens = new Set(billMerchant.split(" "));
    return (
      tokens.length > 0 && tokens.every((token) => actualTokens.has(token))
    );
  }
  return false;
}

function paydayIndex(salary, date) {
  if (salary.payFrequency === "biweekly")
    return Math.round(
      (dateTime(date) - dateTime(salary.firstPayDate)) / (14 * DAY_MS),
    );
  const anchor = salary.firstPayDate;
  const day = Number(anchor.slice(8));
  const firstDay = day <= 15 ? day : day - 15;
  const [year, month] = date.split("-").map(Number);
  const [anchorYear, anchorMonth] = anchor.split("-").map(Number);
  const firstDate = monthDate(year, month - 1, firstDay);
  return (
    ((year - anchorYear) * 12 + month - anchorMonth) * 2 +
    (date === firstDate ? 0 : 1) -
    (day <= 15 ? 0 : 1)
  );
}

function reserveContribution(annualAmount, periods, index) {
  const cents = Math.round(number(annualAmount) * 100);
  const base = Math.floor(cents / periods);
  const remainder = cents % periods;
  const position = ((index % periods) + periods) % periods;
  // Spread pennies over complete pay cycles instead of accumulating rounding drift.
  return (base + (position < remainder ? 1 : 0)) / 100;
}

/** Item savings are part of, rather than additional to, an existing opening reserve. */
export function getAnnualReserveOpening(plan, document) {
  const savings = { USD: 0, PHP: 0 };
  for (const bill of document?.bills || []) {
    if (bill.cadence !== "annual" || !["USD", "PHP"].includes(bill.currency))
      continue;
    savings[bill.currency] = roundMoney(
      savings[bill.currency] + getAnnualBillFunding(bill).savedAmount,
    );
  }
  const openingUsd = Math.max(0, roundMoney(plan?.openingReserveUsd));
  const openingPhp = Math.max(0, roundMoney(plan?.openingReservePhp));
  return {
    usd: Math.max(openingUsd, savings.USD),
    php: Math.max(openingPhp, savings.PHP),
    billSavingsUsd: savings.USD,
    billSavingsPhp: savings.PHP,
    unassignedUsd: Math.max(0, roundMoney(openingUsd - savings.USD)),
    unassignedPhp: Math.max(0, roundMoney(openingPhp - savings.PHP)),
  };
}

/** Live trackers follow current balances; dated snapshots remain available for historical plans. */
export function getPlanOpening(plan, accounts = [], document = {}) {
  const flatUsd = roundMoney(plan?.openingUsd);
  const flatPhp = roundMoney(plan?.openingPhp);
  const contributions = [];
  const warnings = [];
  const byId = new Map(accounts.map((account) => [Number(account.id), account]));
  const saved = new Map((plan?.balanceMode === "snapshot" ? plan.accountOpeningBalances || [] : [])
    .map((row) => [Number(row.accountId), row.balance]));
  const seen = new Set();
  let accountUsd = 0;
  let accountPhp = 0;
  let reserveExcludedUsd = 0;
  let reserveExcludedPhp = 0;
  const earmarks = new Map();
  for (const bill of document.bills || []) {
    if (bill.cadence !== "annual" || bill.reserveAccountId == null) continue;
    const key = `${Number(bill.reserveAccountId)}:${bill.currency}`;
    earmarks.set(key, roundMoney((earmarks.get(key) || 0) + getAnnualBillFunding(bill).savedAmount));
  }
  for (const selected of plan?.startingAccounts || []) {
    const accountId = Number(selected.accountId);
    const percentage = Number(selected.percentage);
    if (!Number.isSafeInteger(accountId) || accountId < 1 || seen.has(accountId)) {
      warnings.push("A starting balance account is invalid or selected more than once.");
      continue;
    }
    seen.add(accountId);
    const account = byId.get(accountId);
    const name = account?.name || `Account ${accountId}`;
    if (
      !account || (!saved.has(accountId) && (account.isArchived || account.is_archived ||
      account.mergedIntoAccountId || account.merged_into_account_id))
    ) {
      warnings.push(`${name}: its live starting balance account is unavailable or removed.`);
      continue;
    }
    if (
      !["USD", "PHP"].includes(account.currency) ||
      ["credit", "loan"].includes(account.type || account.account_type)
    ) {
      warnings.push(`${name}: choose a USD or PHP account that holds funds for the starting balance.`);
      continue;
    }
    if (!Number.isFinite(percentage) || percentage < 0 || percentage > 100) {
      warnings.push(`${name}: its starting balance percentage must be between 0 and 100.`);
      continue;
    }
    const value = saved.has(accountId) ? saved.get(accountId) : Object.hasOwn(account, "nativeCurrentBalance")
      ? account.nativeCurrentBalance : account.currentBalance;
    if (!["number", "string"].includes(typeof value) ||
        (typeof value === "string" && !value.trim()) || !Number.isFinite(Number(value))) {
      warnings.push(`${name}: a current bank balance is unavailable; it is excluded from the starting balance.`);
      continue;
    }
    const balance = roundMoney(value);
    const normalizedPercentage = roundMoney(percentage);
    const amount = roundMoney(balance * normalizedPercentage / 100);
    const reserveExcluded = Math.min(Math.max(0, amount), earmarks.get(`${accountId}:${account.currency}`) || 0);
    const availableAmount = roundMoney(amount - reserveExcluded);
    contributions.push({
      accountId, currency: account.currency, percentage: normalizedPercentage,
      balance, amount, availableAmount, reserveExcluded, name, mask: account.mask || "",
      ...(saved.has(accountId) ? { isSnapshot: true } : {}),
    });
    if (account.currency === "USD") {
      accountUsd = roundMoney(accountUsd + amount);
      reserveExcludedUsd = roundMoney(reserveExcludedUsd + reserveExcluded);
    } else {
      accountPhp = roundMoney(accountPhp + amount);
      reserveExcludedPhp = roundMoney(reserveExcludedPhp + reserveExcluded);
    }
  }
  const totalUsd = roundMoney(flatUsd + accountUsd);
  const totalPhp = roundMoney(flatPhp + accountPhp);
  return {
    usd: roundMoney(totalUsd - reserveExcludedUsd), php: roundMoney(totalPhp - reserveExcludedPhp),
    totalUsd, totalPhp, reserveExcludedUsd, reserveExcludedPhp,
    flatUsd, flatPhp, accountUsd, accountPhp, contributions, warnings,
  };
}

const transferTransaction = (row) =>
  !isStatementReconciliationTransaction(row) && /^(?:transfer(?: in| out)?|internal transfer|account transfer|loan payments?)$/i.test(
    String(row.category || "").trim(),
  );

function matchesTransferLeg(row, transaction, leg) {
  const exact = exactPlanTransaction(row, transaction);
  return billMatchAssignmentAllows(row, transaction) &&
    (exact || transferTransaction(transaction) || Number(transaction.creditCardPaymentFor) === Number(row.toAccountId)) &&
    Number(transaction.accountId) === Number(leg.accountId) && transaction.currency === leg.currency &&
    (transaction.kind === "income" ? 1 : -1) === Math.sign(leg.amount) &&
    (exact || (Math.abs(Number(transaction.amount) - Math.abs(leg.amount)) < 0.005 &&
      Math.abs(dateTime(transaction.date) - dateTime(row.date)) <= 3 * DAY_MS));
}

// Issued statements use reported or manually entered obligations. Unbilled balances are
// projected separately so the same debt is never charged in both cycles.
function creditCardStatements(accounts) {
  const statements = new Map();
  for (const account of accounts) {
    const due = account.creditCardDue;
    const balance = due?.statementBalance;
    if ((account.type || account.account_type) !== "credit" ||
        account.isArchived || account.is_archived || account.mergedIntoAccountId || account.merged_into_account_id ||
        account.isSyncExcluded || account.is_sync_excluded ||
        !["USD", "PHP"].includes(account.currency) || !Number.isSafeInteger(Number(account.id)) || Number(account.id) <= 0 ||
        !Number.isFinite(dateTime(due?.dueDate)) ||
        !["number", "string"].includes(typeof balance) || !String(balance).trim() ||
        !Number.isFinite(Number(balance)) || Number(balance) < 0) continue;
    statements.set(Number(account.id), { account, due, statementBalance: roundMoney(balance) });
  }
  return statements;
}

function creditCardPayments(statement, transactions, today, consumedDebits, statements, accountsById) {
  const { account, due, statementBalance } = statement;
  const statementDate = Number.isFinite(dateTime(due.lastStatementDate)) && due.lastStatementDate <= due.dueDate
    ? due.lastStatementDate : null;
  const inStatement = (date, transaction) => {
    if (!Number.isFinite(dateTime(date)) || date > today) return false;
    if (Number(transaction?.creditCardPaymentFor) === Number(account.id) &&
        Number.isFinite(dateTime(transaction?.creditCardPaymentDueDate)))
      return transaction.creditCardPaymentDueDate === due.dueDate;
    return statementDate ? date > statementDate : date >= addDays(getCreditCardPaymentDate(account, due.dueDate), -3);
  };
  const seen = new Set();
  const posted = transactions.filter((transaction) => {
    if (transaction.id != null) {
      if (seen.has(String(transaction.id))) return false;
      seen.add(String(transaction.id));
    }
    return !isStatementReconciliationTransaction(transaction) && !transaction.pending && inStatement(transaction.date, transaction) && transaction.currency === account.currency &&
      Number.isFinite(Number(transaction.amount)) && Number(transaction.amount) > 0;
  });
  const paymentDescription = (row) => /\b(payment|payments|autopay|autopayment)\b/.test(normalizedDescription(
    [row.merchant, row.category, row.note].filter(Boolean).join(" "),
  ));
  const credits = posted.filter((transaction) => Number(transaction.accountId) === Number(account.id) &&
    transaction.kind === "income" && (Number(transaction.creditCardPaymentFor) === Number(account.id) ||
      transferTransaction(transaction) || paymentDescription(transaction)));
  const evidence = [...credits];
  // Bank debits only reduce this particular card's due when the receiving leg
  // identifies it, or the debit explicitly names the card. An equal amount alone
  // cannot identify which card was paid.
  const namedCardAccountId = (row) => {
    if (row.creditCardPaymentFor != null) return Number(row.creditCardPaymentFor);
    const words = new Set(normalizedDescription([row.merchant, row.note].filter(Boolean).join(" ")).split(" "));
    const named = [...statements.values()].filter(({ account: candidate }) => {
      if (candidate.mask && words.has(String(candidate.mask))) return true;
      const names = [candidate.name, candidate.officialName, candidate.institutionName].filter(Boolean).map((name) => normalizedDescription(name)
        .split(" ").filter((word) => word.length >= 3 && !["credit", "card", "bank", "checking", "savings", "account"].includes(word)));
      return names.some((tokens) => tokens.length && tokens.every((word) => words.has(word)));
    });
    const masked = named.filter(({ account: candidate }) => candidate.mask && words.has(String(candidate.mask)));
    const candidates = masked.length ? masked : named;
    return candidates.length === 1 ? Number(candidates[0].account.id) : null;
  };
  const explicitlyNamesCard = (row) => namedCardAccountId(row) === Number(account.id);
  const debits = posted.filter((transaction) => transaction.kind === "expense" &&
    Number(transaction.accountId) !== Number(account.id) && !consumedDebits.has(String(transaction.id)) &&
    (namedCardAccountId(transaction) == null || explicitlyNamesCard(transaction)) &&
    !["credit", "loan"].includes(accountsById.get(Number(transaction.accountId))?.type || transaction.accountType) &&
    (Number(transaction.creditCardPaymentFor) === Number(account.id) || transferTransaction(transaction) || paymentDescription(transaction)));
  for (const credit of credits) {
    const candidates = debits.filter((debit) => !consumedDebits.has(String(debit.id)) &&
      Math.abs(Number(debit.amount) - Number(credit.amount)) < 0.005 &&
      Math.abs(dateTime(debit.date) - dateTime(credit.date)) <= 3 * DAY_MS);
    const debit = candidates.length === 1 ? candidates[0] : candidates.find(explicitlyNamesCard);
    if (debit) { evidence.push(debit); consumedDebits.add(String(debit.id)); }
  }
  let paidAmount = roundMoney(credits.reduce((total, payment) => total + Number(payment.amount), 0));
  for (const debit of debits.filter((row) => !consumedDebits.has(String(row.id)) && explicitlyNamesCard(row))) {
    evidence.push(debit);
    consumedDebits.add(String(debit.id));
    paidAmount = roundMoney(paidAmount + Number(debit.amount));
  }
  const lastAmount = Number(due.lastPaymentAmount);
  if (inStatement(due.lastPaymentDate) && Number.isFinite(lastAmount) && lastAmount > 0 &&
      !evidence.some((row) => Math.abs(dateTime(row.date) - dateTime(due.lastPaymentDate)) <= 3 * DAY_MS && Math.abs(Number(row.amount) - lastAmount) < 0.005))
    paidAmount = roundMoney(paidAmount + lastAmount);
  return {
    paidAmount: Math.min(statementBalance, paidAmount),
    paymentTransactionIds: [...new Set(evidence.map((row) => row.id).filter((value) => value != null))],
    lastPaymentDate: evidence.map((row) => row.date).concat(inStatement(due.lastPaymentDate) && lastAmount > 0 ? [due.lastPaymentDate] : []).sort().at(-1),
  };
}

const postedBankPaymentEvidence = (row, today) => !row.pending && !row.awaitingBankSync &&
  !row.is_provider_removed && row.duplicate_of_id == null && !isStatementReconciliationTransaction(row) &&
  Number.isFinite(dateTime(row.date)) && row.date <= today && Number(row.amount) > 0;

function reportedCardPayments(accounts, transactions, today) {
  const seen = new Set();
  const posted = transactions.filter((row) => {
    const key = String(row.id ?? row.transactionId ?? "");
    if (key && seen.has(key)) return false;
    if (key) seen.add(key);
    return postedBankPaymentEvidence(row, today);
  });
  return accounts.filter((account) => account.isLinked && (account.type || account.account_type) === "credit" &&
    !account.isArchived && !account.is_archived && !account.isSyncExcluded && !account.is_sync_excluded &&
    !account.mergedIntoAccountId && !account.merged_into_account_id).flatMap((account) => {
    const due = account.creditCardDue;
    if (!["USD", "PHP"].includes(account.currency)) return [];
    const observations = [...(account.providerCardPayments || []),
      { date: due?.lastPaymentDate, amount: due?.lastPaymentAmount }];
    const payments = new Map();
    for (const observation of observations) {
      const date = observation?.date;
      const amount = Number(observation?.amount);
      if (!Number.isFinite(dateTime(date)) || date > today || !Number.isFinite(amount) || amount <= 0) continue;
      const key = `${date}:${Math.round(amount * 100)}`;
      payments.set(key, { date, amount: roundMoney(amount) });
    }
    const claimedReceipts = new Set();
    return [...payments.values()].sort((first, second) => first.date.localeCompare(second.date) || first.amount - second.amount)
      .map(({ date, amount }) => {
        const candidate = posted.filter((row) => !claimedReceipts.has(row) && Number(row.accountId) === Number(account.id) &&
          row.currency === account.currency && row.kind === "income" && Math.abs(Number(row.amount) - amount) < 0.005 &&
          Math.abs(dateTime(row.date) - dateTime(date)) <= 7 * DAY_MS)
          .sort((first, second) => first.date.localeCompare(second.date) || String(first.id).localeCompare(String(second.id)))[0];
        if (candidate) claimedReceipts.add(candidate);
        return { account, date, amount, posted, receipts: candidate ? [candidate] : [] };
      });
  });
}

/** Provider-reported receiving credits reconstruct history until the bank feed supplies their rows. */
export function getProviderCardPaymentHistory(accounts = [], transactions = [], { today = localDate() } = {}) {
  return reportedCardPayments(accounts, transactions, today).filter((payment) => !payment.receipts.length).map(({ account, date, amount }) => ({
    id: `provider-payment:${Number(account.id)}:${date}:${Math.round(amount * 100)}`, date,
    accountId: Number(account.id), accountType: "credit", currency: account.currency, amount, kind: "income",
    merchant: `${account.name || "Credit card"} · payment received`, category: "Transfer In", providerReportedPayment: true,
    creditCardPaymentFor: Number(account.id),
    pending: false,
  }));
}

/** A receiving card can post before its funding bank withdraws the money. */
export function getBankPaymentFundingRows(plan, accounts = [], transactions = [], { today = localDate() } = {}) {
  const byId = new Map(accounts.map((account) => [Number(account.id), account]));
  const tokens = (value) => normalizedDescription(value).split(" ").filter((word) => word.length >= 3 &&
    !["credit", "card", "bank", "account", "checking", "savings", "payment", "payments"].includes(word));
  const cardIdentityScore = (row, card) => {
    if (row.creditCardPaymentFor != null) return Number(row.creditCardPaymentFor) === Number(card.id) ? 3 : 0;
    const words = new Set(normalizedDescription([row.merchant, row.note].filter(Boolean).join(" ")).split(" "));
    if (card.mask && words.has(String(card.mask))) return 3;
    if ([card.name, card.officialName].map(tokens).some((name) => name.length && name.every((word) => words.has(word)))) return 2;
    const institution = tokens(card.institutionName);
    return institution.length && institution.every((word) => words.has(word)) ? 1 : 0;
  };
  const payments = reportedCardPayments(accounts, transactions, today).filter(({ date }) =>
    !Number.isFinite(dateTime(plan?.restart?.date)) || date > plan.restart.date);
  const fundingAccountId = (account) => Number(plan?.accountLinks?.[`available${account.currency === "PHP" ? "Php" : "Usd"}AccountId`]);
  const identifiesPaymentCard = (row, account) => {
    const eligible = payments.filter((payment) => fundingAccountId(payment.account) === Number(row.accountId) &&
      payment.account.currency === row.currency && Math.abs(payment.amount - Number(row.amount)) < 0.005 &&
      Math.abs(dateTime(row.date) - dateTime(payment.date)) <= 7 * DAY_MS)
      .map((payment) => ({ accountId: Number(payment.account.id), score: cardIdentityScore(row, payment.account) }));
    const strongest = Math.max(0, ...eligible.map((payment) => payment.score));
    const identified = new Set(eligible.filter((payment) => strongest > 0 && payment.score === strongest).map((payment) => payment.accountId));
    return identified.size === 1 && identified.has(Number(account.id));
  };
  const claimedDebits = new Set();
  const rows = [];
  for (const { account, date, amount, posted } of payments) {
    const fundingId = fundingAccountId(account);
    const funding = byId.get(fundingId);
    if (!funding || funding.currency !== account.currency || ["credit", "loan"].includes(funding.type || funding.account_type) ||
        funding.isArchived || funding.is_archived || funding.isSyncExcluded || funding.is_sync_excluded ||
        funding.mergedIntoAccountId || funding.merged_into_account_id) continue;
    const debits = posted.filter((row) => Number(row.accountId) === fundingId && row.currency === account.currency &&
      row.kind === "expense" && (!funding.isLinked || Boolean(row.provider || row.external_provider)) &&
      !claimedDebits.has(String(row.id)) && Math.abs(Number(row.amount) - amount) < 0.005 &&
      Math.abs(dateTime(row.date) - dateTime(date)) <= 7 * DAY_MS && identifiesPaymentCard(row, account));
    if (debits.length === 1) { claimedDebits.add(String(debits[0].id)); continue; }
    const pendingDebits = transactions.filter((row) => row.pending && Number(row.accountId) === fundingId &&
      row.currency === account.currency && row.kind === "expense" && Boolean(row.provider || row.external_provider) &&
      !row.is_provider_removed && row.duplicate_of_id == null && Number.isFinite(dateTime(row.date)) && row.date <= today &&
      Math.abs(Number(row.amount) - amount) < 0.005 && Math.abs(dateTime(row.date) - dateTime(date)) <= 7 * DAY_MS &&
      identifiesPaymentCard(row, account));
    const pendingDebitIds = [...new Set(pendingDebits.map((row) => String(row.id)))];
    // Existing explicit transfers already own their outstanding funding leg.
    if ((plan?.entries || []).some((entry) => entry.kind === "transfer" && Number(entry.fromAccountId) === fundingId &&
        Number(entry.toAccountId) === Number(account.id) && entry.currency === account.currency &&
        (entry.amountMode === "cardBalance" || Math.abs(Number(entry.amount) - amount) < 0.005) &&
        Math.abs(dateTime(entry.date) - dateTime(date)) <= 7 * DAY_MS)) continue;
    rows.push({ id: `bank-payment:${Number(account.id)}:${date}:${Math.round(amount * 100)}`, source: "bankPayment", kind: "transfer",
      date: today, projectionDate: today, cardPaymentPostedDate: date, bankPaymentInTransit: true, fundingDebitPending: true,
      description: `${account.name || "Credit card"} · payment received; bank withdrawal pending`,
      fromAccountId: fundingId, toAccountId: Number(account.id), creditAccountId: Number(account.id), amount, currency: account.currency,
      usd: account.currency === "USD" ? -amount : 0, php: account.currency === "PHP" ? -amount : 0,
      completed: false, completionSource: null, receivingCreditReported: true,
      pendingFundingTransactionIds: pendingDebitIds.length === 1 ? pendingDebitIds : [],
      fundingAccountName: funding.name || "Funding account", receivingAccountName: account.name || "Credit card" });
  }
  return rows;
}

/** Bank balances can settle before the transaction feed replaces its old authorizations. */
export function getBankPendingBalanceReconciliations(accounts = [], transactions = [], { today = localDate() } = {}) {
  const byAccount = new Map(accounts.filter((account) => account.isLinked &&
    !["credit", "loan"].includes(account.type || account.account_type) && !account.isArchived && !account.is_archived &&
    !account.isSyncExcluded && !account.is_sync_excluded && !account.mergedIntoAccountId && !account.merged_into_account_id)
    .map((account) => [Number(account.id), account]));
  const pending = new Map();
  const seen = new Set();
  for (const transaction of transactions) {
    const accountId = Number(transaction.accountId);
    if (transaction.id == null || seen.has(String(transaction.id))) continue;
    seen.add(String(transaction.id));
    if (!transaction.pending || !(transaction.provider || transaction.external_provider) ||
        transaction.is_provider_removed || transaction.duplicate_of_id != null || transaction.kind !== "expense" ||
        !Number.isFinite(dateTime(transaction.date)) || transaction.date > today ||
        byAccount.get(accountId)?.currency !== transaction.currency ||
        !Number.isFinite(Number(transaction.amount)) || !(Number(transaction.amount) > 0)) continue;
    pending.set(accountId, roundMoney((pending.get(accountId) || 0) + Number(transaction.amount)));
  }
  const reconciliations = new Map();
  for (const [accountId, pendingAmount] of pending) {
    const account = byAccount.get(accountId);
    const balances = [account.nativeCurrentBalance, account.nativeAvailableBalance];
    if (!balances.every((value) => ["number", "string"].includes(typeof value) && String(value).trim() && Number.isFinite(Number(value)))) continue;
    const [currentBalance, availableBalance] = balances.map((value) => roundMoney(value));
    const amount = Math.max(0, roundMoney(currentBalance - availableBalance));
    if (pendingAmount > amount + 0.0000001) reconciliations.set(accountId, {
      accountId, currentBalance, availableBalance, pendingAmount, amount, asOf: today,
    });
  }
  return reconciliations;
}

/** Project each unreflected bank withdrawal once, retaining any already-recorded receiving leg. */
export function withBankPendingFundingRows(plan, rows = [], accounts = [], transactions = [], { today = localDate(), matchingRows = [] } = {}) {
  rows = rows.filter((row) => !row.unexplainedBankPendingFunds);
  const byAccount = new Map(accounts.filter((account) => account.isLinked &&
    !["credit", "loan"].includes(account.type || account.account_type) && !account.isArchived && !account.is_archived &&
    !account.isSyncExcluded && !account.is_sync_excluded && !account.mergedIntoAccountId && !account.merged_into_account_id)
    .map((account) => [Number(account.id), account]));
  const seen = new Set();
  const history = transactions.filter((transaction) => {
    if (transaction.id == null || seen.has(String(transaction.id))) return false;
    seen.add(String(transaction.id));
    return Number.isFinite(dateTime(transaction.date)) && transaction.date <= today && !transaction.is_provider_removed &&
      transaction.duplicate_of_id == null && !isStatementReconciliationTransaction(transaction);
  });
  const claimed = new Set(rows.flatMap((row) => [...(row.pendingTransactionIds || []), ...(row.pendingFundingTransactionIds || [])]).map(String));
  const manual = history.filter((transaction) => transaction.awaitingBankSync && !transaction.pending &&
    transaction.planId != null && transaction.planRowId != null && transaction.kind === "expense" &&
    Number(transaction.amount) > 0 && byAccount.get(Number(transaction.accountId))?.currency === transaction.currency &&
    (!Number.isFinite(dateTime(plan?.restart?.date)) || transaction.date > plan.restart.date ||
      (transaction.date === plan.restart.date && /^\d+$/.test(String(transaction.id)) && /^\d+$/.test(String(plan.restart.transactionId)) &&
        BigInt(transaction.id) > BigInt(plan.restart.transactionId))));
  const providerPending = history.filter((transaction) => transaction.pending && Boolean(transaction.provider || transaction.external_provider) &&
    transaction.kind === "expense" && Number(transaction.amount) > 0 &&
    byAccount.get(Number(transaction.accountId))?.currency === transaction.currency);
  const reconciliations = getBankPendingBalanceReconciliations(accounts, history, { today });
  const reconciledPending = new Map(providerPending.filter((transaction) => reconciliations.has(Number(transaction.accountId)))
    .map((transaction) => [String(transaction.id), reconciliations.get(Number(transaction.accountId))]));
  // The bank is authoritative when its balance has advanced ahead of its feed.
  // Keep each full authorization as evidence, but do not guess which one posted
  // or subtract all of them again. Their remaining aggregate hold is shown once.
  rows = rows.map((row) => {
    const reconciliation = [...(row.pendingTransactionIds || []), ...(row.pendingFundingTransactionIds || [])]
      .map((id) => reconciledPending.get(String(id))).find(Boolean);
    return reconciliation ? { ...row, pendingBankFunding: [], bankPendingBalanceReconciled: true,
      bankPendingReconciliation: reconciliation } : row;
  });
  const pending = providerPending.filter((transaction) => !claimed.has(String(transaction.id)));
  const capacity = new Map([...byAccount].map(([accountId, account]) => {
    const values = [account.nativeCurrentBalance, account.nativeAvailableBalance];
    const known = values.every((value) => ["number", "string"].includes(typeof value) && String(value).trim() && Number.isFinite(Number(value)));
    return [accountId, known ? Math.max(0, roundMoney(Number(values[0]) - Number(values[1]))) : null];
  }));
  const useCapacity = (accountId, amount, requireFull = false) => {
    const remaining = capacity.get(Number(accountId));
    if (remaining == null || (requireFull && remaining + 0.0000001 < Number(amount))) return false;
    capacity.set(Number(accountId), Math.max(0, roundMoney(remaining - Number(amount))));
    return true;
  };
  // Actual authorizations own their bank-held funds first. A separately
  // confirmed card payment can remain a commitment before its bank hold appears.
  for (const transaction of providerPending) if (!reconciliations.has(Number(transaction.accountId)))
    useCapacity(transaction.accountId, transaction.amount);
  const heldProviderIds = new Set(providerPending.map((transaction) => String(transaction.id)));
  for (const row of rows.filter((candidate) => candidate.bankPaymentInTransit)) {
    if (!(row.pendingFundingTransactionIds || []).some((id) => heldProviderIds.has(String(id))))
      useCapacity(row.fromAccountId, row.amount, true);
  }
  const ownerFor = (transaction) => {
    const entry = (plan?.entries || []).find((candidate) => String(transaction.planRowId) === `entry:${candidate.id}` ||
      (candidate.recurrence && candidate.recurrence !== "once" && String(transaction.planRowId).startsWith(`entry:${candidate.id}:`) &&
        Number.isFinite(dateTime(String(transaction.planRowId).slice(`entry:${candidate.id}:`.length)))));
    const loaded = [...rows, ...matchingRows].find((row) =>
      (!entry || !["conversion", "transfer"].includes(entry.kind) || row.kind === entry.kind) && row.kind !== "income" &&
      ([row.id, row.completionKey, row.planRowId, row.matchedForecast?.id]
      .filter((value) => value != null).some((value) => String(value) === String(transaction.planRowId)) ||
      String(row.transactionId) === String(transaction.id) || (row.recordedTransactions || [])
        .some((receipt) => String(receipt.transactionId ?? receipt.id) === String(transaction.id))));
    if (loaded) return loaded;
    if (!entry) return null;
    const recordedTransactions = history.filter((receipt) => String(receipt.planId) === String(transaction.planId) &&
      String(receipt.planRowId) === String(transaction.planRowId));
    const receiving = recordedTransactions.find((receipt) => receipt.kind === "income" && !receipt.pending && !receipt.awaitingBankSync &&
      Number(receipt.accountId) === Number(entry.toAccountId));
    const reconstructed = { ...entry, id: transaction.planRowId, entryId: entry.id, source: "manual", date: transaction.date,
      description: transaction.merchant || entry.description, amount: Number(transaction.amount), currency: transaction.currency,
      recordedTransactions, matchedTransactionIds: recordedTransactions.filter((receipt) => !receipt.pending && !receipt.awaitingBankSync).map((receipt) => receipt.id),
      ...nativeFlow(transaction.amount, transaction.currency, "expense") };
    if (entry.kind === "conversion" && receiving) Object.assign(reconstructed, { receivedAmount: Number(receiving.amount),
      receivingAmountRecorded: Number(receiving.amount), receivingCurrencyRecorded: receiving.currency,
      ...(receiving.currency === "PHP" ? { php: Number(receiving.amount) } : { usd: Number(receiving.amount) }) });
    return reconstructed;
  };
  const matches = (receipt, transaction) => {
    if (Number(receipt.accountId) !== Number(transaction.accountId) || receipt.currency !== transaction.currency ||
        Math.abs(Number(receipt.amount) - Number(transaction.amount)) >= 0.005) return false;
    if (transaction.planId != null || transaction.planRowId != null)
      return String(transaction.planId) === String(receipt.planId) && String(transaction.planRowId) === String(receipt.planRowId);
    const owner = ownerFor(receipt);
    return pendingPlanMatch({ source: "manual", id: receipt.planRowId, planId: receipt.planId, accountId: receipt.accountId,
      kind: receipt.kind, currency: receipt.currency, amount: receipt.amount, date: receipt.date, description: receipt.merchant,
      ...(owner?.kind === "conversion" ? { signature: ["conversion", null, owner.fromAccountId, owner.toAccountId] }
        : { signature: ["expense", Number(receipt.accountId)] }) }, transaction);
  };
  const groups = [];
  const consumedManual = new Set();
  const confirmedReplacement = (receipt) => history.some((transaction) => !transaction.pending && !transaction.awaitingBankSync &&
    Boolean(transaction.provider || transaction.external_provider) && transaction.kind === "expense" &&
    Number(transaction.accountId) === Number(receipt.accountId) && transaction.currency === receipt.currency &&
    Math.abs(Number(transaction.amount) - Number(receipt.amount)) < 0.005 &&
    String(transaction.planId) === String(receipt.planId) && String(transaction.planRowId) === String(receipt.planRowId));
  const eligibleManual = manual.filter((receipt) => {
    const owner = ownerFor(receipt);
    return !(owner?.bankPending && !owner.pendingBankFunding) && !confirmedReplacement(receipt);
  });
  const exactHeldCandidates = new Map();
  for (const receipt of eligibleManual) {
    const accountId = Number(receipt.accountId);
    const held = capacity.get(accountId);
    if (held == null || Math.abs(held - Number(receipt.amount)) >= 0.005) continue;
    const candidates = exactHeldCandidates.get(accountId) || [];
    candidates.push(receipt);
    exactHeldCandidates.set(accountId, candidates);
  }
  // A newly recorded withdrawal that uniquely explains the whole remaining
  // hold takes priority over smaller, older commitments awaiting a feed match.
  // Provider authorizations have already claimed their funds above.
  const exactHeldOwners = new Set([...exactHeldCandidates.values()].filter((candidates) => candidates.length === 1).flat());
  for (const receipt of [...eligibleManual].sort((first, second) => Number(exactHeldOwners.has(second)) - Number(exactHeldOwners.has(first)))) {
    const owner = ownerFor(receipt);
    const key = `${receipt.planId}:${receipt.planRowId}:${receipt.accountId}:${receipt.currency}`;
    if (consumedManual.has(key)) continue;
    consumedManual.add(key);
    const candidates = pending.filter((transaction) => !claimed.has(String(transaction.id)) && matches(receipt, transaction));
    const unique = candidates.length === 1 && manual.filter((other) => matches(other, candidates[0])).length === 1 ? candidates[0] : null;
    // Awaiting a transaction-feed match alone does not establish a new hold:
    // the bank's posted balance may already include that recorded expense. Its
    // full native amount must fit bank-held funds not owned by another row.
    if (!unique && !useCapacity(receipt.accountId, receipt.amount, true)) continue;
    if (unique) claimed.add(String(unique.id));
    groups.push({ receipt, owner, providerPending: unique });
  }
  for (const transaction of pending) if (!claimed.has(String(transaction.id))) {
    claimed.add(String(transaction.id));
    groups.push({ receipt: transaction, owner: ownerFor(transaction), providerPending: transaction });
  }
  const overrides = new Map();
  const added = [];
  for (const { receipt, owner, providerPending } of groups) {
    const account = byAccount.get(Number(receipt.accountId));
    const movement = { accountId: Number(receipt.accountId), currency: receipt.currency, amount: roundMoney(receipt.amount) };
    const reconciliation = providerPending && reconciliations.get(Number(receipt.accountId));
    const row = { ...(owner || {}), id: owner?.id || `bank-pending-funding:${String(receipt.id)}`,
      source: owner?.source === "transaction" ? "bankPending" : owner?.source || "bankPending",
      ...(owner?.source === "transaction" ? { pendingOriginalSource: "transaction" } : {}),
      kind: owner?.kind || "expense", date: today, projectionDate: today,
      pendingOriginalDate: owner?.pendingOriginalDate || owner?.date || receipt.date, bankPending: true,
      pendingBankFunding: reconciliation ? [] : [movement], completed: false, completionSource: null, recordedInAccounts: false,
      ...(reconciliation ? { bankPendingBalanceReconciled: true, bankPendingReconciliation: reconciliation } : {}),
      amount: owner?.amount ?? movement.amount, currency: owner?.currency || receipt.currency,
      accountId: owner?.accountId ?? Number(receipt.accountId),
      description: owner?.description || receipt.merchant || "Bank withdrawal pending",
      pendingTransactionIds: providerPending ? [providerPending.id] : [],
      unreflectedTransactionIds: [receipt.id], linkedPlanRowId: receipt.planRowId || null,
      fundingAccountName: account.name || "Bank account" };
    if (!owner) Object.assign(row, nativeFlow(movement.amount, movement.currency, "expense"));
    if (owner && rows.some((existing) => existing.id === owner.id)) overrides.set(owner.id, row); else added.push(row);
  }
  for (const [accountId, amount] of capacity) if (amount != null && amount >= 0.005) {
    const account = byAccount.get(accountId);
    const reconciliation = reconciliations.get(accountId);
    added.push({ id: `bank-pending-other:${accountId}`, source: "bankPending", kind: "expense", date: today,
      projectionDate: today, pendingOriginalDate: today, bankPending: true, unexplainedBankPendingFunds: true,
      description: `${account.name || "Bank account"} · other pending bank funds`, accountId, currency: account.currency,
      ...nativeFlow(amount, account.currency, "expense"), pendingBankFunding: [{ accountId, currency: account.currency, amount }],
      pendingTransactionIds: [], unreflectedTransactionIds: [], completed: false, completionSource: null,
      bankAvailableEvidence: { currentBalance: Number(account.nativeCurrentBalance), availableBalance: Number(account.nativeAvailableBalance),
        amount, asOf: today }, ...(reconciliation ? { bankPendingBalanceReconciled: true,
        bankPendingReconciliation: reconciliation } : {}), fundingAccountName: account.name || "Bank account" });
  }
  return [...rows.map((row) => overrides.get(row.id) || row), ...added].sort((first, second) => first.date.localeCompare(second.date));
}

function knownCardBalance(value) {
  return ["number", "string"].includes(typeof value) && String(value).trim() && Number.isFinite(Number(value))
    ? roundMoney(value) : null;
}

function creditCardObligations(accounts, options = {}) {
  const today = Number.isFinite(dateTime(options.today)) ? options.today : localDate();
  const statements = creditCardStatements(accounts);
  const accountsById = new Map(accounts.map((account) => [Number(account.id), account]));
  const transactions = options.transactions || [];
  const consumedDebits = new Set();
  const consumedConfirmedDebits = new Set();
  const payments = new Map();
  const obligations = [];
  const createRows = new Map();
  for (const [accountId, statement] of statements) {
    const payment = creditCardPayments(statement, transactions, today, consumedDebits, statements, accountsById);
    // A locally saved payment can complete its planner row before the bank
    // reports it. It must not turn the bank's unchanged statement debt into
    // new, unbilled purchases in the following cycle.
    const confirmed = statement.account.isLinked === true
      ? creditCardPayments(statement, transactions.filter((transaction) => !transaction.awaitingBankSync),
        today, consumedConfirmedDebits, statements, accountsById) : payment;
    payments.set(accountId, { ...payment, confirmedPaidAmount: confirmed.paidAmount,
      committedPaymentAmount: roundMoney(Math.max(0, payment.paidAmount - confirmed.paidAmount)) });
  }
  for (const account of accounts) {
    const accountId = Number(account.id);
    const statement = statements.get(accountId);
    const due = account.creditCardDue;
    const manualStatement = account.isLinked !== true && account.creditCardDueStatus === "manual";
    const currentBalance = knownCardBalance(Object.hasOwn(account, "nativeCurrentBalance") ? account.nativeCurrentBalance : account.currentBalance);
    const payment = payments.get(accountId);
    const row = (dueDate, amount, metadata) => {
      const scheduledPaymentDate = getCreditCardPaymentDate(account, dueDate);
      const carriedPayment = options.carryPastPayments === true && !metadata.estimated && amount > 0 && scheduledPaymentDate < today;
      return {
        // Keep the bank's cycle date in the ID so adjusting autopay preserves
        // the statement's identity, completion history and annual-fee links.
        id: `creditCardDue:${accountId}:${dueDate}`,
        date: carriedPayment ? today : scheduledPaymentDate,
        scheduledPaymentDate,
        dueDate,
        missedPayment: amount > 0 && scheduledPaymentDate < today,
        paymentOverdue: amount > 0 && dueDate < today,
        ...(carriedPayment ? { carriedPayment: true } : {}),
        ...(metadata.committedPaymentAmount > 0 ? { awaitingBankSync: true } : {}),
        ...(manualStatement ? { manualStatement: true } : {}),
        ...(account.creditCardAutopayEnabled === true ? {
          autopayEnabled: true,
          autopayDaysBeforeDue: Number.isInteger(account.creditCardAutopayDaysBeforeDue) &&
            account.creditCardAutopayDaysBeforeDue >= 0 && account.creditCardAutopayDaysBeforeDue <= 31
            ? account.creditCardAutopayDaysBeforeDue : 7,
        } : {}),
        description: `${account.name || "Credit card"} · ${metadata.estimated ? "estimated next statement" : account.creditCardAutopayEnabled === true ? "automatic payment" : manualStatement ? "manual statement" : "statement due"}`,
        kind: "expense", source: "creditCardDue", accountId: null, creditAccountId: accountId,
        accountName: account.name || "Credit card", lastStatementDate: due?.lastStatementDate || null,
        statementStatus: account.creditCardDueStatus || null, statementSyncedAt: due?.syncedAt || null,
        currentBalance, plannedPaymentAmount: 0, editable: false,
        ...metadata, ...nativeFlow(amount, account.currency, "expense"),
      };
    };
    createRows.set(accountId, row);
    const remainingStatement = statement ? roundMoney(statement.statementBalance - payment.paidAmount) : 0;
    if (statement?.statementBalance > 0)
      obligations.push(row(due.dueDate, remainingStatement, { statementBalance: statement.statementBalance, ...payment }));
    if ((!manualStatement && account.isLinked !== true) || (account.type || account.account_type) !== "credit" ||
        account.isArchived || account.is_archived || account.mergedIntoAccountId || account.merged_into_account_id ||
        account.isSyncExcluded || account.is_sync_excluded ||
        !["USD", "PHP"].includes(account.currency) || !Number.isSafeInteger(accountId) || accountId <= 0 ||
        !Number.isFinite(dateTime(due?.dueDate)) || currentBalance === null || currentBalance <= 0) continue;
    const reportedStatement = knownCardBalance(due.statementBalance);
    if (reportedStatement !== null && reportedStatement < 0) continue;
    const confirmedStatement = statement
      ? roundMoney(statement.statementBalance - payment.confirmedPaidAmount) : 0;
    const unbilled = roundMoney(Math.max(0, currentBalance - confirmedStatement));
    if (unbilled <= 0) continue;
    const issued = Number.isFinite(dateTime(due.lastStatementDate)) && due.lastStatementDate <= due.dueDate && due.lastStatementDate <= today;
    const knownCycle = Boolean(statement && (manualStatement || statement.statementBalance > 0 || issued));
    let estimateDate = due.dueDate;
    if (knownCycle) {
      const anchor = new Date(dateTime(due.dueDate));
      const baseMonth = anchor.getUTCFullYear() * 12 + anchor.getUTCMonth();
      const current = new Date(dateTime(today));
      let month = Math.max(baseMonth + 1, current.getUTCFullYear() * 12 + current.getUTCMonth());
      estimateDate = monthDate(Math.floor(month / 12), month % 12, anchor.getUTCDate());
      while (getCreditCardPaymentDate(account, estimateDate) < today) {
        month += 1;
        estimateDate = monthDate(Math.floor(month / 12), month % 12, anchor.getUTCDate());
      }
    } else if (estimateDate < today) continue;
    obligations.push(row(estimateDate, unbilled, {
      estimated: true, estimatedBalance: unbilled, estimateDateIsReported: !knownCycle,
      statementBalance: null, paidAmount: 0, paymentTransactionIds: [],
    }));
    // A card with only a dated estimate still changes debt rather than
    // charging cash for each purchase as well as its projected payment.
    if (!statements.has(accountId)) statements.set(accountId, { account, due, statementBalance: null });
  }
  // Explicit planned transfers can already have posted outside the current
  // statement window. Their recorded legs must not fund the snapshot twice.
  const recordedPayments = new Map();
  const firstRecordedDate = transactions.filter((transaction) => Number.isFinite(dateTime(transaction.date)) && transaction.date <= today)
    .map((transaction) => transaction.date).sort()[0];
  if (firstRecordedDate) {
    const consumedRecordedDebits = new Set();
    for (const [accountId, statement] of statements)
      recordedPayments.set(accountId, creditCardPayments({ ...statement, statementBalance: 0,
        due: { ...statement.due, lastStatementDate: addDays(firstRecordedDate, -1) } },
      transactions, today, consumedRecordedDebits, statements, accountsById));
  }
  return { statements, payments, recordedPayments, obligations, createRows };
}

/** Current reported or manually entered dues and one estimate of each card's unbilled debt. */
export function getCreditCardObligations(accounts, options = {}) {
  return creditCardObligations(accounts || [], options).obligations;
}

// Bank statements remain exact. Known later cycles include scheduled purchases
// and local purchases the bank has not reported; both remain estimates.
function projectCreditCardCycles(cardObligations, charges, { today, endDate, pendingAmount }) {
  const byCycle = new Map();
  for (const [accountId, { account, due }] of cardObligations.statements) {
    const closing = due?.lastStatementDate;
    if ((account.isLinked !== true && account.creditCardDueStatus !== "manual") ||
        account.isArchived || account.is_archived || account.isSyncExcluded || account.is_sync_excluded ||
        account.mergedIntoAccountId || account.merged_into_account_id ||
        !Number.isFinite(dateTime(closing)) || closing > today || !Number.isFinite(dateTime(due.dueDate)) ||
        due.dueDate <= closing || dateTime(due.dueDate) - dateTime(closing) > 62 * DAY_MS) continue;
    const closeAnchor = new Date(dateTime(closing));
    const dueAnchor = new Date(dateTime(due.dueDate));
    const closeMonth = closeAnchor.getUTCFullYear() * 12 + closeAnchor.getUTCMonth();
    const dueMonth = dueAnchor.getUTCFullYear() * 12 + dueAnchor.getUTCMonth();
    const monthlyDate = (month, day) => monthDate(Math.floor(month / 12), month % 12, day);
    for (const charge of charges) {
      if (Number(charge.accountId) !== accountId || charge.currency !== account.currency ||
          !["income", "expense"].includes(charge.kind) || charge.restartBaseline ||
          (!charge.bankPending && !charge.unreportedCardPurchase && charge.date < today) || charge.date > endDate) continue;
      const pending = pendingAmount(charge);
      if (pending <= 0) continue;
      const effectiveDate = charge.bankPending && charge.date < today ? today : charge.date;
      const chargeDate = new Date(dateTime(effectiveDate));
      let month = Math.max(closeMonth + 1, chargeDate.getUTCFullYear() * 12 + chargeDate.getUTCMonth());
      if (monthlyDate(month, closeAnchor.getUTCDate()) < effectiveDate) month += 1;
      const estimatedClosingDate = monthlyDate(month, closeAnchor.getUTCDate());
      const dueDate = monthlyDate(month + dueMonth - closeMonth, dueAnchor.getUTCDate());
      // An autopay configured before this cycle could close cannot be treated
      // as an exact future statement schedule.
      if (getCreditCardPaymentDate(account, dueDate) < estimatedClosingDate) continue;
      const id = `creditCardDue:${accountId}:${dueDate}`;
      if (!byCycle.has(id)) byCycle.set(id, { accountId, dueDate, estimatedClosingDate, amount: 0 });
      const cycle = byCycle.get(id);
      cycle.amount = roundMoney(cycle.amount + (charge.kind === "expense" ? pending : -pending));
    }
  }
  for (const [id, cycle] of byCycle) {
    const existing = cardObligations.obligations.find((row) => row.id === id && row.estimated);
    const amount = Math.max(0, roundMoney((existing?.amount || 0) + cycle.amount));
    const metadata = { estimated: true, projectedCycle: true, projectedCharges: cycle.amount,
      estimatedClosingDate: cycle.estimatedClosingDate, estimatedBalance: amount, estimateDateIsReported: false,
      statementBalance: null, paidAmount: 0, paymentTransactionIds: [] };
    if (existing) Object.assign(existing, metadata, nativeFlow(amount, existing.currency, "expense"));
    else if (amount > 0) cardObligations.obligations.push(cardObligations.createRows.get(cycle.accountId)(cycle.dueDate, amount, metadata));
  }
}

// A card's current balance already contains its posted annual fees. Keep the
// charge and its cash settlement separate, including charges before a plan.
function annualCardCharges(document, accounts, obligations, transactions, today) {
  const byAccount = new Map(accounts.map((account) => [Number(account.id), account]));
  const seen = new Set();
  const posted = transactions.filter((transaction) => {
    if (transaction.id == null || seen.has(String(transaction.id))) return false;
    seen.add(String(transaction.id));
    return !transaction.pending && transaction.kind === "expense" &&
      Number.isFinite(dateTime(transaction.date)) && transaction.date <= today &&
      !transferTransaction(transaction) && Number(transaction.amount) > 0;
  });
  const candidates = [];
  for (const bill of document.bills || []) {
    const account = byAccount.get(Number(bill.accountId));
    if (bill.cadence !== "annual" || !account || (account.type || account.account_type) !== "credit" ||
        account.isArchived || account.is_archived || account.mergedIntoAccountId || account.merged_into_account_id ||
        account.currency !== bill.currency) continue;
    for (const transaction of posted) {
      if (Number(transaction.accountId) !== Number(account.id) || transaction.currency !== bill.currency) continue;
      const occurrences = billOccurrences(bill, addDays(transaction.date, -3), addDays(transaction.date, 3), document.salary);
      if (occurrences.length !== 1) continue;
      const occurrence = occurrences[0];
      const forecast = { ...occurrence, source: "bill", kind: "expense", accountId: bill.accountId, description: bill.name };
      const exactAmount = Math.abs(Number(transaction.amount) - Number(occurrence.amount)) <= 0.0100001;
      const description = normalizedDescription([transaction.merchant, transaction.category, transaction.note].filter(Boolean).join(" "));
      if (!forecastMatchesTransaction(forecast, transaction) &&
          !(exactAmount && /\b(?:annual|membership|member)\s+(?:fee|charge)\b/.test(description))) continue;
      const close = account.creditCardDue?.lastStatementDate;
      const closed = Number.isFinite(dateTime(close)) && close <= today;
      const expectedEstimated = closed ? transaction.date > close
        : !(Number(account.creditCardDue?.statementBalance) > 0);
      const due = obligations.filter((row) => row.creditAccountId === Number(account.id) &&
        Boolean(row.estimated) === expectedEstimated &&
        (row.amount > 0 || (!row.estimated && row.statementBalance > 0 && row.paidAmount >= row.statementBalance)) && row.date >= transaction.date &&
        transaction.date >= addDays(row.date, -93)).sort((a, b) => a.date.localeCompare(b.date))[0];
      candidates.push({ bill, account, transaction, occurrence, due });
    }
  }
  return candidates.filter((candidate) =>
    candidates.filter((other) => String(other.transaction.id) === String(candidate.transaction.id)).length === 1 &&
    candidates.filter((other) => other.bill.id === candidate.bill.id && other.occurrence.date === candidate.occurrence.date).length === 1);
}

// Allocate a one-off reserve total in cents while respecting each next payment's
// remaining funding. Repeating the weighted split after a cap is reached keeps
// larger overrides useful without overfunding an individual annual bill.
function overriddenReserveAllocations(candidates, requested) {
  const allocations = candidates.map((candidate) => ({ ...candidate, amount: 0 }));
  let remaining = Math.min(
    Math.max(0, Math.round(number(requested) * 100)),
    candidates.reduce((total, candidate) => total + Math.round(candidate.capacity * 100), 0),
  );
  while (remaining > 0) {
    const active = allocations.filter((allocation) => Math.round((allocation.capacity - allocation.amount) * 100) > 0);
    if (!active.length) break;
    const weight = (allocation) => allocation.defaultAmount || allocation.capacity;
    const totalWeight = active.reduce((total, allocation) => total + weight(allocation), 0);
    const shares = active.map((allocation, index) => {
      const exact = remaining * weight(allocation) / totalWeight;
      const capacity = Math.round((allocation.capacity - allocation.amount) * 100);
      return { allocation, index, exact, cents: Math.min(capacity, Math.floor(exact)), capacity };
    });
    let applied = shares.reduce((total, share) => total + share.cents, 0);
    for (const share of [...shares].sort((a, b) => (b.exact - Math.floor(b.exact)) - (a.exact - Math.floor(a.exact)) || a.index - b.index)) {
      if (applied >= remaining) break;
      if (share.cents < share.capacity) { share.cents += 1; applied += 1; }
    }
    if (!applied) break;
    for (const share of shares)
      share.allocation.amount = roundMoney(share.allocation.amount + share.cents / 100);
    remaining -= applied;
  }
  return allocations;
}

function planTransferLegs(row, rate) {
  const legs = [];
  const add = (accountId, amount, currency) => {
    if (accountId == null || !amount) return false;
    legs.push({ accountId: Number(accountId), amount: roundMoney(amount), currency });
    return true;
  };
  const pair = (from, to, amount, currency, toAmount = amount, toCurrency = currency) => {
    if (from == null || to == null || Number(from) === Number(to)) return false;
    add(from, -amount, currency);
    add(to, toAmount, toCurrency);
    return true;
  };
  if (row.source === "reserve") {
    if (!(row.reserveAllocations || []).every((allocation) => pair(
      allocation.sourceAccountId, allocation.reserveAccountId, allocation.amount, row.currency,
    ))) return [];
  } else if (row.source === "allocation" && row.allocationKind === "savings") {
    if (!pair(row.sourceAccountId, row.accountId, row.amount, row.currency)) return [];
  } else if (row.kind === "conversion") {
    const opposite = row.currency === "USD" ? "PHP" : "USD";
    if (row.fromAccountId != null && row.toAccountId != null && Number(row.fromAccountId) === Number(row.toAccountId)) return [];
    // A planner-default conversion can track just one native account. Match
    // that known leg without inventing an account for its other currency.
    add(row.fromAccountId, -row.amount, row.currency);
    add(row.toAccountId, conversionReceivedAmount(row, rate), opposite);
  } else if (row.kind === "transfer") {
    if (!pair(row.fromAccountId, row.toAccountId, row.amount, row.currency)) return [];
  }
  const grouped = new Map();
  for (const leg of legs) {
    const key = `${leg.accountId}:${leg.currency}:${Math.sign(leg.amount)}`;
    const previous = grouped.get(key);
    grouped.set(key, { ...leg, amount: roundMoney(leg.amount + (previous?.amount || 0)) });
  }
  return [...grouped.values()];
}

function planCompletion(rows, plan, actual, document, rate, today) {
  const manual = new Map((plan.completedRows || []).map((row) => [row.rowId, row.completedAt]));
  const posted = actual.filter((row) => !row.scheduled && row.date <= today &&
    (!row.matchingOnly || row.matchingOnlyForecastId != null));
  const consumed = new Set(posted.filter((row) => row.matchedForecast && row.matchedForecast.source !== "creditCardDue").map((row) => row.id));
  return rows.map((row) => {
    const completionKey = row.matchedForecast?.id || row.id;
    if (row.bankPending || row.bankPendingRemoved) return { ...row, completionKey,
      completed: false, completionSource: null, recordedInAccounts: false, matchedTransactionIds: [] };
    let matches = row.source === "transaction" && !row.scheduled && row.date <= today ? [row] : [];
    if (!matches.length && row.source !== "transaction") {
      if (["salary", "bill", "manual"].includes(row.source)) {
        const match = posted.find((transaction) =>
          !consumed.has(transaction.id) && billMatchAssignmentAllows(row, transaction) && (row.matchedOutsideWindow
            ? transaction.matchingOnlyForecastId === row.id
            : !transaction.matchingOnly || transaction.matchingOnlyForecastId === row.id) && (forecastMatchesTransaction(row, transaction) ||
            (row.deferReserveToCardDue && row.annualChargeTransactionId != null && String(row.annualChargeTransactionId) === String(transaction.transactionId))),
        );
        if (match) matches = [match];
      }
      const legs = planTransferLegs(row, rate);
      if (!matches.length && legs.length) {
        const selected = new Set();
        const candidates = legs.map((leg) => {
          const match = posted.find((transaction) =>
            !consumed.has(transaction.id) && !selected.has(transaction.id) && matchesTransferLeg(row, transaction, leg));
          if (match) selected.add(match.id);
          return match;
        });
        if (candidates.every(Boolean)) matches = candidates;
      } else if (!matches.length && row.source === "allocation" && row.allocationKind === "expense" && row.accountId != null) {
        const allocation = document.allocations?.find((allocation) => allocation.id === row.allocationId);
        const match = posted.find((transaction) =>
          !consumed.has(transaction.id) && forecastMatchesTransaction(
            { ...row, source: "bill", description: row.isOverride ? row.description : allocation?.name || row.description }, transaction,
          ),
        );
        if (match) matches = [match];
      }
    }
    // A recorded row can be shown as posted and also explain one forecast task.
    // Only forecast matches consume its eligibility for another forecast task.
    if (row.source !== "transaction")
      for (const match of matches) consumed.add(match.id);
    const automatic = matches.length > 0;
    const recordedByPlan = automatic && matches.every((match) => match.planGenerated);
    const statementPaid = row.source === "creditCardDue" && !row.estimated && row.statementBalance > 0 && row.amount === 0 && row.paidAmount >= row.statementBalance;
    const completedAt = automatic
      ? `${matches.map((match) => match.date).sort().at(-1)}T00:00:00.000Z`
      : statementPaid && row.lastPaymentDate ? `${row.lastPaymentDate}T00:00:00.000Z`
        : row.source === "creditCardDue" ? null : manual.get(completionKey);
    return {
      ...row, completionKey,
      completed: automatic || statementPaid || Boolean(completedAt),
      completionSource: automatic ? recordedByPlan ? "plan" : "transaction" : statementPaid ? "transaction" : completedAt ? "manual" : null,
      ...(completedAt ? { completedAt } : {}),
      ...(recordedByPlan ? { planGenerated: true, recordedInAccounts: true } : {}),
      ...(automatic ? { awaitingBankSync: matches.some((match) => match.awaitingBankSync) } : {}),
      ...(matches.length && matches.every((match) => match.manualPlannerSource) ? { manualPlannerSource: true } : {}),
      ...(row.matchedOutsideWindow ? { recordedTransactions: matches.map((match) => ({ ...match })) } : {}),
      matchedTransactionIds: row.source === "creditCardDue" ? row.paymentTransactionIds || [] : matches.map((match) => match.transactionId).filter((id) => id != null),
    };
  });
}

// Linked funding can vary from its forecast. Adopt a bank amount only when one
// complete, same-day pair identifies this task without a competing plan entry.
function linkedFundingPair(row, expectedAmount, rows, actual, today, document) {
  const fundingAccounts = (candidate) => {
    if (candidate.source === "reserve")
      return (candidate.reserveAllocations || []).map((allocation) => [allocation.sourceAccountId, allocation.reserveAccountId]);
    if (candidate.source === "allocation" && candidate.allocationKind === "savings")
      return [[candidate.sourceAccountId, candidate.accountId]];
    if (candidate.kind === "transfer") return [[candidate.fromAccountId, candidate.toAccountId]];
    return [];
  };
  const accounts = fundingAccounts(row);
  if (!accounts.length) return null;
  const [source, destination] = accounts[0].map(Number);
  if (!source || !destination || source === destination || accounts.some(([from, to]) => Number(from) !== source || Number(to) !== destination)) return null;
  if (rows.some((other) => other.id !== row.id && other.currency === row.currency &&
      Math.abs(dateTime(other.date) - dateTime(row.date)) <= 3 * DAY_MS &&
      fundingAccounts(other).some(([from, to]) => Number(from) === source && Number(to) === destination))) return null;
  const posted = actual.filter((transaction) => billMatchAssignmentAllows(row, transaction) && !transaction.scheduled && transaction.date <= today &&
    transaction.date === row.date && transaction.currency === row.currency && transferTransaction(transaction) &&
    !transaction.matchedForecast &&
    !rows.some((other) => other.id !== row.id && other.source === "allocation" && other.allocationKind === "expense" &&
      forecastMatchesTransaction({ ...other, source: "bill", description: other.isOverride ? other.description :
        document.allocations?.find((allocation) => allocation.id === other.allocationId)?.name || other.description }, transaction)));
  const pairs = [];
  for (const debit of posted.filter((transaction) => transaction.kind === "expense" && Number(transaction.accountId) === source)) {
    for (const credit of posted.filter((transaction) => transaction.kind === "income" && Number(transaction.accountId) === destination &&
        Math.abs(transaction.amount - debit.amount) < 0.005)) pairs.push([debit, credit]);
  }
  if (pairs.some(([debit]) => Math.abs(debit.amount - expectedAmount) < 0.005) || pairs.length !== 1) return null;
  const [debit, credit] = pairs[0];
  const sameAmount = (transaction) => Math.abs(transaction.amount - debit.amount) < 0.005;
  if (posted.filter((transaction) => transaction.kind === "income" && Number(transaction.accountId) !== source && sameAmount(transaction)).length !== 1 ||
      posted.filter((transaction) => transaction.kind === "expense" && Number(transaction.accountId) !== destination && sameAmount(transaction)).length !== 1) return null;
  return { amount: debit.amount, debit, credit, source, destination };
}

// Linked columns describe native accounts. A planned transfer and its imported
// debit/credit are one ledger event, with the bank records retained as evidence.
function linkedPlanTransactions(rows, plan, actual, accounts, rate, today) {
  const posted = actual.filter((row) => !row.scheduled && row.date <= today &&
    (!row.matchingOnly || row.matchingOnlyForecastId != null));
  const consumed = new Set(posted.filter((row) => row.matchedForecast && row.matchedForecast.source !== "creditCardDue")
    .map((row) => String(row.transactionId)));
  const coalescedIds = new Set();
  const byId = new Map(posted.map((row) => [String(row.transactionId), row]));
  const appliedById = new Map(rows.filter((row) => row.source === "transaction")
    .map((row) => [String(row.transactionId), row]));
  const logical = new Map();
  for (const row of rows) {
    if (row.source === "transaction" || row.source === "creditCardDue") continue;
    const legs = planTransferLegs(row, rate);
    const expenseAllocation = row.source === "allocation" && row.allocationKind === "expense";
    const matchedPayment = ["salary", "bill", "manual"].includes(row.source) && ["transaction", "plan"].includes(row.completionSource);
    if (!legs.length && !expenseAllocation && !matchedPayment) continue;
    const selected = new Set();
    const candidates = legs.length ? legs.map((leg) => {
      const match = posted.find((transaction) =>
        !consumed.has(String(transaction.transactionId)) && !selected.has(String(transaction.transactionId)) &&
        matchesTransferLeg(row, transaction, leg));
      if (match) selected.add(String(match.transactionId));
      return match;
    }) : (row.matchedTransactionIds || []).map((id) => byId.get(String(id)))
      .filter((transaction) => transaction && !consumed.has(String(transaction.transactionId)));
    const evidence = candidates.filter(Boolean);
    if (!evidence.length) continue;
    for (const transaction of evidence) {
      consumed.add(String(transaction.transactionId));
      coalescedIds.add(String(transaction.transactionId));
    }
    const complete = legs.length ? candidates.every(Boolean) : true;
    const recordedByPlan = complete && evidence.every((transaction) => transaction.planGenerated);
    const recordedDate = evidence.map((transaction) => transaction.date).sort().at(-1);
    const conversion = complete && row.kind === "conversion" &&
      (plan.includeTransactions !== false || evidence.every((transaction) => exactPlanTransaction(row, transaction)));
    const receipt = conversion ? evidence.find((transaction) => transaction.kind === "income" &&
      Number(transaction.accountId) === Number(row.toAccountId)) : null;
    const debit = conversion ? evidence.find((transaction) => transaction.kind === "expense" &&
      Number(transaction.accountId) === Number(row.fromAccountId)) : null;
    const recordedFlows = ["USD", "PHP"].map((currency) => roundMoney(evidence.reduce((total, transaction) => total +
      (transaction.currency === currency ? (transaction.kind === "income" ? 1 : -1) * transaction.amount : 0), 0)));
    const applied = Object.fromEntries(["Usd", "Php"].map((suffix, index) => [`balanceApplied${suffix}`,
      plan.includeTransactions === false
        ? conversion && row[`balanceApplied${suffix}`] ? recordedFlows[index] : row[`balanceApplied${suffix}`]
        : roundMoney((row[`balanceApplied${suffix}`] || 0) + evidence.reduce((total, transaction) =>
          total + (appliedById.get(String(transaction.transactionId))?.[`balanceApplied${suffix}`] || 0), 0))]));
    logical.set(row.id, {
      ...row,
      ...applied,
      ...(conversion ? {
        usd: recordedFlows[0], php: recordedFlows[1],
        ...(debit ? { amount: debit.amount } : {}),
        ...(receipt ? { recordedConversionAmount: receipt.amount, recordedConversionCurrency: receipt.currency } : {}),
      } : {}),
      ...(complete && plan.includeTransactions !== false && !evidence.every((transaction) => transaction.matchingOnly)
        ? { date: recordedDate, scheduledDate: row.date } : {}),
      recordedTransactions: evidence.map((transaction) => ({ ...transaction })),
      ...(evidence.every((transaction) => transaction.manualPlannerSource) ? { manualPlannerSource: true } : {}),
      recordedTransactionsIncluded: plan.includeTransactions !== false,
      matchedTransactionIds: evidence.map((transaction) => transaction.transactionId),
      postedTransferAccountIds: [...new Set(evidence.map((transaction) => Number(transaction.accountId)))],
      ...(recordedByPlan ? { planGenerated: true, recordedInAccounts: true } : {}),
      awaitingBankSync: evidence.some((transaction) => transaction.awaitingBankSync),
      ...(complete ? { completed: true, completionSource: recordedByPlan ? "plan" : "transaction", completedAt: `${recordedDate}T00:00:00.000Z` } : {}),
    });
  }
  const visible = rows.filter((row) => row.source !== "transaction" || !coalescedIds.has(String(row.transactionId)))
    .map((row) => logical.get(row.id) || row);
  if (plan.includeTransactions !== false) {
    const linkedIds = new Set(Object.values(plan.accountLinks || {}).filter((id) => id != null).map(Number));
    const byAccount = new Map(accounts.map((account) => [Number(account.id), account]));
    const unclaimed = posted.filter((transaction) => !transaction.matchingOnly && !consumed.has(String(transaction.transactionId)) &&
      !transaction.creditCardPaymentFor && transferTransaction(transaction) && linkedIds.has(Number(transaction.accountId)) &&
      !["credit", "loan"].includes(byAccount.get(Number(transaction.accountId))?.type));
    const counterparts = (transaction) => unclaimed.filter((other) => other.kind !== transaction.kind &&
      Number(other.accountId) !== Number(transaction.accountId) && other.currency === transaction.currency &&
      Math.abs(other.amount - transaction.amount) < 0.005 && Math.abs(dateTime(other.date) - dateTime(transaction.date)) <= 3 * DAY_MS);
    const paired = new Set();
    for (const debit of unclaimed.filter((transaction) => transaction.kind === "expense")) {
      if (paired.has(String(debit.transactionId))) continue;
      const credits = counterparts(debit);
      if (credits.length !== 1 || counterparts(credits[0]).length !== 1) continue;
      const credit = credits[0];
      if (paired.has(String(credit.transactionId))) continue;
      paired.add(String(debit.transactionId));
      paired.add(String(credit.transactionId));
      const date = [debit.date, credit.date].sort().at(-1);
      const from = byAccount.get(Number(debit.accountId));
      const to = byAccount.get(Number(credit.accountId));
      visible.push({
        id: `transaction-pair:${debit.transactionId}:${credit.transactionId}`,
        date, description: `${from?.name || "Account transfer"} → ${to?.name || "Account"}`,
        source: "transaction", kind: "transfer", amount: debit.amount, currency: debit.currency,
        fromAccountId: Number(debit.accountId), toAccountId: Number(credit.accountId),
        usd: roundMoney(debit.usd + credit.usd), php: roundMoney(debit.php + credit.php),
        scheduled: false, completed: true, completionSource: "transaction", completedAt: `${date}T00:00:00.000Z`,
        completionKey: debit.id, matchedTransactionIds: [debit.transactionId, credit.transactionId],
        recordedTransactions: [{ ...debit }, { ...credit }], recordedTransactionsIncluded: true,
      });
    }
    if (paired.size) {
      for (let index = visible.length - 1; index >= 0; index--)
        if (visible[index].source === "transaction" && paired.has(String(visible[index].transactionId))) visible.splice(index, 1);
    }
  }
  let usd = rows.length ? roundMoney(rows[0].balanceUsd - (rows[0].balanceAppliedUsd || 0)) : 0;
  let php = rows.length ? roundMoney(rows[0].balancePhp - (rows[0].balanceAppliedPhp || 0)) : 0;
  return orderPlanRows(visible, plan).map((row) => {
    usd = roundMoney(usd + (row.balanceAppliedUsd || 0));
    php = roundMoney(php + (row.balanceAppliedPhp || 0));
    return { ...row, balanceUsd: usd, balancePhp: php };
  });
}

/** Available money and the annual-bill reserve are tracked as separate pockets. */
export function buildPlanRows(plan, document, rate, options = {}) {
  if (!validRange(plan.startDate, plan.endDate)) return [];
  const restart = plan.restart?.version === 1 && Number.isFinite(dateTime(plan.restart.date)) ? plan.restart : null;
  const coveredEntries = new Set(restart?.coveredEntryIds || []);
  const baselineTransaction = (transaction) => restart && transaction.date <= restart.date &&
    /^\d+$/.test(String(transaction.id)) && /^\d+$/.test(String(restart.transactionId)) &&
    BigInt(transaction.id) <= BigInt(restart.transactionId);
  const forecasts = [];
  const salary = document.salary || {};
  const linkedAccount = (pocket, currency, fallback) =>
    plan.accountLinks
      ? plan.accountLinks[`${pocket}${currency === "PHP" ? "Php" : "Usd"}AccountId`] ?? null
      : fallback ?? null;
  const cardAccountsById = new Map((options.accounts || []).map((account) => [Number(account.id), account]));
  const creditAccountIds = new Set((options.accounts || []).filter((account) =>
    (account.type || account.account_type) === "credit").map((account) => Number(account.id)));
  const cardPaymentTransactions = [...(options.transactions || []), ...(options.matchingTransactions || []), ...(options.creditCardPaymentTransactions || [])]
    .filter((transaction) => !isStatementReconciliationTransaction(transaction))
    .map((transaction) => {
      const assignment = options.billMatchAssignments?.get(String(transaction.transactionId ?? transaction.id));
      return { ...transaction, ...(assignment == null ? {} : { billMatchRowId: String(assignment) }) };
    });
  const baselinePlanRows = new Set(cardPaymentTransactions.filter((transaction) => baselineTransaction(transaction) &&
    String(transaction.planId) === String(plan.id) && transaction.planRowId != null).map((transaction) => String(transaction.planRowId)));
  const today = Number.isFinite(dateTime(options.today)) ? options.today : localDate();
  const pendingBankTransactions = cardPaymentTransactions.filter((transaction) => transaction.pending &&
    Number.isFinite(dateTime(transaction.date)) && transaction.date <= today &&
    (transaction.provider || transaction.bankPendingRemoved));
  const cardObligations = creditCardObligations(options.accounts || [], { transactions: cardPaymentTransactions, today,
    carryPastPayments: plan.endDate >= today });
  const { statements } = cardObligations;
  const annualCardLinks = annualCardCharges(document, options.accounts || [], cardObligations.obligations, cardPaymentTransactions, today);
  const overrides = new Map((plan.rowOverrides || []).map((row) => [row.rowId, row]));
  // Keep an occurrence addressable when its date is moved across a plan boundary.
  const originalDates = [...overrides.keys()]
    .map((rowId) => String(rowId).slice(-10))
    .filter((date) => Number.isFinite(dateTime(date)) &&
      date >= addDays(plan.startDate, -731) && date <= addDays(plan.endDate, 731));
  const matchingStart = [addDays(plan.startDate, -3), ...originalDates].sort()[0];
  // Earlier receipts can settle the preceding halo occurrence before another
  // receipt is considered for a bill inside this window.
  const matchingTransactionStart = [addDays(plan.startDate, -6), ...originalDates].sort()[0];
  const matchingEnd = [addDays(plan.endDate, 3), ...originalDates].sort().at(-1);
  const applyOverride = (row) => {
    const override = overrides.get(row.id);
    const metadata = {
      editable: true,
      isOverride: Boolean(override),
      originalDate: row.date,
      originalDescription: row.description,
      originalAmount: row.amount,
      ...(row.kind === "conversion" ? { originalReceivedAmount: row.receivedAmount ?? null } : {}),
    };
    if (!override) return { ...row, ...metadata };
    return {
      ...row,
      ...metadata,
      date: override.date,
      description: override.description,
      ...(row.kind === "conversion" && Object.hasOwn(override, "receivedAmount") ? { receivedAmount: override.receivedAmount } : {}),
      ...nativeFlow(override.amount, row.currency, row.kind),
    };
  };
  const paydays = salaryOccurrences(salary, matchingStart, matchingEnd);
  const payPeriods = salary.payFrequency === "biweekly" ? 26 : 24;
  // Keep boundary paydays as matching candidates even when forecast income is off.
  for (const occurrence of paydays)
    forecasts.push(applyOverride({
      id: `salary:${occurrence.date}`,
      date: occurrence.date,
      description: "Salary",
      kind: "income",
      source: "salary",
      accountId: linkedAccount("available", occurrence.currency, salary.accountId),
      paydayDate: occurrence.date,
      ...nativeFlow(occurrence.amount, occurrence.currency, "income"),
    }));
  for (const bill of document.bills || []) {
    for (const occurrence of billOccurrences(
      bill,
      matchingStart,
      matchingEnd,
      salary,
    )) {
      const recordedCharge = annualCardLinks.find((link) => link.bill.id === bill.id && link.occurrence.date === occurrence.date);
      const creditAccount = cardAccountsById.get(Number(bill.accountId));
      const cardBilled = bill.cadence === "annual" && creditAccount &&
        (creditAccount.type || creditAccount.account_type) === "credit";
      forecasts.push(applyOverride({
        id: `bill:${bill.id}:${occurrence.date}`,
        billId: bill.id,
        date: occurrence.date,
        description: occurrence.name ?? bill.name,
        kind: "expense",
        source: "bill",
        annualPayment: bill.cadence === "annual",
        accountId: bill.accountId ?? null,
        reserveAccountId: linkedAccount("annualReserve", occurrence.currency, bill.reserveAccountId),
        sourceAccountId: linkedAccount("available", occurrence.currency, bill.sourceAccountId ?? salary.accountId),
        ...(cardBilled ? { deferReserveToCardDue: true } : {}),
        ...(recordedCharge ? { annualChargeTransactionId: recordedCharge.transaction.id,
          annualCardDueId: recordedCharge.due?.id || null, annualChargeDate: recordedCharge.transaction.date } : {}),
        ...nativeFlow(occurrence.amount, occurrence.currency, "expense"),
      }));
      if (recordedCharge) Object.assign(forecasts.at(-1), { date: recordedCharge.transaction.date,
        ...nativeFlow(recordedCharge.transaction.amount, recordedCharge.transaction.currency, "expense") });
    }
  }
  const entryFlow = (entry) => {
    const flow = nativeFlow(entry.amount, entry.currency, entry.kind);
    if (entry.kind === "transfer") {
      flow.usd = 0;
      flow.php = 0;
    }
    if (entry.kind === "conversion") {
      if (entry.currency === "PHP")
        flow.usd = conversionReceivedAmount(entry, rate);
      else flow.php = conversionReceivedAmount(entry, rate);
    }
    return flow;
  };
  for (const entry of plan.entries || []) {
    const recurring = Boolean(entry.recurrence && entry.recurrence !== "once");
    const occurrenceStart = restart && plan.startDate < restart.date ? restart.date : plan.startDate;
    const occurrences = entryOccurrences(entry, occurrenceStart, plan.endDate, salary);
    if (!recurring && !occurrences.length && overrides.has(`entry:${entry.id}`))
      occurrences.push(...entryOccurrences(entry, entry.date, entry.date, salary));
    if (["income", "expense"].includes(entry.kind) && entry.accountId != null) {
      const dates = new Set(occurrences.map((occurrence) => occurrence.date));
      for (const transaction of cardPaymentTransactions.filter((transaction) => transaction.pending ||
        (transaction.provider && !transaction.awaitingBankSync && transaction.date <= today))) {
        if (Number(transaction.accountId) !== Number(entry.accountId) || transaction.currency !== entry.currency || transaction.kind !== entry.kind) continue;
        const exactDate = recurring && String(transaction.planRowId || "").startsWith(`entry:${entry.id}:`)
          ? String(transaction.planRowId).slice(`entry:${entry.id}:`.length) : !recurring ? entry.date : null;
        const nearby = entryOccurrences(entry, addDays(transaction.date, -3), addDays(transaction.date, 3), salary);
        if (Number.isFinite(dateTime(exactDate))) nearby.push(...entryOccurrences(entry, exactDate, exactDate, salary));
        for (const occurrence of nearby) if (!dates.has(occurrence.date)) {
          occurrences.push(occurrence);
          dates.add(occurrence.date);
        }
      }
    }
    if (recurring) {
      // Only reconstruct an out-of-range date when it is a real occurrence of
      // this series with an override. Unrelated IDs cannot invent extra rows.
      const prefix = `entry:${entry.id}:`;
      for (const rowId of overrides.keys()) {
        if (!String(rowId).startsWith(prefix)) continue;
        const originalDate = String(rowId).slice(prefix.length);
        if (originalDate >= occurrenceStart && originalDate <= plan.endDate) continue;
        if (!originalDates.includes(originalDate)) continue;
        if (occurrences.some((occurrence) => occurrence.date === originalDate)) continue;
        occurrences.push(...entryOccurrences(entry, originalDate, originalDate, salary));
      }
    }
    for (const occurrence of occurrences) {
      let row = {
        id: recurring ? `entry:${entry.id}:${occurrence.date}` : `entry:${entry.id}`,
        planId: plan.id,
        entryId: entry.id,
        date: occurrence.date,
        description: entry.description,
        kind: entry.kind,
        source: "manual",
        accountId: entry.accountId ?? null,
        fromAccountId: entry.fromAccountId ?? (entry.kind === "conversion" ? linkedAccount("available", entry.currency) : null),
        toAccountId: entry.toAccountId ?? (entry.kind === "conversion" ? linkedAccount("available", entry.currency === "USD" ? "PHP" : "USD") : null),
        ...(entry.amountMode === "cardBalance" ? { amountMode: "cardBalance" } : {}),
        ...(entry.kind === "conversion" && entry.receivedAmount != null ? { receivedAmount: entry.receivedAmount } : {}),
        ...(entry.scheduledRowId ? { scheduledRowId: entry.scheduledRowId } : {}),
        ...(recurring ? { recurring: true, recurrence: entry.recurrence } : {}),
        ...entryFlow(entry),
      };
      if (recurring || overrides.has(row.id)) row = applyOverride(row);
      const pendingCandidate = pendingBankTransactions.some((transaction) => pendingPlanMatch(row, transaction));
      if (restart && (row.date < restart.date || (coveredEntries.has(entry.id) && row.date <= restart.date)) && !pendingCandidate) continue;
      if (baselinePlanRows.has(row.id) && !pendingCandidate) continue;
      if (row.kind === "transfer" && row.amountMode === "cardBalance") {
        const card = cardAccountsById.get(Number(row.toAccountId));
        const balance = card && (card.type || card.account_type) === "credit" && card.currency === row.currency
          ? knownCardBalance(Object.hasOwn(card, "nativeCurrentBalance") ? card.nativeCurrentBalance : card.currentBalance) : null;
        const recorded = cardPaymentTransactions.find((transaction) => exactPlanTransaction(row, transaction) &&
          !transaction.pending && transaction.date <= today && transaction.currency === row.currency && Number(transaction.amount) > 0 &&
          ((transaction.kind === "expense" && Number(transaction.accountId) === Number(row.fromAccountId)) ||
            (transaction.kind === "income" && Number(transaction.accountId) === Number(row.toAccountId))));
        row.amount = recorded ? roundMoney(recorded.amount) : balance == null ? row.amount : Math.max(0, balance);
        row.liveCardBalance = !recorded && balance != null;
      }
      forecasts.push({ ...row, ...entryFlow(row) });
    }
  }
  for (const row of forecasts) {
    row.planId = plan.id;
    if (restart && row.source !== "manual" && row.date <= restart.date) row.restartBaseline = true;
  }
  // Approximate amounts need one unambiguous bill and one bank receipt. Exact
  // matches retain their existing priority; duplicate charges cannot claim a
  // bill simply because one happens to arrive first in the feed.
  const varianceAssignments = new Map();
  const seenVarianceReceipts = new Set();
  const postedVarianceReceipts = cardPaymentTransactions.filter((transaction) => {
    if (transaction.id == null || seenVarianceReceipts.has(String(transaction.id)) || transaction.pending ||
        transaction.awaitingBankSync || !Number.isFinite(dateTime(transaction.date)) || transaction.date > today ||
        transaction.date < matchingTransactionStart || transaction.date > matchingEnd) return false;
    seenVarianceReceipts.add(String(transaction.id));
    return true;
  });
  for (const transaction of postedVarianceReceipts) {
    const candidates = forecasts.filter((row) => row.source === "bill" && forecastMatchesTransaction(row, transaction));
    if (!candidates.some((row) => Math.abs(row.amount - transaction.amount) > 0.0100001)) continue;
    const only = candidates.length === 1 ? candidates[0] : null;
    const receipts = only ? postedVarianceReceipts.filter((receipt) => forecastMatchesTransaction(only, receipt)) : [];
    const competing = forecasts.some((row) => row.source !== "bill" && forecastMatchesTransaction(row, transaction));
    varianceAssignments.set(String(transaction.id), only && receipts.length === 1 && !competing ? only.id : "");
  }
  for (const transaction of cardPaymentTransactions) if (varianceAssignments.has(String(transaction.id)))
    transaction.billVarianceRowId = varianceAssignments.get(String(transaction.id));
  const manualAssignments = postedManualAssignments(forecasts, cardPaymentTransactions, today);
  for (const transaction of cardPaymentTransactions) if (manualAssignments.has(String(transaction.id))) {
    transaction.manualMatchRowId = manualAssignments.get(String(transaction.id));
    const row = forecasts.find((forecast) => forecast.id === transaction.manualMatchRowId);
    if (row) row.manualMatchTransactionId = transaction.id;
    if (row && Math.abs(row.amount - transaction.amount) > 0.0100001 && row.scheduledAmount == null)
      Object.assign(row, { scheduledAmount: row.amount, amountDifference: roundMoney(transaction.amount - row.amount) },
        nativeFlow(transaction.amount, row.currency, row.kind));
  }
  const pendingAssignments = pendingBankAssignments(forecasts, cardPaymentTransactions, today);
  const pendingProvisional = (transaction) => transaction.awaitingBankSync && transaction.planRowId != null &&
    String(transaction.planId) === String(plan.id) && pendingAssignments.has(String(transaction.planRowId));
  for (let index = forecasts.length - 1; index >= 0; index--) {
    const row = forecasts[index];
    const transaction = pendingAssignments.get(row.id);
    if (transaction) {
      const removed = Boolean(transaction.bankPendingRemoved);
      Object.assign(row, { bankPending: !removed, bankPendingRemoved: removed, pendingOriginalDate: row.date,
        pendingTransactionIds: removed ? [] : [transaction.id], pendingTransactions: removed ? [] : [{
          id: transaction.id, date: transaction.date, accountId: transaction.accountId, kind: transaction.kind,
          amount: roundMoney(transaction.amount), currency: transaction.currency, merchant: transaction.merchant || "",
          provider: transaction.provider || "", pending: true }],
        ...(!removed && row.source === "bill" && Math.abs(row.amount - transaction.amount) > 0.0100001
          ? { scheduledAmount: row.amount, amountDifference: roundMoney(transaction.amount - row.amount) } : {}),
        ...(!removed ? entryFlow({ ...row, amount: roundMoney(transaction.amount) }) : {}) });
      if (!removed && row.date < plan.startDate && plan.startDate >= today)
        Object.assign(row, { date: plan.startDate, carriedPending: true });
    }
    if (row.source === "manual" && !transaction && (baselinePlanRows.has(row.id) || (restart &&
        (row.date < restart.date || (coveredEntries.has(row.entryId) && row.date <= restart.date))))) forecasts.splice(index, 1);
  }
  // Project each card from its live debt through unpaid purchases, refunds and
  // payments. Recorded movements are already in that debt and cannot replay.
  const paymentEntries = orderPlanRows(forecasts.filter((row) => row.source === "manual" && row.kind === "transfer" &&
    (cardAccountsById.get(Number(row.toAccountId))?.type || cardAccountsById.get(Number(row.toAccountId))?.account_type) === "credit"), plan);
  const postedIds = new Set();
  const postedCardActivity = cardPaymentTransactions.filter((transaction, index) => {
    const key = transaction.id == null ? `index:${index}` : String(transaction.id);
    if (postedIds.has(key)) return false;
    postedIds.add(key);
    return !transaction.pending && !pendingProvisional(transaction) && transaction.date <= today;
  }).map((transaction) => {
    const billMatchRowId = options.billMatchAssignments?.get(String(transaction.transactionId ?? transaction.id));
    return billMatchRowId == null ? transaction : { ...transaction, billMatchRowId: String(billMatchRowId) };
  });
  const completedForecasts = new Set((plan.completedRows || []).filter((row) => !pendingAssignments.has(row.rowId)).map((row) => row.rowId));
  const claimedCardRecords = new Set();
  if (restart) {
    const usedBaselineBills = new Set();
    for (const transaction of postedCardActivity.filter(baselineTransaction).sort((first, second) =>
      first.date.localeCompare(second.date) || String(first.id).localeCompare(String(second.id)))) {
      const candidates = forecasts.filter((row) => row.restartBaseline && row.source === "bill" &&
        row.kind === transaction.kind && row.currency === transaction.currency &&
        (row.accountId == null || Number(row.accountId) === Number(transaction.accountId)) &&
        (scheduledPlanTransaction(row, transaction) || (!usedBaselineBills.has(row.id) && forecastMatchesTransaction(row, transaction))));
      candidates.sort((first, second) => Number(scheduledPlanTransaction(second, transaction)) - Number(scheduledPlanTransaction(first, transaction)) ||
        Math.abs(dateTime(first.date) - dateTime(transaction.date)) - Math.abs(dateTime(second.date) - dateTime(transaction.date)) || first.id.localeCompare(second.id));
      if (candidates.length) {
        usedBaselineBills.add(candidates[0].id);
        claimedCardRecords.add(String(transaction.id));
      }
    }
  }
  const pendingLegAmounts = new Map();
  const computePendingLeg = (row, leg) => {
    if (row.bankPendingRemoved || completedForecasts.has(row.id)) return 0;
    const sameLeg = (transaction) => Number(transaction.accountId) === Number(leg.accountId) &&
      transaction.currency === leg.currency && transaction.kind === (leg.amount > 0 ? "income" : "expense");
    const exact = postedCardActivity.filter((transaction) => sameLeg(transaction) && billMatchAssignmentAllows(row, transaction) &&
      (exactPlanTransaction(row, transaction) || scheduledPlanTransaction(row, transaction) ||
        (row.annualChargeTransactionId != null && String(row.annualChargeTransactionId) === String(transaction.id))));
    // A bank's posted replacement settles its pending purchase at the final
    // amount. A changed authorization must not leave a new forecast remainder.
    if (row.source === "manual" && ["income", "expense"].includes(row.kind) && exact.some((transaction) =>
      exactPlanTransaction(row, transaction) && transaction.provider && !transaction.awaitingBankSync &&
      (transaction.pendingExternalId || transaction.bankPendingSettled))) return 0;
    if (exact.length) return unpaidForecastAmount(row, exact.reduce((sum, transaction) => sum + Number(transaction.amount), 0), Math.abs(leg.amount));
    const candidates = postedCardActivity.filter((transaction) => sameLeg(transaction) && !claimedCardRecords.has(String(transaction.id)) &&
      (["transfer", "conversion"].includes(row.kind) ? matchesTransferLeg(row, transaction, leg) : forecastMatchesTransaction(row, transaction)));
    if (candidates.length === 1) {
      claimedCardRecords.add(String(candidates[0].id));
      if (billAmountVarianceMatches(row, candidates[0])) return 0;
      return unpaidForecastAmount(row, Number(candidates[0].amount), Math.abs(leg.amount));
    }
    return Math.abs(leg.amount);
  };
  const pendingLeg = (row, leg) => {
    const key = `${row.id}:${leg.accountId}:${leg.currency}:${Math.sign(leg.amount)}`;
    if (!pendingLegAmounts.has(key)) pendingLegAmounts.set(key, computePendingLeg(row, leg));
    return pendingLegAmounts.get(key);
  };
  // Completing a local card purchase records the task, but a linked card's
  // reported debt will not contain it until the bank supplies its receipt.
  // Carry that debt independently of the visible date window and Done flags.
  const unreportedCardPurchases = [];
  const unreportedCandidates = [];
  const unreportedIds = new Set();
  for (const transaction of cardPaymentTransactions) {
    const account = cardAccountsById.get(Number(transaction.accountId));
    if (transaction.id == null || unreportedIds.has(String(transaction.id)) || !transaction.awaitingBankSync ||
        transaction.pending || pendingProvisional(transaction) || baselineTransaction(transaction) ||
        !Number.isFinite(dateTime(transaction.date)) || transaction.date > today ||
        !["income", "expense"].includes(transaction.kind) || !(Number(transaction.amount) > 0) ||
        !account?.isLinked || !creditAccountIds.has(Number(account.id)) || account.currency !== transaction.currency ||
        !["USD", "PHP"].includes(account.currency) || account.isArchived || account.is_archived ||
        account.isSyncExcluded || account.is_sync_excluded || account.mergedIntoAccountId || account.merged_into_account_id ||
        transaction.creditCardPaymentFor || transferTransaction(transaction)) continue;
    unreportedIds.add(String(transaction.id));
    const owner = forecasts.find((row) => exactPlanTransaction(row, transaction) || scheduledPlanTransaction(row, transaction)) || {
      id: transaction.planRowId || `transaction:${transaction.id}`, source: "manual", planId: transaction.planId,
      date: transaction.date, description: transaction.merchant || "", accountId: transaction.accountId,
      currency: transaction.currency, kind: transaction.kind, amount: Number(transaction.amount),
    };
    if (["transfer", "conversion"].includes(owner.kind)) continue;
    unreportedCandidates.push({ transaction, owner });
  }
  for (const { transaction, owner } of unreportedCandidates) {
    const confirmed = postedCardActivity.filter((receipt) => !receipt.awaitingBankSync &&
      Number(receipt.accountId) === Number(transaction.accountId) && receipt.currency === transaction.currency &&
      receipt.kind === transaction.kind && (exactPlanTransaction(owner, receipt) || scheduledPlanTransaction(owner, receipt) ||
        forecastMatchesTransaction(owner, receipt)));
    if (confirmed.length === 1) {
      const receipt = confirmed[0];
      const explicit = exactPlanTransaction(owner, receipt) || scheduledPlanTransaction(owner, receipt);
      const uniqueOwner = unreportedCandidates.filter((candidate) => forecastMatchesTransaction(candidate.owner, receipt)).length === 1 &&
        forecasts.filter((row) => forecastMatchesTransaction(row, receipt)).length <= 1;
      // Repeated amounts and merchants cannot let one generic bank receipt
      // erase several local purchases, including owners outside this view.
      if (explicit || uniqueOwner) continue;
    }
    unreportedCardPurchases.push({ ...transaction, unreportedCardPurchase: true, amount: roundMoney(transaction.amount) });
  }
  const unreportedCardActivity = unreportedCardPurchases.map((transaction) => ({
    transactionId: String(transaction.id), date: transaction.date,
    accountId: Number(transaction.accountId), currency: transaction.currency,
    amount: roundMoney(transaction.kind === "income" ? transaction.amount : -transaction.amount),
  }));
  const cycleCharges = [...(options._cardCycleCharges || []), ...unreportedCardPurchases];
  if (cycleCharges.length) projectCreditCardCycles(cardObligations, cycleCharges, {
    today, endDate: plan.endDate, pendingAmount: (row) => row.unreportedCardPurchase ? row.amount : pendingLeg(row, {
      accountId: row.accountId, currency: row.currency, amount: row.kind === "income" ? row.amount : -row.amount,
    }),
  });
  const projectedDebt = new Map((options.accounts || []).filter((account) => creditAccountIds.has(Number(account.id)))
    .map((account) => [Number(account.id), knownCardBalance(Object.hasOwn(account, "nativeCurrentBalance")
      ? account.nativeCurrentBalance : account.currentBalance)]));
  for (const activity of unreportedCardActivity) {
    const debt = projectedDebt.get(activity.accountId);
    if (debt != null) projectedDebt.set(activity.accountId, roundMoney(debt - activity.amount));
  }
  const projectedPaymentPool = new Map();
  const assumedCardFunding = new Map();
  const projectedEvents = [...forecasts,
    ...(options._cardCycleCharges || []).filter((row) => row.source === "allocation"),
    ...cardObligations.obligations.map((row) => ({ ...row, autoCardPayment: true }))]
    .filter((row) => !row.restartBaseline && !(restart && row.autoCardPayment && row.date <= restart.date && !row.carriedPayment) &&
      row.date >= plan.startDate && row.date <= plan.endDate);
  const debtPriority = (row) => row.autoCardPayment ? 3 : row.liveCardBalance ? 2 : row.kind === "transfer" || row.kind === "conversion" ? 1 : 0;
  for (const row of orderPlanRows(projectedEvents, plan, { priority: debtPriority })) {
    if (row.autoCardPayment) {
      const cardId = Number(row.creditAccountId);
      const reserved = Math.min(row.amount, projectedPaymentPool.get(cardId) || 0);
      projectedPaymentPool.set(cardId, roundMoney((projectedPaymentPool.get(cardId) || 0) - reserved));
      const fundingId = linkedAccount("available", row.currency, salary.currency === row.currency ? salary.accountId : null);
      const funding = cardAccountsById.get(Number(fundingId));
      const validFunding = funding && funding.currency === row.currency &&
        !["credit", "loan"].includes(funding.type || funding.account_type) &&
        !funding.isArchived && !funding.is_archived && !funding.isSyncExcluded && !funding.is_sync_excluded &&
        !funding.mergedIntoAccountId && !funding.merged_into_account_id;
      // An unassigned statement cannot silently pay down debt in the live
      // tracker. Explicit earlier transfers already reduced it via their legs.
      let payable = Math.max(0, roundMoney(row.amount - reserved));
      if (row.estimated && projectedDebt.get(cardId) != null) {
        payable = Math.min(payable, Math.max(0, projectedDebt.get(cardId)));
        const estimate = cardObligations.obligations.find((obligation) => obligation.id === row.id);
        const amount = roundMoney(payable + reserved);
        Object.assign(estimate, { estimatedBalance: amount }, nativeFlow(amount, row.currency, "expense"));
      }
      const funded = options._resolvedCardDueFunding?.has(row.id)
        ? Math.min(payable, options._resolvedCardDueFunding.get(row.id)) : !plan.continuous || validFunding ? payable : 0;
      assumedCardFunding.set(row.id, funded);
      if (projectedDebt.get(cardId) != null)
        projectedDebt.set(cardId, roundMoney(projectedDebt.get(cardId) - funded));
      continue;
    }
    if (row.liveCardBalance && projectedDebt.get(Number(row.toAccountId)) != null)
      Object.assign(row, entryFlow({ ...row, amount: Math.max(0, projectedDebt.get(Number(row.toAccountId))) }));
    const legs = ["transfer", "conversion"].includes(row.kind) ? planTransferLegs(row, rate)
      : ["income", "expense"].includes(row.kind) && row.accountId != null
        ? [{ accountId: row.accountId, currency: row.currency, amount: row.kind === "income" ? row.amount : -row.amount }] : [];
    for (const leg of legs) {
      const accountId = Number(leg.accountId);
      if (!creditAccountIds.has(accountId) || projectedDebt.get(accountId) == null) continue;
      const pending = pendingLeg(row, leg);
      projectedDebt.set(accountId, roundMoney(projectedDebt.get(accountId) - Math.sign(leg.amount) * pending));
      if (leg.amount > 0 && row.kind === "transfer")
        projectedPaymentPool.set(accountId, roundMoney((projectedPaymentPool.get(accountId) || 0) + pending));
    }
  }

  const actual = [];
  const seenTransactions = new Set();
  const plannedCardPayments = new Map();
  const recordedEntryPayments = new Map();
  const committedTransferLeg = (entry) => {
    const competing = forecasts.filter((other) => other.source === "manual" && other.kind === "transfer" &&
      (Number(other.fromAccountId) === Number(entry.fromAccountId) || Number(other.toAccountId) === Number(entry.toAccountId)) && other.currency === entry.currency &&
      Math.abs(other.amount - entry.amount) < 0.005 && Math.abs(dateTime(other.date) - dateTime(entry.date)) <= 3 * DAY_MS);
    if (competing.length !== 1) return null;
    const seen = new Set();
    const matches = cardPaymentTransactions.filter((transaction) => {
      if (transaction.id == null || seen.has(String(transaction.id))) return false;
      seen.add(String(transaction.id));
      return !transaction.pending && transaction.date <= today &&
        (exactPlanTransaction(entry, transaction) || transferTransaction(transaction)) &&
        ((transaction.kind === "expense" && Number(transaction.accountId) === Number(entry.fromAccountId)) ||
          (transaction.kind === "income" && Number(transaction.accountId) === Number(entry.toAccountId))) && transaction.currency === entry.currency &&
        (exactPlanTransaction(entry, transaction) || (Math.abs(Number(transaction.amount) - entry.amount) < 0.005 &&
          Math.abs(dateTime(transaction.date) - dateTime(entry.date)) <= 3 * DAY_MS));
    });
    const debits = matches.filter((transaction) => transaction.kind === "expense");
    const credits = matches.filter((transaction) => transaction.kind === "income");
    return debits.length === 1 && credits.length <= 1 ? debits[0] : debits.length === 0 && credits.length === 1 ? credits[0] : null;
  };
  for (const [accountId, statement] of statements) {
    const payment = cardObligations.recordedPayments.get(accountId);
    const consumedEvidence = new Set();
    const entries = [];
    for (const entry of orderPlanRows(forecasts.filter((row) => row.source === "manual"), plan)) {
      const source = cardAccountsById.get(Number(entry.fromAccountId));
      if (entry.kind !== "transfer" || Number(entry.toAccountId) !== accountId || entry.currency !== statement.account.currency ||
          !source || source.currency !== entry.currency || ["credit", "loan"].includes(source.type || source.account_type) ||
          source.isArchived || source.is_archived || source.mergedIntoAccountId || source.merged_into_account_id ||
          !Number.isFinite(dateTime(entry.date)) || entry.date < plan.startDate || entry.date > plan.endDate ||
          (Number.isFinite(dateTime(statement.due.lastStatementDate)) && entry.date <= statement.due.lastStatementDate) ||
          !(Number(entry.amount) > 0)) continue;
      const evidence = cardPaymentTransactions.filter((transaction) =>
        payment?.paymentTransactionIds.some((value) => String(value) === String(transaction.id)) &&
        !consumedEvidence.has(String(transaction.id)) &&
        (exactPlanTransaction(entry, transaction) || (Math.abs(Number(transaction.amount) - Number(entry.amount)) < 0.005 &&
          Math.abs(dateTime(transaction.date) - dateTime(entry.date)) <= 3 * DAY_MS)) &&
        ((transaction.kind === "income" && Number(transaction.accountId) === accountId) ||
          (transaction.kind === "expense" && Number(transaction.accountId) === Number(entry.fromAccountId))));
      if (evidence.length) {
        for (const transaction of evidence) {
          consumedEvidence.add(String(transaction.id));
          recordedEntryPayments.set(String(transaction.id), accountId);
        }
      } else entries.push({ id: entry.id, date: entry.date, kind: entry.kind, source: entry.source, amountMode: entry.amountMode,
        remaining: roundMoney(entry.amount), committed: Boolean(committedTransferLeg(entry)) });
    }
    plannedCardPayments.set(accountId, entries);
  }
  for (const obligation of orderPlanRows(cardObligations.obligations, plan)) {
    if (obligation.date < plan.startDate || obligation.date > plan.endDate || (restart && obligation.date <= restart.date && !obligation.carriedPayment)) continue;
    let remaining = obligation.amount;
    for (const payment of plannedCardPayments.get(obligation.creditAccountId) || []) {
      if (payment.date > obligation.date || (obligation.estimated && payment.date < today && !payment.committed)) continue;
      if (payment.date === obligation.date && plan.rowOrder?.some((day) => day.date === obligation.date && day.rowIds?.length) &&
          orderPlanRows([payment, obligation], plan, { priority: (row) => row.source === "creditCardDue" ? 3
            : row.amountMode === "cardBalance" ? 2 : debtPriority(row) })[0] !== payment) continue;
      const allocated = Math.min(remaining, payment.remaining);
      remaining = roundMoney(remaining - allocated);
      payment.remaining = roundMoney(payment.remaining - allocated);
    }
    const annualBillCoverage = annualCardLinks.filter((link) => link.due?.id === obligation.id).map((link) => ({
      billId: link.bill.id, billName: link.bill.name, chargeDate: link.transaction.date,
      chargeTransactionId: link.transaction.id, occurrenceDate: link.occurrence.date,
      amount: roundMoney(link.transaction.amount), reserveUsed: 0,
      reserveAccountId: linkedAccount("annualReserve", obligation.currency, link.bill.reserveAccountId),
    }));
    // An explicit live-balance payment already covers this statement projection.
    if (remaining === 0 && obligation.amount > 0 && paymentEntries.some((entry) =>
      entry.amountMode === "cardBalance" && Number(entry.toAccountId) === Number(obligation.creditAccountId) &&
      entry.date <= obligation.date)) continue;
    forecasts.push({ ...obligation, planId: plan.id, plannedPaymentAmount: roundMoney(obligation.amount - remaining),
      ...(annualBillCoverage.length ? { annualBillCoverage } : {}),
      ...nativeFlow(remaining, obligation.currency, "expense") });
  }
  {
    for (const { transaction, evidenceOnly } of [
      ...(options.transactions || []).map((transaction) => ({ transaction, evidenceOnly: false })),
      ...(options.matchingTransactions || []).map((transaction) => ({ transaction, evidenceOnly: true })),
    ]) {
      const matchingOnly = evidenceOnly || baselineTransaction(transaction) || transaction.date < plan.startDate || transaction.date > plan.endDate;
      if (
        !Number.isFinite(dateTime(transaction.date)) ||
        transaction.date < matchingTransactionStart ||
        transaction.date > matchingEnd ||
        (matchingOnly && transaction.date > today) ||
        transaction.pending || pendingProvisional(transaction)
      )
        continue;
      if (
        !["income", "expense"].includes(transaction.kind) ||
        !["USD", "PHP"].includes(transaction.currency) ||
        !Number.isFinite(Number(transaction.amount)) ||
        Number(transaction.amount) <= 0
      )
        continue;
      const transactionKey =
        transaction.id === undefined || transaction.id === null
          ? `row-${actual.length}`
          : String(transaction.id);
      if (seenTransactions.has(transactionKey)) continue;
      seenTransactions.add(transactionKey);
      actual.push({
        id: `transaction:${transactionKey}`,
        transactionId: transaction.id,
        date: transaction.date,
        description:
          transaction.merchant ||
          transaction.category ||
          (transaction.kind === "income" ? "Income" : "Expense"),
        merchant: transaction.merchant || "",
        category: transaction.category || "",
        note: transaction.note || "",
        provider: transaction.provider || "",
        ...(transaction.statementReconciliation ? { statementReconciliation: transaction.statementReconciliation } : {}),
        ...(varianceAssignments.has(String(transaction.id)) ? { billVarianceRowId: varianceAssignments.get(String(transaction.id)) } : {}),
        ...(manualAssignments.has(String(transaction.id)) ? { manualMatchRowId: manualAssignments.get(String(transaction.id)) } : {}),
        accountName: transaction.accountName || "",
        accountType: transaction.accountType || "",
        accountId: transaction.accountId ?? null,
        ...(transaction.planId != null ? { planId: transaction.planId } : {}),
        ...(transaction.manualPlannerSource ? { manualPlannerSource: true } : {}),
        ...(transaction.planRowId != null ? {
          planRowId: transaction.planRowId,
          planGenerated: transaction.planGenerated ?? !transaction.provider,
          recordedInAccounts: true,
          awaitingBankSync: Boolean(transaction.awaitingBankSync),
        } : {}),
        ...(transaction.planScheduledRowId != null ? { planScheduledRowId: transaction.planScheduledRowId } : {}),
        ...(transaction.transferAccountId != null ? { transferAccountId: transaction.transferAccountId } : {}),
        ...(transaction.creditCardPaymentFor != null ? { creditCardPaymentFor: transaction.creditCardPaymentFor } : {}),
        ...(transaction.creditCardPaymentDueDate ? { creditCardPaymentDueDate: transaction.creditCardPaymentDueDate } : {}),
        kind: transaction.kind,
        source: "transaction",
        ...(matchingOnly ? { matchingOnly: true } : {}),
        scheduled: transaction.date > today,
        ...nativeFlow(
          transaction.amount,
          transaction.currency,
          transaction.kind,
        ),
      });
    }
  }
  for (const transaction of actual) {
    const billMatchRowId = options.billMatchAssignments?.get(String(transaction.transactionId));
    if (billMatchRowId != null) transaction.billMatchRowId = String(billMatchRowId);
    const accountId = recordedEntryPayments.get(String(transaction.transactionId));
    if (accountId) {
      transaction.creditCardPaymentFor = accountId;
      transaction.scheduledSource = "creditCardDue";
    }
  }
  for (const statement of forecasts.filter((row) => row.source === "creditCardDue")) {
    for (const transaction of actual.filter((row) => statement.paymentTransactionIds.some((value) => String(value) === String(row.transactionId)))) {
      transaction.creditCardPaymentFor = statement.creditAccountId;
      transaction.scheduledSource = statement.source;
      transaction.scheduledDate = statement.date;
      transaction.matchedForecast = { id: statement.id, source: statement.source, date: statement.date, description: statement.description };
    }
  }
  // Match posted receipts in date order before separating boundary evidence.
  // The API may return newest first; a filtered copy must retain this order too.
  actual.sort(
    (first, second) =>
      first.date.localeCompare(second.date) ||
      first.id.localeCompare(second.id),
  );
  // Completion checks always see posted records, even when their cash flows are
  // excluded from this hypothetical ledger by the plan's display setting.
  const completionActual = actual.filter((transaction) => !isStatementReconciliationTransaction(transaction));
  const visibleActual = plan.includeTransactions === false ? [] : actual.filter((transaction) => !transaction.matchingOnly);
  const explicitlyPaidForecasts = new Set();
  const linkedSchedules = new Map();
  for (const forecast of forecasts.filter((row) => row.source !== "creditCardDue" && ["income", "expense"].includes(row.kind))) {
    const payments = actual.filter((transaction) => !transaction.scheduled && (!transaction.matchingOnly || forecast.source === "bill") && scheduledPlanTransaction(forecast, transaction) &&
      transaction.kind === forecast.kind && transaction.currency === forecast.currency &&
      (forecast.accountId == null || Number(forecast.accountId) === Number(transaction.accountId)));
    if (!payments.length) continue;
    const paid = roundMoney(payments.reduce((total, transaction) => total + transaction.amount, 0));
    const remaining = unpaidForecastAmount(forecast, paid);
    for (const transaction of payments.filter((transaction) => transaction.matchingOnly)) transaction.matchingOnlyForecastId = forecast.id;
    for (const transaction of payments) linkedSchedules.set(transaction.id, { ...forecast });
    if (remaining === 0) {
      explicitlyPaidForecasts.add(forecast.id);
      if (payments.every((transaction) => transaction.matchingOnly)) Object.assign(forecast,
        { scheduledAmount: forecast.amount, matchedOutsideWindow: true }, nativeFlow(paid, forecast.currency, forecast.kind));
    }
    else Object.assign(forecast, nativeFlow(remaining, forecast.currency, forecast.kind), {
      scheduledAmount: forecast.amount, paidAmount: paid, partialPayment: true,
      paymentTransactionIds: payments.map((transaction) => transaction.transactionId),
    });
  }
  const usedForecasts = new Set(explicitlyPaidForecasts);
  for (const transaction of actual.filter((row) => row.matchingOnly && row.manualMatchRowId != null)) {
    const forecast = forecasts.find((row) => row.id === transaction.manualMatchRowId);
    if (!forecast || !forecastMatchesTransaction(forecast, transaction)) continue;
    transaction.matchingOnlyForecastId = forecast.id;
    forecast.matchedOutsideWindow = true;
    usedForecasts.add(forecast.id);
  }
  const actualPayDates = new Map();
  const forecastPriority = (row) =>
    row.source === "bill" ? 0 : row.source === "salary" ? 1 : 2;
  const visibleForecastMatches = new Map();
  for (const transaction of visibleActual) {
    if (transaction.creditCardPaymentFor) continue;
    const candidates = forecasts.filter(
      (forecast) =>
        !usedForecasts.has(forecast.id) && billMatchAssignmentAllows(forecast, transaction) &&
        (forecast.source !== "bill" || transaction.planScheduledRowId == null || scheduledPlanTransaction(forecast, transaction)) &&
        (forecastMatchesTransaction(forecast, transaction) ||
          (forecast.deferReserveToCardDue && forecast.annualChargeTransactionId != null && String(forecast.annualChargeTransactionId) === String(transaction.transactionId))),
    );
    candidates.sort(
      (first, second) =>
        Number(exactPlanTransaction(second, transaction)) - Number(exactPlanTransaction(first, transaction)) ||
        Math.abs(dateTime(first.date) - dateTime(transaction.date)) -
          Math.abs(dateTime(second.date) - dateTime(transaction.date)) ||
        forecastPriority(first) - forecastPriority(second) ||
        first.id.localeCompare(second.id),
    );
    const matched = candidates[0];
    if (!matched) continue;
    usedForecasts.add(matched.id);
    visibleForecastMatches.set(transaction, matched);
  }
  // Keep visible receipts preferred, but let earlier boundary receipts claim a
  // bill when its current owner can move to another eligible, unclaimed bill.
  const billOwners = new Map([...visibleForecastMatches]
    .filter(([transaction, forecast]) => !transaction.scheduled && forecast.source === "bill")
    .map(([transaction, forecast]) => [forecast.id, transaction]));
  const boundaryForecastMatches = new Map();
  const billCandidates = new Map();
  const candidatesFor = (transaction) => {
    if (billCandidates.has(transaction)) return billCandidates.get(transaction);
    const candidates = forecasts.filter((forecast) => forecast.source === "bill" &&
      (!transaction.matchingOnly || (forecast.date >= matchingStart && forecast.date <= plan.endDate)) &&
      (transaction.planScheduledRowId == null || scheduledPlanTransaction(forecast, transaction)) &&
      forecastMatchesTransaction(forecast, transaction) &&
      !actual.some((other) => !other.matchingOnly && !other.scheduled &&
        visibleForecastMatches.get(other)?.source !== "bill" && forecastMatchesTransaction(forecast, other)));
    candidates.sort((first, second) => Math.abs(dateTime(first.date) - dateTime(transaction.date)) -
      Math.abs(dateTime(second.date) - dateTime(transaction.date)) || first.id.localeCompare(second.id));
    billCandidates.set(transaction, candidates);
    return candidates;
  };
  for (const transaction of actual.filter((row) => row.matchingOnly && row.matchingOnlyForecastId == null)) {
    const queue = [transaction];
    const seenReceipts = new Set(queue);
    const predecessor = new Map();
    let free = null;
    for (let index = 0; index < queue.length && !free; index++) {
      const receipt = queue[index];
      for (const forecast of candidatesFor(receipt)) {
        if (predecessor.has(forecast.id)) continue;
        predecessor.set(forecast.id, receipt);
        if (!usedForecasts.has(forecast.id)) { free = forecast; break; }
        const owner = billOwners.get(forecast.id);
        if (owner && !seenReceipts.has(owner)) { seenReceipts.add(owner); queue.push(owner); }
      }
    }
    // Commit only a complete path to a free bill. A lone visible receipt keeps
    // its bill when there is no second occurrence for it to move to.
    while (free) {
      const receipt = predecessor.get(free.id);
      const assignments = receipt.matchingOnly ? boundaryForecastMatches : visibleForecastMatches;
      const previous = assignments.get(receipt);
      assignments.set(receipt, free);
      billOwners.set(free.id, receipt);
      usedForecasts.add(free.id);
      free = previous;
    }
  }
  // Apply metadata after ownership is final, including annual reserve details.
  for (const [transaction, matched] of visibleForecastMatches) {
    transaction.scheduledSource = matched.source;
    transaction.scheduledDate = matched.date;
    transaction.matchedForecast = {
      id: matched.id,
      source: matched.source,
      date: matched.date,
      description: matched.description,
      ...(matched.entryId !== undefined ? { entryId: matched.entryId } : {}),
      ...(matched.recurring ? { recurring: true, recurrence: matched.recurrence } : {}),
    };
    if (matched.billId !== undefined) transaction.billId = matched.billId;
    const scheduledAmount = matched.scheduledAmount ?? matched.amount;
    if (["bill", "manual"].includes(matched.source) && Math.abs(transaction.amount - scheduledAmount) > 0.0100001)
      Object.assign(transaction, { scheduledAmount, amountDifference: roundMoney(transaction.amount - scheduledAmount) });
    if (matched.entryId !== undefined) transaction.entryId = matched.entryId;
    if (matched.reserveAccountId !== undefined)
      transaction.reserveAccountId = matched.reserveAccountId;
    if (matched.sourceAccountId !== undefined)
      transaction.sourceAccountId = matched.sourceAccountId;
    if (matched.originalDate !== undefined)
      transaction.originalDate = matched.originalDate;
    if (matched.recurring) {
      transaction.recurring = true;
      transaction.recurrence = matched.recurrence;
      transaction.originalDescription = matched.originalDescription;
      transaction.originalAmount = matched.originalAmount;
    }
    transaction.annualPayment = Boolean(matched.annualPayment);
    if (matched.deferReserveToCardDue) {
      transaction.deferReserveToCardDue = true;
      transaction.annualChargeTransactionId = matched.annualChargeTransactionId;
      transaction.annualCardDueId = matched.annualCardDueId;
      transaction.annualChargeDate = matched.annualChargeDate;
    }
    if (matched.source === "salary")
      actualPayDates.set(matched.paydayDate || matched.originalDate || matched.date, transaction.date);
  }
  for (const [transaction, matched] of boundaryForecastMatches) {
    transaction.matchingOnlyForecastId = matched.id;
    Object.assign(matched, { scheduledAmount: matched.amount, matchedOutsideWindow: true },
      nativeFlow(transaction.amount, transaction.currency, transaction.kind));
  }
  for (const transaction of actual) {
    const scheduled = linkedSchedules.get(transaction.id);
    if (!scheduled) continue;
    transaction.scheduledSource = scheduled.source;
    transaction.scheduledDate = scheduled.date;
    if (scheduled.billId != null) transaction.billId = scheduled.billId;
    if (scheduled.source === "salary")
      actualPayDates.set(scheduled.paydayDate || scheduled.originalDate || scheduled.date, transaction.date);
    if (!explicitlyPaidForecasts.has(scheduled.id)) continue;
    for (const field of ["annualPayment", "reserveAccountId", "sourceAccountId", "deferReserveToCardDue",
      "annualChargeTransactionId", "annualCardDueId", "annualChargeDate"])
      if (scheduled[field] !== undefined) transaction[field] = scheduled[field];
  }
  let rows = [
    ...forecasts.filter(
      (row) =>
        !row.restartBaseline && (!usedForecasts.has(row.id) || row.matchedOutsideWindow) &&
        row.date >= plan.startDate &&
        row.date <= plan.endDate &&
        (row.source !== "salary" || plan.includeIncome),
    ),
    ...visibleActual.filter((row) => !restart || row.date >= restart.date),
  ];
  const annualBills = (document.bills || []).filter(
    (bill) =>
      bill.cadence === "annual" && ["USD", "PHP"].includes(bill.currency),
  );
  for (const payday of paydays) {
    const date = actualPayDates.get(payday.date) || payday.date;
    if (plan.includeAnnualReserve !== false) {
      for (const currency of ["USD", "PHP"]) {
        const reserveAllocations = annualBills
          .filter((bill) => bill.currency === currency)
          .map((bill) => ({
            billId: bill.id,
            reserveAccountId: linkedAccount("annualReserve", currency, bill.reserveAccountId),
            sourceAccountId: linkedAccount("available", currency, bill.sourceAccountId ?? salary.accountId),
            amount: 0,
          }));
        if (!reserveAllocations.length) continue;
        // Keep candidates for funded items: a payment can reopen funding later in the plan.
        const row = applyOverride({
          id: `reserve:${currency}:${payday.date}`,
          date,
          paydayDate: payday.date,
          description: "Set aside for annual bills",
          kind: "reserve",
          source: "reserve",
          reserveAllocations,
          ...nativeFlow(0, currency, "expense"),
        });
        if (row.date >= plan.startDate && row.date <= plan.endDate && (!restart || row.date > restart.date)) rows.push(row);
      }
    }
    if (plan.includeAllocations !== false) {
      for (const allocation of document.allocations || []) {
        if (number(allocation.amount) <= 0 && !overrides.has(`allocation:${allocation.id}:${payday.date}`)) continue;
        const row = applyOverride({
          id: `allocation:${allocation.id}:${payday.date}`,
          allocationId: allocation.id,
          date,
          paydayDate: payday.date,
          description: `${allocation.kind === "savings" ? "Savings" : "Expense allocation"} · ${allocation.name}`,
          kind: "expense",
          source: "allocation",
          allocationKind: allocation.kind,
          accountId: allocation.kind === "savings" ? linkedAccount("savings", allocation.currency, allocation.accountId) : allocation.accountId ?? null,
          sourceAccountId:
            linkedAccount("available", allocation.currency, allocation.sourceAccountId ?? salary.accountId),
          ...nativeFlow(allocation.amount, allocation.currency, "expense"),
        });
        if (row.date >= plan.startDate && row.date <= plan.endDate && (!restart || row.date > restart.date)) rows.push(row);
      }
    }
  }
  rows = orderPlanRows(rows, plan);
  const opening = getPlanOpening(plan, options.accounts || [], document);
  const liveAccounts = new Set(opening.contributions.filter((contribution) => contribution.percentage > 0 && !contribution.isSnapshot).map((contribution) => contribution.accountId));
  const savedAccountOpenings = new Map((plan.balanceMode === "snapshot" ? plan.accountOpeningBalances || [] : [])
    .map((row) => [Number(row.accountId), roundMoney(row.balance)]));
  let balanceUsd = opening.usd;
  let balancePhp = opening.php;
  const openingReserve = getAnnualReserveOpening(plan, document);
  let reserveUsd = openingReserve.usd;
  let reservePhp = openingReserve.php;
  const unassigned = {
    USD: openingReserve.unassignedUsd,
    PHP: openingReserve.unassignedPhp,
  };
  const billReserves = new Map();
  const billFunding = new Map();
  const reserveKey = (billId, currency) => `${currency}:${billId}`;
  const annualPayments = new Map();
  for (const row of rows.filter((row) => row.annualPayment && !row.deferReserveToCardDue)) {
    const key = reserveKey(row.billId, row.currency);
    if (!annualPayments.has(key)) annualPayments.set(key, []);
    annualPayments.get(key).push(row);
  }
  for (const row of rows.filter((row) => row.source === "creditCardDue")) {
    for (const coverage of row.annualBillCoverage || []) {
      const key = reserveKey(coverage.billId, row.currency);
      if (!annualPayments.has(key)) annualPayments.set(key, []);
      annualPayments.get(key).push({ date: row.date, originalDate: coverage.occurrenceDate,
        billId: coverage.billId, amount: coverage.amount });
    }
  }
  const reserveFundingTransfers = [];
  const reserveIds = new Set(rows.flatMap((row) => (row.annualBillCoverage || []).map((coverage) => Number(coverage.reserveAccountId))).filter(Boolean));
  const fundingHistorySeen = new Set();
  const fundingHistory = reserveIds.size ? cardPaymentTransactions.filter((transaction) => {
    if (transaction.id == null || fundingHistorySeen.has(String(transaction.id))) return false;
    fundingHistorySeen.add(String(transaction.id));
    return !transaction.pending && Number.isFinite(dateTime(transaction.date)) &&
      transaction.date <= today && Number(transaction.amount) > 0;
  }) : [];
  const fundingTransactionIds = new Set();
  for (const [cardId, payment] of cardObligations.recordedPayments) {
    for (const transaction of fundingHistory) {
      if (transaction.kind !== "expense" || !reserveIds.has(Number(transaction.accountId)) ||
          !payment.paymentTransactionIds.some((id) => String(id) === String(transaction.id)) || fundingTransactionIds.has(String(transaction.id))) continue;
      reserveFundingTransfers.push({ source: Number(transaction.accountId), target: cardId, kind: "card",
        date: transaction.date, remaining: roundMoney(transaction.amount), transactionIds: [transaction.id] });
      fundingTransactionIds.add(String(transaction.id));
    }
  }
  for (const debit of fundingHistory.filter((transaction) => transaction.kind === "expense" && reserveIds.has(Number(transaction.accountId)) &&
      transferTransaction(transaction) && !fundingTransactionIds.has(String(transaction.id)))) {
    const checking = linkedAccount("available", debit.currency, salary.currency === debit.currency ? salary.accountId : null);
    if (!checking || Number(checking) === Number(debit.accountId)) continue;
    // Dated hypothetical plans that hide bank flows retain their own explicit
    // transfer forecasts. Live accounts already contain posted preparation.
    if (plan.includeTransactions === false && (plan.accountOpeningBalances || []).some((opening) =>
      [Number(debit.accountId), Number(checking)].includes(Number(opening.accountId)))) continue;
    const credits = fundingHistory.filter((credit) => credit.kind === "income" && Number(credit.accountId) === Number(checking) &&
      credit.currency === debit.currency && transferTransaction(credit) && !fundingTransactionIds.has(String(credit.id)) &&
      Math.abs(Number(credit.amount) - Number(debit.amount)) < 0.005 && Math.abs(dateTime(credit.date) - dateTime(debit.date)) <= 3 * DAY_MS);
    if (credits.length !== 1) continue;
    const credit = credits[0];
    const debits = fundingHistory.filter((other) => other.kind === "expense" && reserveIds.has(Number(other.accountId)) &&
      other.currency === credit.currency && transferTransaction(other) && !fundingTransactionIds.has(String(other.id)) &&
      Math.abs(Number(other.amount) - Number(credit.amount)) < 0.005 && Math.abs(dateTime(other.date) - dateTime(credit.date)) <= 3 * DAY_MS);
    if (debits.length !== 1) continue;
    reserveFundingTransfers.push({ source: Number(debit.accountId), target: Number(checking), kind: "checking",
      date: [debit.date, credit.date].sort().at(-1), remaining: roundMoney(debit.amount), transactionIds: [debit.id, credit.id] });
    fundingTransactionIds.add(String(debit.id));
    fundingTransactionIds.add(String(credit.id));
  }
  const matchedFundingEntries = new Set();
  for (const entry of forecasts.filter((row) => row.source === "manual" && row.kind === "transfer")) {
    if (!reserveIds.has(Number(entry.fromAccountId))) continue;
    const source = cardAccountsById.get(Number(entry.fromAccountId));
    const target = cardAccountsById.get(Number(entry.toAccountId));
    if (!source || !target || source.currency !== entry.currency || target.currency !== entry.currency ||
        source.isArchived || source.is_archived || source.mergedIntoAccountId || source.merged_into_account_id ||
        target.isArchived || target.is_archived || target.mergedIntoAccountId || target.merged_into_account_id) continue;
    const kind = statements.has(Number(entry.toAccountId)) ? "card"
      : Number(entry.toAccountId) === Number(linkedAccount("available", entry.currency, salary.currency === entry.currency ? salary.accountId : null)) ? "checking" : null;
    if (!kind) continue;
    const recorded = reserveFundingTransfers.find((transfer, index) => !matchedFundingEntries.has(index) && transfer.transactionIds?.length &&
      transfer.kind === kind && transfer.source === Number(entry.fromAccountId) && transfer.target === Number(entry.toAccountId) &&
      Math.abs(transfer.remaining - entry.amount) < 0.005 && Math.abs(dateTime(transfer.date) - dateTime(entry.date)) <= 3 * DAY_MS);
    if (recorded) { matchedFundingEntries.add(reserveFundingTransfers.indexOf(recorded)); continue; }
    const committedLeg = committedTransferLeg(entry);
    if (entry.date < today && !committedLeg) continue;
    reserveFundingTransfers.push({ source: Number(entry.fromAccountId), target: Number(entry.toAccountId), kind,
      date: committedLeg?.date || entry.date, remaining: roundMoney(entry.amount), entryId: entry.id });
  }
  const consumeReserveFunding = (kind, source, target, coverage, paymentDate, amount, lastPaymentDate) => {
    let used = 0;
    for (const transfer of reserveFundingTransfers) {
      // A posted payment can arrive after its scheduled autopay date. Its
      // reserve funding is already spent; future planned transfers still need
      // to reach the account by the forecast payment date.
      const postedAfterSchedule = transfer.transactionIds?.length && lastPaymentDate && transfer.date <= lastPaymentDate;
      if (transfer.kind !== kind || transfer.source !== Number(source) || transfer.target !== Number(target) ||
          transfer.date < coverage.chargeDate || (transfer.date > paymentDate && !postedAfterSchedule)) continue;
      const portion = Math.min(Math.max(0, roundMoney(amount - used)), transfer.remaining);
      used = roundMoney(used + portion);
      transfer.remaining = roundMoney(transfer.remaining - portion);
    }
    return used;
  };
  for (const bill of annualBills) {
    const key = reserveKey(bill.id, bill.currency);
    const funding = getAnnualBillFunding(bill, payPeriods);
    billFunding.set(key, {
      bill,
      amount: funding.amount,
      base: funding.remainingAmount,
      paidThrough: "",
    });
    billReserves.set(
      key,
      roundMoney((billReserves.get(key) || 0) + funding.savedAmount),
    );
  }
  const linkedReserveUnassigned = new Map();
  const matchedReserveReceipts = new Set();
  if (plan.accountLinks) {
    const savedByAccount = new Map();
    for (const bill of annualBills) {
      const accountId = linkedAccount("annualReserve", bill.currency, bill.reserveAccountId);
      if (accountId == null) continue;
      savedByAccount.set(Number(accountId), roundMoney((savedByAccount.get(Number(accountId)) || 0) + getAnnualBillFunding(bill).savedAmount));
    }
    for (const [accountId, saved] of savedByAccount) {
      const account = cardAccountsById.get(accountId);
      const value = savedAccountOpenings.has(accountId) ? savedAccountOpenings.get(accountId)
        : account && (Object.hasOwn(account, "nativeCurrentBalance") ? account.nativeCurrentBalance : account.currentBalance);
      if (value != null && Number.isFinite(Number(value)))
        linkedReserveUnassigned.set(accountId, Math.max(0, roundMoney(Number(value) - saved)));
    }
  }
  const result = [];
  const manuallyCompleted = new Set((plan.completedRows || []).filter((row) => !pendingAssignments.has(row.rowId)).map((row) => row.rowId));
  const isBankReflected = (row, accountId) => liveAccounts.has(Number(accountId)) &&
    ((row.source === "transaction" && row.date <= today && !row.scheduled) ||
      (plan.balanceMode === "snapshot" ? row.date < today : manuallyCompleted.has(row.id)));
  function append(row) {
    if (!row.annualPayment && ["income", "expense"].includes(row.kind) &&
        row.source !== "creditCardDue" && creditAccountIds.has(Number(row.accountId)))
      row = { ...row, usd: 0, php: 0, cardCreditActivity: true };
    if (plan.accountLinks && row.source === "transaction" &&
        Number(row.accountId) !== Number(plan.accountLinks[row.currency === "PHP" ? "availablePhpAccountId" : "availableUsdAccountId"]))
      row = { ...row, usd: 0, php: 0, linkedPocketActivity: true };
    const flowAccount = row.source === "allocation"
      ? row.allocationKind === "savings" ? row.sourceAccountId : row.accountId
      : row.fromAccountId ?? row.accountId;
    let balanceAppliedUsd = row.bankPendingRemoved || row.matchedOutsideWindow || isBankReflected(row, flowAccount) ? 0 : row.usd;
    let balanceAppliedPhp = row.bankPendingRemoved || row.matchedOutsideWindow || isBankReflected(row, flowAccount) ? 0 : row.php;
    if (row.kind === "conversion") {
      const sourceReflected = isBankReflected(row, row.fromAccountId);
      const destinationReflected = isBankReflected(row, row.toAccountId);
      balanceAppliedUsd = (row.currency === "USD" ? sourceReflected : destinationReflected) ? 0 : row.usd;
      balanceAppliedPhp = (row.currency === "PHP" ? sourceReflected : destinationReflected) ? 0 : row.php;
    }
    if (row.source === "reserve") {
      const reflectedAmount = roundMoney((row.reserveAllocations || []).filter((allocation) =>
        isBankReflected(row, allocation.sourceAccountId) || isBankReflected(row, allocation.reserveAccountId),
      ).reduce((total, allocation) => total + allocation.amount, 0));
      if (row.currency === "USD") balanceAppliedUsd = roundMoney(row.usd + reflectedAmount);
      else balanceAppliedPhp = roundMoney(row.php + reflectedAmount);
    }
    const reflected = balanceAppliedUsd !== row.usd || balanceAppliedPhp !== row.php;
    balanceUsd = roundMoney(balanceUsd + balanceAppliedUsd);
    balancePhp = roundMoney(balancePhp + balanceAppliedPhp);
    reserveUsd = roundMoney(reserveUsd + number(row.reserveAppliedUsd ?? row.reserveDeltaUsd));
    reservePhp = roundMoney(reservePhp + number(row.reserveAppliedPhp ?? row.reserveDeltaPhp));
    result.push({
      ...row,
      balanceAppliedUsd,
      balanceAppliedPhp,
      reflectedInStartingBalance: reflected,
      reserveDeltaUsd: number(row.reserveDeltaUsd),
      reserveDeltaPhp: number(row.reserveDeltaPhp),
      balanceUsd,
      balancePhp,
      reserveUsd,
      reservePhp,
    });
  }
  for (let row of rows) {
    if (row.source === "reserve") {
      const candidates = row.reserveAllocations
        .map(({ billId, reserveAccountId, sourceAccountId }) => {
          const key = reserveKey(billId, row.currency);
          const state = billFunding.get(key);
          const savedAmount = billReserves.get(key) || 0;
          // Recorded payments can move the actual funding deadline by a few days.
          // Once consumed, their original scheduled occurrence cannot be funded twice.
          const nextPayment = annualPayments
            .get(key)
            ?.find(
              (payment) =>
                payment.date >= row.date &&
                (payment.originalDate || payment.scheduledDate || payment.date) > state.paidThrough,
            );
          const context = {
            salary,
            asOf: row.date,
            afterDate: state.paidThrough,
            nextPayment,
          };
          const currentBill = { ...state.bill, savedAmount };
          let funding = getAnnualBillFunding(currentBill, payPeriods, context);
          if (!funding.estimated) {
            // A reconciled paycheck may post early or late. Count its actual date
            // once while keeping the configured future salary dates intact.
            const paydayDates = salaryOccurrences(
              salary,
              addDays(row.date, -3),
              addDays(funding.nextDueDate, 3),
            ).map((payday) => actualPayDates.get(payday.date) || payday.date);
            funding = getAnnualBillFunding(currentBill, payPeriods, {
              ...context,
              paydayDates,
            });
          }
          const capacity = funding.estimated
            ? Math.max(0, roundMoney(state.amount - savedAmount))
            : funding.remainingForNextPayment;
          const contribution = funding.estimated
            ? reserveContribution(
                state.base,
                payPeriods,
                paydayIndex(salary, row.paydayDate),
              )
            : funding.perPeriodAmount;
          const amount = Math.min(capacity, contribution);
          const reflected = isBankReflected(row, sourceAccountId) || isBankReflected(row, reserveAccountId);
          return { billId, amount, defaultAmount: amount, capacity, reserveAccountId, sourceAccountId,
            ...(reflected ? { reflectedInStartingBalance: true } : {}),
          };
        });
      const originalAmount = roundMoney(candidates.reduce((total, allocation) => total + allocation.amount, 0));
      const plannedAmount = row.isOverride ? row.amount : originalAmount;
      const fundingPair = plan.accountLinks
        ? linkedFundingPair({ ...row, reserveAllocations: candidates }, plannedAmount, rows, completionActual, today, document) : null;
      const reserveAllocations = (fundingPair || row.isOverride
        ? overriddenReserveAllocations(candidates, fundingPair?.amount ?? row.amount)
        : candidates)
        .filter((allocation) => allocation.amount > 0)
        .map(({ defaultAmount, capacity, ...allocation }) => allocation);
      if (fundingPair) {
        const allocated = roundMoney(reserveAllocations.reduce((total, allocation) => total + allocation.amount, 0));
        const unassignedAmount = roundMoney(fundingPair.amount - allocated);
        if (unassignedAmount > 0) reserveAllocations.push({ billId: null, amount: unassignedAmount,
          sourceAccountId: fundingPair.source, reserveAccountId: fundingPair.destination });
      }
      const recordedReserveAccounts = new Set();
      if (plan.accountLinks) {
        for (const leg of planTransferLegs({ ...row, reserveAllocations }, rate).filter((leg) => leg.amount > 0)) {
          const receipt = completionActual.find((transaction) => !transaction.scheduled && transaction.date <= today &&
            !matchedReserveReceipts.has(String(transaction.transactionId)) && transferTransaction(transaction) &&
            transaction.kind === "income" && Number(transaction.accountId) === leg.accountId && transaction.currency === leg.currency &&
            Math.abs(transaction.amount - leg.amount) < 0.005 && Math.abs(dateTime(transaction.date) - dateTime(row.date)) <= 3 * DAY_MS);
          if (receipt && !savedAccountOpenings.has(leg.accountId)) {
            matchedReserveReceipts.add(String(receipt.transactionId));
            recordedReserveAccounts.add(leg.accountId);
          }
        }
      }
      for (const allocation of reserveAllocations) {
        let internalContribution = allocation.reflectedInStartingBalance ? 0 : allocation.amount;
        const accountId = Number(allocation.reserveAccountId);
        if (recordedReserveAccounts.has(accountId)) {
          // The receipt is already in the linked bank balance. Assign only its
          // unearmarked portion to bill funding, independently of cash replay.
          internalContribution = Math.min(allocation.amount, linkedReserveUnassigned.get(accountId) || 0);
          linkedReserveUnassigned.set(accountId, roundMoney((linkedReserveUnassigned.get(accountId) || 0) - internalContribution));
        }
        if (internalContribution > 0) {
          if (allocation.billId == null) unassigned[row.currency] = roundMoney((unassigned[row.currency] || 0) + internalContribution);
          else {
            const key = reserveKey(allocation.billId, row.currency);
            billReserves.set(key, roundMoney((billReserves.get(key) || 0) + internalContribution));
          }
        }
      }
      const amount = roundMoney(
        reserveAllocations.reduce(
          (total, allocation) => total + allocation.amount,
          0,
        ),
      );
      if (amount <= 0 && !row.isOverride) continue;
      const appliedAmount = roundMoney(reserveAllocations.filter((allocation) => !allocation.reflectedInStartingBalance)
        .reduce((total, allocation) => total + allocation.amount, 0));
      append({
        ...row,
        originalAmount,
        ...(fundingPair ? { plannedAmount, actualTransferAmount: true } : {}),
        ...(row.isOverride ? { overrideRequestedAmount: row.amount } : {}),
        reserveAllocations,
        ...nativeFlow(amount, row.currency, "expense"),
        reserveDeltaUsd: row.currency === "USD" ? amount : 0,
        reserveDeltaPhp: row.currency === "PHP" ? amount : 0,
        reserveAppliedUsd: row.currency === "USD" ? appliedAmount : 0,
        reserveAppliedPhp: row.currency === "PHP" ? appliedAmount : 0,
      });
      continue;
    }
    if (plan.accountLinks && row.source === "allocation" && row.allocationKind === "savings") {
      const fundingPair = linkedFundingPair(row, row.amount, rows, completionActual, today, document);
      if (fundingPair) row = { ...row, plannedAmount: row.amount, actualTransferAmount: true,
        ...nativeFlow(fundingPair.amount, row.currency, "expense") };
    }
    if (row.annualPayment && row.deferReserveToCardDue) {
      const held = Math.min(row.amount, billReserves.get(reserveKey(row.billId, row.currency)) || 0);
      append({ ...row, grossAmount: row.amount, reserveUsed: 0, reserveShortfall: 0,
        reserveHeld: held, reserveFundingNeeded: roundMoney(row.amount - held),
        usd: 0, php: 0, cardCreditActivity: true, reserveDeltaUsd: 0, reserveDeltaPhp: 0 });
      continue;
    }
    if (row.source === "creditCardDue" && row.annualBillCoverage?.length) {
      let remaining = row.amount;
      let totalReserve = 0;
      let totalEarmark = 0;
      let totalTransferred = 0;
      const annualBillCoverage = row.annualBillCoverage.map((coverage) => {
        const key = reserveKey(coverage.billId, row.currency);
        const saved = billReserves.get(key) || 0;
        const reserve = cardAccountsById.get(Number(coverage.reserveAccountId));
        const eligibleReserve = reserve && reserve.currency === row.currency &&
          !["credit", "loan"].includes(reserve.type || reserve.account_type) &&
          !reserve.isArchived && !reserve.is_archived && !reserve.mergedIntoAccountId && !reserve.merged_into_account_id;
        const reserveAlreadyPaidAmount = consumeReserveFunding("card", coverage.reserveAccountId,
          row.creditAccountId, coverage, row.date, coverage.amount, row.lastPaymentDate);
        const checking = linkedAccount("available", row.currency, salary.currency === row.currency ? salary.accountId : null);
        const reserveTransferredAmount = consumeReserveFunding("checking", coverage.reserveAccountId,
          checking, coverage, row.date, roundMoney(coverage.amount - reserveAlreadyPaidAmount), row.lastPaymentDate);
        const committed = Math.min(saved, coverage.amount);
        const alreadyPaid = eligibleReserve ? Math.min(committed, reserveAlreadyPaidAmount) : 0;
        const transferred = eligibleReserve ? Math.min(roundMoney(committed - alreadyPaid), reserveTransferredAmount) : 0;
        const directReserve = eligibleReserve ? Math.min(roundMoney(committed - alreadyPaid - transferred), remaining) : 0;
        const reserveUsed = roundMoney(alreadyPaid + transferred + directReserve);
        remaining = roundMoney(remaining - directReserve);
        totalReserve = roundMoney(totalReserve + directReserve);
        totalEarmark = roundMoney(totalEarmark + reserveUsed);
        totalTransferred = roundMoney(totalTransferred + transferred);
        billReserves.set(key, roundMoney(saved - reserveUsed));
        const funding = billFunding.get(key);
        if (funding && reserveUsed > 0) {
          funding.base = funding.amount;
          funding.paidThrough = coverage.occurrenceDate;
        }
        return { ...coverage, reserveUsed,
          ...(alreadyPaid ? { reserveAlreadyPaidAmount: alreadyPaid } : {}),
          ...(transferred ? { reserveTransferredAmount: transferred } : {}) };
      });
      const availablePayment = Math.max(0, roundMoney(remaining - totalTransferred));
      append({ ...row, annualBillCoverage, reserveUsed: totalEarmark, directReservePayment: totalReserve,
        usd: row.currency === "USD" && availablePayment > 0 ? -availablePayment : 0, php: row.currency === "PHP" && availablePayment > 0 ? -availablePayment : 0,
        reserveDeltaUsd: row.currency === "USD" && totalEarmark > 0 ? -totalEarmark : 0,
        reserveDeltaPhp: row.currency === "PHP" && totalEarmark > 0 ? -totalEarmark : 0 });
      continue;
    }
    if (row.annualPayment) {
      const key = reserveKey(row.billId, row.currency);
      const saved = billReserves.get(key) || 0;
      const grossAmount = roundMoney(row.amount);
      const fromBill = Math.min(grossAmount, saved);
      const fromUnassigned = Math.min(
        roundMoney(grossAmount - fromBill),
        unassigned[row.currency] || 0,
      );
      const reserveUsed = roundMoney(fromBill + fromUnassigned);
      const reserveShortfall = roundMoney(grossAmount - reserveUsed);
      const reserveReflected = row.matchedOutsideWindow || isBankReflected(row, row.accountId) || isBankReflected(row, row.reserveAccountId);
      if (!reserveReflected) billReserves.set(key, roundMoney(saved - fromBill));
      const funding = billFunding.get(key);
      if (funding && !reserveReflected) {
        funding.base = funding.amount;
        funding.paidThrough = row.originalDate || row.scheduledDate || row.date;
      }
      if (funding && row.matchedOutsideWindow) funding.paidThrough = row.originalDate || row.date;
      if (!reserveReflected) unassigned[row.currency] = roundMoney((unassigned[row.currency] || 0) - fromUnassigned);
      // Reconciliation keeps the full payment; only its unfunded portion uses available cash.
      append({
        ...row,
        grossAmount,
        reserveUsed,
        reserveShortfall,
        usd: row.currency === "USD" ? creditAccountIds.has(Number(row.accountId)) ? reserveUsed : reserveShortfall > 0 ? -reserveShortfall : 0 : 0,
        php: row.currency === "PHP" ? creditAccountIds.has(Number(row.accountId)) ? reserveUsed : reserveShortfall > 0 ? -reserveShortfall : 0 : 0,
        ...(creditAccountIds.has(Number(row.accountId)) ? { cardCreditActivity: true } : {}),
        reserveDeltaUsd:
          row.currency === "USD" && reserveUsed > 0 ? -reserveUsed : 0,
        reserveDeltaPhp:
          row.currency === "PHP" && reserveUsed > 0 ? -reserveUsed : 0,
        ...(reserveReflected ? { reserveAppliedUsd: 0, reserveAppliedPhp: 0 } : {}),
      });
      continue;
    }
    append(row);
  }
  const completed = planCompletion(result, plan, completionActual, document, rate, today);
  // General savings are outside the spending pocket, while a selected opening
  // share of the same account can already be available. Keep that ownership as
  // later savings allocations and transfers move funds between the pockets.
  const savingsAccounts = new Set((document.allocations || [])
    .filter((allocation) => allocation.kind === "savings" && allocation.accountId != null)
    .map((allocation) => `${Number(allocation.accountId)}:${allocation.currency}`));
  const annualByAccount = new Map();
  for (const bill of annualBills) {
    if (bill.reserveAccountId == null) continue;
    const key = `${Number(bill.reserveAccountId)}:${bill.currency}`;
    annualByAccount.set(key, roundMoney((annualByAccount.get(key) || 0) + getAnnualBillFunding(bill).savedAmount));
  }
  const accountsById = new Map((options.accounts || []).map((account) => [Number(account.id), account]));
  const holdsFunds = (accountId, currency) => {
    const account = accountsById.get(Number(accountId));
    return account && account.currency === currency && !account.isArchived && !account.is_archived &&
      !account.mergedIntoAccountId && !account.merged_into_account_id &&
      !["credit", "loan"].includes(account.type || account.account_type);
  };
  const selectedAvailable = new Map(opening.contributions.map((contribution) =>
    [`${contribution.accountId}:${contribution.currency}`, contribution.availableAmount]));
  const datedSavingsOpening = new Map((plan.accountOpeningBalances || [])
    .map((selected) => [`${Number(selected.accountId)}:${accountsById.get(Number(selected.accountId))?.currency}`, roundMoney(selected.balance)]));
  const outsideSavings = new Map();
  for (const key of savingsAccounts) {
    const account = accountsById.get(Number(key.split(":")[0]));
    const value = datedSavingsOpening.has(key) ? datedSavingsOpening.get(key)
      : account && (Object.hasOwn(account, "nativeCurrentBalance") ? account.nativeCurrentBalance : account.currentBalance);
    const known = ["number", "string"].includes(typeof value) && String(value).trim() && Number.isFinite(Number(value));
    outsideSavings.set(key, known
      ? roundMoney(Number(value) - (annualByAccount.get(key) || 0) - (selectedAvailable.get(key) || 0))
      : 0);
  }
  const releaseSavings = (key, amount, postedDebit) => {
    // Current bank balances already include a posted withdrawal. Reconstruct
    // the money in transit for this transfer without debiting that balance
    // again. Preserve a reserve deficit so it cannot be released as spare cash.
    const capacity = (outsideSavings.get(key) || 0) +
      (!datedSavingsOpening.has(key) && postedDebit ? amount : 0);
    return Math.min(amount, Math.max(0, capacity));
  };
  const transferFlows = new Map();
  const postedTransferFlows = new Map();
  const transferActuals = completionActual.filter((row) => !row.scheduled && row.date <= today &&
    (transferTransaction(row) || row.creditCardPaymentFor));
  const usedTransferActuals = new Set(completed.filter((row) => row.source !== "transaction" && row.source !== "creditCardDue")
    .flatMap((row) => row.matchedTransactionIds).map(String));
  for (const row of completed) {
    const future = plan.balanceMode !== "snapshot" ? !row.completed
      : row.date >= today && !["transaction", "plan"].includes(row.completionSource);
    if (row.source === "allocation" && row.allocationKind === "savings") {
      const key = `${Number(row.accountId)}:${row.currency}`;
      if (savingsAccounts.has(key) && (future || datedSavingsOpening.has(key)))
        outsideSavings.set(key, roundMoney((outsideSavings.get(key) || 0) + row.amount));
    }
    if (row.source !== "manual" || row.kind !== "transfer") continue;
    const from = `${Number(row.fromAccountId)}:${row.currency}`;
    const to = `${Number(row.toAccountId)}:${row.currency}`;
    const fromSavings = savingsAccounts.has(from);
    const toSavings = savingsAccounts.has(to);
    const matchedLegs = ["transaction", "plan"].includes(row.completionSource)
      ? transferActuals.filter((actual) => row.matchedTransactionIds.some((transactionId) => String(transactionId) === String(actual.transactionId)))
      : [];
    for (const [accountId, kind] of [[row.fromAccountId, "expense"], [row.toAccountId, "income"]]) {
      if (matchedLegs.some((actual) => Number(actual.accountId) === Number(accountId) && actual.kind === kind)) continue;
      const match = transferActuals.find((actual) => !usedTransferActuals.has(String(actual.transactionId)) &&
        matchesTransferLeg(row, actual, { accountId, currency: row.currency, amount: kind === "income" ? row.amount : -row.amount }));
      if (match) {
        matchedLegs.push(match);
        usedTransferActuals.add(String(match.transactionId));
      }
    }
    const fromPosted = matchedLegs.some((actual) => Number(actual.accountId) === Number(row.fromAccountId) && actual.kind === "expense");
    const toPosted = matchedLegs.some((actual) => Number(actual.accountId) === Number(row.toAccountId) && actual.kind === "income");
    // A bank transfer does not release an annual bill's earmark. Its reserve
    // assignment must be changed explicitly rather than counted as spare cash.
    const annualOnly = (annualByAccount.has(from) && !fromSavings) || (annualByAccount.has(to) && !toSavings);
    let delta = 0;
    let availableAccountId = null;
    if (Number(row.fromAccountId) !== Number(row.toAccountId) &&
        creditAccountIds.has(Number(row.toAccountId)) && holdsFunds(row.fromAccountId, row.currency)) {
      const released = fromSavings ? releaseSavings(from, row.amount, fromPosted) : 0;
      delta = roundMoney(released - row.amount);
      availableAccountId = Number(row.fromAccountId);
      if (fromSavings && (datedSavingsOpening.has(from) || (future && !fromPosted)))
        outsideSavings.set(from, roundMoney((outsideSavings.get(from) || 0) - released));
    } else if (Number(row.fromAccountId) !== Number(row.toAccountId) && !annualOnly &&
        holdsFunds(row.fromAccountId, row.currency) && holdsFunds(row.toAccountId, row.currency)) {
      const released = fromSavings ? releaseSavings(from, row.amount, fromPosted) : 0;
      const replaySource = datedSavingsOpening.has(from) || (future && !fromPosted);
      const replayDestination = datedSavingsOpening.has(to) || (future && !toPosted);
      if (fromSavings && !toSavings) {
        delta = released;
        availableAccountId = Number(row.toAccountId);
        if (replaySource) outsideSavings.set(from, roundMoney((outsideSavings.get(from) || 0) - released));
      } else if (!fromSavings && toSavings) {
        delta = -row.amount;
        availableAccountId = Number(row.fromAccountId);
        if (replayDestination) outsideSavings.set(to, roundMoney((outsideSavings.get(to) || 0) + row.amount));
      } else if (fromSavings && toSavings) {
        if (replaySource) outsideSavings.set(from, roundMoney((outsideSavings.get(from) || 0) - released));
        if (replayDestination) outsideSavings.set(to, roundMoney((outsideSavings.get(to) || 0) + released));
      }
    }
    const availablePosted = matchedLegs.some((actual) => Number(actual.accountId) === availableAccountId);
    transferFlows.set(row.id, { delta, availableAccountId, availablePosted,
      postedAccountIds: [...new Set(matchedLegs.map((actual) => Number(actual.accountId)))],
      creditCardPaymentFor: creditAccountIds.has(Number(row.toAccountId)) && holdsFunds(row.fromAccountId, row.currency) ? Number(row.toAccountId) : null,
    });
    if (plan.includeTransactions !== false) {
      for (const transaction of matchedLegs) {
        postedTransferFlows.set(String(transaction.transactionId),
          Number(transaction.accountId) === availableAccountId ? delta : 0);
      }
    }
  }
  // A matched conversion or expense allocation is represented by its posted
  // transactions. Keep the task visible without counting the same cash twice.
  let reconciledUsd = opening.usd;
  let reconciledPhp = opening.php;
  const reconciled = completed.map((row) => {
    const transfer = transferFlows.get(row.id);
    const postedTransfer = row.source === "transaction" && postedTransferFlows.has(String(row.transactionId));
    const nativeTransfer = transfer?.delta ?? (postedTransfer ? postedTransferFlows.get(String(row.transactionId)) : null);
    const usd = nativeTransfer === null ? row.usd : row.currency === "USD" ? nativeTransfer : 0;
    const php = nativeTransfer === null ? row.php : row.currency === "PHP" ? nativeTransfer : 0;
    const recordedFlow = plan.includeTransactions !== false && ((["transaction", "plan"].includes(row.completionSource) && row.source !== "transaction" &&
      (row.kind === "conversion" || row.kind === "transfer" || (row.source === "allocation" && row.allocationKind === "expense"))) || transfer?.availablePosted);
    const availableAccountId = transfer?.availableAccountId ?? row.accountId;
    const bankReflected = nativeTransfer !== null && (isBankReflected(row, availableAccountId) ||
      (transfer?.availablePosted && liveAccounts.has(Number(availableAccountId))));
    const balanceAppliedUsd = recordedFlow || bankReflected ? 0 : nativeTransfer === null ? row.balanceAppliedUsd : usd;
    const balanceAppliedPhp = recordedFlow || bankReflected ? 0 : nativeTransfer === null ? row.balanceAppliedPhp : php;
    reconciledUsd = roundMoney(reconciledUsd + balanceAppliedUsd);
    reconciledPhp = roundMoney(reconciledPhp + balanceAppliedPhp);
    return {
      ...row, usd, php, balanceAppliedUsd, balanceAppliedPhp,
      ...(transfer?.creditCardPaymentFor ? { creditCardPaymentFor: transfer.creditCardPaymentFor } : {}),
      ...(transfer ? { postedTransferAccountIds: transfer.postedAccountIds } : {}),
      ...(nativeTransfer !== null ? { reflectedInStartingBalance: Boolean(bankReflected && nativeTransfer) } : {}),
      ...(recordedFlow ? { reflectedInRecordedTransactions: true } : {}),
      balanceUsd: reconciledUsd, balancePhp: reconciledPhp,
    };
  });
  if (!options._cardCycleCharges) {
    const charges = reconciled.filter((row) => row.source !== "transaction" && row.source !== "creditCardDue" &&
      ["income", "expense"].includes(row.kind) && creditAccountIds.has(Number(row.accountId)) &&
      (row.bankPending || row.date >= today) && row.date <= plan.endDate && !row.restartBaseline && !row.bankPendingRemoved);
    if (charges.length) return buildPlanRows(plan, document, rate, { ...options, _cardCycleCharges: charges });
  }
  if (plan.continuous && !options._resolvedCardDueFunding &&
      paymentEntries.some((row) => row.liveCardBalance && !completedForecasts.has(row.id))) {
    const asset = (account, currency) => account && account.currency === currency &&
      !["credit", "loan"].includes(account.type || account.account_type) && !account.isArchived && !account.is_archived &&
      !account.isSyncExcluded && !account.is_sync_excluded &&
      !account.mergedIntoAccountId && !account.merged_into_account_id;
    const fundedDues = new Map();
    for (const row of reconciled.filter((row) => row.source === "creditCardDue")) {
      const available = cardAccountsById.get(Number(linkedAccount("available", row.currency,
        salary.currency === row.currency ? salary.accountId : null)));
      let funded = asset(available, row.currency) ? row.amount : 0;
      if (!funded) for (const coverage of row.annualBillCoverage || []) {
        const reserveId = plan.accountLinks
          ? plan.accountLinks[`annualReserve${row.currency === "PHP" ? "Php" : "Usd"}AccountId`] : coverage.reserveAccountId;
        if (!asset(cardAccountsById.get(Number(reserveId)), row.currency)) continue;
        const earmark = Math.max(0, roundMoney(coverage.reserveUsed));
        const alreadyPaid = Math.min(earmark, Math.max(0, roundMoney(coverage.reserveAlreadyPaidAmount)));
        const transferred = Math.min(roundMoney(earmark - alreadyPaid), Math.max(0, roundMoney(coverage.reserveTransferredAmount)));
        funded = roundMoney(funded + Math.min(Math.max(0, roundMoney(earmark - alreadyPaid - transferred)),
          Math.max(0, roundMoney(row.amount - funded))));
      }
      fundedDues.set(row.id, funded);
    }
    // The first pass resolves actual annual-reserve coverage. Recalculate live
    // balance targets once when that native funding differs from the estimate.
    if ([...fundedDues].some(([id, amount]) => assumedCardFunding.has(id) && Math.abs(assumedCardFunding.get(id) - amount) >= 0.005))
      return buildPlanRows(plan, document, rate, { ...options, _resolvedCardDueFunding: fundedDues });
  }
  const finalRows = plan.accountLinks || completionActual.some((transaction) => transaction.planRowId != null &&
    String(transaction.planId) === String(plan.id))
    ? linkedPlanTransactions(reconciled, plan, completionActual, options.accounts || [], rate, today)
    : reconciled;
  // The UI can omit or merge individual history/boundary rows. Keep the shared
  // carry-in evidence available after filtering; consumers deduplicate its IDs.
  return unreportedCardActivity.length
    ? finalRows.map((row) => ({ ...row, unreportedCardActivity })) : finalRows;
}
