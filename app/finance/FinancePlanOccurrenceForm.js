"use client";

import { useState } from "react";
import FinanceNumberInput from "./FinanceNumberInput";
import { formatDate, localDate, money } from "../lib/financePlanner.mjs";

function Field({ label, children, hint }) {
  return (
    <label className="fp-field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

/** A dated exception belongs to this plan, never to its recurring source. */
export default function FinancePlanOccurrenceForm({
  row,
  plan,
  onSave,
  onReset,
  busy,
  disabled,
  recording = false,
  today = localDate(),
}) {
  const [draft, setDraft] = useState(() => ({
    date: recording && row.date > today ? today : row.date,
    description: row.description,
    amount: String(row.overrideRequestedAmount ?? row.grossAmount ?? row.amount ?? 0),
    receivedAmount: String(row.recordedConversionAmount ?? row.receivedAmount ?? ""),
  }));
  const [error, setError] = useState("");
  const destinationCurrency = row.currency === "USD" ? "PHP" : "USD";
  const set = (field, value) =>
    setDraft((current) => ({ ...current, [field]: value }));
  return (
    <form
      className="fp-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || disabled) return;
        if (recording && (formatDate(draft.date) === "—" || draft.date > today))
          return setError("Record a transaction on today’s date or an earlier date. Future transactions stay planned.");
        const received = String(draft.receivedAmount).trim();
        if (row.kind === "conversion" && received && (!Number.isFinite(Number(received)) || Number(received) <= 0 || Number(received) > 999999999))
          return setError("Enter a received amount greater than zero, or leave it blank to use the reference rate.");
        setError("");
        onSave({
          rowId: row.id,
          date: draft.date,
          description: draft.description.trim(),
          amount: Number(draft.amount),
          ...(row.kind === "conversion" ? { receivedAmount: received ? Number(received) : null } : {}),
          ...(recording ? { recordNow: true } : {}),
        });
      }}
    >
      <p className="fp-inline-note">
        {recording ? "Record the date this transaction actually happened. Matching bank transactions will replace these records. " : ""}Changes apply only to this occurrence in {plan.name}.{" "}
        {row.recurring ? "Your recurring entry and its other dates stay the same."
          : row.source === "manual" ? "Other scheduled transactions stay the same."
          : "Your recurring salary, bills, and savings settings stay the same."}
      </p>
      <Field label="Description">
        <input
          autoFocus
          required
          maxLength={160}
          value={draft.description}
          onChange={(event) => set("description", event.target.value)}
        />
      </Field>
      <div className="fp-form-grid">
        <Field label={recording ? "Transaction date" : "Date"}
          hint={recording ? `Scheduled for ${formatDate(row.originalDate || row.scheduledDate || row.date, { year: "numeric" })}. Other scheduled dates stay the same.` : undefined}>
          <input
            type="date"
            required
            min={plan.continuous ? "1900-01-01" : plan.startDate}
            max={recording ? today : plan.continuous ? "2200-12-31" : plan.endDate}
            value={draft.date}
            onChange={(event) => set("date", event.target.value)}
          />
        </Field>
        <Field
          label={`Amount · ${row.currency}`}
          hint={
            row.annualPayment
              ? "Full payment amount before using annual reserves."
              : "Enter 0 to skip the amount for this occurrence."
          }
        >
          <FinanceNumberInput
            required
            min="0"
            max="999999999"
            step="0.01"
            value={draft.amount}
            onChange={(event) => set("amount", event.target.value)}
          />
        </Field>
      </div>
      {row.kind === "conversion" && <Field label={`Amount received · ${destinationCurrency}`}
        hint="Enter the actual amount received for this conversion. Leave blank to use the reference rate.">
        <FinanceNumberInput min="0.01" max="999999999" step="0.01" value={draft.receivedAmount}
          placeholder="Use reference rate" onChange={(event) => set("receivedAmount", event.target.value)}/>
      </Field>}
      {error && <p className="fp-alert fp-alert-error" role="alert">{error}</p>}
      <p className="fp-inline-note">
        {row.source === "manual" && !row.recurring ? "Scheduled default" : "Recurring default"}: {row.originalDescription || row.description} ·{" "}
        {money(row.originalAmount ?? row.grossAmount ?? row.amount, row.currency)}{" "}
        on {formatDate(row.originalDate || row.date, { year: "numeric" })}.
        {row.source === "reserve" &&
          " This total is distributed across the annual bills being funded, up to their remaining funding need."}
      </p>
      <div className="fp-button-row">
        <button
          type="submit"
          className="fp-button fp-primary"
          disabled={busy || disabled}
        >
          {busy ? "Saving…" : recording ? "Record this occurrence" : "Save this occurrence"}
        </button>
        {row.isOverride && onReset && (
          <button
            type="button"
            className="fp-button fp-secondary"
            disabled={busy || disabled}
            onClick={() => onReset(row)}
          >
            Restore recurring default
          </button>
        )}
      </div>
    </form>
  );
}
