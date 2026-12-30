const genericWords = new Set([
  "bill", "bills", "annual", "monthly", "subscription", "domain", "webapp", "app", "com", "www",
  "payment", "payments", "purchase", "card", "online", "debit", "credit", "fee", "fees",
]);

// A bank may use the billing service instead of a subscription's product name.
export const normalizedBillDescription = (value) => (String(value || "").toLowerCase().match(/[a-z0-9]+/g) || []).join(" ")
  .replace(/\b(?:chat ?gpt|open ?ai)\b/g, "openai")
  .replace(/\bgoogle (?:ai plus|one)(?: \d+ (?:gb|tb))?\b/g, "google one");

/** A merchant must identify the bill itself, rather than a category or note. */
export function billMerchantMatches(description, merchant) {
  const tokens = normalizedBillDescription(description).split(" ").filter((word) => word.length >= 3 && !genericWords.has(word));
  const imported = new Set(normalizedBillDescription(merchant).split(" "));
  return tokens.length > 0 && tokens.every((word) => imported.has(word));
}

/** Small bank-reported taxes, fees or discounts can differ from a bill estimate. */
export function billAmountVarianceMatches(forecast, transaction) {
  const expected = Number(forecast.amount);
  const actual = Number(transaction.amount);
  const difference = Math.abs(expected - actual);
  const cap = forecast.currency === "USD" ? 5 : forecast.currency === "PHP" ? 300 : 0;
  return forecast.source === "bill" && Boolean(transaction.provider || transaction.external_provider) &&
    Number.isFinite(expected) && Number.isFinite(actual) && expected > 0 && actual > 0 &&
    difference <= Math.min(expected * 0.1, cap) + 0.0000001 &&
    billMerchantMatches(forecast.description, transaction.merchant);
}
