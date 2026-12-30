import test from "node:test";
import assert from "node:assert/strict";
import {
  addDays,
  annualSavingsTarget,
  billDueDays,
  billOccurrences,
  buildPlanRows,
  convert,
  entryOccurrences,
  formatDate,
  forecastMatchesTransaction,
  getAnnualBillFunding,
  getAnnualReserveOpening,
  getCreditCardObligations,
  getCreditCardPaymentDate,
  getBankPaymentFundingRows,
  getBankPendingBalanceReconciliations,
  getProviderCardPaymentHistory,
  withBankPendingFundingRows,
  getPlanOpening,
  getSummary as summarize,
  localDate,
  salaryOccurrences,
} from "../app/lib/financePlanner.mjs";
import { getPlanRowOrderId } from "../app/lib/financePlanRowOrder.mjs";
import { buildAccountPlan, getFinanceAccountAllocations } from "../app/lib/financeAccountPlan.mjs";
import { pendingPlanMatch } from "../app/lib/financePendingPlan.mjs";
import { getLivePlannerAnalytics, withLivePlannerBalances } from "../app/lib/financeLivePlanner.mjs";

const getSummary = (document, rate, asOf = "2026-11-02") =>
  summarize(document, rate, asOf);

test("a monthly upgrade can follow a paid bill in the same month and renew at the regular rate", () => {
  const bill = { id: "storage", name: "Storage Plus", cadence: "monthly", amount: 12, currency: "USD",
    dueDay: 28, dueDays: [28], accountId: 7, monthlyPeriods: [
      { through: "2026-12-29", name: "Storage Basic", amount: 5, dueDay: 18 },
      { through: "2027-03-27", amount: 3, dueDay: 30 },
    ] };
  const document = { salary: { payFrequency: "semimonthly" }, bills: [bill] };
  const plan = { id: "plan", startDate: "2026-12-01", endDate: "2027-04-30", includeTransactions: true, entries: [] };
  const accounts = [{ id: 7, type: "credit", currency: "USD", isLinked: true }];
  const transactions = [{ id: 11, date: "2026-12-21", merchant: "Storage Basic", kind: "expense",
    currency: "USD", accountId: 7, amount: 5, provider: "plaid" }];
  const rows = buildPlanRows(plan, document, 60, { today: "2026-12-30", accounts, transactions });
  assert.deepEqual(rows.filter((row) => row.billId === bill.id).map((row) => [row.date, row.description, row.amount]), [
    ["2026-12-21", "Storage Basic", 5], ["2026-12-30", "Storage Plus", 3],
    ["2027-01-30", "Storage Plus", 3], ["2027-02-28", "Storage Plus", 3],
    ["2027-03-28", "Storage Plus", 12], ["2027-04-28", "Storage Plus", 12],
  ]);
  assert.equal(rows.find((row) => row.date === "2026-12-21").matchedForecast.id, "bill:storage:2026-12-18");
  assert.deepEqual(billOccurrences(bill, "2027-03-27", "2027-03-28").map((row) => row.amount), [12]);
  assert.equal(billOccurrences(bill, "2028-04-01", "2028-04-30")[0].amount, 12);
  for (const [asOf, price] of [["2026-12-29", 5], ["2026-12-30", 3], ["2027-03-27", 3], ["2027-03-28", 12]]) {
    assert.equal(getSummary(document, 60, asOf).billsUsd, price);
    assert.equal(getFinanceAccountAllocations(document, accounts, 60, asOf)[0].billsPerPayday, price / 2);
  }
});

test("Google AI Plus matches Google One card receipts without accepting other Google products", () => {
  const row = { source: "bill", description: "Google AI Plus (400 GB)", kind: "expense", amount: 8,
    date: "2027-01-30", currency: "USD", accountId: 7 };
  const receipt = { kind: "expense", date: "2027-02-01", provider: "plaid", currency: "USD", accountId: 7, amount: 8 };
  for (const [merchant, expected] of [["Google One", true], ["GOOGLE *Google One", true], ["Google AI Plus", true],
    ["Google Cloud", false], ["Google Play", false], ["Google", false]]) {
    const posted = { ...receipt, merchant };
    assert.equal(forecastMatchesTransaction(row, posted), expected, merchant);
    assert.equal(pendingPlanMatch(row, { ...posted, pending: true }), expected, merchant);
    assert.equal(pendingPlanMatch({ ...row, source: undefined, plannerSource: "bill" },
      { ...posted, pending: true }), expected, merchant);
  }
});

function receivedCardPaymentFixture() {
  const today = "2026-12-07";
  const accounts = [{ id: 1, name: "US Bank Checking", mask: "5483", type: "checking", currency: "USD", nativeCurrentBalance: 2132.90, isLinked: true },
    { id: 2, name: "Annual savings", type: "savings", currency: "USD", nativeCurrentBalance: 581.06, isLinked: true },
    { id: 32, name: "Venture X", mask: "3295", institutionName: "Capital One", type: "credit", currency: "USD",
      nativeCurrentBalance: 1075.39, isLinked: true, creditCardDueStatus: "current", creditCardAutopayEnabled: true,
      creditCardAutopayDaysBeforeDue: 7, creditCardDue: { statementBalance: 1658.16, minimumPayment: 0,
        lastStatementDate: "2026-11-23", dueDate: "2026-12-18", lastPaymentDate: "2026-12-05", lastPaymentAmount: 1658.16 } }];
  const plan = { id: "live", continuous: true, balanceMode: "live", startDate: "2026-11-20", endDate: "2027-01-31",
    includeIncome: false, includeTransactions: true, includeAllocations: false, includeAnnualReserve: false,
    accountLinks: { availableUsdAccountId: 1, annualReserveUsdAccountId: 2 }, entries: [] };
  const transactions = [{ id: 32013, date: "2026-11-28", kind: "expense", amount: 1075.39,
    accountId: 32, currency: "USD", provider: "plaid", merchant: "Korean Air" }];
  return { today, accounts, plan, transactions };
}

test("a provider-confirmed receiving payment reserves only its still-unposted funding withdrawal", () => {
  const { today, accounts, plan, transactions } = receivedCardPaymentFixture();
  const document = { salary: {}, allocations: [], bills: [{ id: "annual", name: "Venture X", cadence: "annual", amount: 395,
    savedAmount: 395, currency: "USD", dueDay: 1, dueMonths: [11], accountId: 32, reserveAccountId: 2 }] };
  const before = structuredClone({ today, accounts, plan, transactions, document });
  const pending = getBankPaymentFundingRows(plan, accounts, transactions, { today });
  assert.equal(pending.length, 1);
  assert.equal(pending[0].cardPaymentPostedDate, "2026-12-05");
  assert.equal(pending[0].date, today);
  assert.equal(pending[0].amount, 1658.16);
  assert.equal(pending[0].fundingDebitPending, true);
  const rows = buildPlanRows(plan, document, 63, { today, accounts, transactions, creditCardPaymentTransactions: transactions });
  const merged = [...rows, ...pending].sort((first, second) => first.date.localeCompare(second.date));
  const projected = buildAccountPlan(plan, document, 63, { today, accounts, rows: merged }).rows;
  const transfer = projected.find((row) => row.bankPaymentInTransit);
  assert.deepEqual(transfer.accountMovements.map((move) => [move.accountId, move.amount]), [[1, -1658.16]]);
  assert.equal(transfer.accountBalances[1], 474.74);
  assert.equal(transfer.accountBalances[2], 581.06, "a historical reserve plan cannot invent another bank withdrawal");
  assert.equal(transfer.accountBalances[32], 1075.39, "the receiving credit is already reflected in the card balance");
  const issued = projected.find((row) => row.source === "creditCardDue" && row.dueDate === "2026-12-18");
  assert.equal(issued.amount, 0);
  assert.equal(issued.paidAmount, 1658.16);
  const next = projected.find((row) => row.source === "creditCardDue" && row.estimated);
  assert.equal(next.amount, 1075.39);
  assert.equal(next.accountBalances[32], 0);
  assert.deepEqual({ today, accounts, plan, transactions, document }, before);
});

test("receiving and funding bank imports replace provider payment evidence without a duplicate commitment", () => {
  const { today, accounts, plan, transactions } = receivedCardPaymentFixture();
  const credit = { id: 40001, date: "2026-12-05", kind: "income", amount: 1658.16, accountId: 32, currency: "USD",
    merchant: "Payment received", category: "Transfer In", provider: "plaid" };
  assert.equal(getProviderCardPaymentHistory(accounts, transactions, { today }).length, 1);
  assert.deepEqual(getProviderCardPaymentHistory(accounts, [...transactions, credit], { today }), []);
  assert.equal(getBankPaymentFundingRows(plan, accounts, [...transactions, credit], { today }).length, 1,
    "receiving the card's transaction row does not prove its funding debit");
  const debit = { id: 40002, date: today, kind: "expense", amount: 1658.16, accountId: 1, currency: "USD",
    merchant: "CAPITAL ONE CRCARDPMT", category: "Transfer Out", provider: "plaid" };
  assert.deepEqual(getBankPaymentFundingRows(plan, accounts, [...transactions, debit], { today }), []);
  assert.deepEqual(getBankPaymentFundingRows(plan, accounts, [...transactions, credit, debit, { ...debit }], { today }), []);
  for (const patch of [{ pending: true }, { awaitingBankSync: true }, { accountId: 2 }, { currency: "PHP" },
    { merchant: "Unrelated transfer" }, { provider: "" }, { amount: 1658 }, { date: "2026-11-27" }]) {
    assert.equal(getBankPaymentFundingRows(plan, accounts, [...transactions, { ...debit, ...patch }], { today }).length, 1, JSON.stringify(patch));
  }
  assert.equal(getBankPaymentFundingRows(plan, accounts, [...transactions, debit, { ...debit, id: 40003 }], { today }).length, 1,
    "ambiguous funding evidence cannot silently clear a commitment");
});

test("bank-payment funding projections require known native funding and avoid an existing explicit transfer", () => {
  const { today, accounts, plan, transactions } = receivedCardPaymentFixture();
  for (const chosen of [{ ...plan, accountLinks: {} }, { ...plan, accountLinks: { availableUsdAccountId: 32 } }])
    assert.deepEqual(getBankPaymentFundingRows(chosen, accounts, transactions, { today }), []);
  const existing = { ...plan, entries: [{ id: "pay", date: "2026-12-05", kind: "transfer", amount: 1658.16,
    currency: "USD", fromAccountId: 1, toAccountId: 32 }] };
  assert.deepEqual(getBankPaymentFundingRows(existing, accounts, transactions, { today }), []);
  const captured = { ...plan, restart: { date: "2026-12-05", transactionId: 100, balances: [] } };
  assert.deepEqual(getBankPaymentFundingRows(captured, accounts, transactions, { today }), [],
    "payments already covered by the captured bank opening cannot reserve cash again");
});

test("retained provider payment observations survive new statement cycles and last-payment replacement", () => {
  const { accounts, plan, transactions } = receivedCardPaymentFixture();
  const today = "2027-01-07";
  const observed = accounts.map((account) => account.id === 32 ? { ...account,
    providerCardPayments: [{ date: "2026-12-05", amount: 1658.16, source: "plaidLiabilities" },
      { date: "2027-01-05", amount: 1075.39, source: "plaidLiabilities" },
      { date: "2026-12-05", amount: 1658.16, source: "plaidLiabilities" }],
    creditCardDue: { statementBalance: 1075.39, minimumPayment: 0, lastStatementDate: "2026-12-23", dueDate: "2027-01-18",
      lastPaymentDate: "2027-01-05", lastPaymentAmount: 1075.39 } } : account);
  const chosen = { ...plan, restart: { date: "2026-11-20", transactionId: 100, balances: [] } };
  const history = getProviderCardPaymentHistory(observed, transactions, { today });
  assert.deepEqual(history.map((row) => [row.date, row.amount]), [["2026-12-05", 1658.16], ["2027-01-05", 1075.39]]);
  assert.ok(history.every((row) => row.creditCardPaymentDueDate == null), "old provider evidence cannot be reassigned to a new issued cycle");
  const funding = getBankPaymentFundingRows(chosen, observed, transactions, { today });
  assert.deepEqual(funding.map((row) => row.cardPaymentPostedDate), ["2026-12-05", "2027-01-05"]);
  const obligations = getCreditCardObligations(observed, { today, transactions: history });
  const issued = obligations.find((row) => !row.estimated);
  assert.equal(issued.paidAmount, 1075.39, "the Dec 5 credit does not count toward the new Jan statement");
  const debit = { id: 50001, accountId: 1, date: "2026-12-08", kind: "expense", currency: "USD", amount: 1658.16,
    provider: "plaid", merchant: "CAPITAL ONE PAYMENT", category: "Transfer Out" };
  assert.deepEqual(getBankPaymentFundingRows(chosen, observed, [...transactions, debit], { today })
    .map((row) => row.cardPaymentPostedDate), ["2027-01-05"], "a late imported cash debit retires only its corresponding commitment");
  const importedCredit = { ...debit, id: 50002, accountId: 32, kind: "income", date: "2026-12-05" };
  assert.deepEqual(getProviderCardPaymentHistory(observed, [...transactions, importedCredit], { today }).map((row) => row.date), ["2027-01-05"]);
});

test("one imported receiving credit or cash debit can settle only one equal provider payment observation", () => {
  const { today, accounts, plan, transactions } = receivedCardPaymentFixture();
  const repeated = accounts.map((account) => account.id === 32 ? { ...account,
    providerCardPayments: [{ date: "2026-12-04", amount: 1658.16, source: "plaidLiabilities" },
      { date: "2026-12-05", amount: 1658.16, source: "plaidLiabilities" }] } : account);
  const credit = { id: 51001, accountId: 32, date: "2026-12-05", kind: "income", currency: "USD", amount: 1658.16,
    provider: "plaid", merchant: "Payment received" };
  const debit = { ...credit, id: 51002, accountId: 1, date: today, kind: "expense", merchant: "CAPITAL ONE PAYMENT" };
  const virtual = getProviderCardPaymentHistory(repeated, [...transactions, credit], { today });
  assert.equal(virtual.length, 1, "one imported receiving credit cannot erase two distinct provider observations");
  assert.equal(virtual[0].date, "2026-12-05");
  const pending = getBankPaymentFundingRows(plan, repeated, [...transactions, debit], { today });
  assert.equal(pending.length, 1, "one funding debit cannot clear both equal payments");
  assert.equal(pending[0].cardPaymentPostedDate, "2026-12-05");
  assert.deepEqual(getProviderCardPaymentHistory(repeated, [...transactions, credit, { ...credit, id: 51003, date: "2026-12-06" }], { today }), []);
});

test("a generic issuer ACH identifies a unique matching payment intent across cards without reusing ambiguous evidence", () => {
  const { today, accounts, plan, transactions } = receivedCardPaymentFixture();
  const quicksilver = { ...accounts.find((account) => account.id === 32), id: 33, name: "Quicksilver", mask: "4321",
    creditCardDue: { statementBalance: 0, lastStatementDate: "2026-11-23", dueDate: "2026-12-18", lastPaymentDate: null, lastPaymentAmount: null } };
  const debit = { id: 52001, accountId: 1, date: today, kind: "expense", currency: "USD", amount: 1658.16,
    provider: "plaid", merchant: "CAPITAL ONE MOBILE PYMT" };
  assert.deepEqual(getBankPaymentFundingRows(plan, [...accounts, quicksilver], [...transactions, debit], { today }), [],
    "a second card from the same issuer cannot block a uniquely matching payment amount and date");
  const otherPayment = { ...quicksilver, providerCardPayments: [{ date: "2026-12-05", amount: 50, source: "plaidLiabilities" }] };
  assert.deepEqual(getBankPaymentFundingRows(plan, [...accounts, otherPayment], [...transactions, debit], { today })
    .map((row) => [row.toAccountId, row.amount]), [[33, 50]], "different payment amounts distinguish the issuer's cards");
  const ambiguous = { ...quicksilver, providerCardPayments: [{ date: "2026-12-05", amount: 1658.16, source: "plaidLiabilities" }] };
  assert.deepEqual(getBankPaymentFundingRows(plan, [...accounts, ambiguous], [...transactions, debit], { today })
    .map((row) => row.toAccountId), [32, 33], "one generic debit cannot be assigned to either of two equal issuer payments");
  assert.deepEqual(getBankPaymentFundingRows(plan, [...accounts, ambiguous], [...transactions, { ...debit, merchant: "CAPITAL ONE MOBILE PYMT 3295" }], { today })
    .map((row) => row.toAccountId), [33], "a card's last four digits establish ownership of an otherwise ambiguous debit");
});

test("all five unreflected checking withdrawals reconcile from posted funds without replaying a PHP conversion", () => {
  const { today, accounts: originalAccounts, plan: originalPlan } = receivedCardPaymentFixture();
  const accounts = originalAccounts.map((account) => account.id === 1 ? { ...account, nativeCurrentBalance: 2527.90,
    nativeAvailableBalance: 308.26 } : account.id === 2 ? { ...account, nativeCurrentBalance: 186.06 } : account);
  accounts.push({ id: 28, name: "Smartly", type: "savings", currency: "USD", nativeCurrentBalance: 250, isLinked: true },
    { id: 34, name: "PHP receiving account", type: "savings", currency: "PHP", nativeCurrentBalance: 50000 });
  const conversion = { id: "convert", date: "2026-12-04", description: "Convertion", kind: "conversion", amount: 500,
    currency: "USD", fromAccountId: 1, toAccountId: 34, receivedAmount: 31540, recurrence: "biweekly" };
  const plan = { ...originalPlan, restart: { date: "2026-11-20", transactionId: 100, balances: [] }, entries: [conversion],
    rowOverrides: [{ rowId: "entry:convert:2026-12-18", date: "2026-12-18", description: "Next conversion", amount: 900 }] };
  const cash = [
    { id: 50866, date: "2026-12-04", amount: 500, merchant: "Convertion", planRowId: "entry:convert:2026-12-04" },
    { id: 75847, date: today, amount: 5.99, merchant: "PayPal", planRowId: "entry:paypal-small" },
    { id: 75996, date: today, amount: 19.99, merchant: "PayPal", planRowId: "entry:paypal-large" },
  ].map((row) => ({ ...row, accountId: 1, currency: "USD", kind: "expense", planId: "live", awaitingBankSync: true }));
  const received = { id: 34884, date: "2026-12-04", accountId: 34, currency: "PHP", amount: 31540,
    kind: "income", planId: "live", planRowId: "entry:convert:2026-12-04", awaitingBankSync: false };
  const remitly = { id: 73025, date: "2026-12-06", accountId: 1, currency: "USD", amount: 35.50,
    kind: "expense", merchant: "RMTLY Card 9651", provider: "plaid", pending: true };
  const transactions = [...cash, received, remitly];
  const owners = cash.map((receipt, index) => ({ id: receipt.planRowId, entryId: index ? "paypal" : "convert", source: "manual",
    date: receipt.date, description: receipt.merchant, kind: index ? "expense" : "conversion", currency: "USD", amount: receipt.amount,
    ...(index ? { accountId: 1 } : { fromAccountId: 1, toAccountId: 34, receivedAmount: 31540, usd: -500, php: 31540 }),
    completed: true, completionSource: "plan", recordedTransactions: index ? [receipt] : [receipt, received] }));
  const future = { ...conversion, id: "entry:convert:2026-12-18", date: "2026-12-18", amount: 900, receivedAmount: 56772,
    source: "manual", completed: false };
  const bankPayment = getBankPaymentFundingRows(plan, accounts, transactions, { today });
  const before = structuredClone({ accounts, plan, transactions, owners, future });
  const recordedExpenseOwners = owners.map((owner, index) => index ? { ...owner, source: "transaction",
    id: `transaction:${cash[index].id}`, transactionId: cash[index].id, planRowId: cash[index].planRowId } : owner);
  for (const existingRows of [[...owners, ...bankPayment, future], [...recordedExpenseOwners, ...bankPayment, future], [...bankPayment, future]]) {
    const combined = withBankPendingFundingRows(plan, existingRows, accounts, transactions, { today });
    assert.equal(combined.filter((row) => row.pendingBankFunding).length, 4);
    const projected = buildAccountPlan(plan, { salary: {}, bills: [], allocations: [] }, 63, { accounts, rows: combined, today }).rows;
    const todayClosing = projected.filter((row) => row.date <= today).at(-1);
    assert.equal(todayClosing.accountBalances[1], 308.26, "posted checking2527.90 less2219.64 pending equals bank availability");
    assert.equal(todayClosing.accountBalances[2], 186.06);
    assert.equal(todayClosing.accountBalances[28], 250);
    assert.equal(todayClosing.accountBalances[34], 50000, "the existing31540 PHP receiving credit is not projected a second time");
    const todayRows = projected.filter((row) => row.date <= today);
    const analytics = getLivePlannerAnalytics({ accounts, rows: todayRows, range: { startDate: today, endDate: today }, today });
    assert.equal(analytics.accounts.find((account) => account.id === 1).projected, 308.26);
    assert.equal(withLivePlannerBalances({ accounts, rows: todayRows, today }).at(-1).projectedBalanceUsd, 744.32);
    assert.equal(projected.find((row) => row.id === future.id).amount, 900);
    assert.equal(projected.find((row) => row.id === future.id).accountBalances[34], 106772);
    assert.equal(projected.filter((row) => row.linkedPlanRowId === "entry:convert:2026-12-04").length, 1);
  }
  const smallHoldAccounts = accounts.map((account) => account.id === 1 ? { ...account, nativeAvailableBalance: 2492.40 } : account);
  const smallHoldRows = withBankPendingFundingRows(plan, [...owners, ...bankPayment], smallHoldAccounts, transactions, { today });
  assert.deepEqual(smallHoldRows.filter((row) => row.pendingBankFunding).map((row) => row.pendingBankFunding[0].amount), [35.50],
    "a real35.50 authorization owns the entire35.50 bank hold; it cannot promote unrelated500/PayPal provisional receipts");
  assert.equal(smallHoldRows.filter((row) => row.bankPaymentInTransit).length, 1,
    "a separately confirmed card payment remains an unheld cash commitment");
  const extraHoldAccounts = accounts.map((account) => account.id === 1 ? { ...account, nativeAvailableBalance: 296.26 } : account);
  const extraHoldRows = withBankPendingFundingRows(plan, [...owners, ...bankPayment], extraHoldAccounts, transactions, { today });
  const residual = extraHoldRows.filter((row) => row.unexplainedBankPendingFunds);
  assert.equal(residual.length, 1);
  assert.equal(residual[0].amount, 12);
  assert.equal(residual[0].transactionId, undefined, "unexplained held funds are a projection, not an invented posted transaction");
  const extraProjection = buildAccountPlan(plan, { salary: {}, bills: [], allocations: [] }, 63,
    { accounts: extraHoldAccounts, rows: extraHoldRows, today }).rows;
  assert.equal(extraProjection.at(-1).accountBalances[1], 296.26);
  assert.equal(withBankPendingFundingRows(plan, extraHoldRows, extraHoldAccounts, transactions, { today })
    .filter((row) => row.unexplainedBankPendingFunds).length, 1, "refresh recomputes one residual hold without duplicating it");
  assert.deepEqual({ accounts, plan, transactions, owners, future }, before);
});

test("an early recorded conversion owns its anonymous bank hold once across view ranges", () => {
  const today = "2026-12-14";
  const document = { salary: { payFrequency: "biweekly", firstPayDate: "2026-12-18", currency: "USD", amount: 0 }, bills: [], allocations: [] };
  for (const recurrence of ["once", "payday"]) {
    const entry = { id: "advance-conversion", date: "2026-12-18", description: "Convertion", kind: "conversion",
      currency: "USD", amount: 900, fromAccountId: 1, toAccountId: 2, recurrence };
    const rowId = recurrence === "once" ? "entry:advance-conversion" : "entry:advance-conversion:2026-12-18";
    const plan = { id: "live", continuous: true, balanceMode: "live", startDate: "2026-12-01", endDate: "2027-01-03",
      includeIncome: false, includeTransactions: true, includeAnnualReserve: false, includeAllocations: false,
      entries: [entry], accountLinks: { availableUsdAccountId: 1, availablePhpAccountId: 2 },
      rowOverrides: [{ rowId, date: today, description: "Convertion", amount: 900, receivedAmount: 57653.10 }],
      completedRows: [{ rowId, completedAt: `${today}T12:00:00Z` }] };
    const accounts = [{ id: 1, name: "Checking", type: "checking", currency: "USD", isLinked: true,
      nativeCurrentBalance: 1290.71, nativeAvailableBalance: 390.71 },
    { id: 2, name: "RCBC", type: "savings", currency: "PHP", isLinked: false, nativeCurrentBalance: 63299.16 }];
    const receipts = [{ id: 201, date: today, accountId: 1, kind: "expense", currency: "USD", amount: 900,
      merchant: "Convertion", planId: plan.id, planRowId: rowId, planGenerated: true, awaitingBankSync: true },
    { id: 202, date: today, accountId: 2, kind: "income", currency: "PHP", amount: 57653.10,
      merchant: "Convertion", planId: plan.id, planRowId: rowId, planGenerated: true, manualPlannerSource: true }];
    const before = structuredClone({ plan, accounts, receipts });
    for (const startDate of ["2026-12-01", today, "2026-12-15"]) {
      const chosen = { ...plan, startDate };
      const rows = buildPlanRows(chosen, document, 64, { today, accounts, transactions: receipts, matchingTransactions: receipts });
      const funded = withBankPendingFundingRows(chosen, rows, accounts, receipts, { today });
      assert.equal(funded.some((row) => row.unexplainedBankPendingFunds), false,
        "the explicitly recorded conversion explains the full anonymous 900 bank hold");
      const pending = funded.filter((row) => row.pendingBankFunding);
      assert.equal(pending.length, 1);
      assert.equal(pending[0].linkedPlanRowId, rowId);
      assert.deepEqual(pending[0].pendingBankFunding, [{ accountId: 1, currency: "USD", amount: 900 }]);
      assert.equal(pending[0].date, today);
      assert.equal(pending[0].receivedAmount, 57653.10);
      assert.equal(funded.some((row) => row.id === rowId && row.date === "2026-12-18"), false,
        "the original scheduled date cannot retain another forecast for the recorded occurrence");
      const projection = buildAccountPlan(chosen, document, 64, { today, accounts, rows: funded });
      const current = projection.rows.filter((row) => row.date <= today).at(-1);
      assert.equal(current.accountBalances[1], 390.71);
      assert.equal(current.accountBalances[2], 63299.16, "the recorded PHP receipt is not credited twice");
      const analytics = getLivePlannerAnalytics({ accounts, rows: projection.rows, today,
        range: { startDate: today, endDate: today } });
      assert.equal(analytics.accounts.find((account) => account.id === 1).projected, 390.71);
      assert.equal(analytics.accounts.find((account) => account.id === 2).projected, 63299.16);
      if (recurrence === "payday") assert.equal(funded.find((row) => row.id === "entry:advance-conversion:2027-01-01").amount, 900,
        "recording December 18 early leaves the January 1 recurring occurrence intact");
    }
    const postedAccounts = accounts.map((account) => account.id === 1
      ? { ...account, nativeCurrentBalance: 390.71, nativeAvailableBalance: 390.71 } : account);
    const posted = [{ ...receipts[0], provider: "plaid", planGenerated: false, awaitingBankSync: false }, receipts[1]];
    const settled = withBankPendingFundingRows(plan,
      buildPlanRows(plan, document, 64, { today, accounts: postedAccounts, transactions: posted }), postedAccounts, posted, { today });
    assert.equal(settled.some((row) => row.pendingBankFunding || row.unexplainedBankPendingFunds), false);
    const projected = buildAccountPlan(plan, document, 64, { today, accounts: postedAccounts, rows: settled });
    assert.equal(projected.rows.filter((row) => row.date <= today).at(-1).accountBalances[1], 390.71);
    assert.deepEqual({ plan, accounts, receipts }, before);
  }
});

test("a unique recorded withdrawal matching the remaining bank hold takes priority over smaller old commitments", () => {
  const today = "2026-12-14";
  const plan = { id: "live", continuous: true, startDate: "2026-12-01", endDate: "2026-12-31",
    entries: [{ id: "old", date: "2026-12-04", description: "Old withdrawal", kind: "expense", amount: 500,
      currency: "USD", accountId: 1 },
    { id: "early", date: today, description: "New withdrawal", kind: "expense", amount: 900,
      currency: "USD", accountId: 1 }] };
  const accounts = [{ id: 1, name: "Checking", type: "checking", currency: "USD", isLinked: true,
    nativeCurrentBalance: 1290.71, nativeAvailableBalance: 390.71 }];
  const old = { id: 1, date: "2026-12-04", accountId: 1, currency: "USD", kind: "expense", amount: 500,
    merchant: "Old withdrawal", planId: plan.id, planRowId: "entry:old", awaitingBankSync: true };
  const early = { ...old, id: 2, date: today, amount: 900, merchant: "New withdrawal", planRowId: "entry:early" };
  for (const receipts of [[old, early], [early, old]]) {
    const before = structuredClone({ plan, accounts, receipts });
    const rows = withBankPendingFundingRows(plan, [], accounts, receipts, { today });
    assert.deepEqual(rows.map((row) => [row.linkedPlanRowId, row.amount]), [["entry:early", 900]],
      "one unique full-hold commitment explains the hold regardless of transaction feed order");
    assert.equal(rows.some((row) => row.unexplainedBankPendingFunds), false);
    assert.deepEqual({ plan, accounts, receipts }, before);

    const authorization = { id: 3, date: today, accountId: 1, currency: "USD", kind: "expense", amount: 100,
      merchant: "Grocery authorization", provider: "plaid", pending: true };
    const withAuthorization = accounts.map((account) => ({ ...account, nativeAvailableBalance: 290.71 }));
    const reserved = withBankPendingFundingRows(plan, [], withAuthorization, [...receipts, authorization], { today });
    assert.equal(reserved.find((row) => row.linkedPlanRowId === "entry:early").amount, 900);
    assert.equal(reserved.find((row) => row.pendingTransactionIds?.includes(3)).amount, 100,
      "an actual provider authorization retains its allocation before the full remaining hold is matched");
    assert.equal(reserved.some((row) => row.unexplainedBankPendingFunds), false);
  }
  const smaller = { ...early, amount: 800 };
  for (const [receipts, expected] of [
    [[old, smaller], [["entry:old", 500], [null, 400]]],
    [[smaller, old], [["entry:early", 800], [null, 100]]],
  ]) {
    const rows = withBankPendingFundingRows(plan, [], accounts, receipts, { today });
    assert.deepEqual(rows.map((row) => [row.linkedPlanRowId ?? null, row.amount]), expected,
      "without a unique full-hold match, existing partial allocation and residual evidence stay unchanged");
  }
});

test("pending provider authorizations share the existing PayPal, conversion and card funding commitments once", () => {
  const { today, accounts, plan } = receivedCardPaymentFixture();
  const chosen = { ...plan, entries: [{ id: "convert", date: "2026-12-04", kind: "conversion", amount: 500,
    description: "Convertion", currency: "USD", fromAccountId: 1, toAccountId: 34 }] };
  const manual = [{ id: 1, date: "2026-12-04", merchant: "Convertion", amount: 500, planRowId: "entry:convert" },
    { id: 2, date: today, merchant: "PayPal", amount: 5.99, planRowId: "entry:paypal" }]
    .map((row) => ({ ...row, accountId: 1, currency: "USD", kind: "expense", planId: "live", awaitingBankSync: true }));
  const holds = [{ id: 3, date: today, merchant: "REMITLY TRANSFER", amount: 500 },
    { id: 4, date: today, merchant: "PAYPAL Google", amount: 5.99 },
    { id: 5, date: today, merchant: "CAPITAL ONE MOBILE PYMT", amount: 1658.16 }]
    .map((row) => ({ ...row, accountId: 1, currency: "USD", kind: "expense", provider: "plaid", pending: true }));
  const transactions = [...manual, ...holds, { ...holds[0] }];
  const cardRows = getBankPaymentFundingRows(chosen, accounts, transactions, { today });
  assert.deepEqual(cardRows[0].pendingFundingTransactionIds, ["5"]);
  const result = withBankPendingFundingRows(chosen, cardRows, accounts, transactions, { today });
  assert.equal(result.length, 3, "each of three real withdrawals has one projection owner");
  assert.equal(Math.round(result.reduce((sum, row) => sum + (row.pendingBankFunding?.[0].amount || (row.bankPaymentInTransit ? row.amount : 0)), 0) * 100), 216415);
  const posted = holds.slice(0, 2).map((row, index) => ({ ...row, id: 10 + index, pending: false,
    planId: "live", planRowId: manual[index].planRowId }));
  const settled = withBankPendingFundingRows(chosen, cardRows, accounts, [...manual, ...posted], { today });
  assert.equal(settled.filter((row) => row.pendingBankFunding).length, 0, "provider-posted replacements do not retain provisional cash reservations");
});

test("balances that settle before the pending feed never deduct the same checking withdrawals again", () => {
  const { accounts: originalAccounts, plan: originalPlan } = receivedCardPaymentFixture();
  const today = "2026-12-08";
  const accounts = originalAccounts.map((account) => account.id === 1 ? { ...account,
    nativeCurrentBalance: 308.26, nativeAvailableBalance: 166.43 } : account);
  accounts.push({ id: 34, name: "PHP receiving account", type: "savings", currency: "PHP", nativeCurrentBalance: 50000 });
  const plan = { ...originalPlan, entries: [{ id: "convert", date: "2026-12-04", kind: "conversion",
    description: "Conversion", currency: "USD", amount: 500, fromAccountId: 1, toAccountId: 34, receivedAmount: 31540 }] };
  const withdrawals = [
    { id: 73025, date: "2026-12-06", amount: 35.50, merchant: "Remitly" },
    { id: 86538, date: "2026-12-07", amount: 19.99, merchant: "PayPal", planRowId: "entry:paypal-large" },
    { id: 86539, date: "2026-12-07", amount: 5.99, merchant: "PayPal", planRowId: "entry:paypal-small" },
    { id: 86540, date: "2026-12-07", amount: 1658.16, merchant: "CAPITAL ONE PAYMENT" },
    { id: 86541, date: "2026-12-07", amount: 500, merchant: "Remitly", planRowId: "entry:convert" },
  ].map((row) => ({ ...row, accountId: 1, currency: "USD", kind: "expense", provider: "plaid", pending: true,
    ...(row.planRowId ? { planId: "live" } : {}) }));
  const received = { id: 60000, date: "2026-12-04", kind: "income", amount: 31540, currency: "PHP", accountId: 34,
    planId: "live", planRowId: "entry:convert" };
  const transactions = [...withdrawals, received, { ...withdrawals[0] }];
  const owners = withdrawals.filter((row) => row.planRowId).map((row) => ({ id: row.planRowId, date: row.date,
    source: "manual", bankPending: true, pendingTransactionIds: [row.id], amount: row.amount, currency: "USD",
    kind: row.planRowId === "entry:convert" ? "conversion" : "expense", description: row.merchant,
    ...(row.planRowId === "entry:convert" ? { fromAccountId: 1, toAccountId: 34, receivedAmount: 31540,
      recordedTransactions: [received], usd: -500, php: 31540 } : { accountId: 1, usd: -row.amount, php: 0 }) }));
  const funding = getBankPaymentFundingRows({ ...plan, entries: [] }, accounts, transactions, { today });
  const future = { id: "next-conversion", date: "2026-12-18", source: "manual", kind: "conversion",
    amount: 900, currency: "USD", fromAccountId: 1, toAccountId: 34, receivedAmount: 56772 };
  const before = structuredClone({ accounts, plan, transactions, owners, funding, future });
  const combined = withBankPendingFundingRows(plan, [...owners, ...funding, future], accounts, transactions, { today });
  const projection = buildAccountPlan(plan, { salary: {}, bills: [], allocations: [] }, 63,
    { accounts, rows: combined, today }).rows;
  const current = projection.filter((row) => row.date <= today);
  assert.equal(current.at(-1).accountBalances[1], 166.43,
    "the current 308.26 balance has already absorbed the old 2219.64 pending feed; only the bank's remaining141.83 hold is deducted");
  assert.equal(current.at(-1).accountBalances[34], 50000, "the receiving conversion stays recorded once");
  assert.equal(current.at(-1).accountBalances[32], 1075.39, "the received card payment cannot credit its card twice");
  const reconciliation = getBankPendingBalanceReconciliations(accounts, transactions, { today }).get(1);
  assert.deepEqual(reconciliation, { accountId: 1, currentBalance: 308.26, availableBalance: 166.43,
    pendingAmount: 2219.64, amount: 141.83, asOf: today });
  const held = combined.filter((row) => row.unexplainedBankPendingFunds);
  assert.equal(held.length, 1);
  assert.equal(held[0].amount, 141.83);
  const suppressed = combined.filter((row) => row.bankPendingReconciliation && !row.unexplainedBankPendingFunds);
  assert.equal(suppressed.length, 5, "all old authorizations retain one visible owner, including the card payment");
  assert.ok(suppressed.every((row) => row.pendingBankFunding.length === 0));
  assert.equal(suppressed.find((row) => row.bankPaymentInTransit).amount, 1658.16, "the bank's full transaction evidence is retained");
  const analytics = getLivePlannerAnalytics({ accounts, rows: current, range: { startDate: today, endDate: today }, today });
  assert.equal(analytics.accounts.find((account) => account.id === 1).projected, 166.43);
  assert.equal(projection.at(-1).accountBalances[1], -733.57, "future plans still deduct their full amounts");
  assert.equal(projection.at(-1).accountBalances[34], 106772);
  assert.deepEqual(withBankPendingFundingRows(plan, combined, accounts, transactions, { today }), combined,
    "refreshing rebuilds the same single aggregate hold");
  const settledTransactions = [...withdrawals.map((row) => ({ ...row, pending: false })), received];
  assert.deepEqual(getBankPaymentFundingRows({ ...plan, entries: [] }, accounts, settledTransactions, { today }), [],
    "the posted bank debit retires its received-card funding commitment");
  const document = { salary: {}, bills: [], allocations: [] };
  const afterFeedUpdate = withBankPendingFundingRows(plan,
    buildPlanRows(plan, document, 63, { accounts, transactions: settledTransactions, today }), accounts, settledTransactions, { today });
  assert.equal(afterFeedUpdate.some((row) => row.bankPendingReconciliation), false, "posted replacements end the feed mismatch");
  const settledProjection = buildAccountPlan(plan, document, 63, { accounts, rows: afterFeedUpdate, today }).rows;
  assert.equal(settledProjection.filter((row) => row.date <= today).at(-1).accountBalances[1], 166.43,
    "importing already-reflected posted replacements cannot change the current projection");
  const releasedAccounts = accounts.map((account) => account.id === 1 ? { ...account, nativeAvailableBalance: 308.26 } : account);
  const released = withBankPendingFundingRows(plan,
    buildPlanRows(plan, document, 63, { accounts: releasedAccounts, transactions: settledTransactions, today }),
    releasedAccounts, settledTransactions, { today });
  assert.equal(released.some((row) => row.unexplainedBankPendingFunds), false, "released bank holds leave no residual cash commitment");
  const releasedProjection = buildAccountPlan(plan, document, 63, { accounts: releasedAccounts, rows: released, today }).rows;
  assert.equal(releasedProjection.filter((row) => row.date <= today).at(-1).accountBalances[1], 308.26);
  assert.deepEqual({ accounts, plan, transactions, owners, funding, future }, before);
});

test("pending balance reconciliation is native, account-specific, and requires known bank availability", () => {
  const today = "2026-12-08";
  const accounts = [
    { id: 1, type: "checking", currency: "USD", isLinked: true, nativeCurrentBalance: 100, nativeAvailableBalance: 100 },
    { id: 2, type: "savings", currency: "USD", isLinked: true, nativeCurrentBalance: 200, nativeAvailableBalance: 150 },
    { id: 3, type: "checking", currency: "PHP", isLinked: true, nativeCurrentBalance: 100, nativeAvailableBalance: null },
    { id: 4, type: "credit", currency: "USD", isLinked: true, nativeCurrentBalance: 100, nativeAvailableBalance: 100 },
  ];
  const transactions = accounts.map((account) => ({ id: account.id, accountId: account.id, date: today,
    kind: "expense", amount: 50, currency: account.currency, pending: true, provider: "plaid" }));
  const reconciliation = getBankPendingBalanceReconciliations(accounts, transactions, { today });
  assert.deepEqual([...reconciliation.keys()], [1]);
  const plan = { id: "live", startDate: today, endDate: today, entries: [] };
  const combined = withBankPendingFundingRows(plan, [], accounts, transactions, { today });
  const projection = buildAccountPlan(plan, { salary: {}, bills: [], allocations: [] }, 63, { accounts, rows: combined, today }).rows;
  assert.equal(projection.at(-1).accountBalances[1], 100, "zero remaining holds do not fabricate a new withdrawal");
  assert.equal(projection.at(-1).accountBalances[2], 150, "consistent bank holds keep their exact transaction movement");
  assert.equal(projection.at(-1).accountBalances[3], 50, "unknown availability cannot establish that a pending withdrawal posted");
  assert.ok(combined.find((row) => row.accountId === 1).bankPendingReconciliation);
  assert.equal(combined.find((row) => row.accountId === 2).bankPendingReconciliation, undefined);
  assert.deepEqual(getBankPendingBalanceReconciliations(accounts, transactions.map((row) => ({ ...row, pending: false })), { today }), new Map(),
    "posted replacements end the feed mismatch");
});

test("bank funding evidence overrides scheduled allocation, reserve and annual-payment forecast legs", () => {
  const today = "2026-12-08";
  const accounts = [
    { id: 1, type: "checking", currency: "USD", isLinked: true, nativeCurrentBalance: 100, nativeAvailableBalance: 100 },
    { id: 2, type: "savings", currency: "USD", isLinked: true, nativeCurrentBalance: 200, nativeAvailableBalance: 200 },
  ];
  const plan = { id: "live", startDate: today, endDate: today, accountLinks: { availableUsdAccountId: 1,
    savingsUsdAccountId: 2, annualReserveUsdAccountId: 2 }, entries: [] };
  const document = { salary: {}, allocations: [], bills: [{ id: "annual", name: "Annual", accountId: 1,
    reserveAccountId: 2, sourceAccountId: 1, currency: "USD" }] };
  for (const metadata of [
    { source: "allocation", allocationKind: "savings", accountId: 2, sourceAccountId: 1 },
    { source: "reserve", reserveAllocations: [{ billId: "annual", amount: 50, sourceAccountId: 1, reserveAccountId: 2 }] },
    { source: "bill", annualPayment: true, accountId: 1, reserveAccountId: 2, reserveUsed: 50, grossAmount: 50 },
  ]) {
    const owner = { id: "scheduled", date: today, amount: 50, currency: "USD", kind: "expense", description: "Scheduled",
      bankPending: true, pendingTransactionIds: [1], ...metadata };
    const transaction = { id: 1, accountId: 1, date: today, kind: "expense", amount: 50,
      currency: "USD", pending: true, provider: "plaid" };
    const combined = withBankPendingFundingRows(plan, [owner], accounts, [transaction], { today });
    const result = buildAccountPlan(plan, document, 63, { accounts, rows: combined, today }).rows;
    assert.deepEqual(result[0].accountMovements, [], JSON.stringify(metadata));
    assert.equal(result[0].accountBalances[1], 100);
    assert.equal(result[0].accountBalances[2], 200, "an already-received scheduled transfer is not credited twice");
  }
});

test("a recorded bank expense awaiting its feed match stays recorded without provider hold or availability evidence", () => {
  const { today, accounts, plan } = receivedCardPaymentFixture();
  const transaction = { id: 70001, date: today, accountId: 1, kind: "expense", currency: "USD", amount: 100,
    merchant: "Already recorded expense", awaitingBankSync: true, planId: "live", planRowId: "entry:recorded" };
  const recorded = { ...transaction, id: "entry:recorded", source: "manual", completed: true, completionSource: "plan" };
  for (const selected of [accounts, accounts.map((account) => account.id === 1 ? { ...account, nativeAvailableBalance: account.nativeCurrentBalance } : account)]) {
    const result = withBankPendingFundingRows(plan, [recorded], selected, [transaction], { today });
    assert.deepEqual(result, [recorded]);
  }
  const hold = { ...transaction, id: 70002, provider: "plaid", pending: true, awaitingBankSync: false };
  const confirmed = withBankPendingFundingRows(plan, [recorded], accounts, [transaction, hold], { today });
  assert.equal(confirmed[0].bankPending, true, "a matching real pending bank authorization is independent hold evidence");
});

test("a statement correction remains ledger activity without paying a card statement or matching forecasts", () => {
  const date = "2026-12-06";
  const marker = { operationId: "statement-fix", statementDate: "2026-12-01" };
  const adjustment = { id: 40, date, kind: "income", amount: 4655.73, currency: "PHP", accountId: 37,
    merchant: "Statement balance adjustment", category: "Statement reconciliation", note: "Correcting payment history",
    statementReconciliation: marker };
  const card = { id: 37, name: "JCB", type: "credit", currency: "PHP", nativeCurrentBalance: 14457.50,
    creditCardDue: { statementBalance: 9040.99, dueDate: "2026-12-22", lastStatementDate: "2026-12-01" } };
  const obligations = getCreditCardObligations([card], { today: date, transactions: [adjustment] });
  assert.equal(obligations[0].amount, 9040.99);
  assert.equal(obligations[0].paidAmount, 0);
  assert.deepEqual(obligations[0].paymentTransactionIds, []);
  for (const source of ["bill", "salary", "manual"]) assert.equal(forecastMatchesTransaction({
    id: "same", source, date, kind: "income", amount: adjustment.amount, currency: "PHP", accountId: 37,
    description: adjustment.merchant,
  }, adjustment), false);
  const plan = { id: "live", startDate: date, endDate: "2026-12-22", entries: [], includeIncome: false,
    includeTransactions: true, includeAnnualReserve: false, includeAllocations: false };
  const rows = buildPlanRows(plan, { salary: {}, bills: [], allocations: [] }, 58, { today: date,
    accounts: [card], transactions: [adjustment] });
  const correction = rows.find((row) => row.transactionId === 40);
  assert.deepEqual(correction.statementReconciliation, marker);
  assert.equal(correction.amount, 4655.73);
  assert.equal(correction.matchedForecast, undefined);
  assert.equal(rows.find((row) => row.source === "creditCardDue").amount, 9040.99);
});

test("saved same-date order is applied before running cash balances while dates and ending funds remain unchanged", () => {
  const date = "2026-11-22";
  const document = { salary: {}, bills: [], allocations: [] };
  const plan = { id: "live", startDate: date, endDate: "2026-11-23", openingUsd: 100, includeIncome: false,
    includeTransactions: true, includeAnnualReserve: false, includeAllocations: false, entries: [
      { id: "z-expense", date, description: "First expense", kind: "expense", amount: 30, currency: "USD" },
      { id: "income", date, description: "Income", kind: "income", amount: 50, currency: "USD" },
      { id: "a-expense", date, description: "Second expense", kind: "expense", amount: 20, currency: "USD" },
      { id: "later", date: "2026-11-23", description: "Later", kind: "expense", amount: 5, currency: "USD" },
    ] };
  const original = buildPlanRows(plan, document, 58, { today: "2026-11-21" });
  assert.deepEqual(original.map((row) => row.entryId), ["income", "z-expense", "a-expense", "later"], "unlisted equal-priority rows retain their input order");
  const chosen = { ...plan, rowOrder: [{ date, rowIds: ["entry:a-expense", "entry:z-expense", "entry:income", "entry:later", "missing"] }] };
  const before = structuredClone({ document, chosen });
  const rows = buildPlanRows(chosen, document, 58, { today: "2026-11-21" });
  assert.deepEqual(rows.map((row) => row.entryId), ["a-expense", "z-expense", "income", "later"]);
  assert.deepEqual(rows.map((row) => row.balanceUsd), [80, 50, 100, 95]);
  assert.equal(rows.at(-1).balanceUsd, original.at(-1).balanceUsd);
  assert.deepEqual({ document, chosen }, before);
});

test("a saved bill row rank survives bank matching and the linked-account final reconciliation sort", () => {
  const date = "2026-11-22";
  const document = { salary: {}, allocations: [], bills: [{ id: "rent", name: "Rent", amount: 25, currency: "USD", cadence: "monthly", dueDay: 22, accountId: 1 }] };
  const plan = { id: "live", startDate: date, endDate: date, balanceMode: "snapshot", openingUsd: 100, openingPhp: 0,
    includeIncome: false, includeTransactions: true, includeAnnualReserve: false, includeAllocations: false,
    accountLinks: { availableUsdAccountId: 1 }, accountOpeningBalances: [{ accountId: 1, balance: 100 }],
    rowOrder: [{ date, rowIds: [`bill:rent:${date}`, "entry:income"] }],
    entries: [{ id: "income", date, description: "Gift", kind: "income", amount: 50, currency: "USD", accountId: 1 }] };
  const accounts = [{ id: 1, currency: "USD", type: "checking", nativeCurrentBalance: 125 }];
  for (const transactions of [[], [{ id: 9, date, accountId: 1, currency: "USD", kind: "expense", amount: 25, merchant: "Rent", provider: "plaid" }]]) {
    const before = structuredClone({ plan, document, accounts, transactions });
    const rows = buildPlanRows(plan, document, 58, { accounts, transactions, today: date });
    assert.deepEqual(rows.map(getPlanRowOrderId), [`bill:rent:${date}`, "entry:income"]);
    assert.deepEqual(rows.map((row) => row.balanceUsd), [75, 125]);
    if (transactions.length) assert.equal(rows[0].transactionId, 9);
    assert.deepEqual({ plan, document, accounts, transactions }, before);
  }
});

test("saved same-day card charge and live-payment order changes only the debt known before that payment", () => {
  const date = "2026-11-22";
  const document = { salary: {}, bills: [], allocations: [] };
  const plan = { id: "live", continuous: true, startDate: date, endDate: date, openingUsd: 1000,
    includeIncome: false, includeTransactions: true, includeAnnualReserve: false, includeAllocations: false,
    entries: [{ id: "charge", date, description: "Card purchase", kind: "expense", amount: 100, currency: "USD", accountId: 2 },
      { id: "pay", date, description: "Pay card", kind: "transfer", fromAccountId: 1, toAccountId: 2, amount: 0, currency: "USD", amountMode: "cardBalance" }] };
  const accounts = [{ id: 1, type: "checking", currency: "USD", nativeCurrentBalance: 1000 },
    { id: 2, type: "credit", currency: "USD", nativeCurrentBalance: 500 }];
  for (const [rowIds, expected] of [[ ["entry:pay", "entry:charge"], 500 ], [ ["entry:charge", "entry:pay"], 600 ]]) {
    const chosen = { ...plan, rowOrder: [{ date, rowIds }] };
    const before = structuredClone({ chosen, document, accounts });
    const rows = buildPlanRows(chosen, document, 58, { accounts, today: "2026-11-21" });
    assert.deepEqual(rows.map(getPlanRowOrderId), rowIds);
    assert.equal(rows.find((row) => row.entryId === "pay").amount, expected);
    assert.deepEqual({ chosen, document, accounts }, before);
  }
});

test("a card payment ordered after the same-day statement cannot erase that earlier automatic payment", () => {
  const date = "2026-11-22";
  const document = { salary: {}, bills: [], allocations: [] };
  const plan = { id: "live", continuous: true, balanceMode: "live", startDate: date, endDate: date, openingUsd: 1000,
    includeIncome: false, includeTransactions: true, includeAnnualReserve: false, includeAllocations: false,
    accountLinks: { availableUsdAccountId: 1 }, entries: [{ id: "pay", date, description: "Pay remaining card", kind: "transfer",
      fromAccountId: 1, toAccountId: 2, currency: "USD", amount: 0, amountMode: "cardBalance" }] };
  const accounts = [{ id: 1, type: "checking", currency: "USD", nativeCurrentBalance: 1000 },
    { id: 2, type: "credit", currency: "USD", nativeCurrentBalance: 500, creditCardDueStatus: "manual",
      creditCardDue: { statementBalance: 200, dueDate: date, lastStatementDate: "2026-11-01" } }];
  for (const rowIds of [[`creditCardDue:2:${date}`, "entry:pay"], ["entry:pay", `creditCardDue:2:${date}`], ["missing"]]) {
    const chosen = { ...plan, rowOrder: [{ date, rowIds }] };
    const before = structuredClone({ chosen, document, accounts });
    const rows = buildPlanRows(chosen, document, 58, { accounts, today: "2026-11-21" });
    const dueFirst = rowIds[0].startsWith("creditCardDue");
    assert.equal(rows.find((row) => row.entryId === "pay").amount, dueFirst ? 300 : 500);
    assert.equal(rows.find((row) => row.source === "creditCardDue")?.amount || 0, dueFirst ? 200 : 0);
    const projected = buildAccountPlan(chosen, document, 58, { accounts, rows, today: "2026-11-21" });
    assert.deepEqual([projected.rows.at(-1).accountBalances[1], projected.rows.at(-1).accountBalances[2]], [500, 0],
      "both sequences pay exactly the same debt once");
    assert.deepEqual({ chosen, document, accounts }, before);
  }
});

function transferFixture() {
  return {
    document: {
      salary: { amount: 0, currency: "USD", payFrequency: "biweekly", firstPayDate: "2026-11-06", accountId: 1 },
      bills: [],
      allocations: [{ id: "saving", name: "Savings", kind: "savings", amount: 500, currency: "USD", sourceAccountId: 1, accountId: 2 }],
    },
    plan: {
      startDate: "2026-11-06", endDate: "2026-11-30", openingUsd: 921.4, openingPhp: 0,
      includeIncome: false, includeAllocations: false, includeAnnualReserve: false, includeTransactions: false,
      entries: [{ id: "move", date: "2026-11-27", description: "Transfer", kind: "transfer", amount: 96.73, currency: "USD", fromAccountId: 2, toAccountId: 1 }],
    },
    accounts: [
      { id: 1, name: "Checking", currency: "USD", type: "checking", nativeCurrentBalance: 921.4 },
      { id: 2, name: "Savings", currency: "USD", type: "savings", nativeCurrentBalance: 246.73 },
    ],
  };
}

function linkedPocketFixture() {
  return {
    document: {
      salary: { amount: 2300, currency: "USD", payFrequency: "biweekly", firstPayDate: "2026-10-23", accountId: 1 },
      bills: [{ id: "annual", name: "Annual renewal", cadence: "annual", amount: 595.26, savedAmount: 503.70,
        currency: "USD", dueDay: 31, dueMonths: [12], sourceAccountId: 2, reserveAccountId: 2, accountId: 1 }],
      allocations: [{ id: "smartly", name: "Smartly Savings", kind: "savings", amount: 500, currency: "USD", sourceAccountId: 1, accountId: 28 }],
    },
    plan: {
      startDate: "2026-11-05", endDate: "2026-11-07", openingUsd: 160.72, openingPhp: 0,
      includeIncome: true, includeTransactions: true, entries: [],
      accountLinks: { availableUsdAccountId: 1, availablePhpAccountId: null, annualReserveUsdAccountId: 2,
        annualReservePhpAccountId: null, savingsUsdAccountId: 28, savingsPhpAccountId: null },
      rowOverrides: [
        { rowId: "salary:2026-11-06", date: "2026-11-06", description: "Salary", amount: 969.67 },
        { rowId: "allocation:smartly:2026-11-06", date: "2026-11-06", description: "Savings", amount: 253.27 },
      ],
    },
    accounts: [
      { id: 1, name: "Checking", currency: "USD", type: "checking", nativeCurrentBalance: 854.23 },
      { id: 2, name: "Savings", currency: "USD", type: "savings", nativeCurrentBalance: 526.59 },
      { id: 28, name: "Smartly Savings", currency: "USD", type: "savings", nativeCurrentBalance: 500 },
    ],
    transactions: [
      { id: 2534, date: "2026-11-06", kind: "income", accountId: 1, currency: "USD", amount: 969.67,
        merchant: "Electronic Deposit 11/06 Maxx Potential", category: "Income" },
      { id: 2533, date: "2026-11-06", kind: "expense", accountId: 1, currency: "USD", amount: 22.89, category: "Transfer Out" },
      { id: 2535, date: "2026-11-06", kind: "income", accountId: 2, currency: "USD", amount: 22.89, category: "Transfer In" },
      { id: 2532, date: "2026-11-06", kind: "expense", accountId: 1, currency: "USD", amount: 253.27, category: "Transfer Out" },
      { id: 2536, date: "2026-11-06", kind: "income", accountId: 28, currency: "USD", amount: 253.27, category: "Transfer In" },
    ],
  };
}

test("linked reserve and Smartly transfers replace their bank legs with one logical row per pocket", () => {
  const { document, plan, accounts, transactions } = linkedPocketFixture();
  const before = JSON.stringify({ document, plan, accounts, transactions });
  const rows = buildPlanRows(plan, document, 63, { accounts, transactions, today: "2026-11-06" });
  assert.equal(rows.length, 3);
  assert.equal(rows.filter((row) => row.source === "transaction").length, 1, "the posted salary remains visible");
  const reserve = rows.find((row) => row.source === "reserve");
  assert.equal(reserve.amount, 22.89);
  assert.deepEqual(reserve.reserveAllocations.map((allocation) => [allocation.sourceAccountId, allocation.reserveAccountId]), [[1, 2]]);
  assert.deepEqual(reserve.recordedTransactions.map((row) => row.transactionId), [2533, 2535]);
  assert.equal(reserve.completionSource, "transaction");
  const savings = rows.find((row) => row.source === "allocation");
  assert.equal(savings.accountId, 28);
  assert.equal(savings.sourceAccountId, 1);
  assert.deepEqual(savings.recordedTransactions.map((row) => row.transactionId), [2532, 2536]);
  assert.equal(savings.completed, true);
  assert.equal(before, JSON.stringify({ document, plan, accounts, transactions }));
});

test("one posted reserve leg remains attached to its task without completing it or becoming available income", () => {
  const { document, plan, accounts, transactions } = linkedPocketFixture();
  const receipt = transactions.find((row) => row.id === 2535);
  const rows = buildPlanRows(plan, document, 63, { accounts, transactions: [receipt], today: "2026-11-06" });
  const reserve = rows.find((row) => row.source === "reserve");
  assert.equal(reserve.completed, false);
  assert.deepEqual(reserve.recordedTransactions.map((row) => row.transactionId), [2535]);
  assert.equal(rows.some((row) => row.transactionId === 2535), false);
});

test("linked transfer matching preserves amount, native account, date, category and posting checks", () => {
  const { document, plan, accounts, transactions } = linkedPocketFixture();
  const debit = transactions.find((row) => row.id === 2533);
  const credit = transactions.find((row) => row.id === 2535);
  for (const patch of [{ amount: 23 }, { accountId: 99 }, { currency: "PHP" }, { date: "2026-11-02" }, { category: "Income" }, { pending: true }]) {
    const rows = buildPlanRows(plan, document, 63, { accounts, transactions: [debit, { ...credit, ...patch }], today: "2026-11-06" });
    const reserve = rows.find((row) => row.source === "reserve");
    assert.equal(reserve.completed, false, JSON.stringify(patch));
    assert.deepEqual(reserve.recordedTransactions.map((row) => row.transactionId), [2533], JSON.stringify(patch));
  }
});

test("bank transfer evidence can explain only one linked recurring savings task", () => {
  const { document, plan, accounts, transactions } = linkedPocketFixture();
  document.allocations.push({ ...document.allocations[0], id: "second", amount: 253.27 });
  const rows = buildPlanRows(plan, document, 63, { accounts, transactions, today: "2026-11-06" });
  const savings = rows.filter((row) => row.source === "allocation");
  assert.equal(savings.length, 2);
  assert.equal(savings.filter((row) => row.recordedTransactions?.length).length, 1);
  assert.equal(savings.filter((row) => row.completionSource === "transaction").length, 1);
});

test("unplanned transfers between linked accounts combine only mutually unambiguous posted pairs", () => {
  const { document, plan, accounts, transactions } = linkedPocketFixture();
  const onlyTransfer = transactions.filter((row) => [2533, 2535].includes(row.id));
  const options = { accounts, transactions: onlyTransfer, today: "2026-11-06" };
  const noForecast = { ...plan, includeIncome: false, includeAnnualReserve: false, includeAllocations: false };
  const rows = buildPlanRows(noForecast, document, 63, options);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, "transfer");
  assert.equal(rows[0].source, "transaction");
  assert.deepEqual([rows[0].fromAccountId, rows[0].toAccountId], [1, 2]);
  assert.deepEqual(rows[0].recordedTransactions.map((row) => row.transactionId), [2533, 2535]);
  const ambiguous = buildPlanRows(noForecast, document, 63, { ...options,
    transactions: [...onlyTransfer, { ...onlyTransfer.find((row) => row.kind === "income"), id: 999 }] });
  assert.equal(ambiguous.length, 3);
  assert.ok(ambiguous.every((row) => !row.recordedTransactions));
});

test("bank receipts outside a linked available account never become available income", () => {
  const { document, plan, accounts, transactions } = linkedPocketFixture();
  const rows = buildPlanRows({ ...plan, includeIncome: false, includeAnnualReserve: false, includeAllocations: false }, document, 63, {
    accounts, transactions: transactions.filter((row) => row.kind === "income" && row.accountId !== 1), today: "2026-11-06",
  });
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => row.usd === 0 && row.balanceAppliedUsd === 0));
});

test("hidden recorded flows retain posted salary evidence for linked live account projections", () => {
  const { document, plan, accounts, transactions } = linkedPocketFixture();
  const rows = buildPlanRows({ ...plan, includeTransactions: false }, document, 63, { accounts, transactions, today: "2026-11-06" });
  assert.equal(rows.length, 3);
  assert.equal(rows.find((row) => row.source === "salary").recordedTransactions[0].transactionId, 2534);
  assert.ok(rows.every((row) => row.recordedTransactionsIncluded === false));
  assert.ok(rows.every((row) => row.completionSource === "transaction"));
});

test("explicitly unassigned pocket links cannot silently reuse legacy salary or savings accounts", () => {
  const { document, plan, accounts } = linkedPocketFixture();
  const rows = buildPlanRows({ ...plan, accountLinks: Object.fromEntries(Object.keys(plan.accountLinks).map((key) => [key, null])) },
    document, 63, { accounts, today: "2026-11-06" });
  assert.equal(rows.find((row) => row.source === "salary").accountId, null);
  const savings = rows.find((row) => row.source === "allocation");
  assert.equal(savings.accountId, null);
  assert.equal(savings.sourceAccountId, null);
  assert.deepEqual(rows.find((row) => row.source === "reserve").reserveAllocations.map((allocation) =>
    [allocation.sourceAccountId, allocation.reserveAccountId]), [[null, null]]);
});

test("linked posted reserve receipts keep future bill funding stable after the posting day", () => {
  const { document, plan, accounts, transactions } = linkedPocketFixture();
  const current = { ...plan, endDate: "2026-12-19", openingUsd: 0, startingAccounts: [{ accountId: 1, percentage: 100 }] };
  for (const today of ["2026-11-06", "2026-11-07"]) {
    const rows = buildPlanRows(current, document, 63, { accounts, transactions, today });
    assert.deepEqual(rows.filter((row) => row.source === "reserve" && row.date > "2026-11-06")
      .map((row) => [row.date, row.amount]), [["2026-11-20", 22.89], ["2026-12-04", 22.89], ["2026-12-18", 22.89]], today);
  }
});

test("unique same-day bank funding replaces changed reserve and savings amounts without changing definitions", () => {
  const { document, plan, accounts, transactions } = linkedPocketFixture();
  document.bills[0].savedAmount = 526.59;
  const current = { ...plan, endDate: "2026-12-19", openingUsd: 0, startingAccounts: [{ accountId: 1, percentage: 100 }],
    rowOverrides: plan.rowOverrides.filter((row) => !row.rowId.startsWith("allocation:")) };
  const before = JSON.stringify({ document, current, accounts, transactions });
  for (const today of ["2026-11-06", "2026-11-07"]) {
    const rows = buildPlanRows(current, document, 63, { accounts, transactions, today });
    const firstReserve = rows.find((row) => row.source === "reserve");
    assert.equal(firstReserve.amount, 22.89, today);
    assert.equal(firstReserve.plannedAmount, 17.17, today);
    assert.equal(firstReserve.actualTransferAmount, true, today);
    assert.deepEqual(firstReserve.matchedTransactionIds, [2533, 2535], today);
    assert.deepEqual(rows.filter((row) => row.source === "reserve" && row.date > "2026-11-06").map((row) => row.amount), [22.89, 22.89, 22.89], today);
    const firstSavings = rows.find((row) => row.source === "allocation");
    assert.equal(firstSavings.amount, 253.27, today);
    assert.equal(firstSavings.plannedAmount, 500, today);
    assert.equal(firstSavings.originalAmount, 500, today);
    assert.deepEqual(firstSavings.matchedTransactionIds, [2532, 2536], today);
    assert.equal(rows.filter((row) => row.source === "transaction").length, 1, today);
  }
  assert.equal(before, JSON.stringify({ document, current, accounts, transactions }));
});

test("changed linked funding amounts require unique complete same-day pairs without competing tasks", () => {
  for (const change of ["extra credit", "pending credit", "wrong source", "shifted date", "competing task"]) {
    const { document, plan, accounts, transactions } = linkedPocketFixture();
    document.bills[0].savedAmount = 526.59;
    let records = transactions.filter((row) => [2533, 2535].includes(row.id));
    if (change === "extra credit") records.push({ ...records.find((row) => row.kind === "income"), id: 999, accountId: 99 });
    if (change === "pending credit") records = records.map((row) => row.kind === "income" ? { ...row, pending: true } : row);
    if (change === "wrong source") records = records.map((row) => row.kind === "expense" ? { ...row, accountId: 99 } : row);
    if (change === "shifted date") records = records.map((row) => ({ ...row, date: "2026-11-05" }));
    if (change === "competing task") plan.entries.push({ id: "other", date: "2026-11-06", kind: "transfer", description: "Other reserve transfer",
      amount: 25, currency: "USD", fromAccountId: 1, toAccountId: 2 });
    const rows = buildPlanRows(plan, document, 63, { accounts, transactions: records, today: "2026-11-06" });
    const reserve = rows.find((row) => row.source === "reserve");
    assert.equal(reserve.amount, 17.17, change);
    assert.equal(reserve.actualTransferAmount, undefined, change);
    assert.equal(reserve.recordedTransactions, undefined, change);
  }
});

test("bank reserve funding beyond a bill's remaining capacity stays one recorded transfer with unassigned excess", () => {
  const { document, plan, accounts, transactions } = linkedPocketFixture();
  document.bills[0].savedAmount = 590;
  accounts.find((account) => account.id === 2).nativeCurrentBalance = 612.89;
  const rows = buildPlanRows(plan, document, 63, { accounts,
    transactions: transactions.filter((row) => [2533, 2535].includes(row.id)), today: "2026-11-06" });
  const reserve = rows.find((row) => row.source === "reserve");
  assert.equal(reserve.amount, 22.89);
  assert.deepEqual(reserve.reserveAllocations.map((allocation) => [allocation.billId, allocation.amount]), [["annual", 5.26], [null, 17.63]]);
  assert.deepEqual(reserve.matchedTransactionIds, [2533, 2535]);
  assert.equal(rows.some((row) => row.source === "transaction"), false);
});

test("adaptive savings cannot reuse a bank debit already assigned to a card statement", () => {
  const { document, plan, accounts, transactions } = linkedPocketFixture();
  accounts.push({ id: 3, name: "Travel card", type: "credit", currency: "USD", isLinked: true, nativeCurrentBalance: 253.27,
    creditCardDue: { statementBalance: 253.27, dueDate: "2026-11-06", lastStatementDate: "2026-10-23" } });
  plan.rowOverrides = plan.rowOverrides.filter((row) => !row.rowId.startsWith("allocation:"));
  const records = transactions.filter((transaction) => [2532, 2536].includes(transaction.id))
    .map((transaction) => transaction.kind === "expense" ? { ...transaction, merchant: "Travel card payment" } : transaction);
  const rows = buildPlanRows(plan, document, 63, { accounts, transactions: records, today: "2026-11-06" });
  const payment = rows.find((row) => row.transactionId === 2532);
  assert.equal(payment.matchedForecast.source, "creditCardDue");
  const savings = rows.find((row) => row.source === "allocation");
  assert.equal(savings.amount, 500);
  assert.equal(savings.actualTransferAmount, undefined);
});

test("adaptive savings funding cannot reuse either bank leg already claimed by a scalar forecast", () => {
  for (const claimedKind of ["expense", "income"]) {
    const { document, plan, accounts, transactions } = linkedPocketFixture();
    const records = transactions.filter((row) => [2532, 2536].includes(row.id))
      .map((row) => ({ ...row, merchant: row.kind === "expense" ? "Mobile Banking Transfer Withdrawal" : "Mobile Banking Transfer Deposit" }));
    const claimed = records.find((row) => row.kind === claimedKind);
    const current = { ...plan, includeIncome: false, includeAnnualReserve: false,
      rowOverrides: [], entries: [{ id: "intentional", date: claimed.date, kind: claimed.kind, amount: claimed.amount,
        currency: claimed.currency, accountId: claimed.accountId, description: claimed.merchant }] };
    const rows = buildPlanRows(current, document, 63, { accounts, transactions: records, today: "2026-11-06" });
    const savings = rows.find((row) => row.source === "allocation");
    assert.equal(savings.amount, 500, claimedKind);
    assert.equal(savings.actualTransferAmount, undefined, claimedKind);
    assert.equal(savings.recordedTransactions, undefined, claimedKind);
    const scalar = rows.find((row) => row.matchedForecast?.id === "entry:intentional");
    assert.equal(scalar.transactionId, claimed.id, claimedKind);
    assert.equal(rows.filter((row) => row.recordedTransactions?.some((transaction) => transaction.transactionId === claimed.id)).length, 0, claimedKind);
  }
});

test("adaptive funding cannot claim a debit scheduled for a named expense allocation", () => {
  const { document, plan, accounts, transactions } = linkedPocketFixture();
  document.allocations.push({ id: "other-expense", name: "Mobile Banking Transfer Withdrawal", kind: "expense",
    amount: 253.27, currency: "USD", accountId: 1 });
  const records = transactions.filter((row) => [2532, 2536].includes(row.id))
    .map((row) => ({ ...row, merchant: row.kind === "expense" ? "Mobile Banking Transfer Withdrawal" : "Mobile Banking Transfer Deposit" }));
  const rows = buildPlanRows({ ...plan, includeIncome: false, includeAnnualReserve: false, rowOverrides: [] },
    document, 63, { accounts, transactions: records, today: "2026-11-06" });
  const savings = rows.find((row) => row.source === "allocation" && row.allocationKind === "savings");
  assert.equal(savings.amount, 500);
  assert.equal(savings.actualTransferAmount, undefined);
  assert.equal(savings.recordedTransactions, undefined);
  const expense = rows.find((row) => row.source === "allocation" && row.allocationKind === "expense");
  assert.equal(expense.completed, true);
  assert.deepEqual(expense.recordedTransactions.map((row) => row.transactionId), [2532]);
});

test("a manual transfer releases general savings into available cash and the reverse earmarks cash", () => {
  const { document, plan, accounts } = transferFixture();
  for (const [fromAccountId, toAccountId, delta, ending] of [[2, 1, 96.73, 1018.13], [1, 2, -96.73, 824.67]]) {
    const row = buildPlanRows({ ...plan, entries: [{ ...plan.entries[0], fromAccountId, toAccountId }] }, document, 63,
      { accounts, today: "2026-11-02" })[0];
    assert.equal(row.amount, 96.73);
    assert.equal(row.usd, delta);
    assert.equal(row.balanceAppliedUsd, delta);
    assert.equal(row.balanceUsd, ending);
    assert.equal(row.reserveUsd, 0);
  }
});

test("selected savings opening funds cannot become available twice but later earmarks can be released", () => {
  const { document, plan, accounts } = transferFixture();
  const selected = { ...plan, startingAccounts: [{ accountId: 2, percentage: 100 }] };
  let row = buildPlanRows(selected, document, 63, { accounts, today: "2026-11-02" })[0];
  assert.equal(row.usd, 0);
  assert.equal(row.balanceUsd, 1168.13);
  const rows = buildPlanRows({ ...selected, includeAllocations: true }, document, 63, { accounts, today: "2026-11-02" });
  row = rows.find((item) => item.entryId === "move");
  assert.equal(row.usd, 96.73);
  assert.equal(row.balanceUsd, 264.86);
  const partial = buildPlanRows({ ...plan, openingUsd: 0, startingAccounts: [{ accountId: 2, percentage: 80 }],
    entries: [{ ...plan.entries[0], amount: 300 }] }, document, 63,
  { accounts: [accounts[0], { ...accounts[1], nativeCurrentBalance: 1000 }], today: "2026-11-02" })[0];
  assert.equal(partial.usd, 200);
  assert.equal(partial.balanceUsd, 1000);
});

test("moving available-owned funds through another savings account cannot release them a second time", () => {
  const { document, plan, accounts } = transferFixture();
  const rows = buildPlanRows({ ...plan, openingUsd: 0, startingAccounts: [{ accountId: 2, percentage: 100 }],
    entries: [
      { ...plan.entries[0], id: "between", date: "2026-11-26", amount: 100, fromAccountId: 2, toAccountId: 3 },
      { ...plan.entries[0], amount: 100, fromAccountId: 3 },
    ] }, { ...document, allocations: [...document.allocations,
    { ...document.allocations[0], id: "other", accountId: 3 }] }, 63,
  { accounts: [accounts[0], { ...accounts[1], nativeCurrentBalance: 100 },
    { ...accounts[1], id: 3, nativeCurrentBalance: 0 }], today: "2026-11-02" });
  assert.deepEqual(rows.map((row) => row.usd), [0, 0]);
  assert.equal(rows.at(-1).balanceUsd, 100);
});

test("shared annual savings excludes each earmark once when releasing only uncounted savings", () => {
  const { document, plan, accounts } = transferFixture();
  const annual = { id: "annual", name: "Annual", cadence: "annual", amount: 100, savedAmount: 100,
    currency: "USD", dueDay: 28, dueMonths: [12], reserveAccountId: 2 };
  const row = buildPlanRows({ ...plan, openingUsd: 0, startingAccounts: [{ accountId: 2, percentage: 80 }],
    entries: [{ ...plan.entries[0], amount: 40 }] }, { ...document, bills: [annual] }, 63,
  { accounts: [accounts[0], { ...accounts[1], nativeCurrentBalance: 150 }], today: "2026-11-02" })[0];
  assert.equal(row.usd, 30);
  assert.equal(row.balanceUsd, 50);
  assert.equal(row.reserveUsd, 100);
});

test("manual transfers do not release annual earmarks or turn card payments and invalid accounts into income", () => {
  const { document, plan, accounts } = transferFixture();
  const annual = { id: "annual", name: "Annual", cadence: "annual", amount: 246.73, savedAmount: 246.73,
    currency: "USD", dueDay: 28, dueMonths: [12], reserveAccountId: 2 };
  const annualOnly = buildPlanRows(plan, { ...document, allocations: [], bills: [annual] }, 63,
    { accounts, today: "2026-11-02" })[0];
  assert.equal(annualOnly.usd, 0);
  assert.equal(annualOnly.reserveUsd, 246.73);
  for (const target of [
    { ...accounts[0], type: "credit" },
    { ...accounts[0], type: "loan" },
    { ...accounts[0], isArchived: true },
    { ...accounts[0], currency: "PHP" },
    null,
  ]) {
    const row = buildPlanRows(plan, document, 63, { accounts: [accounts[1], ...(target ? [target] : [])], today: "2026-11-02" })[0];
    assert.equal(row.usd, 0);
    assert.equal(row.balanceUsd, 921.4);
  }
});

test("posted manual transfer legs reflect their pocket shift once for dated and live openings", () => {
  const { document, plan, accounts } = transferFixture();
  const transactions = [
    { id: 101, date: "2026-11-27", amount: 96.73, currency: "USD", kind: "expense", accountId: 2, category: "Transfer" },
    { id: 102, date: "2026-11-27", amount: 96.73, currency: "USD", kind: "income", accountId: 1, category: "Transfer" },
  ];
  const bank = [{ ...accounts[0], nativeCurrentBalance: 1018.13 }, { ...accounts[1], nativeCurrentBalance: 150 }];
  for (const live of [false, true]) {
    const rows = buildPlanRows({ ...plan, includeTransactions: true,
      ...(live ? { openingUsd: 0, startingAccounts: [{ accountId: 1, percentage: 100 }] } : {}) }, document, 63,
    { accounts: bank, transactions, today: "2026-11-27" });
    const task = rows.find((row) => row.kind === "transfer");
    assert.equal(task.completed, true);
    assert.equal(task.usd, 96.73);
    assert.equal(task.reflectedInRecordedTransactions, true);
    assert.equal(task.balanceAppliedUsd, 0);
    assert.equal(rows.find((row) => row.transactionId === 101).usd, 0);
    assert.equal(rows.at(-1).balanceUsd, 1018.13);
  }
  const hidden = buildPlanRows(plan, document, 63, { accounts: bank, transactions, today: "2026-11-27" });
  assert.equal(hidden.length, 1);
  assert.equal(hidden[0].completed, true);
  assert.equal(hidden[0].balanceUsd, 1018.13);
});

test("a single posted transfer leg affects available cash once without completing the two-leg task", () => {
  const { document, plan, accounts } = transferFixture();
  const credit = { id: 102, date: "2026-11-27", amount: 96.73, currency: "USD", kind: "income", accountId: 1, category: "Transfer" };
  for (const live of [false, true]) {
    const rows = buildPlanRows({ ...plan, includeTransactions: true,
      ...(live ? { openingUsd: 0, startingAccounts: [{ accountId: 1, percentage: 100 }] } : {}) }, document, 63,
    { accounts: [{ ...accounts[0], nativeCurrentBalance: 1018.13 }, accounts[1]], transactions: [credit], today: "2026-11-27" });
    const task = rows.find((row) => row.kind === "transfer");
    assert.equal(task.completed, false);
    assert.equal(task.balanceAppliedUsd, 0);
    assert.equal(rows.at(-1).balanceUsd, 1018.13);
  }
  const sourceOnly = buildPlanRows({ ...plan, includeTransactions: true }, document, 63,
    { accounts, transactions: [{ ...credit, id: 101, kind: "expense", accountId: 2 }], today: "2026-11-27" });
  assert.equal(sourceOnly.find((row) => row.source === "transaction").usd, 0);
  assert.equal(sourceOnly.find((row) => row.kind === "transfer").completed, false);
  assert.equal(sourceOnly.at(-1).balanceUsd, 1018.13);
});

test("one partial posted leg cannot satisfy or financially suppress two manual transfers", () => {
  const { document, plan, accounts } = transferFixture();
  const rows = buildPlanRows({ ...plan, includeTransactions: true, entries: [plan.entries[0], { ...plan.entries[0], id: "second" }] }, document, 63,
    { accounts, transactions: [{ id: 102, date: "2026-11-27", amount: 96.73, currency: "USD", kind: "income", accountId: 1, category: "Transfer" }], today: "2026-11-27" });
  assert.equal(rows.filter((row) => row.kind === "transfer" && row.reflectedInRecordedTransactions).length, 1);
  assert.ok(rows.filter((row) => row.kind === "transfer").every((row) => !row.completed));
  assert.equal(rows.at(-1).balanceUsd, 1114.86);
});

test("a posted savings withdrawal remains money in transit even when the current savings balance is zero", () => {
  const { document, plan, accounts } = transferFixture();
  const debit = { id: 101, date: "2026-11-27", amount: 96.73, currency: "USD", kind: "expense", accountId: 2, category: "Transfer" };
  const credit = { ...debit, id: 102, kind: "income", accountId: 1 };
  const bank = [accounts[0], { ...accounts[1], nativeCurrentBalance: 0 }];
  for (const includeTransactions of [false, true]) {
    for (const transactions of [[debit], [debit, credit]]) {
      const rows = buildPlanRows({ ...plan, includeTransactions }, document, 63,
        { accounts: bank, transactions, today: "2026-11-27" });
      assert.equal(rows.find((row) => row.kind === "transfer").usd, 96.73);
      assert.equal(rows.at(-1).balanceUsd, 1018.13);
    }
  }
});

test("dated savings opening ownership uses its historical balance rather than its now-empty bank balance", () => {
  const { document, plan, accounts } = transferFixture();
  const rows = buildPlanRows({ ...plan, accountOpeningBalances: [{ accountId: 2, balance: 96.73 }] }, document, 63,
    { accounts: [accounts[0], { ...accounts[1], nativeCurrentBalance: 0 }], today: "2026-11-28" });
  assert.equal(rows[0].usd, 96.73);
  assert.equal(rows[0].balanceUsd, 1018.13);
});

test("posted-source reconstruction preserves annual reserve deficits instead of releasing earmarked funds", () => {
  const { document, plan, accounts } = transferFixture();
  const annual = { id: "annual", name: "Annual", cadence: "annual", amount: 100, savedAmount: 100,
    currency: "USD", dueDay: 28, dueMonths: [12], reserveAccountId: 2 };
  const rows = buildPlanRows({ ...plan, entries: [{ ...plan.entries[0], amount: 50 }] }, { ...document, bills: [annual] }, 63,
    { accounts: [accounts[0], { ...accounts[1], nativeCurrentBalance: 50 }],
      transactions: [{ id: 101, date: "2026-11-27", amount: 50, currency: "USD", kind: "expense", accountId: 2, category: "Transfer" }], today: "2026-11-27" });
  assert.equal(rows[0].usd, 0);
  assert.equal(rows[0].balanceUsd, 921.4);
  assert.equal(rows[0].reserveUsd, 100);
});

test("editing one savings occurrence preserves recurring amounts and stable completion identity", () => {
  const doc = {
    salary: { amount: 2000, currency: "USD", payFrequency: "biweekly", firstPayDate: "2026-11-06", accountId: 1 },
    bills: [],
    allocations: [{ id: "save", name: "Savings", kind: "savings", amount: 500, currency: "USD", accountId: 2 }],
  };
  const plan = {
    startDate: "2026-11-01", endDate: "2026-11-30", openingUsd: 1000, openingPhp: 0,
    includeIncome: false, includeAnnualReserve: false, entries: [],
    completedRows: [{ rowId: "allocation:save:2026-11-06", completedAt: "2026-11-07T12:00:00.000Z" }],
    rowOverrides: [{ rowId: "allocation:save:2026-11-06", date: "2026-11-07", description: "Smaller savings this payday", amount: 125.5 }],
  };
  const before = JSON.stringify({ doc, plan });
  const rows = buildPlanRows(plan, doc, 63, { today: "2026-11-02" });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].id, "allocation:save:2026-11-06");
  assert.equal(rows[0].date, "2026-11-07");
  assert.equal(rows[0].description, "Smaller savings this payday");
  assert.equal(rows[0].amount, 125.5);
  assert.equal(rows[0].usd, -125.5);
  assert.equal(rows[0].completed, true);
  assert.equal(rows[0].completionKey, "allocation:save:2026-11-06");
  assert.equal(rows[0].originalAmount, 500);
  assert.equal(rows[0].originalDate, "2026-11-06");
  assert.equal(rows[0].editable, true);
  assert.equal(rows[0].isOverride, true);
  assert.equal(rows[1].amount, 500);
  assert.equal(rows[1].isOverride, false);
  assert.equal(rows[1].balanceUsd, 374.5);
  assert.equal(JSON.stringify({ doc, plan }), before);
  assert.equal(buildPlanRows({ ...plan, rowOverrides: [] }, doc, 63)[0].amount, 500);
  const paused = buildPlanRows(plan, { ...doc, allocations: [{ ...doc.allocations[0], amount: 0 }] }, 63);
  assert.equal(paused.length, 1);
  assert.equal(paused[0].amount, 125.5);
  assert.equal(paused[0].originalAmount, 0);
});

test("one-off salary and bill amounts and dates are used before posted matching", () => {
  const doc = {
    salary: { amount: 2000, currency: "USD", payFrequency: "biweekly", firstPayDate: "2026-11-06", accountId: 1 },
    bills: [{ id: "subscription", name: "Subscription", amount: 20, currency: "USD", cadence: "monthly", dueDay: 6, accountId: 1 }],
    allocations: [],
  };
  const plan = {
    startDate: "2026-11-01", endDate: "2026-11-30", openingUsd: 0, openingPhp: 0,
    includeIncome: true, includeAnnualReserve: false, entries: [],
    rowOverrides: [
      { rowId: "salary:2026-11-06", date: "2026-11-07", description: "Adjusted paycheck", amount: 900 },
      { rowId: "bill:subscription:2026-11-06", date: "2026-11-08", description: "Subscription special", amount: 15 },
    ],
  };
  const transactions = [
    { id: 1, accountId: 1, date: "2026-11-07", merchant: "Payroll", kind: "income", currency: "USD", amount: 900 },
    { id: 2, accountId: 1, date: "2026-11-08", merchant: "Subscription special", kind: "expense", currency: "USD", amount: 15 },
  ];
  const rows = buildPlanRows(plan, doc, 63, { transactions, today: "2026-11-10" });
  assert.equal(rows.filter((row) => row.date < "2026-11-20").length, 2);
  assert.equal(rows[0].completionKey, "salary:2026-11-06");
  assert.equal(rows[1].completionKey, "bill:subscription:2026-11-06");
  assert.ok(rows.slice(0, 2).every((row) => row.completed && row.source === "transaction" && !row.editable));
  assert.equal(rows[1].balanceUsd, 885);
  assert.equal(rows[2].amount, 923.08);
});

test("an edited expense allocation matches its edited merchant and amount", () => {
  const doc = { salary: { amount: 0, currency: "USD", payFrequency: "biweekly", firstPayDate: "2026-11-06" }, bills: [],
    allocations: [{ id: "expense", name: "Default expense", kind: "expense", amount: 100, currency: "USD", accountId: 1 }] };
  const plan = { startDate: "2026-11-06", endDate: "2026-11-06", openingUsd: 100, includeIncome: false, entries: [],
    rowOverrides: [{ rowId: "allocation:expense:2026-11-06", date: "2026-11-06", description: "Gym", amount: 40 }] };
  const transactions = [{ id: 1, date: "2026-11-06", accountId: 1, merchant: "Gym", kind: "expense", amount: 40, currency: "USD" }];
  const rows = buildPlanRows(plan, doc, 63, { transactions, today: "2026-11-06" });
  const allocation = rows.find((row) => row.source === "allocation");
  assert.equal(allocation.completed, true);
  assert.equal(allocation.completionSource, "transaction");
  assert.equal(allocation.reflectedInRecordedTransactions, true);
  assert.equal(rows.at(-1).balanceUsd, 60);
});

test("zero and moved occurrences stay addressable without moving neighboring recurrences", () => {
  const doc = {
    salary: { amount: 0, currency: "USD", payFrequency: "biweekly", firstPayDate: "2026-10-23" },
    bills: [], allocations: [{ id: "save", name: "Savings", kind: "savings", currency: "USD", amount: 500 }],
  };
  const plan = { startDate: "2026-11-01", endDate: "2026-11-20", includeIncome: false, includeAnnualReserve: false, entries: [],
    rowOverrides: [{ rowId: "allocation:save:2026-10-23", date: "2026-11-02", description: "Skipped old payday", amount: 0 }] };
  const rows = buildPlanRows(plan, doc, 63);
  assert.deepEqual(rows.map((row) => [row.date, row.amount]), [["2026-11-02", 0], ["2026-11-06", 500], ["2026-11-20", 500]]);
  assert.equal(rows[0].editable, true);
});

test("an overridden annual charge recomputes its shortfall from gross cost and existing reserve", () => {
  const doc = { salary: {}, allocations: [], bills: [{ id: "fee", name: "Annual fee", amount: 395, savedAmount: 100, currency: "USD", cadence: "annual", dueMonths: [11], dueDay: 28 }] };
  const plan = { startDate: "2026-11-01", endDate: "2026-11-30", openingUsd: 1000, includeIncome: false, includeAnnualReserve: false, entries: [],
    rowOverrides: [{ rowId: "bill:fee:2026-11-28", date: "2026-11-29", description: "Annual fee after discount", amount: 300 }] };
  const [row] = buildPlanRows(plan, doc, 63, { today: "2026-11-02" });
  assert.equal(row.originalAmount, 395);
  assert.equal(row.grossAmount, 300);
  assert.equal(row.reserveUsed, 100);
  assert.equal(row.reserveShortfall, 200);
  assert.equal(row.usd, -200);
  assert.equal(row.balanceUsd, 800);
  assert.equal(row.reserveUsd, 0);
});

test("moving an annual charge earlier consumes its original installment before funding the next cycle", () => {
  const doc = { salary: { amount: 0, currency: "USD", payFrequency: "biweekly", firstPayDate: "2026-11-13" }, allocations: [],
    bills: [{ id: "fee", name: "Annual fee", amount: 100, savedAmount: 100, currency: "USD", cadence: "annual", dueMonths: [11], dueDay: 28 }] };
  const plan = { startDate: "2026-11-13", endDate: "2026-11-30", openingUsd: 1000, includeIncome: false, entries: [],
    rowOverrides: [{ rowId: "bill:fee:2026-11-28", date: "2026-11-20", description: "Annual fee", amount: 100 }] };
  const rows = buildPlanRows(plan, doc, 63, { today: "2026-11-02" });
  assert.equal(rows.filter((row) => row.annualPayment).length, 1);
  assert.equal(rows.find((row) => row.annualPayment).reserveShortfall, 0);
  const next = rows.find((row) => row.id === "reserve:USD:2026-11-27");
  assert.ok(next.amount < 5, "later funding must target the next year, not fund the paid original date again");
  const posted = buildPlanRows(plan, doc, 63, { today: "2026-11-20", transactions: [
    { id: 1, date: "2026-11-20", kind: "expense", amount: 100, currency: "USD", merchant: "Annual fee" },
  ] });
  assert.equal(posted.find((row) => row.source === "transaction").originalDate, "2026-11-28");
  assert.ok(posted.find((row) => row.id === "reserve:USD:2026-11-27").amount < 5);
});

test("reserve occurrence overrides split cents, cap at funding left, and leave later funding adaptive", () => {
  const doc = { salary: { amount: 0, currency: "USD", payFrequency: "biweekly", firstPayDate: "2026-11-06" }, allocations: [],
    bills: [1, 2].map((amount, i) => ({ id: `fee${i}`, name: `Fee ${i}`, amount, savedAmount: 0, currency: "USD", cadence: "annual", dueMonths: [11], dueDay: 28 })) };
  const plan = { startDate: "2026-11-01", endDate: "2026-11-30", openingUsd: 10, includeIncome: false, entries: [],
    rowOverrides: [{ rowId: "reserve:USD:2026-11-06", date: "2026-11-06", description: "Extra annual funding", amount: 2.01 }] };
  const rows = buildPlanRows(plan, doc, 63, { today: "2026-11-02" });
  const reserves = rows.filter((row) => row.source === "reserve");
  assert.equal(reserves[0].amount, 2.01);
  assert.equal(reserves[0].originalAmount, 1.5);
  assert.deepEqual(reserves[0].reserveAllocations.map((allocation) => allocation.amount), [0.67, 1.34]);
  assert.equal(reserves[1].amount, 0.99);
  assert.equal(rows.at(-1).balanceUsd, 7);
  assert.equal(rows.at(-1).reserveUsd, 0);
  const capped = buildPlanRows({ ...plan, rowOverrides: [{ ...plan.rowOverrides[0], amount: 100 }] }, doc, 63);
  assert.equal(capped[0].amount, 3);
  assert.equal(capped[0].overrideRequestedAmount, 100);
  const zero = buildPlanRows({ ...plan, rowOverrides: [{ ...plan.rowOverrides[0], amount: 0 }] }, doc, 63);
  assert.equal(zero[0].amount, 0);
  assert.equal(zero[0].editable, true);
  assert.equal(zero.find((row) => row.id === "reserve:USD:2026-11-20").amount, 3);
});

test("live plan openings add flat amounts to current native account percentages", () => {
  const plan = { openingUsd: 25, openingPhp: 10, startingAccounts: [
    { accountId: 1, percentage: 80 }, { accountId: 2, percentage: 100 },
    { accountId: 3, percentage: 0 },
  ] };
  const accounts = [
    { id: 1, name: "Checking", currency: "USD", type: "checking", nativeCurrentBalance: 200, availableBalance: 999 },
    { id: 2, name: "Pesos", currency: "PHP", type: "savings", nativeCurrentBalance: 5000.55 },
    { id: 3, name: "Excluded", currency: "USD", type: "savings", nativeCurrentBalance: 999 },
  ];
  const before = JSON.stringify({ plan, accounts });
  const opening = getPlanOpening(plan, accounts);
  assert.equal(opening.usd, 185);
  assert.equal(opening.php, 5010.55);
  assert.equal(opening.contributions[0].balance, 200);
  assert.equal(opening.contributions[0].amount, 160);
  assert.equal(opening.contributions[2].amount, 0);
  assert.deepEqual(opening.warnings, []);
  assert.equal(JSON.stringify({ plan, accounts }), before);
  accounts[0].nativeCurrentBalance = 300;
  assert.equal(getPlanOpening(plan, accounts).usd, 265);
});

test("saved account openings stay fixed through refreshes and replay posted expenses once", () => {
  for (const currency of ["USD", "PHP"]) {
    const plan = {
      balanceMode: "snapshot",
      startDate: "2026-11-01", endDate: "2026-11-30", openingUsd: 0, openingPhp: 0,
      startingAccounts: [{ accountId: 1, percentage: 100 }],
      accountOpeningBalances: [{ accountId: 1, balance: 200 }],
      includeIncome: false, includeAllocations: false, includeAnnualReserve: false, entries: [],
    };
    const document = { salary: {}, bills: [], allocations: [] };
    const transactions = [{ id: 1, accountId: 1, currency, kind: "expense", amount: 50,
      description: "Groceries", date: "2026-11-02" }];
    for (const nativeCurrentBalance of [200, 150, 90, null]) {
      const accounts = [{ id: 1, name: "Checking", type: "checking", currency, nativeCurrentBalance }];
      const opening = getPlanOpening(plan, accounts, document);
      assert.equal(opening[currency.toLowerCase()], 200);
      assert.equal(opening.contributions[0].isSnapshot, true);
      const rows = buildPlanRows(plan, document, 63, { accounts, transactions, today: "2026-11-08" });
      assert.equal(rows.length, 1);
      assert.equal(rows[0][currency === "USD" ? "balanceUsd" : "balancePhp"], 150);
      assert.equal(rows[0][currency === "USD" ? "balanceAppliedUsd" : "balanceAppliedPhp"], -50);
    }
  }
});

test("saved opening percentages and zero amounts remain stable even when an account is archived", () => {
  const plan = { balanceMode: "snapshot", openingUsd: 25, startingAccounts: [{ accountId: 1, percentage: 80 }, { accountId: 2, percentage: 100 }],
    accountOpeningBalances: [{ accountId: 1, balance: 200 }, { accountId: 2, balance: 0 }] };
  const accounts = [1, 2].map((id) => ({ id, currency: "USD", type: "checking", nativeCurrentBalance: 9000, isArchived: true }));
  assert.equal(getPlanOpening(plan, accounts).usd, 185);
  assert.equal(getPlanOpening(plan, accounts).warnings.length, 0);
});

test("live plans ignore stale saved openings and keep overdue unpaid commitments in the forecast", () => {
  const document = { salary: {}, bills: [], allocations: [] };
  const plan = { id: "live", startDate: "2026-11-01", endDate: "2026-11-30", openingUsd: 0, openingPhp: 0,
    includeIncome: false, includeAllocations: false, includeAnnualReserve: false,
    startingAccounts: [{ accountId: 1, percentage: 100 }], accountOpeningBalances: [{ accountId: 1, balance: 999 }],
    entries: [{ id: "unpaid", date: "2026-11-03", description: "Unpaid bill", kind: "expense", accountId: 1, amount: 25, currency: "USD" }] };
  const accounts = [{ id: 1, name: "Checking", type: "checking", currency: "USD", nativeCurrentBalance: 100 }];
  for (const balanceMode of [undefined, "live"]) {
    const live = { ...plan, balanceMode };
    assert.equal(getPlanOpening(live, accounts).usd, 100);
    assert.equal(getPlanOpening(live, [{ ...accounts[0], nativeCurrentBalance: 150 }]).usd, 150);
    const rows = buildPlanRows(live, document, 63, { accounts, today: "2026-11-18" });
    assert.equal(rows[0].balanceUsd, 75);
    assert.equal(rows[0].completed, false);
  }
  assert.equal(getPlanOpening({ ...plan, balanceMode: "snapshot" }, accounts).usd, 999);
  const completed = buildPlanRows({ ...plan, completedRows: [{ rowId: "entry:unpaid", completedAt: "2026-11-03T00:00:00.000Z" }] },
    document, 63, { accounts, today: "2026-11-18" });
  assert.equal(completed[0].balanceUsd, 100);
});

test("recorded custom entries keep their editable origin and merge with bank descriptions and posting dates", () => {
  const document = { salary: {}, bills: [], allocations: [] };
  const plan = { id: "live", startDate: "2026-11-01", endDate: "2026-11-30", openingUsd: 0, openingPhp: 0,
    includeIncome: false, includeAllocations: false, includeAnnualReserve: false,
    startingAccounts: [{ accountId: 1, percentage: 100 }], entries: [
      { id: "fill", date: "2026-11-03", description: "Fill", kind: "expense", accountId: 1, amount: 25, currency: "USD" },
    ] };
  const accounts = [{ id: 1, type: "checking", currency: "USD", nativeCurrentBalance: 75 }];
  const actual = { id: 101, planId: plan.id, planRowId: "entry:fill", accountId: 1, date: "2026-11-10",
    kind: "expense", amount: 25, currency: "USD", merchant: "BANK MERCHANT 001", category: "Shopping" };
  const recorded = buildPlanRows(plan, document, 63, { accounts, transactions: [actual], today: "2026-11-18" });
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].entryId, "fill");
  assert.equal(recorded[0].completionKey, "entry:fill");
  assert.equal(recorded[0].completed, true);
  assert.equal(recorded[0].completionSource, "plan");
  assert.equal(recorded[0].recordedInAccounts, true);
  assert.equal(recorded[0].balanceUsd, 75);
  const synced = buildPlanRows(plan, document, 63, { accounts,
    transactions: [{ ...actual, provider: "plaid", planGenerated: false }], today: "2026-11-18" });
  assert.equal(synced.length, 1);
  assert.equal(synced[0].completionSource, "transaction");
  assert.equal(synced[0].planGenerated, false);
  const otherPlan = buildPlanRows(plan, document, 63, { accounts,
    transactions: [{ ...actual, planId: "different", merchant: "Fill", date: "2026-11-03" }], today: "2026-11-18" });
  assert.equal(otherPlan.find((row) => row.source === "manual").completed, false);
});

test("recorded transfers form one editable ledger row even without linked budget columns", () => {
  const { plan: base, document, accounts } = cardStatementFixture();
  const plan = { ...base, id: "live", entries: [{ id: "payment", date: "2026-11-03", description: "Early payment",
    kind: "transfer", fromAccountId: 1, toAccountId: 2, amount: 50, currency: "USD" }] };
  const transactions = [
    { id: 101, accountId: 1, kind: "expense", merchant: "DEBIT 001" },
    { id: 102, accountId: 2, kind: "income", merchant: "CREDIT 001" },
  ].map((row) => ({ ...row, date: "2026-11-10", currency: "USD", amount: 50, category: "Other",
    planId: plan.id, planRowId: "entry:payment", creditCardPaymentFor: 2,
    creditCardPaymentDueDate: "2026-11-20", awaitingBankSync: true }));
  const rows = buildPlanRows(plan, document, 63, { accounts, transactions, today: "2026-11-18" });
  const payment = rows.find((row) => row.entryId === "payment");
  assert.equal(rows.filter((row) => row.transactionId != null).length, 0);
  assert.equal(payment.completed, true);
  assert.equal(payment.completionSource, "plan");
  assert.equal(payment.awaitingBankSync, true);
  assert.deepEqual(payment.matchedTransactionIds, [101, 102]);
  assert.equal(payment.date, "2026-11-10");
  assert.equal(payment.recordedTransactions.length, 2);
  assert.equal(rows.find((row) => row.id === "creditCardDue:2:2026-11-20").amount, 150);
});

test("explicit early payment links satisfy their scheduled bill without duplicate forecasts and retain partial remainders", () => {
  const document = { salary: {}, allocations: [], bills: [{ id: "rent", name: "Rent", cadence: "monthly",
    dueDay: 30, amount: 100, currency: "USD", accountId: 1 }] };
  const plan = { id: "live", startDate: "2026-11-01", endDate: "2026-11-30", openingUsd: 1000, openingPhp: 0,
    includeIncome: false, includeAllocations: false, includeAnnualReserve: false,
    entries: [{ id: "paid", date: "2026-11-03", description: "Early rent", kind: "expense", amount: 100,
      currency: "USD", accountId: 1, scheduledRowId: "bill:rent:2026-11-30" }] };
  const actual = { id: 101, date: "2026-11-03", currency: "USD", amount: 100, kind: "expense", accountId: 1,
    merchant: "Landlord", planId: plan.id, planRowId: "entry:paid", planScheduledRowId: "bill:rent:2026-11-30" };
  const paid = buildPlanRows(plan, document, 63, { transactions: [actual], today: "2026-11-18" });
  assert.equal(paid.length, 1);
  assert.equal(paid[0].entryId, "paid");
  assert.equal(paid[0].billId, "rent");
  assert.equal(paid[0].balanceUsd, 900);
  const partial = buildPlanRows({ ...plan, entries: [{ ...plan.entries[0], amount: 50 }] }, document, 63,
    { transactions: [{ ...actual, amount: 50, merchant: "Rent" }], today: "2026-11-18" });
  const remaining = partial.find((row) => row.source === "bill");
  assert.equal(remaining.amount, 50);
  assert.equal(remaining.paidAmount, 50);
  assert.equal(remaining.completed, false);
  assert.equal(partial.at(-1).balanceUsd, 900);
});

test("one-cent monthly bill matches retain actual charges without adding a cent to future card payments", () => {
  const document = { salary: {}, allocations: [], bills: [{ id: "google", name: "Google", cadence: "monthly",
    dueDay: 18, amount: 2, currency: "USD", accountId: 2 }] };
  const base = { id: "live", startDate: "2026-11-01", endDate: "2026-12-20", balanceMode: "live", openingUsd: 0,
    accountLinks: { availableUsdAccountId: 1 }, includeIncome: false, includeAllocations: false, includeAnnualReserve: false,
    entries: [{ id: "pay-card", date: "2026-11-21", description: "Pay full card", kind: "transfer", amountMode: "cardBalance",
      amount: 100, currency: "USD", fromAccountId: 1, toAccountId: 2 }] };
  const accounts = [{ id: 1, type: "checking", currency: "USD", nativeCurrentBalance: 1000 },
    { id: 2, type: "credit", currency: "USD", nativeCurrentBalance: 100 }];
  for (const includeTransactions of [true, false]) for (const linked of [true, false]) {
    const transaction = { id: 101, date: "2026-11-18", kind: "expense", accountId: 2, amount: 1.99, currency: "USD",
      merchant: "GOOGLE *Google One", provider: "plaid", ...(linked ? { planId: base.id, planRowId: "entry:actual-google",
        planScheduledRowId: "bill:google:2026-11-18" } : {}) };
    const plan = { ...base, includeTransactions };
    const before = structuredClone({ plan, document, accounts, transaction });
    const rows = buildPlanRows(plan, document, 58, { accounts, transactions: [transaction], today: "2026-11-20" });
    assert.equal(rows.find((row) => row.entryId === "pay-card").amount, 100, `linked=${linked}, visible=${includeTransactions}`);
    assert.equal(rows.some((row) => row.id === "bill:google:2026-11-18" && !row.completed), false, "a matched cent difference cannot leave an unpaid remainder");
    const nextMonth = rows.find((row) => row.id === "bill:google:2026-12-18");
    assert.equal(nextMonth.amount, 2, "only the paid occurrence settles; the next bill retains its saved amount");
    assert.equal(nextMonth.completed, false);
    if (includeTransactions) {
      const actual = rows.find((row) => row.transactionId === transaction.id);
      assert.equal(actual.amount, 1.99);
      assert.equal(actual.completed, true);
      assert.equal(actual.billId, "google");
    } else if (!linked) {
      const bill = rows.find((row) => row.source === "bill");
      assert.equal(bill.completed, true);
      assert.deepEqual(bill.matchedTransactionIds, [transaction.id]);
    }
    assert.deepEqual({ plan, document, accounts, transaction }, before);
  }
  const partial = buildPlanRows(base, document, 58, { accounts, today: "2026-11-20", transactions: [
    { id: 101, date: "2026-11-18", kind: "expense", accountId: 2, amount: 1.98, currency: "USD", merchant: "GOOGLE *Google One",
      planId: base.id, planRowId: "entry:actual-google", planScheduledRowId: "bill:google:2026-11-18" },
  ] });
  assert.equal(partial.find((row) => row.source === "bill").amount, 0.02);
  assert.equal(partial.find((row) => row.source === "bill").completed, false);
  assert.equal(partial.find((row) => row.entryId === "pay-card").amount, 100.02);
  for (const patch of [{ pending: true }, { accountId: 3 }, { kind: "income" }, { currency: "PHP" }]) {
    const guarded = buildPlanRows(base, document, 58, { accounts, today: "2026-11-20", transactions: [
      { id: 101, date: "2026-11-18", kind: "expense", accountId: 2, amount: 1.99, currency: "USD", merchant: "GOOGLE *Google One",
        planId: base.id, planRowId: "entry:actual-google", planScheduledRowId: "bill:google:2026-11-18", ...patch },
    ] });
    const unpaid = guarded.find((row) => row.id === "bill:google:2026-11-18");
    assert.equal(unpaid.amount, 2, JSON.stringify(patch));
    assert.equal(unpaid.completed, false, JSON.stringify(patch));
  }
});

test("ChatGPT bills reconcile the Nov 30 Open AI charge without duplicate debt or a cent remainder", () => {
  const base = { id: "live", startDate: "2026-11-01", endDate: "2026-12-31", balanceMode: "live", openingUsd: 0,
    accountLinks: { availableUsdAccountId: 1 }, includeIncome: false, includeAllocations: false, includeAnnualReserve: false,
    entries: [{ id: "pay-card", date: "2026-12-05", description: "Pay full card", kind: "transfer", amountMode: "cardBalance",
      amount: 100, currency: "USD", fromAccountId: 1, toAccountId: 2 }] };
  const accounts = [{ id: 1, type: "checking", currency: "USD", nativeCurrentBalance: 1000 },
    { id: 2, type: "credit", currency: "USD", nativeCurrentBalance: 100 }];
  const baseReceipt = { id: 101, date: "2026-11-30", kind: "expense", accountId: 2, amount: 19.99, currency: "USD",
    merchant: "Open AI", provider: "plaid" };
  for (const dueDay of [28, 29]) for (const includeTransactions of [true, false]) for (const merchant of ["Open AI", "OpenAI"]) {
    const receipt = { ...baseReceipt, merchant };
    const document = { salary: {}, allocations: [], bills: [{ id: "chatgpt", name: "ChatGPT", cadence: "monthly",
      dueDay, amount: 20, currency: "USD", accountId: 2 }] };
    const plan = { ...base, includeTransactions };
    const before = structuredClone({ document, plan, accounts, receipt });
    const rows = buildPlanRows(plan, document, 58, { accounts, transactions: [receipt], today: "2026-12-04" });
    const novemberId = `bill:chatgpt:2026-11-${dueDay}`;
    const completed = rows.find((row) => row.id === novemberId || row.matchedForecast?.id === novemberId);
    assert.ok(completed, "the bank charge is associated with the November bill");
    assert.equal(completed.completed, true);
    assert.deepEqual(completed.matchedTransactionIds, [receipt.id]);
    assert.equal(rows.some((row) => row.id === novemberId && !row.completed), false);
    assert.equal(rows.find((row) => row.entryId === "pay-card").amount, 100, "the posted charge is already in live card debt");
    assert.equal(rows.find((row) => row.id === `bill:chatgpt:2026-12-${dueDay}`).amount, 20);
    assert.equal(rows.find((row) => row.id === `bill:chatgpt:2026-12-${dueDay}`).completed, false);
    if (includeTransactions) assert.equal(completed.amount, 19.99, "the actual posted amount is retained");
    assert.deepEqual({ document, plan, accounts, receipt }, before);

    const boundary = buildPlanRows({ ...plan, startDate: `2026-11-${dueDay}`, endDate: `2026-11-${dueDay}` }, document, 58,
      { accounts, matchingTransactions: [receipt], today: "2026-12-04" });
    assert.equal(boundary.length, 1);
    assert.equal(boundary[0].id, novemberId);
    assert.equal(boundary[0].completed, true, "a date filter ending before the receipt still recognizes payment");
    assert.equal(boundary[0].amount, 19.99);
    assert.deepEqual(boundary[0].matchedTransactionIds, [receipt.id]);
  }
});

test("ChatGPT merchant aliases preserve bill amount, date, account, currency and description guards", () => {
  const bill = { id: "bill:chatgpt:2026-11-29", source: "bill", date: "2026-11-29", description: "ChatGPT",
    amount: 20, currency: "USD", kind: "expense", accountId: 2 };
  const receipt = { date: "2026-11-30", merchant: "Open AI", amount: 19.99, currency: "USD", kind: "expense", accountId: 2 };
  for (const merchant of ["Open AI", "OPENAI", "Open.AI", "OPENAI *CHATGPT SUBSCR", "Chat GPT"])
    assert.equal(forecastMatchesTransaction(bill, { ...receipt, merchant }), true, merchant);
  assert.equal(forecastMatchesTransaction({ ...bill, description: "ChatGPT monthly subscription" }, receipt), true);
  for (const patch of [{ amount: 19.98 }, { accountId: 3 }, { currency: "PHP" }, { kind: "income" }, { date: "2026-12-03" },
    ...["Open Air Cinema", "Open Aisle", "AI subscription", "Other subscription"].map((merchant) => ({ merchant }))])
    assert.equal(forecastMatchesTransaction(bill, { ...receipt, ...patch }), false, JSON.stringify(patch));
  assert.equal(forecastMatchesTransaction({ ...bill, description: "ChatGPT Business" }, receipt), false,
    "aliases do not discard other meaningful name tokens");
  assert.equal(forecastMatchesTransaction({ ...bill, source: "manual" }, { ...receipt, date: bill.date }), false,
    "manual entries retain their exact merchant matching");
});

function railwayBillFixture() {
  return {
    plan: { id: "live", continuous: true, startDate: "2026-12-01", endDate: "2027-01-05", balanceMode: "live",
      includeTransactions: true, includeIncome: false, includeAllocations: false, includeAnnualReserve: false,
      accountLinks: { availableUsdAccountId: 1 }, entries: [
        { id: "pay", date: "2026-12-06", description: "Pay full card", kind: "transfer", amount: 0,
          amountMode: "cardBalance", currency: "USD", fromAccountId: 1, toAccountId: 3 },
      ] },
    document: { salary: {}, allocations: [], bills: [{ id: "railway", name: "Railway (webapp)", amount: 10,
      currency: "USD", cadence: "monthly", dueDay: 4, accountId: 3 }] },
    accounts: [{ id: 1, type: "checking", currency: "USD", nativeCurrentBalance: 1000 },
      { id: 3, name: "US Bank", type: "credit", currency: "USD", nativeCurrentBalance: 100, isLinked: true }],
    transaction: { id: 104, date: "2026-12-04", amount: 10.84, kind: "expense", currency: "USD", accountId: 3,
      merchant: "RAILWAY.APP", provider: "plaid" },
  };
}

test("Railway's posted $10.84 charge settles the $10 estimate once and retains future bill amounts", () => {
  const fixture = railwayBillFixture();
  const before = structuredClone(fixture);
  for (const amount of [10.84, 9.16]) for (const includeTransactions of [true, false]) {
    const { document, accounts } = fixture;
    const plan = { ...fixture.plan, includeTransactions };
    const transaction = { ...fixture.transaction, amount };
    const rows = buildPlanRows(plan, document, 58, { accounts, transactions: [transaction], today: "2026-12-05" });
    const paid = rows.find((row) => row.id === "bill:railway:2026-12-04" || row.matchedForecast?.id === "bill:railway:2026-12-04");
    assert.equal(paid.completed, true);
    assert.deepEqual(paid.matchedTransactionIds, [104]);
    assert.ok(rows.every((row) => row.id !== "bill:railway:2026-12-04" || row.completed));
    assert.equal(rows.find((row) => row.entryId === "pay").amount, 100, "posted charges already belong to the bank's debt");
    assert.equal(rows.find((row) => row.id === "bill:railway:2027-01-04").amount, 10);
    if (includeTransactions) {
      assert.equal(paid.amount, amount);
      assert.equal(paid.scheduledAmount, 10);
      assert.equal(paid.amountDifference, amount === 10.84 ? 0.84 : -0.84);
    }
  }
  assert.deepEqual(fixture, before);
});

test("bill amount differences require bounded provider merchant evidence and a unique charge and bill", () => {
  const { plan, document, accounts, transaction } = railwayBillFixture();
  const build = (transactions, chosen = document, chosenPlan = plan) => buildPlanRows(chosenPlan, chosen, 58,
    { accounts, transactions, today: "2026-12-05" });
  for (const patch of [{ amount: 11.01 }, { amount: 30.45 }, { amount: 8.99 }, { provider: "" }, { accountId: 1 },
    { currency: "PHP" }, { kind: "income" }, { date: "2026-11-30" }, { merchant: "Other merchant", note: "Railway" },
    { merchant: "Other merchant", category: "Railway" }]) {
    const rows = build([{ ...transaction, ...patch }]);
    assert.equal(rows.find((row) => row.id === "bill:railway:2026-12-04").completed, false, JSON.stringify(patch));
  }
  for (const receipts of [[transaction, { ...transaction, id: 105 }], [transaction, { ...transaction, id: 105, amount: 10 }]]) {
    const rows = build(receipts);
    assert.ok(rows.filter((row) => row.amount === 10.84).every((row) => !row.matchedForecast), "an extra charge cannot claim the bill");
  }
  const ambiguous = { ...document, bills: [...document.bills, { ...document.bills[0], id: "another-railway" }] };
  assert.ok(build([transaction], ambiguous).filter((row) => row.source === "bill").every((row) => !row.completed));
  const competing = { ...plan, entries: [...plan.entries, { id: "actual-railway", date: transaction.date,
    description: transaction.merchant, amount: transaction.amount, currency: "USD", kind: "expense", accountId: 3 }] };
  assert.equal(build([transaction], document, competing).find((row) => row.id === "bill:railway:2026-12-04").completed, false);
  const generic = { ...document, bills: [{ ...document.bills[0], name: "Monthly subscription" }] };
  assert.equal(build([{ ...transaction, merchant: "Monthly subscription" }], generic)
    .find((row) => row.id === "bill:railway:2026-12-04").completed, false);
  assert.equal(build([transaction, { ...transaction }]).find((row) => row.matchedForecast?.source === "bill").amount, 10.84,
    "duplicate payload references are one charge");
});

test("Railway pending charges link the bill without marking it paid, then posted evidence replaces pending", () => {
  const { plan, document, accounts, transaction } = railwayBillFixture();
  const pending = { ...transaction, pending: true };
  const before = structuredClone({ plan, document, accounts, pending });
  for (const startDate of ["2026-12-01", "2026-12-05"]) {
    const rows = buildPlanRows({ ...plan, startDate }, document, 58, { accounts, transactions: [pending], today: "2026-12-05" });
    const unsettled = rows.find((row) => row.bankPending);
    assert.ok(unsettled);
    assert.equal(unsettled.id, "bill:railway:2026-12-04");
    assert.equal(unsettled.amount, 10.84);
    assert.equal(unsettled.completed, false);
    assert.equal(unsettled.completionSource, null);
    assert.deepEqual(unsettled.matchedTransactionIds, []);
    assert.deepEqual(unsettled.pendingTransactionIds, [104]);
    assert.equal(rows.some((row) => row.source === "transaction"), false);
    assert.equal(rows.find((row) => row.entryId === "pay").amount, 110.84);
  }
  const settled = buildPlanRows(plan, document, 58, { accounts,
    transactions: [pending, { ...transaction, id: 105 }], today: "2026-12-05" });
  assert.ok(settled.every((row) => !row.bankPending));
  assert.deepEqual(settled.find((row) => row.matchedForecast?.source === "bill").matchedTransactionIds, [105]);
  assert.equal(settled.find((row) => row.entryId === "pay").amount, 100);
  const ambiguous = buildPlanRows(plan, document, 58, { accounts,
    transactions: [pending, { ...pending, id: 106 }], today: "2026-12-05" });
  assert.ok(ambiguous.every((row) => !row.bankPending));
  assert.deepEqual({ plan, document, accounts, pending }, before);
});

test("variable bank amounts preserve bill matching across date-window boundaries without ambiguous ownership", () => {
  const { plan, document, accounts, transaction } = railwayBillFixture();
  for (const amount of [10.84, 9.16]) {
    const receipt = { ...transaction, amount, date: "2026-12-05" };
    const chosen = { ...plan, startDate: "2026-12-04", endDate: "2026-12-04", entries: [] };
    const rows = buildPlanRows(chosen, document, 58, { accounts, matchingTransactions: [receipt], today: "2026-12-05" });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].completed, true);
    assert.equal(rows[0].amount, amount);
    assert.equal(rows[0].scheduledAmount, 10);
    assert.deepEqual(rows[0].matchedTransactionIds, [104]);
    for (const transactions of [[{ ...receipt, id: 105 }], [{ ...receipt, amount: 10, id: 105 }]]) {
      const guarded = buildPlanRows(chosen, document, 58, { accounts, matchingTransactions: [receipt, ...transactions], today: "2026-12-05" });
      assert.ok(guarded.every((row) => !row.matchedTransactionIds.includes(104)), "an ambiguous boundary charge must remain unclaimed");
    }
  }
});

test("an exact bank bill amount keeps priority when another bill or receipt has an approximate match", () => {
  const { plan, document, accounts, transaction } = railwayBillFixture();
  const exactBill = { ...document.bills[0], id: "railway-exact", amount: 10.84 };
  for (const bills of [[...document.bills, exactBill], [exactBill, ...document.bills]]) {
    const rows = buildPlanRows(plan, { ...document, bills }, 58, { accounts, transactions: [transaction], today: "2026-12-05" });
    const paid = rows.find((row) => row.transactionId === transaction.id);
    assert.equal(paid.matchedForecast?.id, "bill:railway-exact:2026-12-04");
    assert.equal(rows.find((row) => row.id === "bill:railway:2026-12-04").completed, false);
  }
  const exactReceipt = { ...transaction, id: 105, amount: 10 };
  for (const receipts of [[transaction, exactReceipt], [exactReceipt, transaction]]) {
    const rows = buildPlanRows(plan, document, 58, { accounts, transactions: receipts, today: "2026-12-05" });
    assert.equal(rows.find((row) => row.transactionId === 105).matchedForecast?.id, "bill:railway:2026-12-04");
    assert.equal(rows.find((row) => row.transactionId === 104).matchedForecast, undefined);
  }
});

test("bank bill variance caps are native, with unchanged strict manual and salary matching", () => {
  const { transaction } = railwayBillFixture();
  const bill = { id: "bill:railway:2026-12-04", source: "bill", date: "2026-12-04", description: "Railway (webapp)",
    kind: "expense", currency: "USD", accountId: 3, amount: 100 };
  assert.equal(forecastMatchesTransaction(bill, { ...transaction, amount: 105 }), true);
  assert.equal(forecastMatchesTransaction(bill, { ...transaction, amount: 105.01 }), false, "USD amounts are capped at a $5 difference");
  assert.equal(forecastMatchesTransaction({ ...bill, amount: 10000, currency: "PHP" },
    { ...transaction, amount: 10300, currency: "PHP" }), true);
  assert.equal(forecastMatchesTransaction({ ...bill, amount: 10000, currency: "PHP" },
    { ...transaction, amount: 10300.01, currency: "PHP" }), false, "PHP amounts are capped at a ₱300 difference");
  for (const source of ["manual", "salary"])
    assert.equal(forecastMatchesTransaction({ ...bill, source, description: transaction.merchant }, { ...transaction, amount: 105 }), false, source);
  assert.equal(forecastMatchesTransaction({ ...bill, amount: 0 }, { ...transaction, amount: 0.5 }), false);
  assert.equal(forecastMatchesTransaction({ ...bill, date: "invalid" }, { ...transaction, amount: 105 }), false,
    "invalid dates cannot support an approximate match");
});

test("bill rounding does not forgive a linked salary or manual-entry cent remainder", () => {
  const base = { id: "live", startDate: "2026-11-18", endDate: "2026-11-20", openingUsd: 100, includeIncome: true,
    includeTransactions: true, includeAllocations: false, includeAnnualReserve: false, entries: [] };
  for (const source of ["salary", "manual"]) {
    const document = { salary: source === "salary" ? { amount: 4, currency: "USD", accountId: 1,
      firstPayDate: "2026-11-18", payFrequency: "semimonthly" } : {}, bills: [], allocations: [] };
    const plan = source === "manual" ? { ...base, entries: [{ id: "purchase", description: "Purchase", date: "2026-11-18",
      amount: 2, currency: "USD", kind: "expense", accountId: 1 }] } : base;
    const rowId = source === "salary" ? "salary:2026-11-18" : "entry:purchase";
    const rows = buildPlanRows(plan, document, 58, { today: "2026-11-20", transactions: [{ id: 101, date: "2026-11-18",
      kind: source === "salary" ? "income" : "expense", accountId: 1, currency: "USD", amount: 1.99, merchant: "Actual receipt",
      planId: base.id, planRowId: "entry:actual", planScheduledRowId: rowId }] });
    const remaining = rows.find((row) => row.id === rowId);
    assert.equal(remaining.amount, 0.01, source);
    assert.equal(remaining.completed, false, source);
  }
});

test("a restarted planner keeps baseline history as evidence without replaying old schedules or debt", () => {
  const cutover = "2026-11-20";
  const document = {
    salary: { amount: 1000, currency: "USD", accountId: 1, firstPayDate: cutover, payFrequency: "biweekly" },
    allocations: [{ id: "saving", name: "Savings", kind: "savings", amount: 10, currency: "USD", sourceAccountId: 1, accountId: 3 }],
    bills: [{ id: "google", name: "Google", amount: 200, currency: "USD", cadence: "monthly", dueDays: [20, 21], accountId: 2 },
      { id: "annual", name: "Insurance", amount: 120, savedAmount: 60, currency: "USD", cadence: "annual", dueDay: 20,
        dueMonths: [11], accountId: 1, sourceAccountId: 1, reserveAccountId: 4 }],
  };
  const plan = { id: "live", continuous: true, balanceMode: "live", startDate: "2026-11-15", endDate: "2026-12-05",
    openingUsd: 0, openingPhp: 0, includeIncome: true, includeTransactions: true, includeAllocations: true, includeAnnualReserve: true,
    accountLinks: { availableUsdAccountId: 1, savingsUsdAccountId: 3, annualReserveUsdAccountId: 4 },
    restart: { version: 1, date: cutover, transactionId: 50, balances: [], coveredEntryIds: ["old", "daily", "convert", "old-pay"] },
    entries: [
      { id: "old", date: cutover, description: "Old expense", kind: "expense", amount: 150, currency: "USD", accountId: 2 },
      { id: "daily", date: "2026-11-19", description: "Daily", recurrence: "daily", kind: "expense", amount: 5, currency: "USD", accountId: 1 },
      { id: "convert", date: cutover, description: "Old conversion", kind: "conversion", amount: 10, currency: "USD", fromAccountId: 1, toAccountId: 5 },
      { id: "old-pay", date: cutover, description: "Old card target", kind: "transfer", amount: 0, amountMode: "cardBalance", currency: "USD", fromAccountId: 1, toAccountId: 2 },
      { id: "backdated", date: "2026-11-19", description: "Backdated", kind: "expense", amount: 99, currency: "USD", accountId: 1 },
      { id: "new", date: cutover, description: "New expense", kind: "expense", amount: 7, currency: "USD", accountId: 1 },
      { id: "pay", date: "2026-11-22", description: "New card target", kind: "transfer", amount: 0, amountMode: "cardBalance", currency: "USD", fromAccountId: 1, toAccountId: 2 },
    ] };
  const accounts = [{ id: 1, type: "checking", currency: "USD", nativeCurrentBalance: 1000 },
    { id: 2, type: "credit", currency: "USD", nativeCurrentBalance: 500, creditCardDueStatus: "manual",
      creditCardDue: { statementBalance: 50, dueDate: cutover, lastStatementDate: "2026-11-01" } },
    { id: 3, type: "savings", currency: "USD", nativeCurrentBalance: 100 },
    { id: 4, type: "savings", currency: "USD", nativeCurrentBalance: 60 },
    { id: 5, type: "checking", currency: "PHP", nativeCurrentBalance: 1000 }];
  const transactions = [
    { id: 10, date: cutover, kind: "expense", amount: 100, currency: "USD", accountId: 2, merchant: "Google" },
    { id: 11, date: cutover, kind: "income", amount: 1000, currency: "USD", accountId: 1, merchant: "Payroll" },
    { id: 12, date: "2026-11-19", kind: "expense", amount: 20, currency: "USD", accountId: 1, merchant: "Earlier expense" },
    { id: 51, date: cutover, kind: "expense", amount: 9, currency: "USD", accountId: 1, merchant: "New bank charge" },
  ];
  const before = structuredClone({ document, plan, accounts, transactions });
  const rows = buildPlanRows(plan, document, 58, { accounts, transactions, today: cutover });
  assert.ok(rows.every((row) => row.date >= cutover));
  assert.ok(rows.filter((row) => ["salary", "bill", "allocation", "reserve", "creditCardDue"].includes(row.source))
    .every((row) => row.date > cutover), "baseline automatic schedules cannot enter the cash or funding walk");
  assert.ok(rows.some((row) => row.source === "salary" && row.date === "2026-12-04"));
  assert.ok(rows.some((row) => row.source === "allocation" && row.date === "2026-12-04"));
  assert.equal(rows.find((row) => row.entryId === "pay").amount, 600, "baseline card dues cannot reduce debt before the new target");
  assert.equal(rows.find((row) => row.id === "bill:google:2026-11-21").completed, false,
    "the cutover charge stays assigned to its baseline occurrence");
  assert.ok(rows.some((row) => row.entryId === "new" && row.date === cutover));
  assert.ok(rows.some((row) => row.transactionId === 51), "activity created after the watermark remains visible on the cutover day");
  assert.equal(rows.some((row) => [10, 11, 12].includes(row.transactionId)), false);
  assert.equal(rows.some((row) => ["old", "convert", "old-pay", "backdated"].includes(row.entryId)), false);
  assert.ok(rows.filter((row) => row.entryId === "daily").every((row) => row.date > cutover));
  assert.deepEqual({ document, plan, accounts, transactions }, before);
});

test("restart floors use future override dates while preserving original recurrence identities", () => {
  const cutover = "2026-11-20";
  const document = { salary: { amount: 100, currency: "USD", accountId: 1, firstPayDate: "2026-11-19", payFrequency: "biweekly" },
    bills: [{ id: "bill", name: "Monthly", amount: 11, currency: "USD", cadence: "monthly", dueDay: 19, accountId: 1 },
      { id: "annual", name: "Annual", amount: 120, currency: "USD", cadence: "annual", dueDay: 30, dueMonths: [11], accountId: 1 }],
    allocations: [{ id: "saving", name: "Savings", kind: "savings", amount: 10, currency: "USD", sourceAccountId: 1, accountId: 2 }] };
  const plan = { id: "live", startDate: "2026-11-15", endDate: "2026-11-23", openingUsd: 1000, continuous: true,
    includeIncome: true, includeTransactions: true, includeAnnualReserve: true, includeAllocations: true,
    restart: { version: 1, date: cutover, transactionId: 9, balances: [], coveredEntryIds: ["daily", "recorded", "once"] },
    entries: [{ id: "daily", date: "2026-11-19", recurrence: "daily", description: "Daily", kind: "expense", amount: 3, currency: "USD", accountId: 1 },
      { id: "recorded", date: "2026-11-19", recurrence: "daily", description: "Already recorded", kind: "expense", amount: 4, currency: "USD", accountId: 1 },
      { id: "once", date: "2026-11-19", description: "One-off", kind: "expense", amount: 2, currency: "USD", accountId: 1 }],
    rowOverrides: [
      { rowId: "entry:daily:2026-11-19", date: "2026-11-22", description: "Moved daily", amount: 7 },
      { rowId: "entry:recorded:2026-11-19", date: "2026-11-22", description: "Moved recorded", amount: 8 },
      { rowId: "entry:once", date: "2026-11-22", description: "Moved one-off", amount: 6 },
      { rowId: "bill:bill:2026-11-19", date: "2026-11-22", description: "Moved bill", amount: 11 },
      { rowId: "salary:2026-11-19", date: "2026-11-22", description: "Moved salary", amount: 100 },
      { rowId: "allocation:saving:2026-11-19", date: "2026-11-22", description: "Moved savings", amount: 10 },
      { rowId: "reserve:USD:2026-11-19", date: "2026-11-22", description: "Moved reserve", amount: 5 },
    ] };
  const transaction = { id: 9, date: "2026-11-19", planId: plan.id, planRowId: "entry:recorded:2026-11-19",
    kind: "expense", amount: 4, currency: "USD", accountId: 1, merchant: "Already recorded", planDetached: true };
  const before = structuredClone({ document, plan, transaction });
  const rows = buildPlanRows(plan, document, 58, { transactions: [transaction], today: cutover });
  for (const id of ["entry:daily:2026-11-19", "entry:once", "bill:bill:2026-11-19", "salary:2026-11-19",
    "allocation:saving:2026-11-19", "reserve:USD:2026-11-19"]) {
    const matches = rows.filter((row) => row.id === id);
    assert.equal(matches.length, 1, id);
    assert.equal(matches[0].date, "2026-11-22", id);
  }
  assert.equal(rows.some((row) => row.id === "entry:recorded:2026-11-19"), false, "a captured receipt is already in the baseline");
  assert.ok(rows.every((row) => row.date > cutover));
  assert.deepEqual({ document, plan, transaction }, before);
});

test("posted bills match chronologically regardless of the API transaction order", () => {
  const document = { salary: {}, allocations: [], bills: [{ id: "google", name: "Google", cadence: "monthly",
    dueDays: [18, 20], amount: 200, currency: "USD", accountId: 1 }] };
  const plan = { id: "live", startDate: "2026-11-15", endDate: "2026-11-25", openingUsd: 1000,
    includeIncome: false, includeTransactions: true, includeAllocations: false, includeAnnualReserve: false, entries: [] };
  const transactions = [
    { id: 1, date: "2026-11-16", kind: "expense", accountId: 1, amount: 100, currency: "USD", merchant: "Google", provider: "plaid" },
    { id: 2, date: "2026-11-18", kind: "expense", accountId: 1, amount: 100, currency: "USD", merchant: "Google", provider: "plaid" },
  ];
  for (const receipts of [transactions, [...transactions].reverse()]) {
    const before = structuredClone({ document, plan, receipts });
    const rows = buildPlanRows(plan, document, 58, { transactions: receipts, today: "2026-11-25" });
    assert.equal(rows.length, 2, "both posted payments replace their bills without an extra forecast expense");
    assert.deepEqual(rows.map((row) => row.matchedForecast?.id), ["bill:google:2026-11-18", "bill:google:2026-11-20"]);
    assert.ok(rows.every((row) => row.source === "transaction" && row.completed));
    assert.deepEqual(rows.map((row) => row.balanceUsd), [900, 800]);
    assert.deepEqual({ document, plan, receipts }, before);
  }
});

test("future bill matching keeps the occurrence assigned by the full viewing window", () => {
  const document = { salary: {}, allocations: [], bills: [{ id: "google", name: "Google", cadence: "monthly",
    dueDays: [18, 20], amount: 200, currency: "USD", accountId: 1 }] };
  const plan = { id: "live", startDate: "2026-11-15", endDate: "2026-11-25", openingUsd: 1000,
    includeIncome: false, includeTransactions: true, includeAllocations: false, includeAnnualReserve: false, entries: [] };
  const receipt = { id: 101, date: "2026-11-18", kind: "expense", accountId: 1, amount: 100,
    currency: "USD", merchant: "Google", provider: "plaid" };
  for (const singleBill of [false, true]) {
    const source = singleBill ? { ...document, bills: [{ ...document.bills[0], dueDays: [20], amount: 100 }] } : document;
    const full = buildPlanRows(plan, source, 58, { transactions: [receipt], today: "2026-11-20" });
    const assigned = full.find((row) => row.transactionId === receipt.id).matchedForecast.id;
    assert.equal(assigned, `bill:google:2026-11-${singleBill ? "20" : "18"}`);
    const billMatchAssignments = new Map([[String(receipt.id), assigned]]);
    const before = structuredClone({ plan, source, receipt, billMatchAssignments });
    const future = buildPlanRows({ ...plan, startDate: "2026-11-20", openingUsd: 900 }, source, 58, {
      transactions: [receipt], billMatchAssignments, today: "2026-11-20",
    });
    assert.equal(future.length, 1);
    assert.equal(future[0].id, "bill:google:2026-11-20");
    assert.equal(future[0].completed, singleBill, "the earlier payment cannot settle another bill occurrence");
    assert.equal(future[0].amount, 100);
    assert.equal(future[0].balanceUsd, singleBill ? 900 : 800);
    assert.deepEqual({ plan, source, receipt, billMatchAssignments }, before);
  }
});

test("future card payment targets include bills whose earlier receipt belongs to another occurrence", () => {
  const document = { salary: {}, allocations: [], bills: [{ id: "google", name: "Google", cadence: "monthly",
    dueDays: [18, 20], amount: 200, currency: "USD", accountId: 2 }] };
  const plan = { id: "live", continuous: true, startDate: "2026-11-15", endDate: "2026-11-25", openingUsd: 1000,
    includeIncome: false, includeTransactions: true, includeAllocations: false, includeAnnualReserve: false,
    entries: [{ id: "pay", date: "2026-11-21", description: "Pay card", kind: "transfer", fromAccountId: 1,
      toAccountId: 2, amount: 0, amountMode: "cardBalance", currency: "USD" }] };
  const accounts = [{ id: 1, type: "checking", currency: "USD", nativeCurrentBalance: 1000 },
    { id: 2, type: "credit", currency: "USD", nativeCurrentBalance: 500 }];
  const receipt = { id: 101, date: "2026-11-18", kind: "expense", accountId: 2, amount: 100,
    currency: "USD", merchant: "Google", provider: "plaid" };
  const full = buildPlanRows(plan, document, 58, { accounts, transactions: [receipt], today: "2026-11-20" });
  const assigned = full.find((row) => row.transactionId === receipt.id).matchedForecast.id;
  const billMatchAssignments = new Map([[String(receipt.id), assigned]]);
  const before = structuredClone({ plan, document, accounts, receipt, billMatchAssignments });
  const future = buildPlanRows({ ...plan, startDate: "2026-11-20" }, document, 58, {
    accounts, transactions: [receipt], billMatchAssignments, today: "2026-11-20",
  });
  assert.equal(future.find((row) => row.id === "bill:google:2026-11-20").completed, false);
  assert.equal(future.find((row) => row.entryId === "pay").amount, 600,
    "the later payment includes reported debt plus the separate unpaid card charge");
  assert.deepEqual({ plan, document, accounts, receipt, billMatchAssignments }, before);
});

test("narrow bill views retain earlier occurrence ownership and receipt context", () => {
  const document = { salary: {}, allocations: [], bills: [{ id: "google", name: "Google", cadence: "monthly",
    dueDays: [18, 20], amount: 200, currency: "USD", accountId: 1 }] };
  const plan = { id: "live", startDate: "2026-11-15", endDate: "2026-11-25", openingUsd: 1000,
    includeIncome: false, includeTransactions: true, includeAllocations: false, includeAnnualReserve: false, entries: [] };
  const receipt = { id: 101, date: "2026-11-18", kind: "expense", accountId: 1, amount: 100,
    currency: "USD", merchant: "Google", provider: "plaid" };
  for (const paidBoth of [false, true]) {
    const receipts = [receipt, ...(paidBoth ? [{ ...receipt, id: 100, date: "2026-11-16" }] : [])];
    for (const receiptsInOrder of [receipts, [...receipts].reverse()]) {
      for (const startDate of ["2026-11-18", "2026-11-20"]) {
        const before = structuredClone({ plan, document, receiptsInOrder });
        const full = buildPlanRows(plan, document, 58, { transactions: receiptsInOrder, today: "2026-11-20" });
        const transactions = receiptsInOrder.filter((row) => row.date >= startDate);
        const matchingTransactions = receiptsInOrder.filter((row) => row.date < startDate);
        const openingUsd = 1000 - matchingTransactions.length * 100;
        const narrow = buildPlanRows({ ...plan, startDate, openingUsd }, document, 58, {
          transactions, matchingTransactions, today: "2026-11-20",
        });
        const currentBill = narrow.find((row) => row.id === "bill:google:2026-11-20" || row.matchedForecast?.id === "bill:google:2026-11-20");
        assert.ok(currentBill);
        assert.equal(currentBill.completed, paidBoth);
        assert.equal(currentBill.amount, 100);
        assert.equal(narrow.filter((row) => row.source === "transaction").length, transactions.length,
          "outside context receipts never become independent visible cash flows");
        assert.equal(narrow.at(-1).balanceUsd, full.at(-1).balanceUsd);
        assert.equal(narrow.at(-1).balanceUsd, 800);
        if (paidBoth) assert.deepEqual(currentBill.matchedTransactionIds, [receipt.id]);
        assert.deepEqual({ plan, document, receiptsInOrder }, before);
      }
    }
  }
  const single = { ...document, bills: [{ ...document.bills[0], dueDays: [20], amount: 100 }] };
  const narrow = buildPlanRows({ ...plan, startDate: "2026-11-20", openingUsd: 900 }, single, 58, {
    matchingTransactions: [receipt], today: "2026-11-20",
  });
  assert.equal(narrow[0].completed, true, "an early payment still completes the sole bill occurrence");
  assert.equal(narrow[0].balanceUsd, 900);
});

test("posted bill evidence just outside a viewing window completes the occurrence without adding outside cash flows", () => {
  const document = { salary: {}, allocations: [], bills: [{ id: "google", name: "Google", cadence: "monthly",
    dueDay: 18, amount: 2, currency: "USD", accountId: 1 }] };
  const base = { id: "live", startDate: "2026-11-18", endDate: "2026-11-20", openingUsd: 100,
    includeIncome: false, includeAllocations: false, includeAnnualReserve: false, entries: [] };
  for (const includeTransactions of [true, false]) for (const receiptDate of ["2026-11-17", "2026-11-21"]) {
    const receipt = { id: 101, date: receiptDate, kind: "expense", accountId: 1, amount: 1.99, currency: "USD",
      merchant: "GOOGLE *Google One", provider: "plaid" };
    for (const field of ["transactions", "matchingTransactions"]) {
      const plan = { ...base, includeTransactions };
      const before = structuredClone({ document, plan, receipt });
      const rows = buildPlanRows(plan, document, 58, { today: "2026-11-23", [field]: [receipt,
        { ...receipt, id: 102, merchant: "Unrelated merchant" }] });
      assert.equal(rows.length, 1);
      assert.equal(rows[0].id, "bill:google:2026-11-18");
      assert.equal(rows[0].date, "2026-11-18");
      assert.equal(rows[0].completed, true);
      assert.equal(rows[0].amount, 1.99);
      assert.deepEqual(rows[0].matchedTransactionIds, [101]);
      assert.equal(rows[0].recordedTransactions[0].date, receiptDate);
      assert.equal(rows[0].balanceUsd, 100, "outside receipts cannot be debited inside the viewing window");
      assert.deepEqual({ document, plan, receipt }, before);
    }
  }
  for (const patch of [{ pending: true }, { date: "2026-11-14" }, { accountId: 2 }, { currency: "PHP" }, { kind: "income" }]) {
    const rows = buildPlanRows(base, document, 58, { today: "2026-11-23", matchingTransactions: [
      { id: 101, date: "2026-11-17", kind: "expense", accountId: 1, amount: 1.99, currency: "USD", merchant: "Google", ...patch },
    ] });
    assert.equal(rows[0].completed, false, JSON.stringify(patch));
    assert.equal(rows[0].amount, 2, JSON.stringify(patch));
  }
  const halo = { id: 101, date: "2026-11-17", kind: "expense", accountId: 1, amount: 1.99, currency: "USD", merchant: "Google" };
  for (const includeTransactions of [true, false]) {
    const rows = buildPlanRows({ ...base, includeTransactions }, document, 58, { today: "2026-11-23",
      transactions: [{ ...halo, id: 102, date: "2026-11-18" }], matchingTransactions: [halo] });
    const completed = rows.find((row) => row.completed);
    assert.deepEqual(completed.matchedTransactionIds, [102], "in-window receipt ownership takes precedence over halo evidence");
    assert.equal(completed.matchedOutsideWindow, undefined);
  }
  const repeatedDocument = { ...document, bills: [{ ...document.bills[0], amount: 4, dueDays: [18, 19] }] };
  const repeated = buildPlanRows(base, repeatedDocument, 58, { today: "2026-11-23", matchingTransactions: [halo] });
  assert.equal(repeated.filter((row) => row.completed).length, 1, "one outside receipt cannot pay two occurrences");
  assert.equal(repeated.find((row) => row.date === "2026-11-19").completed, false);
  const futureEvidence = buildPlanRows(base, document, 58, { today: "2026-11-20", matchingTransactions: [{ ...halo, date: "2026-11-21" }] });
  assert.equal(futureEvidence[0].completed, false, "future records cannot prove a bill was paid");
});

test("unavailable native starting balances are excluded with a reason, never NaN or an available-balance fallback", () => {
  const accounts = [
    { id: 1, currency: "USD", nativeCurrentBalance: null, currentBalance: 50, availableBalance: 60 },
    { id: 2, currency: "USD", nativeCurrentBalance: 50, isArchived: true },
    { id: 3, currency: "USD", nativeCurrentBalance: 50, mergedIntoAccountId: 4 },
    { id: 4, currency: "USD", nativeCurrentBalance: 50, type: "credit" },
    { id: 5, currency: "EUR", nativeCurrentBalance: 50 },
  ];
  const plan = { openingUsd: 17, startingAccounts: [1, 2, 3, 4, 5, 6].map((accountId) => ({ accountId, percentage: 100 })) };
  const opening = getPlanOpening(plan, accounts);
  assert.equal(opening.usd, 17);
  assert.equal(opening.php, 0);
  assert.equal(opening.contributions.length, 0);
  assert.equal(opening.warnings.length, 6);
});

test("a refreshed bank balance immediately changes plan running totals without recounting posted selected-account activity", () => {
  const plan = { startDate: "2026-11-01", endDate: "2026-11-03", openingUsd: 10, openingPhp: 0, includeIncome: false,
    startingAccounts: [{ accountId: 1, percentage: 80 }], entries: [] };
  const doc = { salary: {}, bills: [], allocations: [] };
  const accounts = [{ id: 1, currency: "USD", type: "checking", nativeCurrentBalance: 100 }];
  const transactions = [
    { id: 1, date: "2026-11-01", accountId: 1, amount: 20, currency: "USD", kind: "expense", merchant: "Already posted" },
    { id: 2, date: "2026-11-03", accountId: 1, amount: 5, currency: "USD", kind: "expense", merchant: "Future expense" },
    { id: 3, date: "2026-11-01", accountId: 2, amount: 3, currency: "USD", kind: "expense", merchant: "Flat balance expense" },
  ];
  const options = { accounts, transactions, today: "2026-11-02" };
  let rows = buildPlanRows(plan, doc, 63, options);
  assert.equal(rows.at(-1).balanceUsd, 82);
  assert.equal(rows.find((row) => row.transactionId === 1).reflectedInStartingBalance, true);
  accounts[0].nativeCurrentBalance = 200;
  rows = buildPlanRows(plan, doc, 63, options);
  assert.equal(rows.at(-1).balanceUsd, 162);
});

test("selected annual reserve balances are counted once and disappear when their funded bill is paid", () => {
  const bill = { id: "venture", name: "Venture X", amount: 395, currency: "USD", cadence: "annual", dueDay: 28, dueMonths: [11], savedAmount: 395, reserveAccountId: 2 };
  const doc = { salary: {}, bills: [bill], allocations: [] };
  const plan = { startDate: "2026-11-28", endDate: "2026-11-28", openingUsd: 0, openingPhp: 0,
    includeIncome: false, startingAccounts: [{ accountId: 2, percentage: 100 }], entries: [] };
  const accounts = [{ id: 2, currency: "USD", type: "savings", nativeCurrentBalance: 395 }];
  const opening = getPlanOpening(plan, accounts, doc);
  assert.equal(opening.totalUsd, 395);
  assert.equal(opening.reserveExcludedUsd, 395);
  assert.equal(opening.usd, 0);
  assert.equal(opening.contributions[0].availableAmount, 0);
  const rows = buildPlanRows(plan, doc, 63, { accounts, today: "2026-11-02" });
  assert.equal(rows.at(-1).balanceUsd, 0);
  assert.equal(rows.at(-1).reserveUsd, 0);
  assert.equal(rows.at(-1).grossAmount, 395);
});

test("manual row completion is stable metadata and does not change a single cash flow", () => {
  const plan = { startDate: "2026-11-02", endDate: "2026-11-02", openingUsd: 100, openingPhp: 0,
    includeIncome: false, entries: [{ id: "rent", date: "2026-11-02", description: "Rent", amount: 25, currency: "USD", kind: "expense" }] };
  const doc = { salary: {}, bills: [], allocations: [] };
  const before = buildPlanRows(plan, doc, 63, { today: "2026-11-02" });
  plan.completedRows = [{ rowId: "entry:rent", completedAt: "2026-11-02T12:34:56.000Z" }];
  const after = buildPlanRows(plan, doc, 63, { today: "2026-11-02" });
  assert.equal(after[0].completed, true);
  assert.equal(after[0].completionSource, "manual");
  assert.equal(after[0].completionKey, "entry:rent");
  for (const key of ["usd", "php", "balanceUsd", "balancePhp", "reserveUsd", "reservePhp"]) assert.equal(after[0][key], before[0][key]);
  assert.deepEqual(after[0].matchedTransactionIds, []);
});

test("a posted reconciliation retains the forecast completion key and supersedes manual status", () => {
  const plan = { startDate: "2026-11-01", endDate: "2026-11-30", openingUsd: 100, openingPhp: 0, includeIncome: false,
    completedRows: [{ rowId: "bill:google:2026-11-02", completedAt: "2026-11-01T12:00:00.000Z" }], entries: [] };
  const doc = { salary: {}, bills: [{ id: "google", name: "Google", amount: 2, currency: "USD", cadence: "monthly", dueDay: 2, accountId: 1 }], allocations: [] };
  const transactions = [{ id: 8, date: "2026-11-02", kind: "expense", currency: "USD", amount: 2, merchant: "Google", accountId: 1 }];
  const row = buildPlanRows(plan, doc, 63, { today: "2026-11-02", transactions })[0];
  assert.equal(row.id, "transaction:8");
  assert.equal(row.completionKey, "bill:google:2026-11-02");
  assert.equal(row.completionSource, "transaction");
  assert.deepEqual(row.matchedTransactionIds, [8]);
});

test("pending and future transactions cannot automatically complete a plan row", () => {
  const plan = { startDate: "2026-11-01", endDate: "2026-11-30", openingUsd: 0, openingPhp: 0, includeIncome: false, entries: [] };
  const doc = { salary: {}, bills: [], allocations: [] };
  const transactions = [
    { id: 1, date: "2026-11-01", amount: 5, currency: "USD", kind: "expense", pending: true },
    { id: 2, date: "2026-11-03", amount: 5, currency: "USD", kind: "expense" },
    { id: 3, date: "2026-11-02", amount: 5, currency: "USD", kind: "expense" },
  ];
  const rows = buildPlanRows(plan, doc, 63, { today: "2026-11-02", transactions });
  assert.equal(rows.length, 2);
  assert.equal(rows.find((row) => row.transactionId === 2).completed, false);
  assert.equal(rows.find((row) => row.transactionId === 3).completed, true);
});

function pendingCardPurchaseFixture() {
  const plan = { id: "live", continuous: true, startDate: "2026-11-20", endDate: "2026-11-25", balanceMode: "live",
    includeIncome: false, includeTransactions: true, includeAnnualReserve: false, includeAllocations: false,
    accountLinks: { availableUsdAccountId: 1 }, entries: [{ id: "openai", date: "2026-11-20", description: "OpenAI",
      kind: "expense", amount: 20, currency: "USD", accountId: 2 }] };
  return { plan, document: { salary: {}, bills: [], allocations: [] }, today: "2026-11-22",
    accounts: [{ id: 1, name: "Checking", type: "checking", currency: "USD", nativeCurrentBalance: 1000 },
      { id: 2, name: "US card", type: "credit", currency: "USD", nativeCurrentBalance: 1.99, isLinked: true }],
    pending: { id: 101, date: "2026-11-22", kind: "expense", amount: 20, currency: "USD", accountId: 2,
      merchant: "OPENAI *CHATGPT", provider: "plaid", pending: true } };
}

function postedCebuPurchaseFixture() {
  const today = "2026-12-12";
  const document = { salary: {}, bills: [], allocations: [] };
  const accounts = [{ id: 1, type: "checking", currency: "USD", nativeCurrentBalance: 1000 },
    { id: 32, name: "Venture X", type: "credit", currency: "USD", nativeCurrentBalance: 660.68, isLinked: true }];
  const plan = { id: "live", continuous: true, startDate: "2026-12-01", endDate: "2026-12-20", balanceMode: "live",
    includeIncome: false, includeTransactions: true, includeAnnualReserve: false, includeAllocations: false,
    entries: [{ id: "cebu", date: "2026-12-07", description: "CEBU AIR INC", kind: "expense", amount: 660.86,
      currency: "USD", accountId: 32 },
    { id: "pay", date: "2026-12-15", description: "Pay card", kind: "transfer", amountMode: "cardBalance", amount: 0,
      currency: "USD", fromAccountId: 1, toAccountId: 32 }] };
  const posted = { id: 98213, date: "2026-12-09", merchant: "Cebu Air Inc", amount: 660.68, currency: "USD",
    accountId: 32, kind: "expense", provider: "plaid", pending: false };
  return { today, document, accounts, plan, posted };
}

test("a uniquely posted custom card purchase replaces its earlier estimate at the final bank amount", () => {
  const fixture = postedCebuPurchaseFixture();
  const { document, accounts, today, posted } = fixture;
  const before = structuredClone(fixture);
  for (const includeTransactions of [true, false]) {
    const plan = { ...fixture.plan, includeTransactions };
    const rows = buildPlanRows(plan, document, 63, { accounts, today, transactions: [posted] });
    const purchase = rows.find((row) => row.completionKey === "entry:cebu");
    assert.ok(purchase);
    assert.equal(rows.filter((row) => row.completionKey === "entry:cebu").length, 1);
    assert.equal(purchase.completed, true);
    assert.equal(purchase.completionSource, "transaction");
    assert.deepEqual(purchase.matchedTransactionIds, [98213]);
    assert.equal(purchase.date, includeTransactions ? posted.date : "2026-12-07");
    assert.equal(purchase.amount, 660.68);
    assert.equal(purchase.scheduledAmount, 660.86);
    assert.equal(purchase.amountDifference, -0.18);
    assert.equal(rows.find((row) => row.entryId === "pay").amount, 660.68,
      "the settled estimate cannot increase future card debt or leave a rounding remainder");
  }
  assert.deepEqual(fixture, before);
});

test("custom posted matching requires unique native bank evidence and bounded merchant-specific differences", () => {
  const { plan, document, accounts, today, posted } = postedCebuPurchaseFixture();
  const build = (transactions, chosen = plan) => buildPlanRows(chosen, document, 63, { accounts, today, transactions });
  for (const patch of [{ accountId: 1 }, { currency: "PHP" }, { kind: "income" }, { amount: 655.85 },
    { date: "2026-12-11" }, { merchant: "Unrelated airline" }, { provider: "" }, { pending: true },
    { planId: "other", planRowId: "entry:other" }, { awaitingBankSync: true }]) {
    const rows = build([{ ...posted, ...patch }]);
    assert.equal(rows.find((row) => row.id === "entry:cebu")?.completed, false, JSON.stringify(patch));
  }
  const competing = { ...plan, entries: [...plan.entries, { ...plan.entries[0], id: "other-cebu" }] };
  assert.ok(build([posted], competing).filter((row) => row.source === "manual" && row.kind === "expense")
    .every((row) => !row.completed), "one bank purchase cannot settle two custom tasks");
  assert.equal(build([posted, { ...posted, id: 98214 }]).find((row) => row.id === "entry:cebu").completed, false,
    "two bank purchases cannot be chosen by feed order");
  assert.equal(build([posted, { ...posted }]).find((row) => row.completionKey === "entry:cebu").completed, true,
    "duplicate references to one transaction remain one receipt");
  const generic = { ...plan, entries: [{ ...plan.entries[0], description: "Card purchase" }] };
  assert.equal(build([{ ...posted, merchant: "Card purchase" }], generic).find((row) => row.id === "entry:cebu").completed, false);
});

test("a posted custom purchase outside the visible dates settles its task without a stale pending status", () => {
  const { plan, document, accounts, today, posted } = postedCebuPurchaseFixture();
  const chosen = { ...plan, endDate: "2026-12-07" };
  const rows = buildPlanRows(chosen, document, 63, { accounts, today, transactions: [], matchingTransactions: [posted] });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, "entry:cebu");
  assert.equal(rows[0].completed, true);
  assert.equal(rows[0].amount, 660.68);
  assert.equal(rows[0].scheduledAmount, 660.86);
  assert.deepEqual(rows[0].matchedTransactionIds, [98213]);
  const pending = { ...posted, id: 98212, date: "2026-12-07", amount: 660.86, pending: true };
  const full = buildPlanRows(plan, document, 63, { accounts, today, transactions: [pending, posted] });
  const purchase = full.find((row) => row.completionKey === "entry:cebu");
  assert.equal(purchase.completed, true);
  assert.equal(purchase.bankPending, undefined);
  assert.equal(full.filter((row) => row.completionKey === "entry:cebu").length, 1);
});

test("settled custom estimates retain their unique receipt ownership when another receipt has the final amount", () => {
  const { plan, document, accounts, today, posted } = postedCebuPurchaseFixture();
  const independent = { ...posted, id: 1, date: "2026-12-07", provider: "" };
  for (const transactions of [[independent, posted], [posted, independent]]) {
    const rows = buildPlanRows(plan, document, 63, { accounts, today, transactions });
    assert.equal(rows.find((row) => row.completionKey === "entry:cebu").transactionId, posted.id,
      "changing the estimate to its settled amount cannot give a second receipt ownership of the task");
    assert.equal(rows.find((row) => row.transactionId === independent.id).matchedForecast, undefined);
  }
  const exact = { ...independent, amount: 660.86 };
  const rows = buildPlanRows(plan, document, 63, { accounts, today, transactions: [posted, exact] });
  assert.equal(rows.find((row) => row.completionKey === "entry:cebu").transactionId, exact.id,
    "an existing exact manual receipt keeps priority over later approximate bank evidence");
  assert.equal(rows.find((row) => row.transactionId === posted.id).matchedForecast, undefined);
});

test("a unique pending bank merchant explains an unsettled custom card row without creating a posted transaction", () => {
  const fixture = pendingCardPurchaseFixture();
  const { document, accounts, today, pending } = fixture;
  const before = structuredClone(fixture);
  for (const includeTransactions of [true, false]) {
    const plan = { ...fixture.plan, includeTransactions };
    const baseline = buildPlanRows(plan, document, 63, { accounts, transactions: [], today });
    const rows = buildPlanRows(plan, document, 63, { accounts, transactions: [pending], today });
    assert.equal(rows.length, 1, "a pending import must not become an additional transaction row");
    assert.equal(rows[0].bankPending, true);
    assert.deepEqual(rows[0].pendingTransactionIds, [101]);
    assert.equal(rows[0].completed, false, "pending bank evidence is not posted completion");
    assert.equal(rows[0].completionSource, null);
    assert.equal(rows[0].recordedInAccounts, false);
    assert.equal(rows[0].pending, undefined, "bank status must not change the accounting pending flag");
    const { bankPending, bankPendingRemoved, pendingTransactionIds, pendingTransactions, pendingOriginalDate, recordedInAccounts, ...unchanged } = rows[0];
    assert.deepEqual(pendingTransactions, [pending]);
    assert.equal(pendingOriginalDate, "2026-11-20");
    assert.deepEqual(unchanged, baseline[0], "only bank-status metadata changes");
  }
  assert.deepEqual(fixture, before);
});

test("a legacy completed receipt matched to bank pending becomes one unsettled forecast without posted evidence", () => {
  const { plan, document, accounts, today, pending } = pendingCardPurchaseFixture();
  plan.completedRows = [{ rowId: "entry:openai", completedAt: "2026-11-20T12:00:00.000Z" }];
  const provisional = { id: 100, date: "2026-11-20", accountId: 2, amount: 20, currency: "USD", kind: "expense",
    merchant: "OpenAI", planId: "live", planRowId: "entry:openai", planGenerated: true, awaitingBankSync: true };
  const before = structuredClone({ plan, provisional, pending });
  const rows = buildPlanRows(plan, document, 63, { accounts, transactions: [pending, provisional], today });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, "entry:openai");
  assert.equal(rows[0].bankPending, true);
  assert.deepEqual(rows[0].pendingTransactionIds, [101]);
  assert.equal(rows[0].completed, false);
  assert.equal(rows[0].completionSource, null);
  assert.equal(rows[0].recordedInAccounts, false);
  assert.deepEqual(rows[0].matchedTransactionIds, [], "neither pending nor obsolete provisional IDs are posted evidence");
  assert.equal(rows[0].recordedTransactions, undefined);
  assert.deepEqual({ plan, provisional, pending }, before);
  const projection = buildAccountPlan(plan, document, 63, { accounts, rows, today });
  assert.equal(projection.rows[0].accountBalances[2], 21.99, "the pending purchase increases projected debt once from the bank's 1.99");
});

test("pending custom purchase matching rejects ambiguous, unrelated and mismatched bank evidence", () => {
  const { plan, document, accounts, today, pending } = pendingCardPurchaseFixture();
  const build = (transactions, chosen = plan) => buildPlanRows(chosen, document, 63, { accounts, transactions, today });
  for (const changed of [{ accountId: 1 }, { currency: "PHP" }, { kind: "income" }, { amount: 20.01 },
    { date: "2026-11-16" }, { date: "2026-11-23" }, { merchant: "Unrelated store" }, { provider: "" }, { pending: false }]) {
    assert.ok(build([{ ...pending, ...changed }]).every((row) => !row.bankPending), JSON.stringify(changed));
  }
  assert.ok(build([pending, { ...pending, id: 102 }]).every((row) => !row.bankPending), "two pending receipts cannot identify one purchase");
  const competing = { ...plan, entries: [...plan.entries, { ...plan.entries[0], id: "other-openai" }] };
  assert.ok(build([pending], competing).every((row) => !row.bankPending), "one pending receipt cannot identify two purchases");
  const generic = { ...plan, entries: [{ ...plan.entries[0], description: "Card payment" }] };
  assert.ok(build([{ ...pending, merchant: "Card payment" }], generic).every((row) => !row.bankPending), "generic text is insufficient merchant identity");
  assert.deepEqual(build([pending, { ...pending }])[0].pendingTransactionIds, [101], "duplicate payload references remain one receipt");
});

test("posted reconciliation removes the pending bank status and never applies both pending and posted imports", () => {
  const { plan, document, accounts, today, pending } = pendingCardPurchaseFixture();
  const posted = { ...pending, id: 102, date: "2026-11-21", pending: false,
    planId: "live", planRowId: "entry:openai", planGenerated: false, awaitingBankSync: false };
  const rows = buildPlanRows(plan, document, 63, { accounts, transactions: [pending, posted], today });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].bankPending, undefined);
  assert.equal(rows[0].pendingTransactionIds, undefined);
  assert.equal(rows[0].completed, true);
  assert.equal(rows[0].completionSource, "transaction");
  assert.deepEqual(rows[0].matchedTransactionIds, [102]);
  assert.equal(rows[0].amount, 20);
});

test("a lower posted replacement settles its pending purchase without adding a forecast remainder to the live payoff", () => {
  const { plan, document, accounts, today, pending } = pendingCardPurchaseFixture();
  accounts[1].nativeCurrentBalance = 21.79;
  plan.entries.push({ id: "pay", date: "2026-11-25", description: "Pay full card", kind: "transfer", amount: 0,
    amountMode: "cardBalance", currency: "USD", fromAccountId: 1, toAccountId: 2 });
  const posted = { ...pending, id: 102, date: "2026-11-21", amount: 19.8, pending: false,
    planId: "live", planRowId: "entry:openai", awaitingBankSync: false };
  for (const lineage of [{ pendingExternalId: "authorization" }, { bankPendingSettled: true }]) {
    for (const startDate of ["2026-11-20", today]) {
      const chosen = { ...plan, startDate };
      const rows = buildPlanRows(chosen, document, 63, { accounts, transactions: [{ ...posted, ...lineage }], today });
      assert.equal(rows.find((row) => row.entryId === "pay").amount, 21.79);
      assert.ok(rows.every((row) => !row.bankPending));
      const projection = buildAccountPlan(chosen, document, 63, { accounts, rows, today });
      assert.deepEqual([projection.rows.at(-1).accountBalances[1], projection.rows.at(-1).accountBalances[2]], [978.21, 0]);
      if (startDate === "2026-11-20") {
        const completed = rows.find((row) => row.completionKey === "entry:openai");
        assert.equal(completed.amount, 19.8);
        assert.equal(completed.completed, true);
        assert.deepEqual(completed.matchedTransactionIds, [102]);
        assert.equal(rows.filter((row) => row.completionKey === "entry:openai").length, 1);
      }
    }
  }
  const partial = buildPlanRows(plan, document, 63, { accounts, transactions: [posted], today });
  assert.equal(partial.find((row) => row.entryId === "pay").amount, 21.99,
    "ordinary exact-source manual partial receipts retain their existing unpaid remainder without pending lineage");
});

test("past pending purchases carry into future-only views and increase live card payments exactly once", () => {
  const { plan, document, accounts, today, pending } = pendingCardPurchaseFixture();
  plan.completedRows = [{ rowId: "entry:openai", completedAt: "2026-11-20T12:00:00.000Z" }];
  plan.entries.push({ id: "pay", date: "2026-11-25", description: "Pay full card", kind: "transfer", amount: 0,
    amountMode: "cardBalance", currency: "USD", fromAccountId: 1, toAccountId: 2 });
  const before = structuredClone({ plan, document, accounts, pending });
  for (const startDate of ["2026-11-20", today, "2026-11-24"]) {
    const chosen = { ...plan, startDate };
    const rows = buildPlanRows(chosen, document, 63, { accounts, transactions: [pending], today });
    const purchase = rows.find((row) => row.bankPending);
    assert.equal(purchase.id, "entry:openai");
    assert.equal(purchase.pendingOriginalDate, "2026-11-20");
    assert.equal(purchase.date, startDate);
    assert.equal(Boolean(purchase.carriedPending), startDate !== "2026-11-20");
    assert.equal(rows.find((row) => row.entryId === "pay").amount, 21.99);
    const projected = buildAccountPlan(chosen, document, 63, { accounts, rows, today });
    assert.deepEqual([projected.rows.at(-1).accountBalances[1], projected.rows.at(-1).accountBalances[2]], [978.01, 0]);
  }
  assert.deepEqual({ plan, document, accounts, pending }, before);
});

test("pending card purchases enter the next estimated statement consistently across historical and future views", () => {
  const { plan, document, accounts, today, pending } = pendingCardPurchaseFixture();
  plan.endDate = "2026-12-30";
  plan.entries.push({ id: "pay", date: "2026-12-30", description: "Pay full card", kind: "transfer", amount: 0,
    amountMode: "cardBalance", currency: "USD", fromAccountId: 1, toAccountId: 2 });
  accounts[1] = { ...accounts[1], creditCardDueStatus: "current", creditCardAutopayEnabled: true, creditCardAutopayDaysBeforeDue: 7,
    creditCardDue: { statementBalance: 1.99, dueDate: "2026-12-05", lastStatementDate: "2026-11-10" } };
  for (const startDate of ["2026-11-20", today]) {
    const chosen = { ...plan, startDate };
    const rows = buildPlanRows(chosen, document, 63, { accounts, transactions: [pending], today });
    assert.deepEqual(rows.filter((row) => row.source === "creditCardDue").map((row) => [row.date, row.amount, Boolean(row.estimated)]), [
      ["2026-11-28", 1.99, false], ["2026-12-29", 20, true],
    ]);
    assert.equal(rows.find((row) => row.entryId === "pay").amount, 0);
    const projection = buildAccountPlan(chosen, document, 63, { accounts, rows, today });
    assert.deepEqual([projection.rows.at(-1).accountBalances[1], projection.rows.at(-1).accountBalances[2]], [978.01, 0]);
  }
});

test("pending evidence carries only its actual recurring occurrence into a future-only view", () => {
  const { plan, document, accounts, today, pending } = pendingCardPurchaseFixture();
  plan.entries[0] = { ...plan.entries[0], date: "2026-10-20", recurrence: "monthly" };
  plan.completedRows = [{ rowId: "entry:openai:2026-11-20", completedAt: "2026-11-20T12:00:00.000Z" }];
  const rows = buildPlanRows({ ...plan, startDate: today }, document, 63, { accounts, transactions: [pending], today });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, "entry:openai:2026-11-20");
  assert.equal(rows[0].date, today);
  assert.equal(rows[0].pendingOriginalDate, "2026-11-20");
  assert.equal(rows[0].carriedPending, true);
  assert.equal(rows[0].completed, false);
  plan.rowOverrides = [{ rowId: "entry:openai:2026-11-20", date: "2026-11-21", amount: 20, description: "OpenAI" }];
  const overridden = buildPlanRows({ ...plan, startDate: today }, document, 63, { accounts, transactions: [pending], today });
  assert.equal(overridden.length, 1, "pending reconstruction and a saved override cannot create the same occurrence twice");
  assert.equal(overridden[0].bankPending, true);
  assert.equal(overridden[0].id, "entry:openai:2026-11-20");
  assert.equal(overridden[0].pendingOriginalDate, "2026-11-21");
});

test("source-linked pending evidence preserves identity across bank updates without claiming another matching custom entry", () => {
  const { plan, document, accounts, today, pending } = pendingCardPurchaseFixture();
  plan.entries.push({ ...plan.entries[0], id: "other-openai" });
  const linked = { ...pending, planId: "live", planRowId: "entry:openai", amount: 22,
    merchant: "Updated bank merchant", date: "2026-11-18" };
  const rows = buildPlanRows(plan, document, 63, { accounts, transactions: [linked], today });
  assert.equal(rows.filter((row) => row.bankPending).length, 1);
  const matched = rows.find((row) => row.bankPending);
  assert.equal(matched.id, "entry:openai");
  assert.equal(matched.amount, 22, "known source identity follows the bank's revised native pending amount");
  assert.equal(rows.find((row) => row.entryId === "other-openai").bankPending, undefined);
  const identified = { ...pending, planId: "live", planRowId: "entry:openai" };
  const concurrent = buildPlanRows(plan, document, 63, { accounts, transactions: [identified, { ...pending, id: 102 }], today });
  assert.deepEqual(concurrent.filter((row) => row.bankPending).map((row) => [row.id, row.pendingTransactionIds]), [
    ["entry:openai", [101]], ["entry:other-openai", [102]],
  ], "an existing source owner stays reserved before remaining merchant candidates are considered");
  const foreign = buildPlanRows(plan, document, 63, { accounts, transactions: [{ ...linked, planId: "other-plan" }], today });
  assert.ok(foreign.every((row) => !row.bankPending), "an existing different plan association cannot be claimed by merchant fallback");
});

test("a removed pending source stays unresolved without claiming bank evidence or increasing a future payment", () => {
  const { plan, document, accounts, today, pending } = pendingCardPurchaseFixture();
  plan.completedRows = [{ rowId: "entry:openai", completedAt: "2026-11-20T12:00:00.000Z" }];
  plan.entries.push({ id: "pay", date: "2026-11-25", description: "Pay full card", kind: "transfer", amount: 0,
    amountMode: "cardBalance", currency: "USD", fromAccountId: 1, toAccountId: 2 });
  const removed = { ...pending, provider: "", planId: "live", planRowId: "entry:openai", bankPendingRemoved: true };
  const rows = buildPlanRows(plan, document, 63, { accounts, transactions: [removed], today });
  const unresolved = rows.find((row) => row.entryId === "openai");
  assert.equal(unresolved.bankPending, false);
  assert.equal(unresolved.bankPendingRemoved, true);
  assert.equal(unresolved.completed, false);
  assert.deepEqual(unresolved.pendingTransactionIds, []);
  assert.deepEqual(unresolved.matchedTransactionIds, []);
  assert.equal(rows.find((row) => row.entryId === "pay").amount, 1.99);
  const future = buildPlanRows({ ...plan, startDate: today }, document, 63, { accounts, transactions: [removed], today });
  assert.equal(future.some((row) => row.entryId === "openai"), false, "a removed past authorization is not carried into future projections");
  assert.equal(future.find((row) => row.entryId === "pay").amount, 1.99);
});

test("savings completion requires both assigned posted transfer legs once, rather than an equal amount", () => {
  const doc = { salary: { amount: 0, currency: "USD", payFrequency: "semimonthly", firstPayDate: "2026-11-02", accountId: 1 }, bills: [],
    allocations: [{ id: "saving", name: "Savings", kind: "savings", amount: 500, currency: "USD", sourceAccountId: 1, accountId: 2 }] };
  const plan = { startDate: "2026-11-02", endDate: "2026-11-02", openingUsd: 1000, openingPhp: 0, includeIncome: false, entries: [] };
  const debit = { id: 10, date: "2026-11-02", amount: 500, currency: "USD", kind: "expense", accountId: 1, category: "Transfer" };
  const credit = { id: 11, date: "2026-11-02", amount: 500, currency: "USD", kind: "income", accountId: 2, category: "Transfer" };
  const allocation = (transactions) => buildPlanRows(plan, doc, 63, { today: "2026-11-02", transactions }).find((row) => row.source === "allocation");
  assert.equal(allocation([debit]).completed, false);
  assert.equal(allocation([debit, { ...credit, accountId: 3 }]).completed, false);
  assert.equal(allocation([debit, { ...credit, pending: true }]).completed, false);
  assert.equal(allocation([debit, { ...credit, category: "Salary" }]).completed, false);
  assert.equal(allocation([debit, credit]).completed, true);
  assert.deepEqual(allocation([debit, credit]).matchedTransactionIds, [10, 11]);
  doc.allocations.push({ ...doc.allocations[0], id: "second" });
  const rows = buildPlanRows(plan, doc, 63, { today: "2026-11-02", transactions: [debit, credit] }).filter((row) => row.source === "allocation");
  assert.equal(rows.filter((row) => row.completed).length, 1);
});

test("historical conversion balances suppress each selected live account independently", () => {
  const plan = { startDate: "2026-11-01", endDate: "2026-11-01", openingUsd: 0, openingPhp: 0, includeIncome: false,
    completedRows: [{ rowId: "entry:convert", completedAt: "2026-11-01T00:00:00.000Z" }],
    startingAccounts: [{ accountId: 1, percentage: 100 }], entries: [
      { id: "convert", date: "2026-11-01", kind: "conversion", description: "Convert", amount: 10, currency: "USD", fromAccountId: 1, toAccountId: 2 },
    ] };
  const doc = { salary: {}, bills: [], allocations: [] };
  const accounts = [{ id: 1, currency: "USD", nativeCurrentBalance: 90 }, { id: 2, currency: "PHP", nativeCurrentBalance: 630 }];
  let row = buildPlanRows(plan, doc, 63, { accounts, today: "2026-11-02" })[0];
  assert.equal(row.balanceUsd, 90);
  assert.equal(row.balancePhp, 630);
  assert.equal(row.usd, -10);
  plan.startingAccounts = [{ accountId: 2, percentage: 100 }];
  row = buildPlanRows(plan, doc, 63, { accounts, today: "2026-11-02" })[0];
  assert.equal(row.balanceUsd, -10);
  assert.equal(row.balancePhp, 630);
});

test("historical live-account reserve tasks do not increase the current earmark a second time", () => {
  const doc = { salary: { amount: 0, currency: "USD", payFrequency: "semimonthly", firstPayDate: "2026-11-01", accountId: 1 },
    bills: [{ id: "annual", name: "Annual", amount: 100, savedAmount: 20, cadence: "annual", dueDay: 28, dueMonths: [11], currency: "USD", reserveAccountId: 2, sourceAccountId: 1 }], allocations: [] };
  const plan = { startDate: "2026-11-01", endDate: "2026-11-01", openingUsd: 0, openingPhp: 0, includeIncome: false,
    completedRows: [{ rowId: "reserve:USD:2026-11-01", completedAt: "2026-11-01T00:00:00.000Z" }],
    startingAccounts: [{ accountId: 1, percentage: 100 }], entries: [] };
  const accounts = [{ id: 1, currency: "USD", nativeCurrentBalance: 100 }];
  const row = buildPlanRows(plan, doc, 63, { accounts, today: "2026-11-02" })[0];
  assert.equal(row.source, "reserve");
  assert.equal(row.reflectedInStartingBalance, true);
  assert.equal(row.balanceUsd, 100);
  assert.equal(row.reserveUsd, 20);
  assert.equal(row.reserveAppliedUsd, 0);
});

test("a same-account savings earmark requires manual completion without a bank transfer", () => {
  const doc = { salary: { amount: 0, currency: "USD", payFrequency: "semimonthly", firstPayDate: "2026-11-02", accountId: 1 }, bills: [],
    allocations: [{ id: "saving", name: "Savings", kind: "savings", amount: 500, currency: "USD", sourceAccountId: 1, accountId: 1 }] };
  const plan = { startDate: "2026-11-02", endDate: "2026-11-02", openingUsd: 1000, openingPhp: 0, includeIncome: false, entries: [] };
  const transactions = [{ id: 1, date: "2026-11-02", amount: 500, kind: "income", currency: "USD", accountId: 1, category: "Transfer" }];
  const row = buildPlanRows(plan, doc, 63, { today: "2026-11-02", transactions }).find((row) => row.source === "allocation");
  assert.equal(row.completed, false);
});

test("posted conversion legs complete the task and change native running totals only once", () => {
  const doc = { salary: {}, bills: [], allocations: [] };
  const plan = { startDate: "2026-11-02", endDate: "2026-11-02", openingUsd: 100, openingPhp: 0, includeIncome: false, entries: [
    { id: "convert", date: "2026-11-02", description: "Convert", kind: "conversion", amount: 10, currency: "USD", fromAccountId: 1, toAccountId: 2 },
  ] };
  const transactions = [
    { id: 1, date: "2026-11-02", kind: "expense", amount: 10, currency: "USD", category: "Transfer", accountId: 1 },
    { id: 2, date: "2026-11-02", kind: "income", amount: 630, currency: "PHP", category: "Transfer", accountId: 2 },
  ];
  const rows = buildPlanRows(plan, doc, 63, { today: "2026-11-02", transactions });
  const task = rows.find((row) => row.source === "manual");
  assert.equal(task.completed, true);
  assert.equal(task.reflectedInRecordedTransactions, true);
  assert.equal(rows.at(-1).balanceUsd, 90);
  assert.equal(rows.at(-1).balancePhp, 630);
  assert.deepEqual(task.matchedTransactionIds, [1, 2]);
});

test("posted named expense allocation completion uses the real expense once", () => {
  const doc = { salary: { amount: 0, currency: "USD", payFrequency: "semimonthly", firstPayDate: "2026-11-02" }, bills: [],
    allocations: [{ id: "groceries", name: "Groceries", kind: "expense", amount: 50, currency: "USD", accountId: 1 }] };
  const plan = { startDate: "2026-11-02", endDate: "2026-11-02", openingUsd: 100, openingPhp: 0, includeIncome: false, entries: [] };
  const transactions = [{ id: 1, date: "2026-11-02", kind: "expense", amount: 50, currency: "USD", merchant: "Groceries", accountId: 1 }];
  const rows = buildPlanRows(plan, doc, 63, { today: "2026-11-02", transactions });
  const allocation = rows.find((row) => row.source === "allocation");
  assert.equal(allocation.completed, true);
  assert.equal(allocation.reflectedInRecordedTransactions, true);
  assert.equal(rows.at(-1).balanceUsd, 50);
  const unrelated = buildPlanRows(plan, doc, 63, { today: "2026-11-02", transactions: [{ ...transactions[0], merchant: "Other purchase" }] });
  assert.equal(unrelated.find((row) => row.source === "allocation").completed, false);
});

test("excluding recorded cash flows still checks posted bill completion without changing the forecast ledger", () => {
  const doc = { salary: {}, bills: [
    { id: "google", name: "Google", amount: 20, currency: "USD", cadence: "monthly", dueDay: 2, accountId: 1 },
  ], allocations: [] };
  const plan = { startDate: "2026-11-01", endDate: "2026-11-03", openingUsd: 100, openingPhp: 0,
    includeIncome: false, includeTransactions: false, entries: [] };
  const actual = { id: 8, date: "2026-11-02", amount: 20, currency: "USD", kind: "expense", merchant: "Google", accountId: 1 };
  const before = buildPlanRows(plan, doc, 63, { today: "2026-11-02" });
  const rows = buildPlanRows(plan, doc, 63, { today: "2026-11-02", transactions: [actual] });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, "bill:google:2026-11-02");
  assert.equal(rows[0].completed, true);
  assert.equal(rows[0].completionSource, "transaction");
  assert.deepEqual(rows[0].matchedTransactionIds, [8]);
  assert.equal(rows[0].balanceUsd, before[0].balanceUsd);
  assert.equal(rows[0].usd, -20);
  for (const changed of [{ ...actual, pending: true }, { ...actual, accountId: 2 }, { ...actual, date: "2026-11-03" }]) {
    const changedRows = buildPlanRows(plan, doc, 63, { today: "2026-11-02", transactions: [changed] });
    assert.equal(changedRows[0].completed, false);
    assert.equal(changedRows[0].balanceUsd, 80);
  }
});

test("completion-only conversion matches keep all hypothetical forecast amounts", () => {
  const doc = { salary: {}, bills: [], allocations: [] };
  const plan = { startDate: "2026-11-02", endDate: "2026-11-02", openingUsd: 100, openingPhp: 0, includeIncome: false, includeTransactions: false, entries: [
    { id: "convert", date: "2026-11-02", description: "Convert", kind: "conversion", amount: 10, currency: "USD", fromAccountId: 1, toAccountId: 2 },
  ] };
  const transactions = [
    { id: 1, date: "2026-11-02", kind: "expense", amount: 10, currency: "USD", category: "Transfer", accountId: 1 },
    { id: 2, date: "2026-11-02", kind: "income", amount: 630, currency: "PHP", category: "Transfer", accountId: 2 },
  ];
  const rows = buildPlanRows(plan, doc, 63, { today: "2026-11-02", transactions });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].completed, true);
  assert.equal(rows[0].balanceUsd, 90);
  assert.equal(rows[0].balancePhp, 630);
  assert.equal(rows[0].reflectedInRecordedTransactions, undefined);
});

const salary = {
  amount: 2000,
  currency: "USD",
  payFrequency: "semimonthly",
  firstPayDate: "2026-11-06",
};
const monthly = (id, amount, currency = "USD", dueDay = 18) => ({
  id,
  name: id,
  amount,
  currency,
  cadence: "monthly",
  dueDay,
  dueMonths: [],
});
const annual = (id, amount, currency = "USD", dueDay = 9, dueMonths = [9]) => ({
  id,
  name: id,
  amount,
  currency,
  cadence: "annual",
  dueDay,
  dueMonths,
});

const payday = (id, amount, currency = "USD") => ({
  id,
  name: id,
  amount,
  currency,
  cadence: "payday",
  dueDay: null,
  dueDays: [],
  dueMonths: [],
});

test("payday bills follow the salary anchor with their full native amount on every paycheck", () => {
  const anchored = {
    ...salary,
    firstPayDate: "2026-10-23",
    payFrequency: "biweekly",
  };
  const house = {
    ...payday("House", 19000, "PHP"),
    dueDay: 14,
    dueDays: [14, 28],
    dueMonths: [11],
  };
  assert.deepEqual(billDueDays(house), []);
  assert.deepEqual(
    billOccurrences(house, "2026-11-01", "2026-11-30", anchored),
    [
      { date: "2026-11-06", amount: 19000, currency: "PHP", billId: "House" },
      { date: "2026-11-20", amount: 19000, currency: "PHP", billId: "House" },
    ],
  );
  assert.deepEqual(
    billOccurrences(house, "2026-10-01", "2026-11-10", anchored).map(
      (row) => row.date,
    ),
    ["2026-10-23", "2026-11-06"],
  );
  assert.deepEqual(
    billOccurrences(house, "2026-10-01", "2026-10-22", anchored),
    [],
  );
});

test("biweekly payday bills include three-paycheck months and keep fourteen-day dates in February", () => {
  const anchored = {
    ...salary,
    firstPayDate: "2026-10-23",
    payFrequency: "biweekly",
  };
  const bill = payday("House", 19000, "PHP");
  const january = billOccurrences(bill, "2027-01-01", "2027-01-31", anchored);
  assert.deepEqual(
    january.map((row) => row.date),
    ["2027-01-01", "2027-01-15", "2027-01-29"],
  );
  assert.equal(
    january.reduce((total, row) => total + row.amount, 0),
    57000,
  );
  assert.deepEqual(
    billOccurrences(bill, "2027-02-01", "2027-02-28", anchored).map(
      (row) => row.date,
    ),
    ["2027-02-12", "2027-02-26"],
  );
});

test("payday bills regenerate when the salary frequency or first payday changes", () => {
  const bill = payday("Payday fee", 25.01);
  const anchored = {
    ...salary,
    firstPayDate: "2026-10-23",
    payFrequency: "biweekly",
  };
  const range = ["2026-11-01", "2026-11-30"];
  assert.deepEqual(
    billOccurrences(bill, ...range, anchored).map((row) => row.date),
    ["2026-11-06", "2026-11-20"],
  );
  assert.deepEqual(
    billOccurrences(bill, ...range, {
      ...anchored,
      payFrequency: "semimonthly",
    }).map((row) => row.date),
    ["2026-11-08", "2026-11-23"],
  );
  assert.deepEqual(
    billOccurrences(bill, ...range, {
      ...anchored,
      firstPayDate: "2026-10-30",
    }).map((row) => row.date),
    ["2026-11-13", "2026-11-27"],
  );
  assert.deepEqual(
    billOccurrences(bill, "2027-02-01", "2027-02-28", {
      ...salary,
      firstPayDate: "2027-01-31",
    }).map((row) => row.date),
    ["2027-02-16", "2027-02-28"],
  );
});

test("payday bills need a valid salary schedule and date range", () => {
  const bill = payday("House", 19000, "PHP");
  for (const schedule of [
    undefined,
    null,
    {},
    { ...salary, firstPayDate: "2026-02-30" },
    { ...salary, payFrequency: "weekly" },
  ]) {
    assert.deepEqual(
      billOccurrences(bill, "2026-11-01", "2026-11-30", schedule),
      [],
    );
  }
  for (const range of [
    ["bad", "2026-11-30"],
    ["2026-11-30", "2026-11-01"],
  ]) {
    assert.deepEqual(billOccurrences(bill, ...range, salary), []);
  }
});

test("payday summaries use native per-pay amounts and monthly averages without double counting", () => {
  const document = {
    salary: { ...salary, amount: 2600, payFrequency: "biweekly" },
    bills: [
      monthly("Monthly USD", 26),
      monthly("Monthly PHP", 1300, "PHP"),
      payday("Payday USD", 125.01),
      payday("House", 19000.03, "PHP"),
      annual("Annual", 260, "USD", null),
    ],
    allocations: [],
  };
  const summary = getSummary(document, 50);
  assert.equal(summary.monthlyBillsUsd, 26);
  assert.equal(summary.monthlyBillsPhp, 1300);
  assert.equal(summary.paydayBillsUsd, 125.01);
  assert.equal(summary.paydayBillsPhp, 19000.03);
  assert.equal(summary.paydayMonthlyUsd, 270.86);
  assert.equal(summary.paydayMonthlyPhp, 41166.73);
  assert.equal(summary.billsUsd, 296.86);
  assert.equal(summary.billsPhp, 42466.73);
  assert.equal(summary.billsUsdPerPeriod, 137.01);
  assert.equal(summary.billsPhpPerPeriod, 19600.03);
  assert.equal(summary.annualPerPeriodUsd, 10);
  assert.equal(summary.remainingPerPeriodUsd, 660.99);
  assert.equal(summary.monthlyCommitmentsUsd, 1167.86);
  const twiceMonthly = getSummary(
    {
      ...document,
      salary: { ...document.salary, payFrequency: "semimonthly" },
    },
    50,
  );
  assert.equal(twiceMonthly.paydayBillsPhp, 19000.03);
  assert.equal(twiceMonthly.paydayMonthlyPhp, 38000.06);
  assert.equal(twiceMonthly.billsUsdPerPeriod, 138.01);
  assert.equal(twiceMonthly.billsPhpPerPeriod, 19650.03);
});

test("per-pay bill cents are added directly rather than recovered from rounded monthly equivalents", () => {
  const summary = getSummary(
    {
      salary: { ...salary, payFrequency: "biweekly" },
      bills: [
        monthly("Monthly USD", 0.01),
        monthly("Monthly PHP", 0.01, "PHP"),
        payday("Payday USD", 0.04),
        payday("Payday PHP", 0.04, "PHP"),
      ],
      allocations: [],
    },
    63,
  );
  assert.equal(summary.billsUsd, 0.1);
  assert.equal(summary.billsPhp, 0.1);
  assert.equal(summary.billsUsdPerPeriod, 0.04);
  assert.equal(summary.billsPhpPerPeriod, 0.04);
  assert.notEqual(
    summary.billsUsdPerPeriod,
    Math.round(((summary.billsUsd * 12) / 26) * 100) / 100,
  );
});

test("budget plans include payday bills even when forecast salary is switched off", () => {
  const document = {
    salary: {
      ...salary,
      amount: 2600,
      firstPayDate: "2026-10-23",
      payFrequency: "biweekly",
    },
    bills: [
      monthly("Internet", 100, "USD", 10),
      payday("House", 19000, "PHP"),
      payday("Payday fee", 5.25),
    ],
    allocations: [],
  };
  const plan = {
    startDate: "2026-11-01",
    endDate: "2026-11-30",
    openingUsd: 1000,
    openingPhp: 50000,
    includeIncome: false,
    includeAnnualReserve: false,
    includeAllocations: false,
    entries: [],
  };
  const before = JSON.stringify({ document, plan });
  const rows = buildPlanRows(plan, document, 63);
  assert.equal(rows.length, 5);
  assert.equal(rows.filter((row) => row.source === "salary").length, 0);
  assert.deepEqual(
    rows
      .filter((row) => row.billId === "House")
      .map((row) => [row.date, row.php]),
    [
      ["2026-11-06", -19000],
      ["2026-11-20", -19000],
    ],
  );
  assert.deepEqual(
    rows.filter((row) => row.billId === "Payday fee").map((row) => row.usd),
    [-5.25, -5.25],
  );
  assert.equal(rows.at(-1).balanceUsd, 889.5);
  assert.equal(rows.at(-1).balancePhp, 12000);
  assert.equal(JSON.stringify({ document, plan }), before);
  const withIncome = buildPlanRows(
    { ...plan, includeIncome: true },
    document,
    63,
  );
  assert.equal(withIncome.filter((row) => row.source === "salary").length, 2);
  assert.equal(withIncome.filter((row) => row.source === "bill").length, 5);
  assert.equal(withIncome[0].source, "salary");
});

test("posted payday bill payments replace one forecast without moving other bills to a bank posting date", () => {
  const document = {
    salary: {
      ...salary,
      amount: 2600,
      firstPayDate: "2026-10-23",
      payFrequency: "biweekly",
    },
    bills: [payday("House", 19000, "PHP"), payday("Payday fee", 5.25)],
    allocations: [],
  };
  const plan = {
    startDate: "2026-11-01",
    endDate: "2026-11-30",
    openingUsd: 0,
    openingPhp: 50000,
    includeIncome: true,
    includeAnnualReserve: false,
    includeAllocations: false,
    entries: [],
  };
  const transactions = [
    {
      id: 1,
      date: "2026-11-05",
      kind: "income",
      merchant: "Salary payroll",
      amount: 1200,
      currency: "USD",
    },
    {
      id: 2,
      date: "2026-11-07",
      kind: "expense",
      merchant: "House",
      amount: 19000,
      currency: "PHP",
    },
  ];
  const rows = buildPlanRows(plan, document, 63, { transactions });
  const house = rows.filter((row) => row.billId === "House");
  assert.equal(house.length, 2);
  assert.equal(house[0].source, "transaction");
  assert.equal(house[0].date, "2026-11-07");
  assert.equal(house[0].scheduledDate, "2026-11-06");
  assert.equal(house[0].php, -19000);
  assert.equal(house[1].date, "2026-11-20");
  assert.deepEqual(
    rows.filter((row) => row.billId === "Payday fee").map((row) => row.date),
    ["2026-11-06", "2026-11-20"],
  );
  assert.equal(
    rows.filter((row) => row.source === "transaction" && row.kind === "income")
      .length,
    1,
  );
  assert.equal(rows.filter((row) => row.source === "salary").length, 1);
});

test("monthly and pay-period summaries reserve annual bills exactly once", () => {
  const document = {
    salary,
    bills: [
      monthly("US bills", 62),
      monthly("PH bills", 4200, "PHP"),
      annual("Microsoft", 100),
      annual("Domain", 20),
      annual("Car", 500, "USD", 9, [3, 9]),
      annual("Venture X", 395),
    ],
    allocations: [{ amount: 500, currency: "USD", kind: "savings" }],
  };
  const summary = getSummary(document, 63);
  assert.equal(summary.monthlyUsd, 2000);
  assert.equal(summary.monthlyPhp, 126000);
  assert.equal(summary.annualUsd, 1015);
  assert.equal(summary.annualMonthlyUsd, 104.64);
  assert.equal(summary.billsUsdPerPeriod, 31);
  assert.equal(summary.billsPhpPerPeriod, 2100);
  assert.equal(summary.billsPhpPerPeriodUsd, 33.33);
  assert.equal(summary.annualPerPeriodUsd, 52.32);
  assert.equal(summary.remainingPerPeriodUsd, 883.35);
  assert.equal(summary.unallocatedPerPeriodUsd, 383.35);
  assert.equal(summary.monthlyCommitmentsUsd, 233.31);
});

test("true biweekly pay annualizes income and expenses over 26 periods", () => {
  const document = {
    salary: { ...salary, payFrequency: "biweekly" },
    bills: [monthly("Bills", 260), annual("Annual", 260, "USD", null)],
    allocations: [],
  };
  const summary = getSummary(document, 63);
  assert.equal(summary.payPeriods, 26);
  assert.equal(summary.incomePerPeriodUsd, 923.08);
  assert.equal(summary.billsUsdPerPeriod, 120);
  assert.equal(summary.annualPerPeriodUsd, 10);
  assert.equal(summary.remainingPerPeriodUsd, 793.08);
});

test("PHP salary and allocations keep native currency and convert once", () => {
  const summary = getSummary(
    {
      salary: { ...salary, amount: 126000, currency: "PHP" },
      bills: [annual("PHP annual", 6300, "PHP")],
      allocations: [{ amount: 6300, currency: "PHP" }],
    },
    63,
  );
  assert.equal(summary.monthlyUsd, 2000);
  assert.equal(summary.monthlyPhp, 126000);
  assert.equal(summary.annualUsd, 100);
  assert.equal(summary.allocationsPerPeriodUsd, 100);
});

test("PHP summary totals preserve native cents instead of round-tripping rounded USD", () => {
  const summary = getSummary(
    {
      salary: { ...salary, amount: 1000.01, currency: "PHP" },
      bills: [
        monthly("PHP monthly", 169.01, "PHP"),
        monthly("USD monthly", 2),
        annual("PHP annual", 1015.01, "PHP"),
        annual("USD annual", 20),
      ],
      allocations: [],
    },
    63,
  );
  assert.equal(summary.annualPhp, 2275.01);
  assert.equal(summary.annualMonthlyPhp, 217.64);
  assert.equal(summary.monthlyCommitmentsPhp, 512.65);
  assert.equal(summary.monthlyRemainingPhp, 487.36);
  assert.notEqual(
    summary.annualPhp,
    convert(summary.annualUsd, "USD", "PHP", 63),
  );
});

test("annual funding follows saved balances without changing the bill or calendar target", () => {
  const bill = {
    ...annual("Venture X", 395, "USD", 28, [11]),
    savedAmount: 100,
  };
  const before = JSON.stringify(bill);
  const {
    amount,
    savedAmount,
    remainingAmount,
    monthlyAmount,
    perPeriodAmount,
    fullyFunded,
  } = getAnnualBillFunding(bill);
  assert.deepEqual(
    {
      amount,
      savedAmount,
      remainingAmount,
      monthlyAmount,
      perPeriodAmount,
      fullyFunded,
    },
    {
      amount: 395,
      savedAmount: 100,
      remainingAmount: 295,
      monthlyAmount: 24.58,
      perPeriodAmount: 11.35,
      fullyFunded: false,
    },
  );
  assert.equal(getAnnualBillFunding(bill, 24).perPeriodAmount, 12.29);
  for (const savedAmount of [395, 500]) {
    const funded = getAnnualBillFunding({ ...bill, savedAmount });
    assert.equal(funded.savedAmount, savedAmount);
    assert.equal(funded.remainingAmount, 0);
    assert.equal(funded.monthlyAmount, 0);
    assert.equal(funded.perPeriodAmount, 0);
    assert.equal(funded.fullyFunded, true);
    assert.deepEqual(
      annualSavingsTarget({ ...bill, savedAmount }, "2026-11-02"),
      annualSavingsTarget(bill, "2026-11-02"),
    );
  }
  assert.equal(JSON.stringify(bill), before);
});

test("annual funding sanitizes legacy values and excludes monthly savings", () => {
  for (const savedAmount of [
    undefined,
    -10,
    "invalid",
    Number.POSITIVE_INFINITY,
  ]) {
    assert.equal(
      getAnnualBillFunding({ ...annual("Legacy", 395), savedAmount })
        .remainingAmount,
      395,
    );
  }
  assert.equal(
    getAnnualBillFunding({
      ...annual("PHP", "6300.01", "PHP"),
      savedAmount: "1260.01",
    }).remainingAmount,
    5040,
  );
  assert.deepEqual(
    getAnnualBillFunding({ ...monthly("Monthly", 20), savedAmount: 10 }),
    getAnnualBillFunding(),
  );
  assert.equal(getAnnualBillFunding(annual("Invalid", -10)).amount, 0);
  assert.equal(
    getAnnualBillFunding(annual("Invalid", "invalid")).remainingAmount,
    0,
  );
  assert.equal(
    getAnnualBillFunding(annual("Fallback", 260), 0).perPeriodAmount,
    10,
  );
});

test("summary funding clamps each item before aggregating native USD and PHP balances", () => {
  const document = {
    salary: { ...salary, payFrequency: "biweekly" },
    bills: [
      { ...annual("Funded", 100), savedAmount: 250 },
      { ...annual("Venture X", 395), savedAmount: 100 },
      { ...annual("PHP", 6300.01, "PHP"), savedAmount: 1260.01 },
      { ...monthly("Monthly", 50), savedAmount: 999 },
    ],
    allocations: [{ amount: 100, currency: "USD" }],
  };
  const summary = getSummary(document, 63);
  assert.equal(summary.annualUsd, 595);
  assert.equal(summary.annualPhp, 37485.01);
  assert.equal(summary.annualSavedUsd, 370);
  assert.equal(summary.annualSavedPhp, 23310.01);
  assert.equal(summary.annualRemainingUsd, 375);
  assert.equal(summary.annualRemainingPhp, 23625);
  assert.equal(summary.annualMonthlyUsd, 36.94);
  assert.equal(summary.annualMonthlyPhp, 2327.16);
  assert.equal(summary.annualPerPeriodUsd, 17.05);
  assert.equal(summary.monthlyCommitmentsUsd, 86.94);
  assert.equal(summary.monthlyRemainingUsd, 1913.06);
  assert.equal(summary.remainingPerPeriodUsd, 882.95);
  assert.equal(summary.unallocatedPerPeriodUsd, 782.95);
});

test("changing saved annual money recomputes all funding-based summary metrics", () => {
  const document = {
    salary: { ...salary, payFrequency: "biweekly" },
    bills: [{ ...annual("Venture X", 395), savedAmount: 395 }],
    allocations: [{ amount: 500, currency: "USD" }],
  };
  const funded = getSummary(document, 63);
  assert.equal(funded.annualMonthlyUsd, 0);
  assert.equal(funded.annualMonthlyPhp, 0);
  assert.equal(funded.annualPerPeriodUsd, 0);
  assert.equal(funded.monthlyRemainingUsd, 2000);
  assert.equal(funded.unallocatedPerPeriodUsd, 423.08);
  document.bills[0].savedAmount = 100;
  const partial = getSummary(document, 63);
  assert.equal(partial.annualUsd, funded.annualUsd);
  assert.equal(partial.annualPhp, funded.annualPhp);
  assert.equal(partial.annualRemainingUsd, 295);
  assert.equal(partial.annualRemainingPhp, 18585);
  assert.equal(partial.annualMonthlyUsd, 29.06);
  assert.equal(partial.annualMonthlyPhp, 1830.78);
  assert.equal(partial.annualPerPeriodUsd, 13.41);
  assert.equal(partial.monthlyCommitmentsUsd, 29.06);
  assert.equal(partial.monthlyRemainingUsd, 1970.94);
  assert.equal(partial.remainingPerPeriodUsd, 909.67);
  assert.equal(partial.unallocatedPerPeriodUsd, 409.67);
});

test("monthly dates clamp to month end across leap years and year boundaries", () => {
  const bill = monthly("Month end", 10, "USD", 31);
  assert.deepEqual(
    billOccurrences(bill, "2024-01-31", "2024-03-31").map((row) => row.date),
    ["2024-01-31", "2024-02-29", "2024-03-31"],
  );
  assert.deepEqual(
    billOccurrences(bill, "2026-12-01", "2027-02-28").map((row) => row.date),
    ["2026-12-31", "2027-01-31", "2027-02-28"],
  );
  assert.deepEqual(
    billOccurrences({ ...bill, dueDay: null }, "2026-11-01", "2026-11-30"),
    [],
  );
});

test("annual installment rounding preserves total and deduplicates months", () => {
  const bill = annual("Installments", 100, "USD", 31, [9, 3, 6, 3]);
  const rows = billOccurrences(bill, "2026-01-01", "2026-12-31");
  assert.deepEqual(
    rows.map(({ date, amount }) => ({ date, amount })),
    [
      { date: "2026-03-31", amount: 33.33 },
      { date: "2026-06-30", amount: 33.33 },
      { date: "2026-09-30", amount: 33.34 },
    ],
  );
  assert.equal(
    rows.reduce((sum, row) => sum + Math.round(row.amount * 100), 0),
    10000,
  );
});

test("salary schedules respect first payday, range edges and leap dates", () => {
  assert.deepEqual(
    salaryOccurrences(salary, "2026-11-01", "2026-12-21").map(
      (row) => row.date,
    ),
    ["2026-11-06", "2026-11-21", "2026-12-06", "2026-12-21"],
  );
  assert.deepEqual(
    salaryOccurrences(
      { ...salary, firstPayDate: "2026-11-20" },
      "2026-11-01",
      "2026-12-31",
    ).map((row) => row.date),
    ["2026-11-20", "2026-12-05", "2026-12-20"],
  );
  assert.deepEqual(
    salaryOccurrences(
      { ...salary, firstPayDate: "2024-01-31" },
      "2024-02-01",
      "2024-02-29",
    ).map((row) => row.date),
    ["2024-02-16", "2024-02-29"],
  );
  const fortnightly = salaryOccurrences(
    { ...salary, payFrequency: "biweekly" },
    "2026-11-07",
    "2026-12-18",
  );
  assert.deepEqual(
    fortnightly.map((row) => row.date),
    ["2026-11-20", "2026-12-04", "2026-12-18"],
  );
  assert.equal(fortnightly[0].amount, 923.08);
});

test("budget ledger generates native bills and income with independent running balances", () => {
  const document = {
    salary,
    bills: [
      monthly("USD bill", 100, "USD", 6),
      monthly("PHP bill", 6300, "PHP", 6),
      annual("Annual", 200, "USD", 6, [3, 11]),
    ],
    allocations: [],
  };
  const plan = {
    startDate: "2026-11-01",
    endDate: "2026-11-06",
    openingUsd: 750,
    openingPhp: 0,
    includeIncome: true,
    entries: [
      {
        id: "fx",
        date: "2026-11-06",
        description: "Convert",
        kind: "conversion",
        amount: 100,
        currency: "USD",
      },
    ],
  };
  const rows = buildPlanRows(plan, document, 63);
  assert.equal(rows.length, 6);
  assert.equal(rows[0].source, "salary");
  assert.equal(rows[1].kind, "conversion");
  assert.equal(rows.at(-1).balanceUsd, 1450);
  assert.equal(rows.at(-1).balancePhp, 0);
  assert.equal(rows.filter((row) => row.source === "bill").length, 3);
  assert.equal(rows.filter((row) => row.source === "reserve").length, 1);
  assert.equal(rows.filter((row) => row.source === "reserveRelease").length, 0);
  assert.equal(rows.at(-1).reserveUsd, 0);
  assert.deepEqual(buildPlanRows(plan, document, 63), rows);
});

test("manual PHP conversions conserve value and negative balances stay visible", () => {
  const plan = {
    startDate: "2026-11-01",
    endDate: "2026-11-30",
    openingUsd: 0,
    openingPhp: 0,
    includeIncome: false,
    entries: [
      {
        id: "convert",
        date: "2026-11-06",
        description: "Convert PHP to USD",
        kind: "conversion",
        amount: 630,
        currency: "PHP",
      },
      {
        id: "expense",
        date: "2026-11-06",
        description: "Expense",
        kind: "expense",
        amount: 20,
        currency: "USD",
      },
      {
        id: "outside",
        date: "2026-12-01",
        description: "Outside range",
        kind: "income",
        amount: 1000,
        currency: "USD",
      },
    ],
  };
  const rows = buildPlanRows(plan, { salary, bills: [] }, 63);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].usd + rows[0].php / 63, 0);
  assert.equal(rows.at(-1).balanceUsd, -10);
  assert.equal(rows.at(-1).balancePhp, -630);
});

test("date helpers use New York calendar dates without DST drift", () => {
  assert.equal(localDate(new Date("2026-11-02T02:00:00Z")), "2026-11-01");
  assert.equal(addDays("2026-03-07", 2), "2026-03-09");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2026-02-30", 1), "");
  assert.equal(formatDate("2026-11-06"), "Nov 6");
  assert.equal(convert(100, "USD", "PHP", 63), 6300);
  assert.equal(convert(6300, "PHP", "USD", 63), 100);
});

test("monthly bills split the total across two dates and retain legacy single due dates", () => {
  const bill = { ...monthly("Rent", 100.01), dueDays: [20, 5, 20] };
  assert.deepEqual(billDueDays(bill), [5, 20]);
  assert.deepEqual(
    billOccurrences(bill, "2026-11-01", "2026-12-31").map(
      ({ date, amount }) => ({ date, amount }),
    ),
    [
      { date: "2026-11-05", amount: 50 },
      { date: "2026-11-20", amount: 50.01 },
      { date: "2026-12-05", amount: 50 },
      { date: "2026-12-20", amount: 50.01 },
    ],
  );
  assert.equal(
    billOccurrences(bill, "2026-11-10", "2026-11-25")[0].amount,
    50.01,
  );
  assert.deepEqual(billDueDays(monthly("Legacy", 10, "USD", 18)), [18]);
  assert.deepEqual(
    billOccurrences({ ...bill, dueDays: [] }, "2026-11-01", "2026-11-30"),
    [],
  );
  assert.equal(
    getSummary({ salary, bills: [bill], allocations: [] }, 63).billsUsd,
    100.01,
  );
});

test("two monthly dates clamped to the same short-month day preserve the monthly total", () => {
  const bill = { ...monthly("Month end split", 101.01), dueDays: [30, 31] };
  assert.deepEqual(billOccurrences(bill, "2028-02-01", "2028-02-29"), [
    { date: "2028-02-29", amount: 101.01, currency: "USD", billId: bill.id },
  ]);
  assert.equal(
    billOccurrences(bill, "2026-04-01", "2026-04-30")[0].amount,
    101.01,
  );
});

test("annual savings targets progress between renewal dates and are fully funded on the due date", () => {
  const bill = annual("Renewal", 120, "USD", 1, [1]);
  assert.deepEqual(annualSavingsTarget(bill, "2026-01-01"), {
    target: 120,
    currency: "USD",
    cycleStart: "2025-01-01",
    nextDueDate: "2026-01-01",
    installmentAmount: 120,
    progress: 1,
    needsDate: false,
  });
  assert.equal(annualSavingsTarget(bill, "2026-01-02").target, 0.33);
  const afterSeptember = annualSavingsTarget(
    annual("Microsoft", 100),
    "2026-11-02",
  );
  assert.equal(afterSeptember.target, 14.79);
  assert.equal(afterSeptember.cycleStart, "2026-09-09");
  assert.equal(afterSeptember.nextDueDate, "2027-09-09");
});

test("annual target cycles handle leap dates, installment pennies and missing due dates", () => {
  const leap = annual("Leap renewal", 366, "PHP", 29, [2]);
  assert.equal(annualSavingsTarget(leap, "2024-02-28").target, 365);
  assert.equal(annualSavingsTarget(leap, "2024-02-29").target, 366);
  assert.equal(annualSavingsTarget(leap, "2024-03-01").target, 1);
  const installments = annual("Three installments", 100, "USD", 31, [3, 6, 9]);
  assert.equal(annualSavingsTarget(installments, "2026-09-30").target, 33.34);
  assert.equal(annualSavingsTarget(installments, "2026-12-30").target, 16.67);
  const unknown = annualSavingsTarget({ ...leap, dueDay: null }, "2026-11-02");
  assert.equal(unknown.needsDate, true);
  assert.equal(unknown.target, null);
  assert.equal(unknown.nextDueDate, null);
});

test("October 23 anchored biweekly pay stays on Fridays across November DST", () => {
  const anchored = {
    ...salary,
    firstPayDate: "2026-10-23",
    payFrequency: "biweekly",
  };
  assert.deepEqual(
    salaryOccurrences(anchored, "2026-11-01", "2026-12-31").map(
      (row) => row.date,
    ),
    ["2026-11-06", "2026-11-20", "2026-12-04", "2026-12-18"],
  );
  assert.deepEqual(
    salaryOccurrences(
      { ...anchored, payFrequency: "semimonthly" },
      "2026-11-01",
      "2026-11-30",
    ).map((row) => row.date),
    ["2026-11-08", "2026-11-23"],
  );
});

test("full plan flows include allocations, native reserves, one-time transactions and conversions", () => {
  const document = {
    salary: {
      amount: 2600,
      currency: "USD",
      payFrequency: "biweekly",
      firstPayDate: "2026-10-23",
    },
    bills: [
      monthly("Internet", 100, "USD", 10),
      annual("USD reserve", 260, "USD", 9, [12]),
      annual("PHP reserve", 2600, "PHP", 9, [12]),
    ],
    allocations: [
      {
        id: "save",
        name: "Savings",
        amount: 500,
        currency: "USD",
        kind: "savings",
      },
      {
        id: "food",
        name: "Groceries",
        amount: 630,
        currency: "PHP",
        kind: "expense",
      },
    ],
  };
  const plan = {
    startDate: "2026-11-01",
    endDate: "2026-11-30",
    openingUsd: 100,
    openingPhp: 1000,
    includeIncome: true,
    entries: [
      {
        id: "convert",
        date: "2026-11-19",
        description: "Convert",
        kind: "conversion",
        amount: 100,
        currency: "USD",
      },
    ],
  };
  const rows = buildPlanRows(plan, document, 63, {
    transactions: [
      {
        id: 1,
        date: "2026-11-15",
        merchant: "One-time purchase",
        kind: "expense",
        amount: 150,
        currency: "USD",
      },
    ],
  });
  assert.equal(rows.length, 13);
  assert.equal(rows.filter((row) => row.source === "salary").length, 2);
  assert.equal(rows.filter((row) => row.source === "allocation").length, 4);
  assert.equal(rows.filter((row) => row.source === "reserve").length, 4);
  assert.deepEqual(
    {
      usd: rows.at(-1).balanceUsd,
      php: rows.at(-1).balancePhp,
      reserveUsd: rows.at(-1).reserveUsd,
      reservePhp: rows.at(-1).reservePhp,
    },
    { usd: 976.66, php: 4306.66, reserveUsd: 173.34, reservePhp: 1733.34 },
  );
  const reserve = rows.find((row) => row.source === "reserve");
  assert.equal(
    reserve.usd +
      reserve.php / 63 +
      reserve.reserveDeltaUsd +
      reserve.reserveDeltaPhp / 63,
    0,
  );
});

test("annual payments consume existing reserves before charging available funds", () => {
  const document = {
    salary: { ...salary, firstPayDate: "2026-12-01" },
    bills: [annual("Insurance", 120, "USD", 9, [11])],
    allocations: [],
  };
  const plan = {
    startDate: "2026-11-01",
    endDate: "2026-11-10",
    openingUsd: 100,
    openingPhp: 0,
    openingReserveUsd: 120,
    includeIncome: false,
    includeAnnualReserve: false,
    entries: [],
  };
  const rows = buildPlanRows(plan, document, 63);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source, "bill");
  assert.equal(rows[0].usd, 0);
  assert.equal(rows[0].amount, 120);
  assert.equal(rows[0].grossAmount, 120);
  assert.equal(rows[0].reserveUsed, 120);
  assert.equal(rows[0].reserveDeltaUsd, -120);
  assert.equal(rows[0].balanceUsd, 100);
  assert.equal(rows[0].reserveUsd, 0);
  assert.equal(rows[0].reserveShortfall, 0);
  const shortfall = buildPlanRows(
    { ...plan, openingReserveUsd: 50 },
    document,
    63,
  ).at(-1);
  assert.equal(shortfall.balanceUsd, 30);
  assert.equal(shortfall.reserveShortfall, 70);
});

test("posted records replace matching salary, bills and exact dated manual forecasts once", () => {
  const document = {
    salary: {
      amount: 2600,
      currency: "USD",
      payFrequency: "biweekly",
      firstPayDate: "2026-10-23",
    },
    bills: [
      monthly("Google", 2, "USD", 6),
      annual("Domain", 260, "USD", 6, [11]),
    ],
    allocations: [],
  };
  const plan = {
    startDate: "2026-11-01",
    endDate: "2026-11-10",
    openingUsd: 500,
    openingPhp: 1000,
    includeIncome: true,
    entries: [
      {
        id: "groceries",
        description: "Groceries",
        date: "2026-11-08",
        kind: "expense",
        amount: 630,
        currency: "PHP",
      },
    ],
  };
  const transactions = [
    {
      id: 1,
      merchant: "Company payroll",
      date: "2026-11-05",
      kind: "income",
      amount: 1200,
      currency: "USD",
    },
    {
      id: 2,
      merchant: "Google Workspace",
      date: "2026-11-07",
      kind: "expense",
      amount: 2,
      currency: "USD",
    },
    {
      id: 3,
      merchant: "Domain",
      date: "2026-11-06",
      kind: "expense",
      amount: 260,
      currency: "USD",
    },
    {
      id: 4,
      merchant: "Groceries",
      date: "2026-11-08",
      kind: "expense",
      amount: 630,
      currency: "PHP",
    },
  ];
  const before = JSON.stringify({ plan, document, transactions });
  const rows = buildPlanRows(plan, document, 63, { transactions });
  assert.equal(rows.length, 5);
  assert.equal(rows.filter((row) => row.source === "transaction").length, 4);
  assert.equal(
    rows.filter((row) => ["salary", "bill", "manual"].includes(row.source))
      .length,
    0,
  );
  assert.equal(rows.find((row) => row.source === "reserve").date, "2026-11-05");
  const domain = rows.find((row) => row.transactionId === 3);
  assert.equal(domain.billId, "Domain");
  assert.equal(domain.scheduledSource, "bill");
  assert.equal(domain.reserveShortfall, 0);
  assert.equal(rows.at(-1).balanceUsd, 1438);
  assert.equal(rows.at(-1).balancePhp, 370);
  assert.equal(before, JSON.stringify({ plan, document, transactions }));
});

function electronicSalaryFixture() {
  return {
    document: {
      salary: { amount: 2300, currency: "USD", payFrequency: "biweekly", firstPayDate: "2026-10-23", accountId: 1 },
      bills: [],
      allocations: [],
    },
    plan: {
      startDate: "2026-11-01", endDate: "2026-11-10", openingUsd: 160.72,
      includeIncome: true, includeTransactions: true, includeAnnualReserve: false, includeAllocations: false,
      entries: [],
      rowOverrides: [{ rowId: "salary:2026-11-06", date: "2026-11-06", description: "Salary", amount: 969.67 }],
    },
    transaction: {
      id: 2534, date: "2026-11-06", kind: "income", accountId: 1, currency: "USD",
      amount: 969.67, merchant: "Electronic Deposit 11/06 Maxx Potential", category: "Income",
    },
  };
}

test("an electronic payroll deposit replaces the adjusted salary once and keeps its completion identity", () => {
  const { document, plan, transaction } = electronicSalaryFixture();
  const before = JSON.stringify({ document, plan, transaction });
  const rows = buildPlanRows(plan, document, 63, { transactions: [transaction], today: "2026-11-06" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source, "transaction");
  assert.equal(rows[0].usd, 969.67);
  assert.equal(rows[0].balanceUsd, 1130.39);
  assert.equal(rows[0].matchedForecast.id, "salary:2026-11-06");
  assert.equal(rows[0].completionKey, "salary:2026-11-06");
  assert.equal(rows[0].completed, true);
  assert.equal(rows[0].completionSource, "transaction");
  assert.equal(before, JSON.stringify({ document, plan, transaction }));
});

test("electronic salary matching preserves its account, currency, amount, date and posting guards", () => {
  const { document, plan, transaction } = electronicSalaryFixture();
  for (const patch of [
    { accountId: 2 }, { accountId: null }, { currency: "PHP" }, { amount: 970 },
    { date: "2026-11-02" }, { date: "2026-11-10" }, { pending: true }, { kind: "expense" },
  ]) {
    const rows = buildPlanRows(plan, document, 63, { transactions: [{ ...transaction, ...patch }], today: "2026-11-10" });
    assert.equal(rows.filter((row) => row.source === "salary").length, 1, JSON.stringify(patch));
    assert.equal(rows.some((row) => row.matchedForecast), false, JSON.stringify(patch));
    assert.equal(rows.find((row) => row.source === "salary").completed, false, JSON.stringify(patch));
  }
});

test("generic deposits, transfers and gifts cannot consume a same-size salary forecast", () => {
  const { document, plan, transaction } = electronicSalaryFixture();
  for (const merchant of ["Mobile Banking Transfer Deposit 11/06 5483", "Deposit", "Birthday gift", "ATM deposit"]) {
    const rows = buildPlanRows(plan, document, 63, {
      transactions: [{ ...transaction, merchant, category: merchant.startsWith("Mobile") ? "Transfer In" : "Income" }],
      today: "2026-11-06",
    });
    assert.equal(rows.filter((row) => row.source === "salary").length, 1, merchant);
    assert.equal(rows.some((row) => row.matchedForecast), false, merchant);
    assert.equal(rows.at(-1).balanceUsd, 2100.06, merchant);
  }
});

test("only one electronic deposit replaces each payday and other recorded income is retained", () => {
  const { document, plan, transaction } = electronicSalaryFixture();
  const rows = buildPlanRows(plan, document, 63, {
    transactions: [transaction, { ...transaction, id: 2538 }], today: "2026-11-06",
  });
  assert.equal(rows.filter((row) => row.source === "salary").length, 0);
  assert.equal(rows.length, 2);
  assert.equal(rows.filter((row) => row.matchedForecast).length, 1);
  assert.equal(rows.at(-1).balanceUsd, 2100.06);
});

test("early or late electronic salary deposits move payday funding to the actual posting date once", () => {
  const { document, plan, transaction } = electronicSalaryFixture();
  document.bills = [annual("Renewal", 260, "USD", 30, [11])];
  document.allocations = [{ id: "save", name: "Savings", kind: "savings", amount: 100, currency: "USD" }];
  for (const date of ["2026-11-03", "2026-11-09"]) {
    const rows = buildPlanRows({ ...plan, includeAnnualReserve: true, includeAllocations: true }, document, 63, {
      transactions: [{ ...transaction, date }], today: "2026-11-10",
    });
    assert.equal(rows.filter((row) => row.source === "salary").length, 0, date);
    assert.equal(rows.filter((row) => row.source === "reserve").length, 1, date);
    assert.equal(rows.filter((row) => row.source === "allocation").length, 1, date);
    assert.ok(rows.every((row) => row.date === date), date);
    assert.equal(rows[0].balanceUsd, 1130.39, date);
  }
});

test("a hidden electronic salary deposit completes the forecast without adding its cash flow twice", () => {
  const { document, plan, transaction } = electronicSalaryFixture();
  const rows = buildPlanRows({ ...plan, includeTransactions: false }, document, 63, {
    transactions: [transaction], today: "2026-11-06",
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source, "salary");
  assert.equal(rows[0].completionSource, "transaction");
  assert.deepEqual(rows[0].matchedTransactionIds, [2534]);
  assert.equal(rows[0].balanceUsd, 1130.39);
});

test("matching does not discard unrelated income or nonmatching user forecasts", () => {
  const document = {
    salary: {
      amount: 2600,
      currency: "USD",
      payFrequency: "biweekly",
      firstPayDate: "2026-10-23",
    },
    bills: [monthly("Google", 2, "USD", 6)],
    allocations: [],
  };
  const plan = {
    startDate: "2026-11-01",
    endDate: "2026-11-10",
    openingUsd: 0,
    includeIncome: true,
    entries: [
      {
        id: "lunch",
        date: "2026-11-06",
        description: "Lunch",
        kind: "expense",
        amount: 10,
        currency: "USD",
      },
    ],
  };
  const transactions = [
    {
      id: 1,
      merchant: "Birthday gift",
      date: "2026-11-06",
      kind: "income",
      amount: 1200,
      currency: "USD",
    },
    {
      id: 2,
      merchant: "Coffee",
      date: "2026-11-06",
      kind: "expense",
      amount: 2,
      currency: "USD",
    },
    {
      id: 3,
      merchant: "Lunch",
      date: "2026-11-07",
      kind: "expense",
      amount: 10,
      currency: "USD",
    },
  ];
  const rows = buildPlanRows(plan, document, 63, { transactions });
  assert.equal(rows.length, 6);
  assert.equal(rows.filter((row) => row.matchedForecast).length, 0);
  assert.equal(rows.at(-1).balanceUsd, 2376);
});

test("plan switches control new funding and records without erasing opening reserve funds", () => {
  const document = {
    salary,
    bills: [annual("Undated", 100, "USD", null, [12])],
    allocations: [
      {
        id: "save",
        name: "Savings",
        amount: 10,
        currency: "USD",
        kind: "savings",
      },
    ],
  };
  const plan = {
    startDate: "2026-11-01",
    endDate: "2026-11-30",
    openingUsd: 100,
    openingReserveUsd: 25,
    includeIncome: false,
    includeTransactions: false,
    includeAnnualReserve: false,
    includeAllocations: false,
    entries: [],
  };
  const transactions = [
    {
      id: 1,
      date: "2026-11-06",
      kind: "expense",
      amount: 1,
      currency: "USD",
      merchant: "Expense",
    },
  ];
  assert.deepEqual(buildPlanRows(plan, document, 63, { transactions }), []);
  const funded = buildPlanRows(
    { ...plan, includeAnnualReserve: true },
    document,
    63,
    { transactions },
  );
  assert.equal(funded.length, 2);
  assert.ok(funded.every((row) => row.source === "reserve"));
  assert.equal(funded.at(-1).reserveUsd, 33.34);
  assert.equal(funded.at(-1).balanceUsd, 91.66);
});

test("reserve funding spreads cents across a complete cycle without rounding drift", () => {
  const document = {
    salary: { ...salary, firstPayDate: "2026-01-06" },
    bills: [annual("Undated", 100, "USD", null, [12])],
    allocations: [],
  };
  const plan = {
    startDate: "2026-01-01",
    endDate: "2026-12-31",
    openingUsd: 100,
    includeIncome: false,
    entries: [],
  };
  const rows = buildPlanRows(plan, document, 63);
  assert.equal(rows.length, 24);
  assert.equal(
    rows.reduce((sum, row) => sum + Math.round(row.amount * 100), 0),
    10000,
  );
  assert.equal(rows.at(-1).reserveUsd, 100);
  assert.equal(rows.at(-1).balanceUsd, 0);
});

test("recorded pending flows stay excluded while dated transfers and future entries stay visible", () => {
  const document = { salary, bills: [], allocations: [] };
  const plan = {
    startDate: "2026-11-01",
    endDate: "2026-11-30",
    openingUsd: 100,
    openingPhp: 0,
    includeIncome: false,
    entries: [],
  };
  const transactions = [
    {
      id: 1,
      date: "2026-11-02",
      kind: "expense",
      amount: 1000,
      currency: "USD",
      pending: true,
      merchant: "Pending",
    },
    {
      id: 2,
      date: "2026-11-02",
      kind: "expense",
      amount: 10,
      currency: "USD",
      category: "Transfer Out",
      merchant: "Transfer",
    },
    {
      id: 3,
      date: "2026-11-02",
      kind: "income",
      amount: 630,
      currency: "PHP",
      category: "Transfer In",
      merchant: "Transfer",
    },
    {
      id: 4,
      date: "2026-11-20",
      kind: "expense",
      amount: 5,
      currency: "USD",
      merchant: "Scheduled expense",
    },
  ];
  const rows = buildPlanRows(plan, document, 63, {
    transactions: [...transactions, transactions[3]],
    today: "2026-11-02",
  });
  assert.equal(rows.length, 3);
  assert.equal(rows.at(-1).scheduled, true);
  assert.equal(rows.at(-1).balanceUsd, 85);
  assert.equal(rows.at(-1).balancePhp, 630);
});

test("recorded annual payments inside the window can use reserves for a due date just outside it", () => {
  const document = {
    salary: { ...salary, firstPayDate: "2026-12-06" },
    bills: [annual("Insurance", 100, "USD", 1, [11])],
    allocations: [],
  };
  const plan = {
    startDate: "2026-11-02",
    endDate: "2026-11-05",
    openingUsd: 50,
    openingReserveUsd: 100,
    includeIncome: false,
    entries: [],
  };
  const rows = buildPlanRows(plan, document, 63, {
    transactions: [
      {
        id: 1,
        date: "2026-11-02",
        merchant: "Insurance",
        kind: "expense",
        amount: 100,
        currency: "USD",
      },
    ],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source, "transaction");
  assert.equal(rows[0].scheduledDate, "2026-11-01");
  assert.equal(rows[0].billId, "Insurance");
  assert.equal(rows[0].usd, 0);
  assert.equal(rows[0].reserveUsed, 100);
  assert.equal(rows[0].balanceUsd, 50);
  assert.equal(rows[0].reserveUsd, 0);
  assert.ok(
    rows.every((row) => row.date >= plan.startDate && row.date <= plan.endDate),
  );
});

test("paychecks shifted across a plan boundary keep their associated set-asides in the window", () => {
  const document = {
    salary: {
      amount: 2600,
      currency: "USD",
      payFrequency: "biweekly",
      firstPayDate: "2026-10-23",
    },
    bills: [annual("Annual", 260, "USD", null, [12])],
    allocations: [
      {
        id: "save",
        name: "Savings",
        amount: 100,
        currency: "USD",
        kind: "savings",
      },
    ],
  };
  const plan = {
    startDate: "2026-11-05",
    endDate: "2026-11-05",
    openingUsd: 0,
    includeIncome: false,
    entries: [],
  };
  const rows = buildPlanRows(plan, document, 63, {
    transactions: [
      {
        id: 1,
        date: "2026-11-05",
        merchant: "Payroll",
        kind: "income",
        amount: 1200,
        currency: "USD",
      },
    ],
  });
  assert.equal(rows.length, 3);
  assert.equal(rows[0].source, "transaction");
  assert.equal(rows[0].scheduledDate, "2026-11-06");
  assert.equal(rows.at(-1).balanceUsd, 1090);
  assert.equal(rows.at(-1).reserveUsd, 10);
  assert.ok(rows.every((row) => row.date === "2026-11-05"));
});

const annualSavingsPlan = {
  startDate: "2026-11-01",
  endDate: "2026-11-30",
  openingUsd: 500,
  openingPhp: 1000,
  includeIncome: false,
  includeAnnualReserve: false,
  entries: [],
};

test("opening reserves include item savings once and retain only the unassigned legacy remainder", () => {
  assert.deepEqual(getAnnualReserveOpening(), {
    usd: 0,
    php: 0,
    billSavingsUsd: 0,
    billSavingsPhp: 0,
    unassignedUsd: 0,
    unassignedPhp: 0,
  });
  const document = {
    bills: [
      { ...annual("Venture X", 395), savedAmount: 100 },
      { ...annual("Car", 6300, "PHP"), savedAmount: 300 },
      { ...annual("Missing", 100), savedAmount: undefined },
      { ...annual("Invalid", 100), savedAmount: -50 },
      { ...monthly("Monthly", 50), savedAmount: 999 },
    ],
  };
  for (const openingReserveUsd of [0, 50, 100, 150]) {
    assert.deepEqual(
      getAnnualReserveOpening(
        { openingReserveUsd, openingReservePhp: 200 },
        document,
      ),
      {
        usd: Math.max(100, openingReserveUsd),
        php: 300,
        billSavingsUsd: 100,
        billSavingsPhp: 300,
        unassignedUsd: Math.max(0, openingReserveUsd - 100),
        unassignedPhp: 0,
      },
    );
  }
  assert.equal(
    getAnnualReserveOpening({ openingReservePhp: 500 }, document).unassignedPhp,
    200,
  );
});

test("a $395 annual bill with $100 saved shows one $295 cash outflow", () => {
  const document = {
    salary,
    bills: [{ ...annual("Venture X", 395, "USD", 28, [11]), savedAmount: 100 }],
  };
  const before = JSON.stringify({ plan: annualSavingsPlan, document });
  const rows = buildPlanRows(annualSavingsPlan, document, 63);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].amount, 395);
  assert.equal(rows[0].grossAmount, 395);
  assert.equal(rows[0].usd, -295);
  assert.equal(rows[0].php, 0);
  assert.equal(rows[0].reserveUsed, 100);
  assert.equal(rows[0].reserveShortfall, 295);
  assert.equal(rows[0].reserveDeltaUsd, -100);
  assert.equal(rows[0].reserveUsd, 0);
  assert.equal(rows[0].balanceUsd, 205);
  assert.equal(before, JSON.stringify({ plan: annualSavingsPlan, document }));
});

test("payday contributions add to each item's saved money before its annual payment", () => {
  const document = {
    salary,
    bills: [{ ...annual("Venture X", 395, "USD", 28, [11]), savedAmount: 100 }],
  };
  const rows = buildPlanRows(
    { ...annualSavingsPlan, includeAnnualReserve: true },
    document,
    63,
  );
  const funding = rows.filter((row) => row.source === "reserve");
  assert.equal(funding.length, 2);
  assert.ok(funding.every((row) => row.amount === 147.5));
  assert.deepEqual(funding[0].reserveAllocations, [
    {
      billId: "Venture X",
      amount: 147.5,
      reserveAccountId: null,
      sourceAccountId: null,
    },
  ]);
  const payment = rows.find((row) => row.annualPayment);
  assert.equal(payment.reserveUsed, 395);
  assert.equal(payment.usd, 0);
  assert.equal(payment.reserveUsd, 0);
  assert.equal(payment.balanceUsd, 205);
});

test("fully funded annual bills skip set-asides until payment then resume funding for renewal", () => {
  const document = {
    salary,
    bills: [{ ...annual("Venture X", 395, "USD", 6, [11]), savedAmount: 395 }],
  };
  const before = JSON.stringify(document);
  const rows = buildPlanRows(
    { ...annualSavingsPlan, includeAnnualReserve: true },
    document,
    63,
  );
  assert.deepEqual(
    rows.map((row) => [row.date, row.source]),
    [
      ["2026-11-06", "bill"],
      ["2026-11-21", "reserve"],
    ],
  );
  assert.equal(rows[0].amount, 395);
  assert.equal(rows[0].reserveUsed, 395);
  assert.equal(rows[0].usd, 0);
  assert.equal(rows[0].reserveUsd, 0);
  assert.equal(rows[1].amount, 16.46);
  assert.deepEqual(rows[1].reserveAllocations, [
    {
      billId: "Venture X",
      amount: 16.46,
      reserveAccountId: null,
      sourceAccountId: null,
    },
  ]);
  assert.equal(rows[1].reserveUsd, 16.46);
  assert.equal(rows[1].balanceUsd, 483.54);
  assert.equal(JSON.stringify(document), before);
});

test("changing saved money rebuilds existing plan funding without stale or zero rows", () => {
  const document = {
    salary,
    bills: [{ ...annual("Venture X", 395, "USD", 28, [11]), savedAmount: 395 }],
  };
  const plan = {
    ...annualSavingsPlan,
    endDate: "2026-11-27",
    includeAnnualReserve: true,
  };
  assert.deepEqual(buildPlanRows(plan, document, 63), []);
  document.bills[0].savedAmount = 100;
  const partial = buildPlanRows(plan, document, 63);
  assert.deepEqual(
    partial.map((row) => row.amount),
    [147.5, 147.5],
  );
  assert.equal(partial.at(-1).reserveUsd, 395);
  assert.equal(partial.at(-1).balanceUsd, 205);
  document.bills[0].savedAmount = 500;
  assert.deepEqual(buildPlanRows(plan, document, 63), []);
  document.bills[0].savedAmount = 0;
  assert.deepEqual(
    buildPlanRows(plan, document, 63).map((row) => row.amount),
    [197.5, 197.5],
  );
});

test("recorded annual payment dates reopen reserve funding after the actual payment", () => {
  const document = {
    salary,
    bills: [{ ...annual("Venture X", 395, "USD", 6, [11]), savedAmount: 395 }],
  };
  const rows = buildPlanRows(
    { ...annualSavingsPlan, includeAnnualReserve: true },
    document,
    63,
    {
      transactions: [
        {
          id: 1,
          date: "2026-11-05",
          merchant: "Venture X",
          kind: "expense",
          amount: 395,
          currency: "USD",
        },
      ],
    },
  );
  assert.equal(rows[0].source, "transaction");
  assert.equal(rows[0].date, "2026-11-05");
  assert.equal(rows[0].grossAmount, 395);
  assert.equal(rows[0].usd, 0);
  assert.deepEqual(
    rows.filter((row) => row.source === "reserve").map((row) => row.date),
    ["2026-11-06", "2026-11-21"],
  );
  assert.equal(rows.at(-1).reserveUsd, 31.6);
});

test("annual bills cannot consume another item's savings, but may use unassigned opening reserves", () => {
  const document = {
    salary,
    bills: [
      { ...annual("Venture X", 395, "USD", 28, [11]), savedAmount: 100 },
      { ...annual("Microsoft", 200, "USD", 9, [12]), savedAmount: 200 },
    ],
  };
  const isolated = buildPlanRows(annualSavingsPlan, document, 63).at(-1);
  assert.equal(isolated.reserveUsed, 100);
  assert.equal(isolated.usd, -295);
  assert.equal(isolated.reserveUsd, 200);
  const withLegacyFunds = buildPlanRows(
    { ...annualSavingsPlan, openingReserveUsd: 350 },
    document,
    63,
  ).at(-1);
  assert.equal(withLegacyFunds.reserveUsed, 150);
  assert.equal(withLegacyFunds.usd, -245);
  assert.equal(withLegacyFunds.reserveUsd, 200);
  const sameOpeningTotal = buildPlanRows(
    { ...annualSavingsPlan, openingReserveUsd: 300 },
    document,
    63,
  ).at(-1);
  assert.equal(sameOpeningTotal.reserveUsed, 100);
  assert.equal(sameOpeningTotal.reserveUsd, 200);
});

test("payday reserves are earmarked for their bill even when another annual bill is due first", () => {
  const document = {
    salary,
    bills: [
      annual("Venture X", 240, "USD", 9, [11]),
      { ...annual("Microsoft", 240, "USD", 9, [12]), savedAmount: 100 },
    ],
  };
  const rows = buildPlanRows(
    { ...annualSavingsPlan, includeAnnualReserve: true },
    document,
    63,
  );
  const payment = rows.find((row) => row.annualPayment);
  assert.equal(payment.reserveUsed, 240);
  assert.equal(payment.usd, 0);
  assert.equal(payment.reserveUsd, 146.67);
  assert.equal(rows.at(-1).reserveUsd, 203.34);
  assert.deepEqual(rows[0].reserveAllocations, [
    {
      billId: "Venture X",
      amount: 240,
      reserveAccountId: null,
      sourceAccountId: null,
    },
    {
      billId: "Microsoft",
      amount: 46.67,
      reserveAccountId: null,
      sourceAccountId: null,
    },
  ]);
});

test("saved annual funds are consumed once across installments and later renewal cycles", () => {
  const document = {
    salary,
    bills: [{ ...annual("Car", 400, "USD", 9, [3, 9]), savedAmount: 300 }],
  };
  const rows = buildPlanRows(
    {
      ...annualSavingsPlan,
      startDate: "2026-01-01",
      endDate: "2027-09-30",
    },
    document,
    63,
  );
  assert.deepEqual(
    rows.map((row) => row.amount),
    [200, 200, 200, 200],
  );
  assert.deepEqual(
    rows.map((row) => row.reserveUsed),
    [200, 100, 0, 0],
  );
  assert.deepEqual(
    rows.map((row) => row.usd),
    [0, -100, -200, -200],
  );
  assert.deepEqual(
    rows.map((row) => row.reserveUsd),
    [100, 0, 0, 0],
  );
  assert.equal(rows.at(-1).balanceUsd, 0);
});

test("funded annual installments wait until their saved pot is consumed before funding the next deadline", () => {
  const document = {
    salary: { ...salary, firstPayDate: "2026-01-06" },
    bills: [
      { ...annual("Car", 480, "USD", 9, [3, 10]), savedAmount: 480 },
      { ...annual("Other reserve", 50, "USD", null, [12]), savedAmount: 50 },
    ],
  };
  const before = JSON.stringify(document);
  const rows = buildPlanRows(
    {
      ...annualSavingsPlan,
      startDate: "2026-01-01",
      endDate: "2026-12-31",
      includeAnnualReserve: true,
    },
    document,
    63,
  );
  const payments = rows.filter((row) => row.annualPayment);
  const funding = rows.filter((row) => row.source === "reserve");
  assert.equal(rows[0].date, "2026-03-09");
  assert.equal(rows[0].source, "bill");
  assert.deepEqual(
    payments.map((row) => [row.date, row.amount, row.reserveUsed, row.usd]),
    [
      ["2026-03-09", 240, 240, 0],
      ["2026-10-09", 240, 240, 0],
    ],
  );
  assert.equal(payments[0].reserveUsd, 290);
  assert.equal(payments[0].balanceUsd, 500);
  assert.equal(funding[0].date, "2026-10-21");
  assert.equal(funding[0].reserveUsd, 74);
  assert.equal(funding.length, 5);
  assert.ok(funding.every((row) => row.amount === 24));
  assert.ok(
    funding.every(
      (row) =>
        row.reserveAllocations.length === 1 &&
        row.reserveAllocations[0].billId === "Car",
    ),
  );
  assert.ok(rows.every((row) => row.reserveUsd >= 50 && row.reserveUsd <= 530));
  assert.ok(!funding.some((row) => row.date <= "2026-10-09"));
  assert.equal(payments[1].reserveUsd, 50);
  assert.equal(payments[1].balanceUsd, 500);
  assert.equal(rows.at(-1).reserveUsd, 170);
  assert.equal(rows.at(-1).balanceUsd, 380);
  assert.equal(
    rows.at(-1).balanceUsd + rows.at(-1).reserveUsd,
    500 + 530 - 480,
  );
  assert.equal(JSON.stringify(document), before);
});

test("PHP annual savings offset PHP payments without converting or spending USD reserves", () => {
  const document = {
    salary,
    bills: [
      { ...annual("Insurance", 395, "PHP", 28, [11]), savedAmount: 100 },
      { ...annual("USD reserve", 100, "USD", 9, [12]), savedAmount: 100 },
    ],
  };
  const rows = buildPlanRows(annualSavingsPlan, document, 123);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].usd, 0);
  assert.equal(rows[0].php, -295);
  assert.equal(rows[0].reserveDeltaPhp, -100);
  assert.equal(rows[0].reserveUsd, 100);
  assert.equal(rows[0].reservePhp, 0);
  assert.equal(rows[0].balanceUsd, 500);
  assert.equal(rows[0].balancePhp, 705);
});

test("overfunded annual savings carry forward and never create a positive cash payment", () => {
  const document = {
    salary,
    bills: [{ ...annual("Venture X", 395, "USD", 28, [11]), savedAmount: 500 }],
  };
  const rows = buildPlanRows(
    { ...annualSavingsPlan, endDate: "2027-11-30" },
    document,
    63,
  );
  assert.deepEqual(
    rows.map((row) => row.usd),
    [0, -290],
  );
  assert.deepEqual(
    rows.map((row) => row.reserveUsed),
    [395, 105],
  );
  assert.deepEqual(
    rows.map((row) => row.reserveUsd),
    [105, 0],
  );
  assert.equal(rows.at(-1).balanceUsd, 210);
});

test("legacy annual bills with no actual savings retain their full native cash outflow", () => {
  for (const savedAmount of [undefined, 0, -10, "invalid"]) {
    const document = {
      salary,
      bills: [{ ...annual("Venture X", 395, "USD", 28, [11]), savedAmount }],
    };
    const payment = buildPlanRows(annualSavingsPlan, document, 63)[0];
    assert.equal(payment.usd, -395);
    assert.equal(payment.reserveUsed, 0);
    assert.equal(payment.reserveShortfall, 395);
    assert.equal(payment.reserveUsd, 0);
    assert.equal(payment.balanceUsd, 105);
  }
});

test("recorded annual payments match their gross amount then show only unfunded cash without mutating activity", () => {
  const document = {
    salary,
    bills: [{ ...annual("Venture X", 395, "USD", 28, [11]), savedAmount: 100 }],
  };
  const transaction = {
    id: 1,
    date: "2026-11-29",
    merchant: "Venture X",
    kind: "expense",
    amount: 395,
    currency: "USD",
  };
  const before = JSON.stringify({ document, transaction });
  const rows = buildPlanRows(annualSavingsPlan, document, 63, {
    transactions: [transaction, transaction],
    today: "2026-11-30",
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source, "transaction");
  assert.equal(rows[0].billId, "Venture X");
  assert.equal(rows[0].scheduledDate, "2026-11-28");
  assert.equal(rows[0].amount, 395);
  assert.equal(rows[0].grossAmount, 395);
  assert.equal(rows[0].usd, -295);
  assert.equal(rows[0].reserveUsed, 100);
  assert.equal(rows[0].balanceUsd, 205);
  assert.equal(before, JSON.stringify({ document, transaction }));
});

test("per-item contributions preserve each annual total over a complete pay cycle", () => {
  const document = {
    salary: { ...salary, firstPayDate: "2026-01-06" },
    bills: [
      annual("First", 100.01, "USD", null, [12]),
      annual("Second", 395.02, "USD", null, [12]),
      annual("PHP", 633.05, "PHP", null, [12]),
    ],
  };
  const rows = buildPlanRows(
    {
      ...annualSavingsPlan,
      startDate: "2026-01-01",
      endDate: "2026-12-31",
      includeAnnualReserve: true,
    },
    document,
    63,
  );
  for (const bill of document.bills) {
    const totalCents = rows
      .flatMap((row) => row.reserveAllocations)
      .filter((allocation) => allocation.billId === bill.id)
      .reduce(
        (sum, allocation) => sum + Math.round(allocation.amount * 100),
        0,
      );
    assert.equal(totalCents, Math.round(bill.amount * 100));
  }
  assert.equal(rows.at(-1).reserveUsd, 495.03);
  assert.equal(rows.at(-1).reservePhp, 633.05);
});

test("26 contributions fund each item's initial remaining cents exactly and stop at capacity", () => {
  const document = {
    salary: { ...salary, payFrequency: "biweekly", firstPayDate: "2026-01-02" },
    bills: [
      {
        ...annual("Partial USD", 395.02, "USD", null, [12]),
        savedAmount: 80.01,
      },
      {
        ...annual("Partial PHP", 633.05, "PHP", null, [12]),
        savedAmount: 200.02,
      },
      { ...annual("Full USD", 100, "USD", null, [12]), savedAmount: 100 },
      { ...annual("Excess PHP", 300, "PHP", null, [12]), savedAmount: 500 },
    ],
  };
  const before = JSON.stringify(document);
  const rows = buildPlanRows(
    {
      ...annualSavingsPlan,
      startDate: "2026-01-01",
      endDate: "2028-12-31",
      includeAnnualReserve: true,
    },
    document,
    63,
  );
  const allocations = rows.flatMap((row) => row.reserveAllocations);
  assert.equal(rows.length, 52);
  assert.ok(rows.every((row) => row.date <= "2026-12-18" && row.amount > 0));
  assert.ok(allocations.every((allocation) => allocation.amount > 0));
  assert.deepEqual(
    [...new Set(allocations.map((allocation) => allocation.billId))].sort(),
    ["Partial PHP", "Partial USD"],
  );
  assert.equal(
    allocations
      .filter((allocation) => allocation.billId === "Partial USD")
      .reduce(
        (sum, allocation) => sum + Math.round(allocation.amount * 100),
        0,
      ),
    31501,
  );
  assert.equal(
    allocations
      .filter((allocation) => allocation.billId === "Partial PHP")
      .reduce(
        (sum, allocation) => sum + Math.round(allocation.amount * 100),
        0,
      ),
    43303,
  );
  assert.equal(rows.at(-1).reserveUsd, 495.02);
  assert.equal(rows.at(-1).reservePhp, 1133.05);
  assert.equal(rows.at(-1).balanceUsd, 184.99);
  assert.equal(rows.at(-1).balancePhp, 566.97);
  assert.equal(JSON.stringify(document), before);
});

const deadlineSalary = {
  amount: 2100,
  currency: "USD",
  payFrequency: "biweekly",
  firstPayDate: "2026-10-23",
};
const deadlineContext = { salary: deadlineSalary, asOf: "2026-11-02" };

test("the saved-target screenshot funds each next deadline using its actual remaining paydays", () => {
  const bills = [
    { ...annual("Microsoft", 100, "USD", 9, [9]), savedAmount: 14.79 },
    { ...annual("Domain", 20, "USD", 4, [6]), savedAmount: 8.27 },
    { ...annual("Venture X", 395, "USD", 28, [11]), savedAmount: 395 },
    { ...annual("Car", 500, "USD", 1, [3, 9]), savedAmount: 85.64 },
  ];
  const document = { salary: deadlineSalary, bills, allocations: [] };
  const before = JSON.stringify(document);
  const summary = getSummary(document, 63, "2026-11-02");
  assert.deepEqual(
    summary.annualFunding.map((bill) => [
      bill.billId,
      bill.nextDueDate,
      bill.installmentAmount,
      bill.remainingForNextPayment,
      bill.paydaysRemaining,
      bill.perPeriodAmount,
    ]),
    [
      ["Microsoft", "2027-09-09", 100, 85.21, 22, 3.88],
      ["Domain", "2027-06-04", 20, 11.73, 16, 0.74],
      ["Venture X", "2026-11-28", 395, 0, 2, 0],
      ["Car", "2027-03-01", 250, 164.36, 9, 18.27],
    ],
  );
  assert.equal(summary.annualUsd, 1015);
  assert.equal(summary.annualSavedUsd, 503.7);
  assert.equal(summary.annualRemainingUsd, 511.3);
  assert.equal(summary.annualPerPeriodUsd, 22.89);
  assert.equal(summary.annualMonthlyUsd, 49.6);
  assert.equal(summary.annualImmediateUsd, 0);
  assert.equal(summary.annualEstimatedCount, 0);
  assert.equal(JSON.stringify(document), before);
});

test("saved edits and due-date edits recalculate contributions rather than restarting a full savings year", () => {
  const bill = {
    ...annual("Venture X", 395, "USD", 28, [11]),
    savedAmount: 100,
  };
  const partial = getAnnualBillFunding(bill, 26, deadlineContext);
  assert.equal(partial.paydaysRemaining, 2);
  assert.equal(partial.perPeriodAmount, 147.5);
  assert.equal(partial.monthlyAmount, 319.58);
  for (const savedAmount of [395, 500]) {
    const funded = getAnnualBillFunding(
      { ...bill, savedAmount },
      26,
      deadlineContext,
    );
    assert.equal(funded.remainingForNextPayment, 0);
    assert.equal(funded.perPeriodAmount, 0);
    assert.equal(funded.monthlyAmount, 0);
  }
  assert.equal(
    getAnnualBillFunding(bill, 26, deadlineContext).perPeriodAmount,
    147.5,
  );
  const later = getAnnualBillFunding(
    { ...bill, dueMonths: [12] },
    26,
    deadlineContext,
  );
  assert.equal(later.paydaysRemaining, 4);
  assert.equal(later.perPeriodAmount, 73.75);
});

test("the next installment can be funded without funding the whole annual amount", () => {
  const bill = { ...annual("Car", 500, "USD", 1, [3, 9]), savedAmount: 250 };
  const funding = getAnnualBillFunding(bill, 26, deadlineContext);
  assert.equal(funding.fullyFunded, false);
  assert.equal(funding.remainingAmount, 250);
  assert.equal(funding.installmentAmount, 250);
  assert.equal(funding.remainingForNextPayment, 0);
  assert.equal(funding.perPeriodAmount, 0);
  const odd = getAnnualBillFunding(
    { ...bill, amount: 100.01, savedAmount: 25 },
    26,
    {
      salary: deadlineSalary,
      asOf: "2027-06-01",
    },
  );
  assert.equal(odd.installmentAmount, 50.01);
  assert.equal(odd.remainingForNextPayment, 25.01);
});

test("annual funding identifies cash needed before any eligible payday", () => {
  const bill = {
    ...annual("Before payday", 395, "USD", 4, [11]),
    savedAmount: 100,
  };
  const funding = getAnnualBillFunding(bill, 26, deadlineContext);
  assert.equal(funding.paydaysRemaining, 0);
  assert.equal(funding.immediateAmount, 295);
  assert.equal(funding.perPeriodAmount, 0);
  assert.equal(funding.monthlyAmount, 0);
  assert.equal(funding.estimated, false);
  assert.equal(funding.fullyFunded, false);
  const summary = getSummary(
    { salary: deadlineSalary, bills: [bill] },
    63,
    "2026-11-02",
  );
  assert.equal(summary.annualImmediateUsd, 295);
  assert.equal(summary.annualImmediatePhp, 18585);
  const rows = buildPlanRows(
    { ...annualSavingsPlan, includeAnnualReserve: true },
    { salary: deadlineSalary, bills: [bill] },
    63,
  );
  assert.equal(rows[0].date, "2026-11-04");
  assert.equal(rows[0].reserveShortfall, 295);
  assert.equal(rows[0].usd, -295);
});

test("missing annual dates or salary schedules retain clearly marked estimates", () => {
  const undated = getAnnualBillFunding(
    annual("Undated", 260, "USD", null),
    26,
    deadlineContext,
  );
  assert.equal(undated.needsDate, true);
  assert.equal(undated.estimated, true);
  assert.equal(undated.perPeriodAmount, 10);
  const noSalary = getAnnualBillFunding(annual("No salary", 260), 26, {
    asOf: "2026-11-02",
  });
  assert.equal(noSalary.needsSchedule, true);
  assert.equal(noSalary.estimated, true);
  assert.equal(noSalary.perPeriodAmount, 10);
  const summary = getSummary(
    { salary: deadlineSalary, bills: [annual("Undated", 260, "USD", null)] },
    63,
    "2026-11-02",
  );
  assert.equal(summary.annualEstimatedCount, 1);
});

test("payday on the due date contributes before the bill is paid", () => {
  const bill = annual("Same day", 12.34, "PHP", 6, [11]);
  const funding = getAnnualBillFunding(bill, 26, {
    ...deadlineContext,
    asOf: "2026-11-06",
  });
  assert.equal(funding.paydaysRemaining, 1);
  assert.equal(funding.perPeriodAmount, 12.34);
  const rows = buildPlanRows(
    { ...annualSavingsPlan, endDate: "2026-11-06", includeAnnualReserve: true },
    { salary: deadlineSalary, bills: [bill] },
    63,
  );
  assert.deepEqual(
    rows.map((row) => row.source),
    ["reserve", "bill"],
  );
  assert.equal(rows[0].php, -12.34);
  assert.equal(rows[1].php, 0);
  assert.equal(rows[1].reserveUsed, 12.34);
  assert.equal(rows[1].reservePhp, 0);
});

test("rolling remaining-payday funding finishes exact cents without overfunding", () => {
  const salary = { ...deadlineSalary, firstPayDate: "2026-11-01" };
  const bill = annual("One dollar", 1, "USD", 30, [11]);
  const rows = buildPlanRows(
    { ...annualSavingsPlan, includeAnnualReserve: true },
    { salary, bills: [bill] },
    63,
  );
  assert.deepEqual(
    rows.filter((row) => row.source === "reserve").map((row) => row.amount),
    [0.34, 0.33, 0.33],
  );
  assert.equal(rows.at(-1).reserveUsed, 1);
  assert.equal(rows.at(-1).usd, 0);
  assert.equal(rows.at(-1).reserveUsd, 0);
  assert.equal(rows.at(-1).balanceUsd, 499);
});

test("deadline funding follows leap dates and salary changes", () => {
  const bill = annual("Leap renewal", 10, "USD", 29, [2]);
  const twiceMonthly = {
    ...deadlineSalary,
    payFrequency: "semimonthly",
    firstPayDate: "2027-01-31",
  };
  const february = getAnnualBillFunding(bill, 24, {
    salary: twiceMonthly,
    asOf: "2027-02-01",
  });
  assert.equal(february.nextDueDate, "2027-02-28");
  assert.equal(february.paydaysRemaining, 2);
  assert.equal(february.perPeriodAmount, 5);
  const leap = getAnnualBillFunding(bill, 24, {
    salary: twiceMonthly,
    asOf: "2028-02-01",
  });
  assert.equal(leap.nextDueDate, "2028-02-29");
  const shifted = getAnnualBillFunding(
    annual("Soon", 100, "USD", 13, [11]),
    26,
    {
      salary: { ...deadlineSalary, firstPayDate: "2026-11-13" },
      asOf: "2026-11-02",
    },
  );
  assert.equal(shifted.paydaysRemaining, 1);
  assert.equal(shifted.perPeriodAmount, 100);
});

test("reconciled early and late annual payments consume the scheduled installment only once", () => {
  const bill = {
    ...annual("Matched renewal", 100, "USD", 6, [11]),
    savedAmount: 100,
  };
  for (const date of ["2026-11-03", "2026-11-09"]) {
    const rows = buildPlanRows(
      { ...annualSavingsPlan, includeAnnualReserve: true },
      { salary: deadlineSalary, bills: [bill] },
      63,
      {
        transactions: [
          {
            id: 1,
            date,
            merchant: bill.name,
            kind: "expense",
            amount: 100,
            currency: "USD",
          },
        ],
      },
    );
    const payment = rows.find((row) => row.annualPayment);
    assert.equal(payment.date, date);
    assert.equal(payment.scheduledDate, "2026-11-06");
    assert.equal(payment.reserveUsed, 100);
    assert.equal(payment.usd, 0);
    assert.equal(rows.filter((row) => row.annualPayment).length, 1);
    const contributions = rows.filter((row) => row.source === "reserve");
    assert.ok(contributions.every((row) => row.date > date));
    assert.ok(contributions.every((row) => row.amount < 5));
  }
});

test("multiple installment cycles are fully funded by each deadline and conserve available plus reserve cash", () => {
  const document = {
    salary: { ...deadlineSalary, firstPayDate: "2026-01-02" },
    bills: [
      { ...annual("Installments", 101.01, "USD", 1, [3, 9]), savedAmount: 10 },
    ],
  };
  const rows = buildPlanRows(
    {
      ...annualSavingsPlan,
      startDate: "2026-01-01",
      endDate: "2027-09-02",
      includeAnnualReserve: true,
    },
    document,
    63,
  );
  const payments = rows.filter((row) => row.annualPayment);
  assert.deepEqual(
    payments.map((row) => row.amount),
    [50.5, 50.51, 50.5, 50.51],
  );
  assert.ok(
    payments.every(
      (row) =>
        row.reserveShortfall === 0 && row.usd === 0 && row.reserveUsd === 0,
    ),
  );
  assert.ok(
    rows.every((row) => row.reserveUsd >= 0 && row.reserveUsd <= 50.51),
  );
  assert.equal(
    roundCents(rows.at(-1).balanceUsd + rows.at(-1).reserveUsd),
    roundCents(500 + 10 - 202.02),
  );
});

function roundCents(value) {
  return Math.round(value * 100) / 100;
}

function cardStatementFixture() {
  return {
    plan: { startDate: "2026-11-01", endDate: "2026-12-31", openingUsd: 1000, openingPhp: 10000,
      includeIncome: false, includeAllocations: false, includeAnnualReserve: false, entries: [] },
    document: { salary: {}, bills: [], allocations: [] },
    accounts: [
      { id: 1, name: "Checking", type: "checking", currency: "USD", nativeCurrentBalance: 1000 },
      { id: 2, name: "Travel Card", institutionName: "Example Bank", mask: "1234", type: "credit", currency: "USD", nativeCurrentBalance: 500,
        creditCardDue: { statementBalance: 200, minimumPayment: 25, dueDate: "2026-11-20", lastStatementDate: "2026-10-25" } },
    ],
  };
}

test("a manual card without statement dates keeps assigned bills in card debt without inventing a cash payment", () => {
  const plan = { id: "main", continuous: true, balanceMode: "live", startDate: "2026-11-22", endDate: "2026-12-01",
    openingUsd: 0, openingPhp: 0, startingAccounts: [{ accountId: 1, percentage: 100 }],
    accountLinks: { availablePhpAccountId: 1 }, includeIncome: false,
    includeTransactions: true, includeAllocations: false, includeAnnualReserve: false, entries: [] };
  const document = { salary: {}, allocations: [], bills: [
    { id: "converge", name: "Converge", amount: 1000, currency: "PHP", accountId: 2, cadence: "monthly", dueDay: 25 },
  ] };
  for (const creditCardDue of [null, { statementBalance: 2240.01, dueDate: null, lastStatementDate: null }]) {
    const accounts = [
      { id: 1, name: "Checking", type: "checking", currency: "PHP", nativeCurrentBalance: 10000 },
      { id: 2, name: "RCBC Gold Visa", type: "credit", currency: "PHP", nativeCurrentBalance: 2240.01,
        isLinked: false, creditCardDueStatus: "manual", creditCardDue, creditCardAutopayEnabled: true },
    ];
    const before = structuredClone({ plan, document, accounts });
    const options = { accounts, today: "2026-11-22" };
    assert.deepEqual(getCreditCardObligations(accounts, options), [], "a current owed balance does not establish a statement amount or payment date");
    const rows = buildPlanRows(plan, document, 58, options);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, "bill:converge:2026-11-25");
    assert.equal(rows[0].amount, 1000);
    assert.equal(rows[0].cardCreditActivity, true);
    assert.equal(rows[0].php, 0);
    assert.equal(rows[0].balancePhp, 10000);
    const projection = buildAccountPlan(plan, document, 58, options);
    assert.equal(projection.accounts.find((account) => account.accountId === 1).endingBalance, 10000);
    assert.equal(projection.accounts.find((account) => account.accountId === 2).endingBalance, 3240.01);
    const explicit = { ...plan, entries: [{ id: "payment", description: "Pay card", date: "2026-11-28",
      kind: "transfer", amountMode: "cardBalance", amount: 2240.01, currency: "PHP", fromAccountId: 1, toAccountId: 2 }] };
    const paymentRows = buildPlanRows(explicit, document, 58, options);
    assert.equal(paymentRows.find((row) => row.entryId === "payment").amount, 3240.01);
    const paid = buildAccountPlan(explicit, document, 58, options);
    assert.equal(paid.accounts.find((account) => account.accountId === 1).endingBalance, 6759.99);
    assert.equal(paid.accounts.find((account) => account.accountId === 2).endingBalance, 0);
    assert.deepEqual({ plan, document, accounts }, before);
  }
});

test("an issued manual statement keeps pre-close payments separate from current unbilled debt and future purchases", () => {
  const plan = { id: "main", continuous: true, balanceMode: "live", startDate: "2026-11-22", endDate: "2026-12-31",
    openingUsd: 0, openingPhp: 0, startingAccounts: [{ accountId: 1, percentage: 100 }],
    accountLinks: { availablePhpAccountId: 1 }, includeIncome: false, includeTransactions: true,
    includeAllocations: false, includeAnnualReserve: false, entries: [] };
  const accounts = [
    { id: 1, name: "Checking", type: "checking", currency: "PHP", nativeCurrentBalance: 10000 },
    { id: 2, name: "Card A", type: "credit", currency: "PHP", nativeCurrentBalance: 2240.01,
      isLinked: false, creditCardDueStatus: "manual", creditCardAutopayEnabled: true, creditCardAutopayDaysBeforeDue: 7,
      creditCardDue: { statementBalance: 169, minimumPayment: 169, dueDate: "2026-12-01", lastStatementDate: "2026-11-03",
        lastPaymentDate: "2026-10-29", lastPaymentAmount: 1499 } },
  ];
  const transactions = [
    { date: "2026-10-12", amount: 35785.73 }, { date: "2026-10-29", amount: 1499 },
  ].flatMap((payment, index) => [
    { ...payment, id: 100 + index * 2, accountId: 1, kind: "expense", currency: "PHP", merchant: "Card A payment", category: "Transfer Out" },
    { ...payment, id: 101 + index * 2, accountId: 2, kind: "income", currency: "PHP", merchant: "Payment received", category: "Transfer In" },
  ]);
  const options = { accounts, transactions, today: "2026-11-22" };
  const baseDocument = { salary: {}, allocations: [], bills: [] };
  const obligations = getCreditCardObligations(accounts, options);
  assert.deepEqual(obligations.map((row) => [row.dueDate, row.date, row.amount, Boolean(row.estimated)]), [
    ["2026-12-01", "2026-11-24", 169, false], ["2027-01-01", "2026-12-25", 2071.01, true],
  ]);
  assert.equal(obligations[0].statementBalance, 169);
  assert.equal(obligations[0].paidAmount, 0);
  assert.equal(obligations[0].confirmedPaidAmount, 0);
  assert.deepEqual(obligations[0].paymentTransactionIds, []);
  const baseRows = buildPlanRows(plan, baseDocument, 58, options);
  assert.equal(baseRows.at(-1).balancePhp, 7759.99);
  assert.equal(baseRows.filter((row) => row.source === "transaction").length, 0, "earlier payments are evidence, not new cash flows");
  const document = { ...baseDocument, bills: [{ id: "subscription", name: "Subscription", cadence: "monthly", dueDay: 30,
    amount: 169, currency: "PHP", accountId: 2 }] };
  const before = structuredClone({ plan, document, accounts, transactions });
  const rows = buildPlanRows(plan, document, 58, options);
  assert.deepEqual(rows.filter((row) => row.source === "creditCardDue").map((row) => [row.dueDate, row.date, row.amount]), [
    ["2026-12-01", "2026-11-24", 169], ["2027-01-01", "2026-12-25", 2240.01],
  ]);
  assert.equal(rows.find((row) => row.source === "creditCardDue" && !row.estimated).statementBalance, 169);
  assert.deepEqual(rows.filter((row) => row.source === "bill").map((row) => [row.date, row.amount, row.php]), [
    ["2026-11-30", 169, 0], ["2026-12-30", 169, 0],
  ]);
  assert.equal(rows.at(-1).balancePhp, 7590.99);
  const projection = buildAccountPlan(plan, document, 58, options);
  assert.equal(projection.accounts.find((account) => account.accountId === 1).endingBalance, 7590.99);
  assert.equal(projection.accounts.find((account) => account.accountId === 2).endingBalance, 169,
    "the December purchase remains in the February cycle rather than being charged twice");
  assert.deepEqual({ plan, document, accounts, transactions }, before);
});

test("an unpaid issued autopay before the restart floor is carried into today's forecast without changing its bank dates", () => {
  const { plan: base, document, accounts } = cardStatementFixture();
  const today = "2026-11-22";
  const card = { ...accounts[1], isLinked: true, nativeCurrentBalance: 100, creditCardDueStatus: "synced",
    creditCardAutopayEnabled: true, creditCardAutopayDaysBeforeDue: 7,
    creditCardDue: { statementBalance: 100, dueDate: "2026-11-25", lastStatementDate: "2026-11-01", syncedAt: "2026-11-22T10:00:00Z" } };
  const plan = { ...base, startDate: "2026-11-20", endDate: "2026-12-01", continuous: true,
    accountLinks: { availableUsdAccountId: 1 }, restart: { version: 1, date: "2026-11-20", transactionId: "0", coveredEntryIds: [] } };
  const before = structuredClone({ plan, card });
  const rows = buildPlanRows(plan, document, 58, { accounts: [accounts[0], card], today });
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.equal(row.id, "creditCardDue:2:2026-11-25");
  assert.equal(row.date, today);
  assert.equal(row.scheduledPaymentDate, "2026-11-18");
  assert.equal(row.dueDate, "2026-11-25");
  assert.equal(row.carriedPayment, true);
  assert.equal(row.missedPayment, true);
  assert.equal(row.paymentOverdue, false);
  assert.equal(row.amount, 100);
  assert.equal(row.completed, false);
  assert.equal(row.balanceUsd, 900);
  assert.equal(row.statementStatus, "synced");
  assert.equal(row.statementSyncedAt, card.creditCardDue.syncedAt);
  assert.deepEqual({ plan, card }, before);
  const overdue = getCreditCardObligations([card], { today: "2026-11-26", carryPastPayments: true })[0];
  assert.equal(overdue.date, "2026-11-26");
  assert.equal(overdue.paymentOverdue, true);
  const historical = buildPlanRows({ ...base, startDate: "2026-11-15", endDate: "2026-11-19" }, document, 58,
    { accounts: [accounts[0], card], today });
  assert.equal(historical[0].date, "2026-11-18", "historical views keep the configured schedule");
  assert.equal(historical[0].carriedPayment, undefined);
  const onCutover = buildPlanRows({ ...plan, restart: { ...plan.restart, date: today } }, document, 58,
    { accounts: [accounts[0], card], today });
  assert.equal(onCutover[0].amount, 100, "resetting today does not make a known unpaid statement disappear");
  assert.equal(onCutover[0].carriedPayment, true);
});

test("locally recorded linked payments do not reclassify an unchanged bank statement as next month's purchases", () => {
  const { plan, document, accounts } = cardStatementFixture();
  const card = { ...accounts[1], isLinked: true, nativeCurrentBalance: 100,
    creditCardDue: { statementBalance: 100, dueDate: "2026-11-25", lastStatementDate: "2026-11-01" } };
  for (const amount of [50, 100]) {
    const transactions = [{ id: 101, accountId: 1, kind: "expense" }, { id: 102, accountId: 2, kind: "income" }]
      .map((row) => ({ ...row, date: "2026-11-22", amount, currency: "USD", merchant: "Card payment", category: "Transfer",
        planGenerated: true, awaitingBankSync: true, creditCardPaymentFor: 2, creditCardPaymentDueDate: "2026-11-25" }));
    const obligations = getCreditCardObligations([accounts[0], card], { transactions, today: "2026-11-22" });
    assert.equal(obligations.length, 1);
    assert.equal(obligations[0].amount, 100 - amount);
    assert.equal(obligations[0].paidAmount, amount);
    assert.equal(obligations[0].confirmedPaidAmount, 0);
    assert.equal(obligations[0].committedPaymentAmount, amount);
    assert.equal(obligations[0].awaitingBankSync, true);
    const rows = buildPlanRows(plan, document, 58, { accounts: [accounts[0], card], transactions, today: "2026-11-22" });
    assert.equal(rows.filter((row) => row.estimated).length, 0);
    assert.equal(rows.find((row) => row.source === "creditCardDue").completed, amount === 100);
    const synced = getCreditCardObligations([accounts[0], { ...card, nativeCurrentBalance: 100 - amount }],
      { transactions: transactions.map((row) => ({ ...row, awaitingBankSync: false, planGenerated: false, provider: "plaid" })), today: "2026-11-22" });
    assert.equal(synced.length, 1);
    assert.equal(synced[0].confirmedPaidAmount, amount);
    assert.equal(synced[0].committedPaymentAmount, 0);
    assert.equal(synced[0].amount, 100 - amount);
  }
});

test("a statement cannot be marked paid by a legacy Done flag without actual payment evidence", () => {
  const { plan, document, accounts } = cardStatementFixture();
  const rows = buildPlanRows({ ...plan, completedRows: [
    { rowId: "creditCardDue:2:2026-11-20", completedAt: "2026-11-05T12:00:00Z" },
  ] }, document, 58, { accounts, today: "2026-11-05" });
  assert.equal(rows[0].amount, 200);
  assert.equal(rows[0].paidAmount, 0);
  assert.equal(rows[0].completed, false);
  assert.equal(rows[0].completionSource, null);
});

test("a receiving card payment cannot consume an equal bank debit explicitly paying another card", () => {
  const { accounts } = cardStatementFixture();
  const cards = [accounts[0], accounts[1], { ...accounts[1], id: 3, name: "Other Card", mask: "5678" }];
  for (const attribution of [{ creditCardPaymentFor: 3 }, { merchant: "Payment Other Card 5678" }]) {
    const obligations = getCreditCardObligations(cards, { today: "2026-11-05", transactions: [
      { id: 101, accountId: 2, date: "2026-11-04", kind: "income", amount: 50, currency: "USD", merchant: "Payment", category: "Transfer" },
      { id: 102, accountId: 1, date: "2026-11-04", kind: "expense", amount: 50, currency: "USD", category: "Transfer", ...attribution },
    ] });
    assert.deepEqual(obligations.filter((row) => !row.estimated).map((row) => [row.creditAccountId, row.amount, row.paidAmount]),
      [[2, 150, 50], [3, 150, 50]]);
    assert.deepEqual(obligations.find((row) => row.creditAccountId === 2 && !row.estimated).paymentTransactionIds, [101]);
    assert.deepEqual(obligations.find((row) => row.creditAccountId === 3 && !row.estimated).paymentTransactionIds, [102]);
  }
});

test("future scheduled card purchases populate estimated monthly cycles without changing the issued statement", () => {
  for (const currency of ["USD", "PHP"]) {
    const { plan: base, document, accounts } = cardStatementFixture();
    const plan = { ...base, startDate: "2026-11-22", endDate: "2027-02-28", openingUsd: 1000, openingPhp: 1000,
      accountLinks: { [currency === "USD" ? "availableUsdAccountId" : "availablePhpAccountId"]: 1 } };
    const card = { ...accounts[1], isLinked: true, currency, nativeCurrentBalance: 2,
      creditCardDue: { statementBalance: 2, dueDate: "2026-12-18", lastStatementDate: "2026-11-20" } };
    const input = { ...document, bills: [{ id: "google", name: "Google", cadence: "monthly", dueDay: 18, amount: 2, currency, accountId: 2 }] };
    const before = structuredClone({ plan, input, card });
    const rows = buildPlanRows(plan, input, 58, { accounts: [{ ...accounts[0], currency }, card], today: "2026-11-22" });
    const dues = rows.filter((row) => row.source === "creditCardDue");
    assert.deepEqual(dues.map((row) => [row.dueDate, row.amount, Boolean(row.estimated)]), [
      ["2026-12-18", 2, false], ["2027-01-18", 2, true], ["2027-02-18", 2, true],
    ]);
    assert.equal(dues[0].statementBalance, 2);
    assert.equal(dues[0].projectedCycle, undefined);
    assert.equal(dues[1].estimatedClosingDate, "2026-12-20");
    assert.equal(dues[1].projectedCycle, true);
    assert.equal(dues[1].projectedCharges, 2);
    assert.equal(dues[1].statementBalance, null);
    assert.equal(rows.filter((row) => row.source === "bill").length, 3);
    assert.equal(rows.at(-1)[currency === "USD" ? "balanceUsd" : "balancePhp"], 994);
    const accountPlan = buildAccountPlan(plan, input, 58, { accounts: [{ ...accounts[0], currency }, card], today: "2026-11-22" });
    assert.equal(accountPlan.accounts.find((account) => account.accountId === 2).endingBalance, 2,
      "the final February charge remains unbilled for March rather than being charged twice");
    assert.deepEqual({ plan, input, card }, before);
  }
});

test("estimated cycles consume prior explicit payments once and carry refund credits without overpaying native debt", () => {
  const { plan: base, document, accounts } = cardStatementFixture();
  const plan = { ...base, startDate: "2026-11-22", endDate: "2027-02-28", accountLinks: { availableUsdAccountId: 1 },
    entries: [{ id: "pay", date: "2026-12-22", description: "Pay remaining card", kind: "transfer", amountMode: "cardBalance",
      amount: 2, currency: "USD", fromAccountId: 1, toAccountId: 2 }] };
  const card = { ...accounts[1], isLinked: true, nativeCurrentBalance: 2,
    creditCardDue: { statementBalance: 2, dueDate: "2026-12-18", lastStatementDate: "2026-11-20" } };
  const input = { ...document, bills: [{ id: "google", name: "Google", cadence: "monthly", dueDay: 18, amount: 2, currency: "USD", accountId: 2 }] };
  const rows = buildPlanRows(plan, input, 58, { accounts: [accounts[0], card], today: "2026-11-22" });
  assert.equal(rows.find((row) => row.entryId === "pay").amount, 2);
  assert.deepEqual(rows.filter((row) => row.source === "creditCardDue").map((row) => [row.dueDate, row.amount]),
    [["2026-12-18", 2], ["2027-02-18", 2]]);
  assert.equal(rows.at(-1).balanceUsd, 994);
  const cardPlan = buildAccountPlan(plan, input, 58, { accounts: [accounts[0], card], today: "2026-11-22" });
  assert.equal(cardPlan.accounts.find((account) => account.accountId === 2).endingBalance, 2);

  const refundedCard = { ...card, nativeCurrentBalance: 100,
    creditCardDue: { statementBalance: 0, dueDate: "2026-11-25", lastStatementDate: "2026-11-01" } };
  const refundedPlan = { ...plan, endDate: "2027-01-31", entries: [
    { id: "refund", date: "2026-11-23", description: "Purchase refund", kind: "income", amount: 150, currency: "USD", accountId: 2 },
    { id: "purchase", date: "2026-12-03", description: "Later purchase", kind: "expense", amount: 100, currency: "USD", accountId: 2 },
  ] };
  const refundedRows = buildPlanRows(refundedPlan, document, 58, { accounts: [accounts[0], refundedCard], today: "2026-11-22" });
  assert.deepEqual(refundedRows.filter((row) => row.source === "creditCardDue").map((row) => [row.dueDate, row.amount]),
    [["2026-12-25", 0], ["2027-01-25", 50]]);
  assert.equal(refundedRows.at(-1).balanceUsd, 950);
  const refundedAccounts = buildAccountPlan(refundedPlan, document, 58, { accounts: [accounts[0], refundedCard], today: "2026-11-22" });
  assert.equal(refundedAccounts.accounts.find((account) => account.accountId === 2).endingBalance, 0);
});

test("monthly cycle estimates use clamped closing and due anchors and do not invent unknown cycles", () => {
  const { plan: base, document, accounts } = cardStatementFixture();
  const plan = { ...base, startDate: "2028-01-20", endDate: "2028-04-30", accountLinks: { availableUsdAccountId: 1 }, entries: [
    { id: "feb", date: "2028-02-29", description: "Leap-day purchase", kind: "expense", amount: 10, currency: "USD", accountId: 2 },
    { id: "mar", date: "2028-03-30", description: "March purchase", kind: "expense", amount: 15, currency: "USD", accountId: 2 },
  ] };
  const card = { ...accounts[1], isLinked: true, nativeCurrentBalance: 0,
    creditCardDue: { statementBalance: 0, dueDate: "2028-01-31", lastStatementDate: "2028-01-05" } };
  const rows = buildPlanRows(plan, document, 58, { accounts: [accounts[0], card], today: "2028-01-20" });
  assert.deepEqual(rows.filter((row) => row.projectedCycle).map((row) => [row.estimatedClosingDate, row.dueDate, row.amount]),
    [["2028-03-05", "2028-03-31", 10], ["2028-04-05", "2028-04-30", 15]]);
  assert.equal(rows.at(-1).balanceUsd, 975);
  for (const changes of [
    { creditCardDue: { ...card.creditCardDue, lastStatementDate: null } },
    { creditCardDue: { ...card.creditCardDue, lastStatementDate: "2028-02-05" } },
    { creditCardDue: { ...card.creditCardDue, lastStatementDate: "2027-01-05" } },
    { isSyncExcluded: true }, { isArchived: true },
  ]) {
    const unknown = buildPlanRows(plan, document, 58, { accounts: [accounts[0], { ...card, ...changes }], today: "2028-01-20" });
    assert.equal(unknown.filter((row) => row.source === "creditCardDue").length, 0);
  }
});

test("future expense allocations on a card use their existing payday amounts in estimated cycles", () => {
  const { plan: base, document, accounts } = cardStatementFixture();
  const plan = { ...base, startDate: "2026-11-22", endDate: "2027-01-31", includeAllocations: true,
    accountLinks: { availableUsdAccountId: 1 }, rowOverrides: [
      { rowId: "allocation:food:2026-12-01", date: "2026-12-02", description: "Adjusted card groceries", amount: 30 },
    ] };
  const card = { ...accounts[1], isLinked: true, nativeCurrentBalance: 0,
    creditCardDue: { statementBalance: 0, dueDate: "2026-11-25", lastStatementDate: "2026-11-01" } };
  const input = { ...document, salary: { amount: 100, currency: "USD", payFrequency: "semimonthly", firstPayDate: "2026-12-01" },
    allocations: [{ id: "food", name: "Groceries", kind: "expense", amount: 20, currency: "USD", accountId: 2 }] };
  const rows = buildPlanRows(plan, input, 58, { accounts: [accounts[0], card], today: "2026-11-22" });
  const allocations = rows.filter((row) => row.source === "allocation");
  assert.equal(allocations.find((row) => row.id === "allocation:food:2026-12-01").amount, 30);
  assert.equal(allocations.find((row) => row.id === "allocation:food:2026-12-01").date, "2026-12-02");
  assert.deepEqual(rows.filter((row) => row.projectedCycle).map((row) => [row.dueDate, row.amount]), [["2027-01-25", 70]]);
  assert.equal(rows.at(-1).balanceUsd, 930);
  const projected = buildAccountPlan(plan, input, 58, { accounts: [accounts[0], card], today: "2026-11-22" });
  assert.equal(projected.accounts.find((account) => account.accountId === 2).endingBalance, 20);
});

test("entered manual card statements use the full native balance and saved autopay date", () => {
  for (const currency of ["USD", "PHP"]) {
    const { plan, document, accounts } = cardStatementFixture();
    const card = { ...accounts[1], currency, isLinked: false, creditCardDueStatus: "manual", nativeCurrentBalance: 14930.79,
      creditCardAutopayEnabled: true, creditCardAutopayDaysBeforeDue: 7,
      creditCardDue: { statementBalance: 14930.79, minimumPayment: 500, dueDate: "2026-11-20", lastStatementDate: "2026-10-25" } };
    const before = JSON.stringify(card);
    const rows = buildPlanRows({ ...plan, openingUsd: 20000, openingPhp: 20000 }, document, 63, { accounts: [card], today: "2026-11-08" });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].manualStatement, true);
    assert.equal(rows[0].date, "2026-11-13");
    assert.equal(rows[0].dueDate, "2026-11-20");
    assert.equal(rows[0].amount, 14930.79);
    assert.equal(rows[0][currency === "USD" ? "balanceUsd" : "balancePhp"], 5069.21);
    assert.equal(rows[0].completed, false);
    assert.equal(JSON.stringify(card), before);
  }
});

test("a new manual card statement replaces the stale full-debt estimate and preserves unbilled purchases for the next cycle", () => {
  const today = "2026-12-04";
  const checking = { id: 1, name: "Funding account", type: "checking", currency: "PHP", nativeCurrentBalance: 300 };
  const staleCard = { id: 2, name: "Manual credit card", type: "credit", currency: "PHP", isLinked: false,
    nativeCurrentBalance: 240.13, creditCardDueStatus: "manual", creditCardAutopayEnabled: true,
    creditCardAutopayDaysBeforeDue: 7, creditCardDue: { statementBalance: 1.69, minimumPayment: 1.69,
      lastStatementDate: "2026-11-03", dueDate: "2026-12-01" } };
  const priorPayment = [
    { id: 1, accountId: 1, kind: "expense", category: "Transfer Out", merchant: "Manual card payment" },
    { id: 2, accountId: 2, kind: "income", category: "Transfer In", merchant: "Card payment" },
  ].map((row) => ({ ...row, date: "2026-11-22", amount: 1.69, currency: "PHP" }));
  const purchase = { id: 3, date: today, accountId: 2, kind: "expense", currency: "PHP", amount: 15.91, merchant: "New purchase" };
  const stale = getCreditCardObligations([checking, staleCard], { today, transactions: priorPayment });
  assert.deepEqual(stale.map((row) => [row.date, row.amount, row.paidAmount, Boolean(row.estimated)]), [
    ["2026-11-24", 0, 1.69, false], ["2026-12-25", 240.13, 0, true],
  ], "the stale cycle reproduces the old full-current-debt estimate");

  const card = { ...staleCard, creditCardDue: { statementBalance: 224.22, minimumPayment: null,
    lastStatementDate: "2026-12-03", dueDate: "2026-12-28" } };
  const accounts = [checking, card];
  const document = { salary: {}, bills: [], allocations: [] };
  const plan = { id: "live", continuous: true, balanceMode: "live", startDate: today, endDate: "2027-01-31",
    accountLinks: { availablePhpAccountId: 1 }, startingAccounts: [{ accountId: 1, percentage: 100 }],
    openingUsd: 0, openingPhp: 0, includeIncome: false,
    includeTransactions: true, includeAllocations: false, includeAnnualReserve: false, entries: [] };
  const options = { today, accounts, transactions: [purchase], creditCardPaymentTransactions: priorPayment };
  const before = structuredClone({ plan, document, options });
  const rows = buildPlanRows(plan, document, 58, options);
  const dues = rows.filter((row) => row.source === "creditCardDue");
  assert.deepEqual(dues.map((row) => [row.date, row.dueDate, row.amount, Boolean(row.estimated)]), [
    ["2026-12-21", "2026-12-28", 224.22, false], ["2027-01-21", "2027-01-28", 15.91, true],
  ]);
  assert.equal(dues[0].statementBalance, 224.22);
  assert.equal(dues[0].paidAmount, 0, "the November payment cannot pay a statement issued in December");
  assert.deepEqual(dues[0].paymentTransactionIds, []);
  assert.equal(dues[0].completed, false);
  assert.equal(rows.find((row) => row.transactionId === purchase.id).php, 0, "a posted card purchase does not debit cash again");
  assert.equal(rows.at(-1).balancePhp, 59.87);
  const projection = buildAccountPlan(plan, document, 58, options);
  assert.equal(projection.accounts.find((account) => account.accountId === 2).endingBalance, 0);
  assert.equal(projection.accounts.find((account) => account.accountId === 1).endingBalance, 59.87);
  assert.deepEqual({ plan, document, options }, before);

  const withScheduledPurchase = buildPlanRows({ ...plan, entries: [{ id: "later-purchase", date: "2026-12-10",
    description: "Later card purchase", accountId: 2, kind: "expense", currency: "PHP", amount: 5 }] }, document, 58, options);
  assert.deepEqual(withScheduledPurchase.filter((row) => row.source === "creditCardDue")
    .map((row) => [row.date, row.amount, Boolean(row.estimated)]), [
    ["2026-12-21", 224.22, false], ["2027-01-21", 20.91, true],
  ], "future purchases can change the next estimate but cannot rewrite the issued statement");

  const paidCard = { ...card, nativeCurrentBalance: 230.13, creditCardDue: { ...card.creditCardDue,
    lastPaymentDate: today, lastPaymentAmount: 10 } };
  const partialPayment = priorPayment.map((row) => ({ ...row, id: row.id + 10, date: today, amount: 10 }));
  const remaining = getCreditCardObligations([checking, paidCard], { today, transactions: [...priorPayment, ...partialPayment] });
  assert.deepEqual(remaining.map((row) => [row.date, row.amount, row.paidAmount, Boolean(row.estimated)]), [
    ["2026-12-21", 214.22, 10, false], ["2027-01-21", 15.91, 0, true],
  ], "a new-cycle payment reduces its statement once and leaves post-statement purchases in the following cycle");
});

test("manual cards only estimate unbilled funds when entered statement details identify a cycle", () => {
  const { accounts } = cardStatementFixture();
  const card = { ...accounts[1], isLinked: false, creditCardDueStatus: "manual", nativeCurrentBalance: 350,
    creditCardDue: { statementBalance: 200, dueDate: "2026-11-20", lastStatementDate: "2026-10-25" } };
  const rows = getCreditCardObligations([card], { today: "2026-11-08" });
  assert.deepEqual(rows.map((row) => [row.date, row.amount, Boolean(row.estimated), row.manualStatement]), [
    ["2026-11-20", 200, false, true], ["2026-12-20", 150, true, true],
  ]);
  assert.deepEqual(getCreditCardObligations([{ ...card, creditCardDue: null }], { today: "2026-11-08" }), []);
  const zero = getCreditCardObligations([{ ...card, nativeCurrentBalance: 0,
    creditCardDue: { ...card.creditCardDue, statementBalance: 0 } }], { today: "2026-11-08" });
  assert.deepEqual(zero, []);
  const zeroStatementWithNewPurchases = getCreditCardObligations([{ ...card, nativeCurrentBalance: 150,
    creditCardAutopayEnabled: true, creditCardAutopayDaysBeforeDue: 7,
    creditCardDue: { statementBalance: 0, dueDate: "2026-11-20", lastStatementDate: null } }], { today: "2026-11-08" });
  assert.deepEqual(zeroStatementWithNewPurchases.map((row) => [row.date, row.dueDate, row.amount, row.estimated]), [
    ["2026-12-13", "2026-12-20", 150, true],
  ]);
});

test("posted manual card payments reduce the entered statement once even before the visible plan", () => {
  const { plan, document, accounts } = cardStatementFixture();
  accounts[1] = { ...accounts[1], isLinked: false, creditCardDueStatus: "manual", nativeCurrentBalance: 150,
    creditCardAutopayEnabled: true, creditCardAutopayDaysBeforeDue: 7 };
  const transactions = [
    { id: 1, date: "2026-11-03", kind: "expense", accountId: 1, amount: 50, currency: "USD", merchant: "Travel Card payment 1234", category: "Transfer Out" },
    { id: 2, date: "2026-11-03", kind: "income", accountId: 2, amount: 50, currency: "USD", merchant: "Card payment", category: "Transfer In" },
  ];
  const rows = buildPlanRows({ ...plan, startDate: "2026-11-08" }, document, 63,
    { accounts, transactions: [], creditCardPaymentTransactions: transactions, today: "2026-11-08" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].amount, 150);
  assert.equal(rows[0].paidAmount, 50);
  assert.equal(rows[0].balanceUsd, 850);
  assert.equal(rows[0].manualStatement, true);
  assert.equal(rows[0].date, "2026-11-13");
});

test("credit card autopay uses calendar days with a seven-day default and keeps the bank due date", () => {
  const card = { creditCardAutopayEnabled: true, creditCardDue: { dueDate: "2026-11-20" } };
  assert.equal(getCreditCardPaymentDate(card), "2026-11-13");
  assert.equal(getCreditCardPaymentDate({ ...card, creditCardAutopayEnabled: false }), "2026-11-20");
  assert.equal(getCreditCardPaymentDate({ ...card, creditCardAutopayDaysBeforeDue: 0 }), "2026-11-20");
  assert.equal(getCreditCardPaymentDate(card, "2026-01-03"), "2025-12-27");
  assert.equal(getCreditCardPaymentDate(card, "2028-03-03"), "2028-02-25");
  assert.equal(getCreditCardPaymentDate({ ...card, creditCardAutopayDaysBeforeDue: 31 }, "2026-03-03"), "2026-01-31");
  for (const value of [-1, 32, 1.5, "7", null])
    assert.equal(getCreditCardPaymentDate({ ...card, creditCardAutopayDaysBeforeDue: value }), "2026-11-13");
  assert.equal(getCreditCardPaymentDate(card, "2026-11-31"), "");
  assert.equal(card.creditCardDue.dueDate, "2026-11-20");
});

test("autopay shifts statement and estimated cash flow while preserving statement identity and amounts", () => {
  const { plan, document, accounts } = cardStatementFixture();
  const before = JSON.stringify(accounts);
  const baseline = getCreditCardObligations(accounts, { today: "2026-11-05" });
  const linked = [accounts[0], { ...accounts[1], isLinked: true, creditCardAutopayEnabled: true,
    creditCardAutopayDaysBeforeDue: 7 }];
  const rows = buildPlanRows(plan, document, 63, { accounts: linked, today: "2026-11-05" });
  assert.deepEqual(rows.map((row) => [row.id, row.date, row.dueDate, row.amount, Boolean(row.estimated)]), [
    ["creditCardDue:2:2026-11-20", "2026-11-13", "2026-11-20", 200, false],
    ["creditCardDue:2:2026-12-20", "2026-12-13", "2026-12-20", 300, true],
  ]);
  assert.equal(rows[0].id, baseline[0].id);
  assert.equal(rows[0].autopayEnabled, true);
  assert.equal(rows[0].autopayDaysBeforeDue, 7);
  assert.equal(rows[0].balanceUsd, 800);
  assert.equal(rows[1].balanceUsd, 500);
  const early = buildPlanRows({ ...plan, endDate: "2026-11-13" }, document, 63, { accounts: linked, today: "2026-11-05" });
  assert.equal(early.length, 1);
  assert.equal(early[0].date, "2026-11-13");
  assert.deepEqual(buildPlanRows({ ...plan, endDate: "2026-11-12" }, document, 63,
    { accounts: linked, today: "2026-11-05" }), []);
  assert.equal(JSON.stringify(accounts), before);
});

test("early posted autopay is recognized without a statement close and leaves only the unpaid remainder", () => {
  const { plan, document, accounts } = cardStatementFixture();
  accounts[1] = { ...accounts[1], nativeCurrentBalance: 0, creditCardAutopayEnabled: true, creditCardAutopayDaysBeforeDue: 7,
    creditCardDue: { statementBalance: 200, dueDate: "2026-11-20" } };
  const transactions = [
    { id: 1, date: "2026-11-13", kind: "expense", accountId: 1, currency: "USD", amount: 200, merchant: "Travel Card autopay 1234", category: "Transfer Out" },
    { id: 2, date: "2026-11-13", kind: "income", accountId: 2, currency: "USD", amount: 200, merchant: "Automatic payment", category: "Transfer In" },
  ];
  const rows = buildPlanRows(plan, document, 63, { accounts, transactions, today: "2026-11-14" });
  const due = rows.find((row) => row.source === "creditCardDue");
  assert.equal(due.amount, 0);
  assert.equal(due.paidAmount, 200);
  assert.equal(due.completed, true);
  assert.equal(rows.at(-1).balanceUsd, 800);
  const pending = getCreditCardObligations(accounts, { transactions: transactions.map((row) => ({ ...row, pending: true })), today: "2026-11-14" });
  assert.equal(pending[0].amount, 200);
});

test("explicit payment-cycle provenance recognizes early partial payments without reusing them for the next statement", () => {
  const { accounts } = cardStatementFixture();
  accounts[1] = { ...accounts[1], nativeCurrentBalance: 150, creditCardDueStatus: "manual",
    creditCardDue: { statementBalance: 200, dueDate: "2027-01-01", lastStatementDate: null } };
  const transactions = [
    { id: 101, accountId: 1, kind: "expense" }, { id: 102, accountId: 2, kind: "income" },
  ].map((row) => ({ ...row, date: "2026-11-18", currency: "USD", amount: 50,
    merchant: "Early card payment", creditCardPaymentFor: 2, creditCardPaymentDueDate: "2027-01-01" }));
  const early = getCreditCardObligations(accounts, { transactions, today: "2026-11-18" });
  assert.equal(early[0].amount, 150);
  assert.equal(early[0].paidAmount, 50);
  assert.deepEqual(early[0].paymentTransactionIds, [102, 101]);
  const next = getCreditCardObligations([accounts[0], { ...accounts[1], creditCardDue: {
    statementBalance: 150, dueDate: "2027-02-01", lastStatementDate: null,
  } }], { transactions, today: "2027-01-20" });
  assert.equal(next[0].amount, 150);
  assert.equal(next[0].paidAmount, 0);
});

test("live card-payment entries follow remaining debt after early payments and new purchases without a statement", () => {
  const { plan: base, document, accounts } = cardStatementFixture();
  const plan = { ...base, id: "live", endDate: "2027-01-01", openingUsd: 0,
    startingAccounts: [{ accountId: 1, percentage: 100 }], entries: [
      { id: "scheduled", date: "2027-01-01", description: "Card payment", kind: "transfer", amountMode: "cardBalance",
        fromAccountId: 1, toAccountId: 2, amount: 500, currency: "USD" },
    ] };
  const card = { ...accounts[1], creditCardDue: null, nativeCurrentBalance: 300 };
  for (const balance of [300, 350, 0, -20]) {
    const rows = buildPlanRows(plan, document, 63, { accounts: [accounts[0], { ...card, nativeCurrentBalance: balance }], today: "2026-11-18" });
    const payment = rows.find((row) => row.entryId === "scheduled");
    assert.equal(payment.amount, Math.max(0, balance));
    assert.equal(payment.balanceUsd, 1000 - Math.max(0, balance));
    assert.equal(payment.creditCardPaymentFor, 2);
  }
  const entry = { id: "early", date: "2026-11-18", description: "Early card payment", kind: "transfer",
    amount: 200, fromAccountId: 1, toAccountId: 2, currency: "USD" };
  const transactions = [
    { id: 101, accountId: 1, kind: "expense" }, { id: 102, accountId: 2, kind: "income" },
  ].map((row) => ({ ...row, planId: plan.id, planRowId: "entry:early", creditCardPaymentFor: 2,
    date: "2026-11-18", amount: 200, currency: "USD", merchant: "Card payment", category: "Transfer" }));
  const recorded = buildPlanRows({ ...plan, entries: [entry, ...plan.entries] }, document, 63,
    { accounts: [{ ...accounts[0], nativeCurrentBalance: 800 }, card], transactions, today: "2026-11-18" });
  assert.equal(recorded.find((row) => row.entryId === "scheduled").amount, 300);
  assert.equal(recorded.find((row) => row.entryId === "early").completionSource, "plan");
  assert.equal(recorded.at(-1).balanceUsd, 500);
  assert.equal(recorded.filter((row) => row.entryId === "early").length, 1);
});

test("a scheduled live card balance accounts for earlier unpaid commitments and replaces covered statement forecasts", () => {
  const { plan: base, document, accounts } = cardStatementFixture();
  const plan = { ...base, id: "live", entries: [
    { id: "partial", date: "2026-11-10", description: "Pay some", kind: "transfer", fromAccountId: 1, toAccountId: 2,
      amount: 80, currency: "USD" },
    { id: "remaining", date: "2026-11-18", description: "Pay rest", kind: "transfer", amountMode: "cardBalance",
      fromAccountId: 1, toAccountId: 2, amount: 500, currency: "USD" },
  ] };
  const rows = buildPlanRows(plan, document, 63, { accounts, today: "2026-11-05" });
  assert.equal(rows.find((row) => row.entryId === "remaining").amount, 420);
  assert.equal(rows.filter((row) => row.source === "creditCardDue").length, 0);
  assert.equal(rows.at(-1).balanceUsd, 500);
});

test("successive live card payments include future charges and refunds, then reset projected debt", () => {
  const { plan: base, document, accounts } = cardStatementFixture();
  const plan = { ...base, id: "future-card", endDate: "2027-01-01", entries: [
    { id: "purchase", date: "2026-11-20", description: "Card purchase", kind: "expense", accountId: 2, amount: 50, currency: "USD" },
    { id: "refund", date: "2026-11-21", description: "Refund", kind: "income", accountId: 2, amount: 10, currency: "USD" },
    { id: "first", date: "2026-12-01", description: "Pay full card", kind: "transfer", amountMode: "cardBalance",
      fromAccountId: 1, toAccountId: 2, amount: 300, currency: "USD" },
    { id: "later", date: "2026-12-05", description: "Later purchase", kind: "expense", accountId: 2, amount: 30, currency: "USD" },
    { id: "second", date: "2027-01-01", description: "Pay full card again", kind: "transfer", amountMode: "cardBalance",
      fromAccountId: 1, toAccountId: 2, amount: 300, currency: "USD" },
  ] };
  const rows = buildPlanRows(plan, document, 63, { accounts: [accounts[0], { ...accounts[1], nativeCurrentBalance: 300, creditCardDue: null }], today: "2026-11-18" });
  assert.equal(rows.find((row) => row.entryId === "first").amount, 340);
  assert.equal(rows.find((row) => row.entryId === "second").amount, 30);
  assert.equal(rows.at(-1).balanceUsd, 630);
});

test("future card bills are included once while earlier statement payments reduce the next live payment", () => {
  const { plan: base, document, accounts } = cardStatementFixture();
  const plan = { ...base, id: "future-bills", endDate: "2027-01-01", entries: [
    { id: "next", date: "2027-01-01", description: "Remaining card", kind: "transfer", amountMode: "cardBalance",
      fromAccountId: 1, toAccountId: 2, amount: 500, currency: "USD" },
  ] };
  const rows = buildPlanRows(plan, { ...document, bills: [{ id: "bill", name: "New card bill", cadence: "monthly",
    dueDay: 1, amount: 100, currency: "USD", accountId: 2 }] }, 63,
    { accounts: [accounts[0], { ...accounts[1], isLinked: true }], today: "2026-11-05" });
  // Three unpaid monthly card charges land inside this plan. The original
  // statement and next-cycle estimate cover only the live 500 debt.
  assert.equal(rows.find((row) => row.entryId === "next").amount, 300);
  assert.equal(rows.filter((row) => row.source === "creditCardDue").reduce((total, row) => total + row.amount, 0), 500);
  assert.equal(rows.at(-1).balanceUsd, 200);
});

test("recorded conversions retain frozen native amounts and one running cash movement after rates change", () => {
  const plan = { id: "conversion", startDate: "2026-11-18", endDate: "2026-11-18", openingUsd: 100, openingPhp: 0,
    includeIncome: false, includeAllocations: false, includeAnnualReserve: false, entries: [
      { id: "convert", date: "2026-11-18", kind: "conversion", description: "Convert", amount: 10,
        currency: "USD", fromAccountId: 1, toAccountId: 2 },
    ] };
  const accounts = [{ id: 1, type: "checking", currency: "USD", nativeCurrentBalance: 90 },
    { id: 2, type: "checking", currency: "PHP", nativeCurrentBalance: 630 }];
  const transactions = [{ id: 101, accountId: 1, kind: "expense", currency: "USD", amount: 10 },
    { id: 102, accountId: 2, kind: "income", currency: "PHP", amount: 630 }].map((row) => ({ ...row,
      date: "2026-11-18", planId: plan.id, planRowId: "entry:convert", category: "Transfer" }));
  for (const includeTransactions of [true, false]) {
    const rows = buildPlanRows({ ...plan, includeTransactions }, { salary: {}, bills: [], allocations: [] }, 70,
      { accounts, transactions, today: "2026-11-18" });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].usd, -10);
    assert.equal(rows[0].php, 630);
    assert.equal(rows[0].recordedConversionAmount, 630);
    assert.equal(rows[0].balanceUsd, 90);
    assert.equal(rows[0].balancePhp, 630);
  }
});

test("autopay defaults do not apply a second early payment to an unissued estimate", () => {
  const { plan, document, accounts } = cardStatementFixture();
  accounts[1] = { ...accounts[1], isLinked: true, nativeCurrentBalance: 300,
    creditCardAutopayEnabled: true, creditCardAutopayDaysBeforeDue: 7,
    creditCardDue: { statementBalance: 0, dueDate: "2026-12-20" } };
  const rows = buildPlanRows(plan, document, 63, { accounts, today: "2026-11-05" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].estimated, true);
  assert.equal(rows[0].date, "2026-12-13");
  assert.equal(rows[0].dueDate, "2026-12-20");
  assert.equal(rows[0].amount, 300);
});

test("known next-cycle estimates roll forward after their autopay date passes", () => {
  const { accounts } = cardStatementFixture();
  const card = { ...accounts[1], isLinked: true, creditCardAutopayEnabled: true, creditCardAutopayDaysBeforeDue: 7,
    creditCardDue: { statementBalance: 200, dueDate: "2026-10-20", lastStatementDate: "2026-09-25" } };
  const estimate = getCreditCardObligations([card], { today: "2026-11-15" }).find((row) => row.estimated);
  assert.equal(estimate.date, "2026-12-13");
  assert.equal(estimate.dueDate, "2026-12-20");
  const shortMonth = { ...card, creditCardAutopayDaysBeforeDue: 31,
    creditCardDue: { statementBalance: 200, dueDate: "2026-01-01", lastStatementDate: "2025-12-05" } };
  const next = getCreditCardObligations([shortMonth], { today: "2026-01-31" }).find((row) => row.estimated);
  assert.equal(next.date, "2026-03-01");
  assert.equal(next.dueDate, "2026-04-01");
});

test("a linked Venture X balance with no issued statement appears once on its reported future due date", () => {
  const { plan, document, accounts } = cardStatementFixture();
  accounts[1] = { ...accounts[1], name: "Venture X", isLinked: true, nativeCurrentBalance: 1380.16,
    creditCardDue: { statementBalance: 0, minimumPayment: 0, dueDate: "2026-12-18", lastStatementDate: null } };
  const before = JSON.stringify(accounts);
  const obligations = getCreditCardObligations(accounts, { today: "2026-11-05" });
  assert.equal(obligations.length, 1);
  assert.equal(obligations[0].estimated, true);
  assert.equal(obligations[0].estimatedBalance, 1380.16);
  assert.equal(obligations[0].statementBalance, null);
  assert.equal(obligations[0].estimateDateIsReported, true);
  assert.deepEqual(obligations[0].paymentTransactionIds, []);
  assert.deepEqual(buildPlanRows({ ...plan, startDate: "2026-11-06", endDate: "2026-12-04" }, document, 63,
    { accounts, today: "2026-11-05" }), []);
  const rows = buildPlanRows({ ...plan, startDate: "2026-11-06", endDate: "2027-11-05" }, document, 63,
    { accounts, today: "2026-11-05" });
  assert.deepEqual(rows.map((row) => [row.id, row.date, row.amount, row.usd, row.completed]), [
    ["creditCardDue:2:2026-12-18", "2026-12-18", 1380.16, -1380.16, false],
  ]);
  assert.equal(JSON.stringify(accounts), before);
});

test("unbilled debt subtracts the remaining paid statement before a separate next-cycle estimate", () => {
  const { plan, document, accounts } = cardStatementFixture();
  accounts[1] = { ...accounts[1], isLinked: true,
    creditCardDue: { ...accounts[1].creditCardDue, lastPaymentDate: "2026-11-03", lastPaymentAmount: 50 } };
  const rows = buildPlanRows(plan, document, 63, { accounts, today: "2026-11-05" });
  assert.deepEqual(rows.map((row) => [row.date, row.amount, row.paidAmount, Boolean(row.estimated)]), [
    ["2026-11-20", 150, 50, false], ["2026-12-20", 350, 0, true],
  ]);
  assert.equal(rows.at(-1).balanceUsd, 500);
  const laterPlan = buildPlanRows({ ...plan, startDate: "2026-12-01" }, document, 63, { accounts, today: "2026-11-05" });
  assert.equal(laterPlan[0].amount, 350);
  assert.equal(laterPlan[0].estimateDateIsReported, false);
  assert.equal(laterPlan[0].statementBalance, null);
});

test("an issued zero statement uses the next cycle while an unknown statement uses a future reported due", () => {
  const { accounts } = cardStatementFixture();
  const card = { ...accounts[1], isLinked: true, nativeCurrentBalance: 100 };
  const zero = getCreditCardObligations([{ ...card,
    creditCardDue: { statementBalance: 0, dueDate: "2026-11-20", lastStatementDate: "2026-10-25" } }], { today: "2026-11-05" });
  assert.deepEqual(zero.map((row) => [row.date, row.amount, row.estimateDateIsReported]), [["2026-12-20", 100, false]]);
  const unknown = getCreditCardObligations([{ ...card,
    creditCardDue: { statementBalance: null, dueDate: "2026-12-18", lastStatementDate: "2026-10-25" } }], { today: "2026-11-05" });
  assert.deepEqual(unknown.map((row) => [row.date, row.amount, row.estimateDateIsReported]), [["2026-12-18", 100, true]]);
});

test("estimated monthly due dates clamp short months and roll past anchors without repeating debt", () => {
  const { accounts } = cardStatementFixture();
  const card = { ...accounts[1], isLinked: true,
    creditCardDue: { statementBalance: 200, dueDate: "2026-01-31", lastStatementDate: "2026-01-05" } };
  let estimates = getCreditCardObligations([card], { today: "2026-01-20" }).filter((row) => row.estimated);
  assert.deepEqual(estimates.map((row) => [row.date, row.amount]), [["2026-02-28", 300]]);
  estimates = getCreditCardObligations([card], { today: "2026-03-01" }).filter((row) => row.estimated);
  assert.deepEqual(estimates.map((row) => [row.date, row.amount]), [["2026-03-31", 300]]);
  card.creditCardDue.dueDate = "2028-01-31";
  card.creditCardDue.lastStatementDate = "2028-01-05";
  assert.equal(getCreditCardObligations([card], { today: "2028-01-20" }).find((row) => row.estimated).date, "2028-02-29");
});

test("unavailable, zero, negative and unlinked current balances cannot create a speculative card payment", () => {
  const { accounts } = cardStatementFixture();
  const card = { ...accounts[1], isLinked: true,
    creditCardDue: { statementBalance: 0, dueDate: "2026-12-18" } };
  for (const nativeCurrentBalance of [null, undefined, "", 0, -10, Number.NaN])
    assert.deepEqual(getCreditCardObligations([{ ...card, nativeCurrentBalance }], { today: "2026-11-05" }), []);
  for (const change of [
    { isLinked: false }, { isLinked: undefined }, { isArchived: true }, { mergedIntoAccountId: 4 },
    { creditCardDue: { statementBalance: 0, dueDate: null } },
    { creditCardDue: { statementBalance: 0, dueDate: "2026-11-31" } },
    { creditCardDue: { statementBalance: 0, dueDate: "2026-10-18" } },
    { creditCardDue: { statementBalance: -10, dueDate: "2026-12-18" } },
  ]) assert.deepEqual(getCreditCardObligations([{ ...card, ...change }], { today: "2026-11-05" }), []);
});

test("planned card transfers split once between the current statement and next-cycle balance", () => {
  const { plan, document, accounts } = cardStatementFixture();
  accounts[1] = { ...accounts[1], isLinked: true };
  const entry = { id: "pay", date: "2026-11-18", description: "Pay card", kind: "transfer",
    fromAccountId: 1, toAccountId: 2, amount: 250, currency: "USD" };
  const rows = buildPlanRows({ ...plan, entries: [entry] }, document, 63, { accounts, today: "2026-11-05" });
  assert.deepEqual(rows.filter((row) => row.source === "creditCardDue").map((row) => [row.amount, row.plannedPaymentAmount]), [[0, 200], [250, 50]]);
  assert.equal(rows.at(-1).balanceUsd, 500);
  assert.equal(rows.find((row) => row.estimated).completed, false);
  const late = buildPlanRows({ ...plan, entries: [{ ...entry, date: "2026-11-25" }] }, document, 63, { accounts, today: "2026-11-05" });
  assert.deepEqual(late.filter((row) => row.source === "creditCardDue").map((row) => [row.amount, row.plannedPaymentAmount]), [[200, 0], [50, 250]]);
  assert.equal(late.at(-1).balanceUsd, 500);
});

test("bank-reflected transfers and purchases do not reduce or charge an estimate twice", () => {
  const { plan, document, accounts } = cardStatementFixture();
  accounts[1] = { ...accounts[1], isLinked: true, nativeCurrentBalance: 450 };
  const entry = { id: "paid", date: "2026-11-03", description: "Pay card", kind: "transfer",
    fromAccountId: 1, toAccountId: 2, amount: 50, currency: "USD" };
  const rows = buildPlanRows({ ...plan, entries: [entry] }, document, 63, { accounts, today: "2026-11-05", transactions: [
    { id: 1, date: "2026-11-03", amount: 50, currency: "USD", kind: "income", accountId: 2, category: "Transfer In" },
    { id: 2, date: "2026-11-03", amount: 50, currency: "USD", kind: "expense", accountId: 1, category: "Transfer Out" },
    { id: 3, date: "2026-11-04", amount: 30, currency: "USD", kind: "expense", accountId: 2, merchant: "Market" },
  ] });
  assert.deepEqual(rows.filter((row) => row.source === "creditCardDue").map((row) => [row.amount, row.plannedPaymentAmount]), [[150, 0], [300, 0]]);
  assert.equal(rows.find((row) => row.transactionId === 3).usd, 0);
  assert.equal(rows.at(-1).balanceUsd, 500);
});

test("an issued statement replaces the prior estimate with the same dated payment identity", () => {
  const { plan, document, accounts } = cardStatementFixture();
  const card = { ...accounts[1], isLinked: true, nativeCurrentBalance: 1380.16,
    creditCardDue: { statementBalance: 0, dueDate: "2026-12-18" } };
  const estimated = buildPlanRows(plan, document, 63, { accounts: [card], today: "2026-11-05" });
  card.creditCardDue = { statementBalance: 1380.16, dueDate: "2026-12-18", lastStatementDate: "2026-11-23" };
  const issued = buildPlanRows(plan, document, 63, { accounts: [card], today: "2026-11-24" });
  assert.equal(estimated.length, 1);
  assert.equal(issued.length, 1);
  assert.equal(issued[0].id, estimated[0].id);
  assert.equal(issued[0].amount, 1380.16);
  assert.equal(Boolean(issued[0].estimated), false);
});

test("same-day posted transfers cannot pay an unissued estimate a second time", () => {
  const { plan, document, accounts } = cardStatementFixture();
  for (const statementBalance of [0, null]) {
    const linked = [accounts[0], { ...accounts[1], isLinked: true, nativeCurrentBalance: 1000,
      creditCardDue: { statementBalance, dueDate: "2026-12-18" } }];
    const rows = buildPlanRows({ ...plan, entries: [
      { id: "paid-today", date: "2026-11-05", description: "Pay card", kind: "transfer",
        fromAccountId: 1, toAccountId: 2, amount: 300, currency: "USD" },
    ] }, document, 63, { accounts: linked, today: "2026-11-05", transactions: [
      { id: 1, date: "2026-11-05", amount: 300, currency: "USD", kind: "income", accountId: 2, category: "Debt", merchant: "Automatic payment" },
      { id: 2, date: "2026-11-05", amount: 300, currency: "USD", kind: "expense", accountId: 1, category: "Debt", merchant: "Travel Card payment" },
    ] });
    const estimate = rows.find((row) => row.estimated);
    assert.equal(estimate.amount, 1000);
    assert.equal(estimate.plannedPaymentAmount, 0);
    assert.equal(estimate.paidAmount, 0);
    assert.deepEqual(estimate.paymentTransactionIds, []);
    assert.equal(rows.find((row) => row.entryId === "paid-today").completed, true);
    assert.equal(rows.at(-1).balanceUsd, -300);
  }
});

test("linked full statement dues appear once on their actual dates in each native currency", () => {
  const { plan, document, accounts } = cardStatementFixture();
  const input = [...accounts, { ...accounts[1], id: 3, name: "PHP Card", currency: "PHP",
    creditCardDue: { statementBalance: 3250.25, minimumPayment: 100, dueDate: "2026-11-30" } }];
  const before = JSON.stringify(input);
  const rows = buildPlanRows(plan, document, 63, { accounts: input, today: "2026-11-04" });
  assert.deepEqual(rows.map((row) => [row.id, row.date, row.amount, row.usd, row.php]), [
    ["creditCardDue:2:2026-11-20", "2026-11-20", 200, -200, 0],
    ["creditCardDue:3:2026-11-30", "2026-11-30", 3250.25, 0, -3250.25],
  ]);
  assert.equal(rows[0].editable, false);
  assert.equal(rows[0].accountId, null);
  assert.equal(rows[0].creditAccountId, 2);
  assert.equal(rows.at(-1).balanceUsd, 800);
  assert.equal(rows.at(-1).balancePhp, 6749.75);
  assert.equal(JSON.stringify(input), before);
});

test("missing, invalid, zero, removed and out-of-range statements never use the current balance or minimum", () => {
  const { plan, document, accounts } = cardStatementFixture();
  for (const change of [
    { creditCardDue: null },
    { creditCardDue: { statementBalance: null, minimumPayment: 20, dueDate: "2026-11-20" } },
    { creditCardDue: { statementBalance: "", dueDate: "2026-11-20" } },
    { creditCardDue: { statementBalance: 200, dueDate: "2026-11-31" } },
    { creditCardDue: { statementBalance: 200, dueDate: "2027-01-20" } },
    { creditCardDue: { statementBalance: 0, dueDate: "2026-11-20" } },
    { creditCardDue: { statementBalance: -20, dueDate: "2026-11-20" } },
    { isArchived: true }, { mergedIntoAccountId: 5 }, { currency: "CAD" }, { type: "loan" },
  ]) assert.deepEqual(buildPlanRows(plan, document, 63, { accounts: [{ ...accounts[1], ...change }] }), []);
});

test("credit purchases and card-billed plans change debt while statement dues alone consume available cash", () => {
  const { plan, document, accounts } = cardStatementFixture();
  const rows = buildPlanRows(plan, { ...document, bills: [
    { id: "streaming", name: "Streaming", cadence: "monthly", amount: 10, currency: "USD", dueDay: 10, accountId: 2 },
  ] }, 63, { accounts, today: "2026-11-04", transactions: [
    { id: 10, date: "2026-11-02", amount: 40, currency: "USD", kind: "expense", accountId: 2, category: "Groceries", merchant: "Market" },
    { id: 11, date: "2026-11-03", amount: 5, currency: "USD", kind: "income", accountId: 2, category: "Shopping", merchant: "Refund" },
  ] });
  assert.ok(rows.filter((row) => row.source !== "creditCardDue").every((row) => row.cardCreditActivity && row.usd === 0));
  assert.equal(rows.at(-1).balanceUsd, 800);
  // A card purchase changes debt even before statement details are available.
  const withoutDues = buildPlanRows(plan, document, 63, { accounts: [accounts[0], { ...accounts[1], creditCardDue: null }],
    transactions: [{ id: 10, date: "2026-11-02", amount: 40, currency: "USD", kind: "expense", accountId: 2 }] });
  assert.equal(withoutDues.at(-1).balanceUsd, 1000);
  assert.equal(withoutDues.at(-1).cardCreditActivity, true);
});

test("posted partial card payments reduce the remaining statement once despite both transfer legs and shifted provider dates", () => {
  const { plan, document, accounts } = cardStatementFixture();
  accounts[1].creditCardDue = { ...accounts[1].creditCardDue, lastPaymentAmount: 50, lastPaymentDate: "2026-11-05" };
  const transactions = [
    { id: 10, date: "2026-11-02", amount: 30, currency: "USD", kind: "income", accountId: 2, category: "Transfer In" },
    { id: 11, date: "2026-11-02", amount: 30, currency: "USD", kind: "expense", accountId: 1, category: "Loan Payments" },
    { id: 12, date: "2026-11-04", amount: 50, currency: "USD", kind: "income", accountId: 2, merchant: "Automatic payment" },
    { id: 13, date: "2026-11-04", amount: 50, currency: "USD", kind: "expense", accountId: 1, category: "Transfer Out" },
  ];
  const rows = buildPlanRows(plan, document, 63, { accounts, transactions, today: "2026-11-06" });
  const due = rows.find((row) => row.source === "creditCardDue");
  assert.equal(due.statementBalance, 200);
  assert.equal(due.paidAmount, 80);
  assert.equal(due.amount, 120);
  assert.equal(due.completed, false);
  assert.deepEqual(due.paymentTransactionIds, [10, 12, 11, 13]);
  assert.equal(rows.at(-1).balanceUsd, 800);
  assert.equal(rows.find((row) => row.transactionId === 13).scheduledSource, "creditCardDue");
});

test("provider payment evidence completes a fully paid statement without inventing another cash payment", () => {
  const { plan, document, accounts } = cardStatementFixture();
  accounts[1].creditCardDue = { ...accounts[1].creditCardDue, lastPaymentDate: "2026-11-03", lastPaymentAmount: 200 };
  const [due] = buildPlanRows(plan, document, 63, { accounts, today: "2026-11-04" });
  assert.equal(due.amount, 0);
  assert.equal(due.usd, 0);
  assert.equal(due.paidAmount, 200);
  assert.equal(due.completed, true);
  assert.equal(due.completionSource, "transaction");
  assert.equal(due.balanceUsd, 1000);
});

test("duplicate payment records reduce a statement once and another card purchase cannot act as its bank debit", () => {
  const { plan, document, accounts } = cardStatementFixture();
  const payment = { id: 1, date: "2026-11-02", amount: 40, currency: "USD", kind: "income", accountId: 2, category: "Transfer In" };
  accounts.push({ id: 3, type: "credit", name: "Other Card", currency: "USD", nativeCurrentBalance: 0 });
  const rows = buildPlanRows(plan, document, 63, { accounts, today: "2026-11-04", transactions: [
    payment, { ...payment },
    { id: 2, date: "2026-11-02", amount: 40, currency: "USD", kind: "expense", accountId: 3, category: "Transfer Out", merchant: "Travel Card payment" },
  ] });
  const due = rows.find((row) => row.source === "creditCardDue");
  assert.equal(due.paidAmount, 40);
  assert.deepEqual(due.paymentTransactionIds, [1]);
  assert.equal(due.amount, 160);
});

test("pending payments, refunds and payments before statement close do not satisfy a statement", () => {
  const { plan, document, accounts } = cardStatementFixture();
  accounts[1].creditCardDue = { ...accounts[1].creditCardDue, lastPaymentDate: "2026-10-23", lastPaymentAmount: 200 };
  const rows = buildPlanRows(plan, document, 63, { accounts, today: "2026-11-04", transactions: [
    { id: 1, date: "2026-11-02", amount: 200, currency: "USD", kind: "income", accountId: 2, category: "Transfer", pending: true },
    { id: 2, date: "2026-11-03", amount: 200, currency: "USD", kind: "income", accountId: 2, category: "Shopping", merchant: "Refund" },
    { id: 3, date: "2026-10-23", amount: 200, currency: "USD", kind: "income", accountId: 2, category: "Transfer" },
  ] });
  assert.equal(rows.at(-1).amount, 200);
  assert.equal(rows.at(-1).paidAmount, 0);
  assert.equal(rows.at(-1).balanceUsd, 800);
});

test("payments posted well after the due date satisfy overdue statements using either bank records or provider metadata", () => {
  const { plan, document, accounts } = cardStatementFixture();
  for (const viaMetadata of [false, true]) {
    accounts[1].creditCardDue = { ...accounts[1].creditCardDue,
      lastPaymentDate: viaMetadata ? "2026-11-30" : null, lastPaymentAmount: viaMetadata ? 200 : null };
    const rows = buildPlanRows(plan, document, 63, { accounts, today: "2026-12-01", transactions: viaMetadata ? [] : [
      { id: 1, date: "2026-11-30", amount: 200, currency: "USD", kind: "income", accountId: 2, category: "Transfer In" },
      { id: 2, date: "2026-11-30", amount: 200, currency: "USD", kind: "expense", accountId: 1, category: "Transfer Out" },
    ] });
    const due = rows.find((row) => row.source === "creditCardDue");
    assert.equal(due.amount, 0);
    assert.equal(due.paidAmount, 200);
    assert.equal(due.completed, true);
    assert.equal(rows.at(-1).balanceUsd, viaMetadata ? 1000 : 800);
  }
});

test("a bank debit cannot pay two cards at the same issuer and a mask identifies a single card", () => {
  const { plan, document, accounts } = cardStatementFixture();
  accounts.push({ ...accounts[1], id: 3, name: "Rewards Card", mask: "5678" });
  const debit = { id: 10, date: "2026-11-02", amount: 200, currency: "USD", kind: "expense", accountId: 1,
    category: "Loan Payments", merchant: "Example Bank payment" };
  let rows = buildPlanRows(plan, document, 63, { accounts, transactions: [debit], today: "2026-11-04" });
  assert.deepEqual(rows.filter((row) => row.source === "creditCardDue").map((row) => row.paidAmount), [0, 0]);
  rows = buildPlanRows(plan, document, 63, { accounts, transactions: [{ ...debit, merchant: "Example Bank 5678 payment" }], today: "2026-11-04" });
  assert.deepEqual(rows.filter((row) => row.source === "creditCardDue").map((row) => row.paidAmount), [0, 200]);
  assert.equal(rows.at(-1).balanceUsd, 600);
});

test("renamed cards retain their bank names for unique payment attribution", () => {
  const { accounts } = cardStatementFixture();
  accounts[1] = { ...accounts[1], name: "Household spending", officialName: "Travel Card" };
  accounts.push({ ...accounts[1], id: 3, name: "Everyday rewards", officialName: "Rewards Card", mask: "5678" });
  const debit = { id: 10, date: "2026-11-02", amount: 50, currency: "USD", kind: "expense", accountId: 1,
    category: "Loan Payments", merchant: "Travel Card payment" };
  const before = structuredClone({ accounts, debit });
  const statements = getCreditCardObligations(accounts, { transactions: [debit], today: "2026-11-04" })
    .filter((row) => !row.estimated);
  assert.deepEqual(statements.map((row) => [row.creditAccountId, row.paidAmount, row.amount]), [[2, 50, 150], [3, 0, 200]]);
  assert.deepEqual(statements[0].paymentTransactionIds, [10]);
  assert.deepEqual({ accounts, debit }, before);

  const ambiguous = getCreditCardObligations(accounts.map((account) => account.id === 3
    ? { ...account, officialName: "Travel Card" } : account), { transactions: [debit], today: "2026-11-04" });
  assert.deepEqual(ambiguous.filter((row) => !row.estimated).map((row) => row.paidAmount), [0, 0]);
});

function annualCardFeeFixture() {
  return {
    document: {
      salary: { amount: 0, currency: "USD", payFrequency: "biweekly", firstPayDate: "2026-10-23", accountId: 1 },
      bills: [{ id: "venture-fee", name: "Venture X", cadence: "annual", amount: 395, currency: "USD",
        dueDay: 1, dueMonths: [11], savedAmount: 395, accountId: 32, reserveAccountId: 2, sourceAccountId: 1 }],
      allocations: [],
    },
    plan: { startDate: "2026-11-05", endDate: "2027-01-01", openingUsd: 2000, openingPhp: 0,
      includeIncome: false, includeTransactions: true, includeAnnualReserve: false, includeAllocations: false, entries: [],
      accountLinks: { availableUsdAccountId: 1, availablePhpAccountId: null, annualReserveUsdAccountId: 2,
        annualReservePhpAccountId: null, savingsUsdAccountId: 28, savingsPhpAccountId: null } },
    accounts: [
      { id: 1, name: "Checking", type: "checking", currency: "USD", nativeCurrentBalance: 2000 },
      { id: 2, name: "Annual savings", type: "savings", currency: "USD", nativeCurrentBalance: 395 },
      { id: 28, name: "Smartly Savings", type: "savings", currency: "USD", nativeCurrentBalance: 500 },
      { id: 32, name: "Venture X", type: "credit", currency: "USD", nativeCurrentBalance: 1658.16, isLinked: true,
        creditCardDue: { statementBalance: 0, dueDate: "2026-12-18", lastStatementDate: null } },
    ],
    charge: { id: 2506, date: "2026-11-01", kind: "expense", accountId: 32, currency: "USD", amount: 395,
      merchant: "CAPITAL ONE MEMBER FEE", category: "Bank Fees" },
  };
}

test("a historical annual card fee funds one full statement payment without another charge or cash credit", () => {
  const { document, plan, accounts, charge } = annualCardFeeFixture();
  const before = JSON.stringify({ document, plan, accounts, charge });
  const rows = buildPlanRows(plan, document, 63, { accounts, creditCardPaymentTransactions: [charge], today: "2026-11-06" });
  assert.equal(rows.length, 1);
  const due = rows[0];
  assert.equal(due.source, "creditCardDue");
  assert.equal(due.amount, 1658.16);
  assert.equal(due.usd, -1263.16);
  assert.equal(due.reserveUsd, 0);
  assert.equal(due.balanceUsd, 736.84);
  assert.deepEqual(due.annualBillCoverage, [{ billId: "venture-fee", billName: "Venture X", chargeDate: "2026-11-01",
    chargeTransactionId: 2506, occurrenceDate: "2026-11-01", amount: 395, reserveUsed: 395, reserveAccountId: 2 }]);
  assert.equal(before, JSON.stringify({ document, plan, accounts, charge }));
});

test("live full-balance payments account for the resolved native portion of earlier reserve-funded dues", () => {
  for (const currency of ["USD", "PHP"]) for (const reserveAmount of [0, 40, 100]) for (const beforeDue of [false, true]) {
    const accounts = [{ id: 1, name: "Checking", type: "checking", currency, nativeCurrentBalance: 1000 },
      { id: 2, name: "Reserve", type: "savings", currency, nativeCurrentBalance: reserveAmount },
      { id: 3, name: "Card", type: "credit", currency, nativeCurrentBalance: 100,
        creditCardDue: { statementBalance: 100, dueDate: "2026-11-20", lastStatementDate: "2026-11-02" } }];
    const document = { salary: {}, allocations: [], bills: [{ id: "annual", name: "Annual fee", cadence: "annual", amount: 100,
      currency, dueMonths: [10], dueDay: 30, savedAmount: reserveAmount, accountId: 3, reserveAccountId: 2 }] };
    const plan = { id: "live", continuous: true, startDate: "2026-11-01", endDate: "2026-11-30", balanceMode: "live",
      accountLinks: { [currency === "USD" ? "annualReserveUsdAccountId" : "annualReservePhpAccountId"]: 2 },
      includeIncome: false, includeAllocations: false, includeAnnualReserve: false, entries: [
        { id: "first", date: beforeDue ? "2026-11-19" : "2026-11-21", description: "Pay full", kind: "transfer", amountMode: "cardBalance",
          amount: 100, currency, fromAccountId: 1, toAccountId: 3 },
        { id: "second", date: "2026-11-22", description: "Pay full again", kind: "transfer", amountMode: "cardBalance",
          amount: 100, currency, fromAccountId: 1, toAccountId: 3 },
      ] };
    const charge = { id: 9, date: "2026-10-30", kind: "expense", accountId: 3, amount: 100, currency, merchant: "Annual fee" };
    const before = structuredClone({ document, plan, accounts, charge });
    const rows = buildPlanRows(plan, document, 58, { accounts, creditCardPaymentTransactions: [charge], today: "2026-11-18" });
    assert.equal(rows.find((row) => row.entryId === "first").amount, beforeDue ? 100 : 100 - reserveAmount, `${currency}, reserve=${reserveAmount}, before=${beforeDue}`);
    assert.equal(rows.find((row) => row.entryId === "second").amount, 0, "successive full payments cannot pay the same debt twice");
    assert.deepEqual({ document, plan, accounts, charge }, before);
  }
});

test("annual charge attribution follows its statement cycle when an estimate becomes an issued statement", () => {
  for (const issued of [false, true]) {
    const { document, plan, accounts, charge } = annualCardFeeFixture();
    accounts[3].creditCardDue = issued
      ? { statementBalance: 1658.16, dueDate: "2026-12-18", lastStatementDate: "2026-11-17" }
      : { statementBalance: 200, dueDate: "2026-11-18", lastStatementDate: "2026-10-17" };
    const rows = buildPlanRows(plan, document, 63, { accounts, creditCardPaymentTransactions: [charge], today: issued ? "2026-11-20" : "2026-11-06" });
    const covered = rows.filter((row) => row.annualBillCoverage?.length);
    assert.equal(covered.length, 1);
    assert.equal(covered[0].date, "2026-12-18");
    assert.equal(Boolean(covered[0].estimated), !issued);
    assert.equal(covered[0].annualBillCoverage[0].reserveUsed, 395);
    assert.equal(rows.filter((row) => row.annualPayment).length, 0);
  }
});

test("card-fee matching requires a unique posted native charge near its annual anniversary", () => {
  for (const change of ["pending", "wrong account", "wrong currency", "wrong amount", "wrong date", "unrelated description", "duplicate charge", "ambiguous bill", "old cycle"]) {
    const { document, plan, accounts, charge } = annualCardFeeFixture();
    let evidence = [charge];
    if (change === "pending") charge.pending = true;
    if (change === "wrong account") charge.accountId = 1;
    if (change === "wrong currency") charge.currency = "PHP";
    if (change === "wrong amount") charge.amount = 396;
    if (change === "wrong date") charge.date = "2026-11-05";
    if (change === "unrelated description") { charge.merchant = "Groceries"; charge.category = "Food"; }
    if (change === "duplicate charge") evidence.push({ ...charge, id: 2507 });
    if (change === "ambiguous bill") document.bills.push({ ...document.bills[0], id: "another-fee", name: "Another fee" });
    if (change === "old cycle") charge.date = "2025-11-01";
    const rows = buildPlanRows(plan, document, 63, { accounts, creditCardPaymentTransactions: evidence, today: "2026-11-06" });
    assert.ok(rows.every((row) => !row.annualBillCoverage?.length), change);
  }
});

test("historical annual card charges accept a bounded bank merchant difference while retaining reserve limits", () => {
  const { document, plan, accounts, charge } = annualCardFeeFixture();
  Object.assign(document.bills[0], { name: "Railway (webapp)", amount: 100, savedAmount: 100 });
  accounts[1].nativeCurrentBalance = 100;
  Object.assign(charge, { merchant: "RAILWAY.APP", amount: 104, provider: "plaid" });
  const rows = buildPlanRows(plan, document, 63, { accounts, creditCardPaymentTransactions: [charge], today: "2026-11-06" });
  const covered = rows.flatMap((row) => row.annualBillCoverage || []);
  assert.equal(covered.length, 1);
  assert.equal(covered[0].amount, 104, "coverage retains the actual bank charge");
  assert.equal(covered[0].reserveUsed, 100, "only the saved annual amount can fund the bank charge");
  assert.equal(rows.some((row) => row.annualPayment), false, "the historical charge is not projected again");
});

test("an annual installment matches its native charge amount instead of the full yearly total", () => {
  const { document, plan, accounts, charge } = annualCardFeeFixture();
  document.bills[0].amount = 790;
  document.bills[0].dueMonths = [5, 11];
  const rows = buildPlanRows(plan, document, 63, { accounts, creditCardPaymentTransactions: [charge], today: "2026-11-06" });
  assert.equal(rows[0].annualBillCoverage[0].amount, 395);
  assert.equal(rows[0].annualBillCoverage[0].reserveUsed, 395);
});

test("recorded annual card charges stay cash-neutral even without statement details", () => {
  const { document, plan, accounts, charge } = annualCardFeeFixture();
  accounts[3].creditCardDue = null;
  plan.startDate = "2026-11-01";
  plan.endDate = "2026-11-10";
  const rows = buildPlanRows(plan, document, 63, { accounts, transactions: [charge], today: "2026-11-06" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source, "transaction");
  assert.equal(rows[0].transactionId, 2506);
  assert.equal(rows[0].annualPayment, true);
  assert.equal(rows[0].cardCreditActivity, true);
  assert.equal(rows[0].usd, 0);
  assert.equal(rows[0].reserveHeld, 395);
  assert.equal(rows[0].reserveUsd, 395);
});

test("a historical fee cannot claim the following year's genuine annual charge", () => {
  const { document, plan, accounts, charge } = annualCardFeeFixture();
  plan.endDate = "2027-11-02";
  const rows = buildPlanRows(plan, document, 63, { accounts, creditCardPaymentTransactions: [charge], today: "2026-11-06" });
  assert.equal(rows.filter((row) => row.annualBillCoverage?.length).length, 1);
  const future = rows.find((row) => row.annualPayment);
  assert.equal(future.date, "2027-11-01");
  assert.equal(future.annualChargeTransactionId, undefined);
  assert.equal(future.cardCreditActivity, true);
  assert.equal(future.usd, 0);
});

test("posted reserve-funded card payments fund annual coverage once and leave no second reserve debit", () => {
  const { document, plan, accounts, charge } = annualCardFeeFixture();
  accounts[1].nativeCurrentBalance = 0;
  accounts[3].nativeCurrentBalance = 1263.16;
  const payment = [
    { id: 3001, date: "2026-11-03", kind: "expense", accountId: 2, amount: 395, currency: "USD", merchant: "Venture X payment", category: "Transfer Out" },
    { id: 3002, date: "2026-11-03", kind: "income", accountId: 32, amount: 395, currency: "USD", merchant: "Payment", category: "Transfer In" },
  ];
  const rows = buildPlanRows(plan, document, 63, { accounts, creditCardPaymentTransactions: [charge, ...payment], today: "2026-11-06" });
  assert.equal(rows[0].amount, 1263.16);
  assert.equal(rows[0].annualBillCoverage[0].reserveUsed, 395);
  assert.equal(rows[0].annualBillCoverage[0].reserveAlreadyPaidAmount, 395);
  assert.equal(rows[0].usd, -1263.16);
  assert.equal(rows[0].directReservePayment, 0);
  assert.equal(rows[0].reserveDeltaUsd, -395);
});

test("a flat plan consumes transferred annual earmarks without charging available funds for them twice", () => {
  const { document, plan, accounts, charge } = annualCardFeeFixture();
  delete plan.accountLinks;
  plan.entries = [{ id: "prepare", description: "Move annual savings", date: "2026-11-10", kind: "transfer",
    fromAccountId: 2, toAccountId: 1, amount: 395, currency: "USD" }];
  const rows = buildPlanRows(plan, document, 63, { accounts, creditCardPaymentTransactions: [charge], today: "2026-11-06" });
  const due = rows.find((row) => row.source === "creditCardDue");
  assert.equal(due.annualBillCoverage[0].reserveTransferredAmount, 395);
  assert.equal(due.amount, 1658.16);
  assert.equal(due.usd, -1263.16);
  assert.equal(due.reserveUsd, 0);
  assert.equal(due.balanceUsd, 736.84);
});

test("fully paid statements retain proven annual reserve attribution without creating another payment", () => {
  const { document, plan, accounts, charge } = annualCardFeeFixture();
  accounts[1].nativeCurrentBalance = 0;
  accounts[3].nativeCurrentBalance = 0;
  accounts[3].creditCardDue = { statementBalance: 395, dueDate: "2026-12-18", lastStatementDate: "2026-11-17" };
  const payment = [
    { id: 3001, date: "2026-12-01", kind: "expense", accountId: 2, amount: 395, currency: "USD", merchant: "Venture X payment", category: "Transfer Out" },
    { id: 3002, date: "2026-12-01", kind: "income", accountId: 32, amount: 395, currency: "USD", merchant: "Payment", category: "Transfer In" },
  ];
  const rows = buildPlanRows(plan, document, 63, { accounts, creditCardPaymentTransactions: [charge, ...payment], today: "2026-12-02" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].amount, 0);
  assert.equal(rows[0].usd, 0);
  assert.equal(rows[0].annualBillCoverage[0].reserveUsed, 395);
  assert.equal(rows[0].annualBillCoverage[0].reserveAlreadyPaidAmount, 395);
  assert.equal(rows[0].completed, true);
});

test("a future annual card charge holds its reserve without creating available cash", () => {
  const { plan, document, accounts } = cardStatementFixture();
  const rows = buildPlanRows({ ...plan, endDate: "2026-11-30" }, { ...document, bills: [
    { id: "annual", name: "Annual fee", cadence: "annual", amount: 200, currency: "USD", dueDay: 10, dueMonths: [11], savedAmount: 200, accountId: 2 },
  ] }, 63, { accounts, today: "2026-11-04" });
  const charge = rows.find((row) => row.annualPayment);
  assert.equal(charge.cardCreditActivity, true);
  assert.equal(charge.usd, 0);
  assert.equal(charge.reserveUsd, 200);
  assert.equal(charge.reserveHeld, 200);
  assert.equal(rows.at(-1).balanceUsd, 800);
});

test("explicit planned card transfers fund the statement once and stay pending until posted", () => {
  const { plan, document, accounts } = cardStatementFixture();
  const entry = { id: "card-payment", date: "2026-11-18", description: "Pay travel card", kind: "transfer",
    fromAccountId: 1, toAccountId: 2, amount: 80, currency: "USD" };
  let rows = buildPlanRows({ ...plan, entries: [entry] }, document, 63, { accounts, today: "2026-11-04" });
  let due = rows.find((row) => row.source === "creditCardDue");
  assert.equal(due.plannedPaymentAmount, 80);
  assert.equal(due.paidAmount, 0);
  assert.equal(due.amount, 120);
  assert.equal(due.completed, false);
  assert.equal(rows.find((row) => row.entryId === entry.id).usd, -80);
  assert.equal(rows.find((row) => row.entryId === entry.id).creditCardPaymentFor, 2);
  assert.equal(rows.at(-1).balanceUsd, 800);
  rows = buildPlanRows({ ...plan, entries: [{ ...entry, amount: 200 }] }, document, 63, { accounts, today: "2026-11-04" });
  due = rows.find((row) => row.source === "creditCardDue");
  assert.equal(due.plannedPaymentAmount, 200);
  assert.equal(due.amount, 0);
  assert.equal(due.completed, false);
  assert.equal(rows.at(-1).balanceUsd, 800);
});

test("posted explicit card transfers replace their planned cash movement and current live opening counts it once", () => {
  const { plan, document, accounts } = cardStatementFixture();
  const entry = { id: "card-payment", date: "2026-11-18", description: "Pay travel card", kind: "transfer",
    fromAccountId: 1, toAccountId: 2, amount: 200, currency: "USD" };
  const transactions = [
    { id: 1, date: "2026-11-18", amount: 200, currency: "USD", kind: "income", accountId: 2, category: "Transfer In" },
    { id: 2, date: "2026-11-18", amount: 200, currency: "USD", kind: "expense", accountId: 1, category: "Transfer Out" },
  ];
  for (const live of [false, true]) {
    const rows = buildPlanRows({ ...plan, entries: [entry],
      ...(live ? { openingUsd: 0, startingAccounts: [{ accountId: 1, percentage: 100 }] } : {}) }, document, 63,
    { accounts: [{ ...accounts[0], nativeCurrentBalance: 800 }, accounts[1]], transactions, today: "2026-11-19" });
    const due = rows.find((row) => row.source === "creditCardDue");
    assert.equal(due.amount, 0);
    assert.equal(due.plannedPaymentAmount, 0);
    assert.equal(due.paidAmount, 200);
    assert.equal(rows.find((row) => row.entryId === entry.id).balanceAppliedUsd, 0);
    assert.equal(rows.at(-1).balanceUsd, 800);
  }
});

test("recognized Debt and Other card payments complete explicit transfers and count once with dated and live cash", () => {
  const { plan, document, accounts } = cardStatementFixture();
  const entry = { id: "card-payment", date: "2026-11-18", description: "Pay travel card", kind: "transfer",
    fromAccountId: 1, toAccountId: 2, amount: 200, currency: "USD" };
  for (const category of ["Debt", "Other"]) for (const live of [false, true]) {
    const rows = buildPlanRows({ ...plan, entries: [entry],
      ...(live ? { openingUsd: 0, startingAccounts: [{ accountId: 1, percentage: 100 }] } : {}) }, document, 63,
    { accounts: [{ ...accounts[0], nativeCurrentBalance: 800 }, accounts[1]], today: "2026-11-18", transactions: [
      { id: 1, date: "2026-11-18", amount: 200, currency: "USD", kind: "income", accountId: 2, category, merchant: "Automatic payment" },
      { id: 2, date: "2026-11-18", amount: 200, currency: "USD", kind: "expense", accountId: 1, category, merchant: "Travel Card payment" },
    ] });
    const transfer = rows.find((row) => row.entryId === entry.id);
    assert.equal(transfer.completed, true);
    assert.equal(transfer.balanceAppliedUsd, 0);
    assert.deepEqual(transfer.matchedTransactionIds, [2, 1]);
    assert.equal(rows.find((row) => row.source === "creditCardDue").amount, 0);
    assert.equal(rows.at(-1).balanceUsd, 800);
  }
});

test("a named bank-only partial payment remains evidence alongside another paired card payment", () => {
  const { plan, document, accounts } = cardStatementFixture();
  const rows = buildPlanRows(plan, document, 63, { accounts, today: "2026-11-11", transactions: [
    { id: 1, date: "2026-11-02", amount: 50, currency: "USD", kind: "income", accountId: 2, category: "Transfer In" },
    { id: 2, date: "2026-11-02", amount: 50, currency: "USD", kind: "expense", accountId: 1, category: "Transfer Out" },
    { id: 3, date: "2026-11-10", amount: 70, currency: "USD", kind: "expense", accountId: 1, category: "Loan Payments", merchant: "Card 1234 payment" },
  ] });
  const due = rows.find((row) => row.source === "creditCardDue");
  assert.equal(due.paidAmount, 120);
  assert.equal(due.amount, 80);
  assert.equal(rows.at(-1).balanceUsd, 800);
});

test("statement-cycle evidence before the plan reduces dues without replaying earlier cash transactions", () => {
  const { plan, document, accounts } = cardStatementFixture();
  const earlierPayment = { id: 1, date: "2026-11-02", amount: 50, currency: "USD", kind: "income", accountId: 2, category: "Transfer In" };
  const laterPayment = { id: 2, date: "2026-11-16", amount: 30, currency: "USD", kind: "income", accountId: 2, category: "Transfer In" };
  const rows = buildPlanRows({ ...plan, startDate: "2026-11-15", endDate: "2026-11-30" }, document, 63,
    { accounts, today: "2026-11-17", transactions: [laterPayment],
      creditCardPaymentTransactions: [earlierPayment, laterPayment] });
  const due = rows.find((row) => row.source === "creditCardDue");
  assert.equal(due.paidAmount, 80);
  assert.equal(due.amount, 120);
  assert.equal(rows.some((row) => row.transactionId === earlierPayment.id), false);
  assert.equal(rows.at(-1).balanceUsd, 880);
});

test("an explicit savings-funded card payment consumes outside savings before available-owned cash", () => {
  const { plan, document, accounts } = cardStatementFixture();
  accounts.push({ id: 3, name: "Savings", type: "savings", currency: "USD", nativeCurrentBalance: 200 });
  const entry = { id: "card-payment", date: "2026-11-18", description: "Pay from savings", kind: "transfer",
    fromAccountId: 3, toAccountId: 2, amount: 200, currency: "USD" };
  const cardDocument = { ...document, allocations: [{ id: "savings", name: "Savings", kind: "savings", amount: 0, accountId: 3, currency: "USD" }] };
  for (const selected of [0, 50, 100]) {
    const rows = buildPlanRows({ ...plan, entries: [entry], startingAccounts: selected ? [{ accountId: 3, percentage: selected }] : [] },
      cardDocument, 63, { accounts, today: "2026-11-04" });
    assert.equal(rows.find((row) => row.entryId === entry.id).usd, -2 * selected || 0);
    assert.equal(rows.find((row) => row.source === "creditCardDue").amount, 0);
    assert.equal(rows.at(-1).balanceUsd, 1000);
  }
});

function recurringEntryFixture() {
  return {
    plan: {
      startDate: "2026-11-01", endDate: "2026-11-30", openingUsd: 1000, openingPhp: 0,
      includeIncome: false, includeAllocations: false, includeAnnualReserve: false,
      entries: [{ id: "daily", date: "2026-11-01", description: "Coffee", kind: "expense", amount: 10,
        currency: "USD", recurrence: "daily", repeatUntil: "2026-11-03" }],
    },
    document: { salary: { payFrequency: "biweekly", firstPayDate: "2026-10-23", amount: 2000, currency: "USD" }, bills: [], allocations: [] },
  };
}

test("daily plan entries follow inclusive calendar days through leap dates and New York DST", () => {
  const entry = { id: "daily", date: "2028-02-28", recurrence: "daily", repeatUntil: "2028-03-01", amount: 1.25, currency: "PHP" };
  const before = JSON.stringify(entry);
  assert.deepEqual(entryOccurrences(entry, "2028-02-01", "2028-03-31").map((row) => row.date),
    ["2028-02-28", "2028-02-29", "2028-03-01"]);
  assert.deepEqual(entryOccurrences({ ...entry, date: "2026-10-31", repeatUntil: "2026-11-03" }, "2026-10-01", "2026-11-30").map((row) => row.date),
    ["2026-10-31", "2026-11-01", "2026-11-02", "2026-11-03"]);
  assert.equal(JSON.stringify(entry), before);
});

test("monthly plan entries retain their original day after short and leap-year months", () => {
  const entry = { id: "monthly", date: "2027-01-31", recurrence: "monthly", amount: 30, currency: "USD" };
  assert.deepEqual(entryOccurrences(entry, "2027-01-01", "2027-04-30").map((row) => row.date),
    ["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"]);
  assert.deepEqual(entryOccurrences({ ...entry, date: "2028-01-31" }, "2028-02-01", "2028-03-31").map((row) => row.date),
    ["2028-02-29", "2028-03-31"]);
  assert.deepEqual(entryOccurrences({ ...entry, repeatUntil: "2027-03-30" }, "2027-02-01", "2027-04-30").map((row) => row.date), ["2027-02-28"]);
});

test("entry schedules reject impossible or reversed dates and retain legacy single-entry behavior", () => {
  const entry = { id: "once", date: "2026-11-10", amount: 12, currency: "USD" };
  assert.deepEqual(entryOccurrences(entry, "2026-11-01", "2026-11-30"), [{ date: entry.date, amount: 12, currency: "USD", entryId: "once" }]);
  for (const change of [{ date: "2026-11-31" }, { recurrence: "weekly" }, { recurrence: "daily", repeatUntil: "2026-02-30" }, { recurrence: "daily", repeatUntil: "2026-11-01" }])
    assert.deepEqual(entryOccurrences({ ...entry, ...change }, "2026-11-01", "2026-11-30"), []);
  assert.deepEqual(entryOccurrences(entry, "2026-11-30", "2026-11-01"), []);
});

test("every-payday entries follow the salary schedule even when salary forecasts are switched off", () => {
  const { plan, document } = recurringEntryFixture();
  const entry = { ...plan.entries[0], date: "2026-11-01", recurrence: "payday", repeatUntil: null };
  const build = (salary) => buildPlanRows({ ...plan, entries: [entry] }, { ...document, salary }, 63, { today: "2026-11-01" });
  let rows = build(document.salary);
  assert.deepEqual(rows.map((row) => row.date), ["2026-11-06", "2026-11-20"]);
  assert.ok(rows.every((row) => row.source === "manual" && row.amount === 10 && row.recurring));
  rows = build({ ...document.salary, payFrequency: "semimonthly", firstPayDate: "2026-11-06" });
  assert.deepEqual(rows.map((row) => row.date), ["2026-11-06", "2026-11-21"]);
  assert.deepEqual(build({}), []);
});

test("recurring entries have independent stable occurrence IDs and native running balances", () => {
  const { plan, document } = recurringEntryFixture();
  const before = JSON.stringify(plan);
  const rows = buildPlanRows({ ...plan, entries: [...plan.entries,
    { id: "income", date: "2026-11-02", description: "Small income", kind: "income", amount: 100, currency: "PHP", recurrence: "daily", repeatUntil: "2026-11-03" },
  ] }, document, 63, { today: "2026-11-01" });
  assert.deepEqual(rows.filter((row) => row.entryId === "daily").map((row) => row.id),
    ["entry:daily:2026-11-01", "entry:daily:2026-11-02", "entry:daily:2026-11-03"]);
  assert.ok(rows.every((row) => row.recurring && row.editable));
  assert.equal(rows.at(-1).balanceUsd, 970);
  assert.equal(rows.at(-1).balancePhp, 200);
  assert.equal(JSON.stringify(plan), before);
});

test("editing or completing one recurring occurrence leaves the series and its other dates unchanged", () => {
  const { plan, document } = recurringEntryFixture();
  const overridden = { ...plan,
    rowOverrides: [{ rowId: "entry:daily:2026-11-02", date: "2026-11-03", description: "Skipped coffee", amount: 0 }],
    completedRows: [{ rowId: "entry:daily:2026-11-01", completedAt: "2026-11-01T12:00:00.000Z" }],
  };
  const rows = buildPlanRows(overridden, document, 63, { today: "2026-11-01" });
  assert.equal(rows.find((row) => row.id === "entry:daily:2026-11-01").completed, true);
  assert.equal(rows.find((row) => row.id === "entry:daily:2026-11-03").completed, false);
  const exception = rows.find((row) => row.id === "entry:daily:2026-11-02");
  assert.equal(exception.date, "2026-11-03");
  assert.equal(exception.originalDate, "2026-11-02");
  assert.equal(exception.originalAmount, 10);
  assert.equal(exception.amount, 0);
  assert.equal(exception.isOverride, true);
  assert.equal(rows.at(-1).balanceUsd, 980);
  assert.equal(plan.entries[0].amount, 10);
});

test("moved monthly occurrence overrides are reconstructed only for real dates in the source series", () => {
  const { plan, document } = recurringEntryFixture();
  const entry = { ...plan.entries[0], date: "2026-11-10", recurrence: "monthly", repeatUntil: null };
  const rows = buildPlanRows({ ...plan, entries: [entry], rowOverrides: [
    { rowId: "entry:daily:2026-12-10", date: "2026-11-15", description: "Moved monthly", amount: 20 },
    { rowId: "entry:daily:2026-12-11", date: "2026-11-16", description: "Not a source occurrence", amount: 99 },
  ] }, document, 63, { today: "2026-11-01" });
  assert.deepEqual(rows.map((row) => [row.id, row.date, row.amount]), [
    ["entry:daily:2026-11-10", "2026-11-10", 10],
    ["entry:daily:2026-12-10", "2026-11-15", 20],
  ]);
});

test("posted recurring expenses replace only their matching occurrence and preserve completion identity", () => {
  const { plan, document } = recurringEntryFixture();
  const rows = buildPlanRows(plan, document, 63, { today: "2026-11-03", transactions: [
    { id: 80, date: "2026-11-02", merchant: "Coffee", kind: "expense", amount: 10, currency: "USD" },
  ] });
  assert.equal(rows.length, 3);
  const actual = rows.find((row) => row.transactionId === 80);
  assert.equal(actual.completionKey, "entry:daily:2026-11-02");
  assert.equal(actual.matchedForecast.entryId, "daily");
  assert.equal(actual.matchedForecast.recurring, true);
  assert.equal(actual.completed, true);
  assert.equal(rows.filter((row) => row.source === "manual").length, 2);
  assert.equal(rows.at(-1).balanceUsd, 970);
});

test("recurring conversion overrides recompute both native sides instead of keeping the previous conversion amount", () => {
  const { plan, document } = recurringEntryFixture();
  const rows = buildPlanRows({ ...plan, entries: [{ ...plan.entries[0], kind: "conversion" }], rowOverrides: [
    { rowId: "entry:daily:2026-11-02", date: "2026-11-02", description: "Larger conversion", amount: 20 },
  ] }, document, 63, { today: "2026-11-01" });
  assert.deepEqual(rows.map((row) => [row.amount, row.usd, row.php]), [[10, -10, 630], [20, -20, 1260], [10, -10, 630]]);
  assert.equal(rows.at(-1).balanceUsd, 960);
  assert.equal(rows.at(-1).balancePhp, 2520);
});

test("each recurring card-payment transfer covers its statement share without counting paid occurrences again", () => {
  const { plan, document, accounts } = cardStatementFixture();
  const entry = { id: "card-series", date: "2026-11-17", description: "Card payment", kind: "transfer",
    amount: 50, currency: "USD", fromAccountId: 1, toAccountId: 2, recurrence: "daily", repeatUntil: "2026-11-19" };
  const rows = buildPlanRows({ ...plan, entries: [entry] }, document, 63, { accounts, today: "2026-11-18", transactions: [
    { id: 1, date: "2026-11-17", amount: 50, currency: "USD", kind: "expense", accountId: 1, category: "Transfer Out" },
    { id: 2, date: "2026-11-17", amount: 50, currency: "USD", kind: "income", accountId: 2, category: "Transfer In" },
  ] });
  const due = rows.find((row) => row.source === "creditCardDue");
  assert.equal(due.paidAmount, 50);
  assert.equal(due.plannedPaymentAmount, 100);
  assert.equal(due.amount, 50);
  assert.equal(rows.filter((row) => row.recurring && row.source === "manual").length, 3);
  assert.equal(rows.find((row) => row.id === "entry:card-series:2026-11-17").completed, true);
  assert.equal(rows.filter((row) => row.source === "manual" && row.completed).length, 1);
  assert.equal(rows.at(-1).balanceUsd, 800);
});

test("continuous live card payments do not assume an earlier unassigned statement was funded", () => {
  const document = { salary: { amount: 0, currency: "USD", payFrequency: "biweekly", firstPayDate: "2026-11-18", accountId: null },
    bills: [], allocations: [] };
  const plan = { id: "main", continuous: true, balanceMode: "live", startDate: "2026-11-18", endDate: "2026-12-20",
    openingUsd: 0, openingPhp: 0, includeIncome: false, includeTransactions: true,
    includeAllocations: false, includeAnnualReserve: false,
    entries: [{ id: "later", date: "2026-12-15", description: "Remaining card payment", kind: "transfer", amount: 0,
      currency: "USD", fromAccountId: 1, toAccountId: 2, amountMode: "cardBalance" }] };
  const accounts = [{ id: 1, name: "Checking", type: "checking", currency: "USD", nativeCurrentBalance: 1000 },
    { id: 2, name: "Card", type: "credit", currency: "USD", nativeCurrentBalance: 200, isLinked: false, creditCardDueStatus: "manual",
      creditCardDue: { statementBalance: 100, dueDate: "2026-11-25", lastStatementDate: "2026-11-01" } }];
  const laterAmount = (view = plan, source = accounts, planner = document) => buildPlanRows(view, planner, 58,
    { today: "2026-11-18", accounts: source }).find((row) => row.entryId === "later").amount;
  assert.equal(laterAmount(), 200, "the statement has no assigned funding account");
  assert.equal(laterAmount({ ...plan, accountLinks: { availableUsdAccountId: 1 } }), 100);
  assert.equal(laterAmount(plan, accounts, { ...document, salary: { ...document.salary, accountId: 1 } }), 100);
  for (const invalid of [{ ...accounts[0], isArchived: true }, { ...accounts[0], isSyncExcluded: true }, { ...accounts[0], type: "credit" },
    { ...accounts[0], currency: "PHP" }, { ...accounts[0], mergedIntoAccountId: 99 }])
    assert.equal(laterAmount({ ...plan, accountLinks: { availableUsdAccountId: 1 } }, [invalid, accounts[1]]), 200);
  assert.equal(laterAmount({ ...plan, continuous: false }), 100, "legacy standalone plan behavior stays compatible");
  const partial = { ...plan, entries: [{ id: "earlier", date: "2026-11-20", description: "Early fixed payment", kind: "transfer",
    amount: 50, currency: "USD", fromAccountId: 1, toAccountId: 2 }, ...plan.entries] };
  assert.equal(laterAmount(partial), 150, "explicit payments reduce the debt once while the unfunded remainder stays due");
  assert.equal(laterAmount({ ...partial, accountLinks: { availableUsdAccountId: 1 } }), 100,
    "a funded statement uses the earlier payment pool before applying its remainder");
});

function historicalLocalCardPurchaseFixture({ currency = "USD", date = "2026-12-13", withEntry = true } = {}) {
  const fixture = receivedCardPaymentFixture();
  const checking = { ...fixture.accounts[0], currency, nativeCurrentBalance: 10000 };
  const card = { ...fixture.accounts.find((account) => account.id === 32), currency, nativeCurrentBalance: 1736.07 };
  const purchase = { id: "flight", date, description: "Budoy Flight", kind: "expense", amount: 1022.49,
    currency, accountId: card.id };
  const plan = { ...fixture.plan, endDate: "2027-03-14", entries: withEntry ? [purchase] : [],
    accountLinks: { [currency === "USD" ? "availableUsdAccountId" : "availablePhpAccountId"]: checking.id },
    completedRows: withEntry ? [{ rowId: "entry:flight", completedAt: `${date}T12:00:00.000Z` }] : [] };
  const receipt = { id: 60001, date, merchant: purchase.description, accountId: card.id, kind: purchase.kind,
    amount: purchase.amount, currency, planId: plan.id, planRowId: "entry:flight", planGenerated: true,
    awaitingBankSync: true };
  return { today: addDays(date, 1), plan, document: { salary: {}, bills: [], allocations: [] },
    accounts: [checking, card], receipt };
}

test("historical locally recorded card purchases awaiting bank sync remain in their estimated automatic payment", () => {
  for (const currency of ["USD", "PHP"]) for (const withEntry of [true, false]) {
    const fixture = historicalLocalCardPurchaseFixture({ currency, withEntry });
    const { today, plan, document, accounts, receipt } = fixture;
    const before = structuredClone(fixture);
    const options = { today, accounts, transactions: [receipt], creditCardPaymentTransactions: [receipt] };
    const rows = buildPlanRows(plan, document, 63, options);
    const dues = rows.filter((row) => row.source === "creditCardDue");
    assert.deepEqual(dues.map((row) => [row.date, row.dueDate, row.amount, Boolean(row.estimated)]), [
      ["2026-12-11", "2026-12-18", 0, false], ["2027-01-11", "2027-01-18", 2758.56, true],
    ], `${currency}: the Dec 13 local receipt must supplement the bank's 1736.07 debt once`);
    const purchase = rows.find((row) => row.transactionId === receipt.id);
    assert.ok(purchase);
    assert.equal(purchase.completed, true, "recording a purchase keeps its completed status");
    assert.equal(purchase[currency === "USD" ? "usd" : "php"], 0, "using a card does not withdraw cash");
    const projection = buildAccountPlan(plan, document, 63, { ...options, rows });
    assert.equal(projection.accounts.find((account) => account.accountId === accounts[0].id).endingBalance, 7241.44);
    assert.equal(projection.accounts.find((account) => account.accountId === accounts[1].id).endingBalance, 0,
      "the unreflected purchase increases projected card debt once before its payment");
    assert.deepEqual(fixture, before);
  }
});

test("historical unreflected card purchases use the purchase's closing cycle instead of today's month", () => {
  for (const [date, expected] of [
    ["2026-12-23", [["2027-01-11", "2027-01-18", 2758.56]]],
    ["2026-12-24", [["2027-01-11", "2027-01-18", 1736.07], ["2027-02-11", "2027-02-18", 1022.49]]],
  ]) {
    const { plan, document, accounts, receipt } = historicalLocalCardPurchaseFixture({ date });
    const rows = buildPlanRows(plan, document, 63, { today: "2026-12-28", accounts,
      transactions: [receipt], creditCardPaymentTransactions: [receipt] });
    assert.deepEqual(rows.filter((row) => row.source === "creditCardDue" && row.estimated)
      .map((row) => [row.date, row.dueDate, row.amount]), expected);
    const projection = buildAccountPlan(plan, document, 63, { today: "2026-12-28", accounts, rows });
    assert.equal(projection.accounts.find((account) => account.accountId === 1).endingBalance, 7241.44);
    assert.equal(projection.accounts.find((account) => account.accountId === 32).endingBalance, 0);
  }
});

test("bank pending and posted replacements retain one automatic payment for a locally completed card purchase", () => {
  for (const currency of ["USD", "PHP"]) {
    const { today, plan, document, accounts, receipt } = historicalLocalCardPurchaseFixture({ currency });
    const pending = { id: 60002, date: receipt.date, merchant: "BUDOY FLIGHT", accountId: receipt.accountId,
      kind: "expense", amount: receipt.amount, currency, provider: "plaid", pending: true };
    const posted = { ...receipt, id: 60003, provider: "plaid", awaitingBankSync: false,
      pendingExternalId: "flight-authorization", bankPendingSettled: true };
    for (const [transactions, cardBalance] of [
      [[receipt], 1736.07], [[receipt, pending], 1736.07], [[posted], 2758.56],
    ]) {
      const chosen = accounts.map((account) => account.id === receipt.accountId
        ? { ...account, nativeCurrentBalance: cardBalance } : account);
      const options = { today, accounts: chosen, transactions, creditCardPaymentTransactions: transactions };
      const rows = buildPlanRows(plan, document, 63, options);
      assert.deepEqual(rows.filter((row) => row.source === "creditCardDue" && row.estimated)
        .map((row) => [row.date, row.amount]), [["2027-01-11", 2758.56]]);
      assert.equal(rows.filter((row) => row.source !== "creditCardDue" && row.kind === "expense").length, 1,
        "the pending authorization or posted replacement owns the purchase once");
      const projection = buildAccountPlan(plan, document, 63, { ...options, rows });
      assert.equal(projection.accounts.find((account) => account.accountId === 1).endingBalance, 7241.44);
      assert.equal(projection.accounts.find((account) => account.accountId === 32).endingBalance, 0);
    }
  }
});

test("manual cards do not add locally recorded purchases to their already updated native balance twice", () => {
  const { today, plan, document, accounts, receipt } = historicalLocalCardPurchaseFixture({ currency: "PHP" });
  accounts[1] = { ...accounts[1], name: "Another manual card", isLinked: false, creditCardDueStatus: "manual",
    nativeCurrentBalance: 2758.56 };
  const recorded = { ...receipt, awaitingBankSync: false, manualPlannerSource: true };
  const options = { today, accounts, transactions: [recorded], creditCardPaymentTransactions: [recorded] };
  const rows = buildPlanRows(plan, document, 63, options);
  assert.deepEqual(rows.filter((row) => row.source === "creditCardDue" && row.estimated)
    .map((row) => [row.date, row.amount]), [["2027-01-11", 2758.56]]);
  const projection = buildAccountPlan(plan, document, 63, { ...options, rows });
  assert.equal(projection.accounts.find((account) => account.accountId === 1).endingBalance, 7241.44);
  assert.equal(projection.accounts.find((account) => account.accountId === 32).endingBalance, 0);
});

test("a future-only view includes local card purchases supplied only as payment or matching history", () => {
  const { today, plan: base, document, accounts, receipt } = historicalLocalCardPurchaseFixture();
  const plan = { ...base, startDate: "2027-01-01" };
  for (const history of [{ creditCardPaymentTransactions: [receipt] }, { matchingTransactions: [receipt] }]) {
    const options = { today, accounts, transactions: [], ...history };
    const rows = buildPlanRows(plan, document, 63, options);
    assert.deepEqual(rows.map((row) => [row.date, row.amount]), [["2027-01-11", 2758.56]],
      "hiding the December purchase cannot erase its January automatic payment");
    const projection = buildAccountPlan(plan, document, 63, { ...options, rows });
    assert.equal(projection.accounts.find((account) => account.accountId === 1).endingBalance, 7241.44);
    assert.equal(projection.accounts.find((account) => account.accountId === 32).endingBalance, 0);
  }
});

test("unreported purchase refunds reduce their card's estimated payment without changing the issued statement", () => {
  const { today, plan, document, accounts, receipt } = historicalLocalCardPurchaseFixture();
  const refund = { ...receipt, id: 60004, kind: "income", amount: 222.49, merchant: "Flight refund",
    planRowId: "entry:refund" };
  plan.entries.push({ id: "refund", date: receipt.date, kind: "income", description: refund.merchant,
    amount: refund.amount, currency: refund.currency, accountId: refund.accountId });
  plan.completedRows.push({ rowId: "entry:refund", completedAt: `${receipt.date}T12:00:00.000Z` });
  const options = { today, accounts, transactions: [receipt, refund], creditCardPaymentTransactions: [receipt, refund] };
  const rows = buildPlanRows(plan, document, 63, options);
  assert.deepEqual(rows.filter((row) => row.source === "creditCardDue")
    .map((row) => [row.date, row.amount, Boolean(row.estimated)]), [
    ["2026-12-11", 0, false], ["2027-01-11", 2536.07, true],
  ]);
  assert.equal(rows.find((row) => row.source === "creditCardDue" && !row.estimated).statementBalance, 1658.16);
  const projection = buildAccountPlan(plan, document, 63, { ...options, rows });
  assert.equal(projection.accounts.find((account) => account.accountId === 1).endingBalance, 7463.93);
  assert.equal(projection.accounts.find((account) => account.accountId === 32).endingBalance, 0);
});

test("a posted bank replacement supersedes a still-loaded local card receipt in automatic payment estimates", () => {
  const { today, plan, document, accounts, receipt } = historicalLocalCardPurchaseFixture();
  const posted = { ...receipt, id: 60005, provider: "plaid", awaitingBankSync: false };
  accounts[1].nativeCurrentBalance = 2758.56;
  for (const transactions of [[receipt, posted], [posted, receipt]]) {
    const rows = buildPlanRows(plan, document, 63, { today, accounts, transactions,
      creditCardPaymentTransactions: transactions });
    assert.deepEqual(rows.filter((row) => row.source === "creditCardDue" && row.estimated)
      .map((row) => [row.date, row.amount]), [["2027-01-11", 2758.56]],
      "the provider balance already contains the posted replacement");
  }
});

test("local card-payment transfers cannot become unreported card purchases", () => {
  const { today, plan, document, accounts, receipt } = historicalLocalCardPurchaseFixture({ withEntry: false });
  const payment = { ...receipt, kind: "income", amount: 200, merchant: "Credit card payment", category: "Transfer In",
    creditCardPaymentFor: receipt.accountId, creditCardPaymentDueDate: "2026-12-18", planRowId: "entry:payment" };
  const rows = buildPlanRows(plan, document, 63, { today, accounts, transactions: [payment],
    creditCardPaymentTransactions: [payment] });
  assert.deepEqual(rows.filter((row) => row.source === "creditCardDue" && row.estimated)
    .map((row) => [row.date, row.amount]), [["2027-01-11", 1736.07]]);
});

function competingLocalCardPurchaseFixture({ futureOnly = false, withEntry = true } = {}) {
  const fixture = historicalLocalCardPurchaseFixture({ withEntry });
  const { plan, accounts } = fixture;
  accounts[1].nativeCurrentBalance = 100;
  const first = { ...fixture.receipt, amount: 100 };
  const second = { ...first, id: 60006, planRowId: "entry:flight-two" };
  if (withEntry) {
    plan.entries[0].amount = 100;
    plan.entries.push({ ...plan.entries[0], id: "flight-two" });
    plan.completedRows.push({ ...plan.completedRows[0], rowId: "entry:flight-two" });
  }
  if (futureOnly) plan.startDate = "2027-01-01";
  return { ...fixture, locals: [first, second], futureOnly };
}

test("one ambiguous posted bank receipt cannot clear two local card purchase commitments", () => {
  for (const setup of [{}, { futureOnly: true }, { futureOnly: true, withEntry: false }]) {
    const { today, plan, document, accounts, locals, futureOnly } = competingLocalCardPurchaseFixture(setup);
    const posted = { id: 60007, date: locals[0].date, merchant: locals[0].merchant, accountId: locals[0].accountId,
      kind: "expense", amount: 100, currency: "USD", provider: "plaid" };
    const transactions = [...locals, posted];
    const rows = buildPlanRows(plan, document, 63, { today, accounts,
      transactions: futureOnly ? [] : transactions, creditCardPaymentTransactions: transactions });
    assert.deepEqual(rows.filter((row) => row.source === "creditCardDue" && row.estimated)
      .map((row) => [row.date, row.amount]), [["2027-01-11", 300]],
      "the ambiguous bank receipt leaves both local commitments available for review, including outside the visible range");
  }
});

test("an explicitly linked posted receipt clears only its own local card purchase commitment", () => {
  for (const setup of [{}, { futureOnly: true }, { futureOnly: true, withEntry: false }]) {
    const { today, plan, document, accounts, locals, futureOnly } = competingLocalCardPurchaseFixture(setup);
    const posted = { ...locals[0], id: 60007, provider: "plaid", awaitingBankSync: false };
    const transactions = [...locals, posted];
    const rows = buildPlanRows(plan, document, 63, { today, accounts,
      transactions: futureOnly ? [] : transactions, creditCardPaymentTransactions: transactions });
    assert.deepEqual(rows.filter((row) => row.source === "creditCardDue" && row.estimated)
      .map((row) => [row.date, row.amount]), [["2027-01-11", 200]],
      "the bank balance contains the linked purchase while the other local purchase remains unpaid");
  }
});
