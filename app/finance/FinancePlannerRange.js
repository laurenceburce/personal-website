"use client";

import { useEffect, useState } from "react";
import { addDays, formatDate } from "../lib/financePlanner.mjs";
import { getLivePlannerRange } from "../lib/financeLivePlanner.mjs";

const calendarDate = (year, month, day) => new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);

function datePresets(today, minDate) {
  const [year, month] = today.split("-").map(Number);
  const upcomingEnd = addDays(today, 90);
  const start = minDate && minDate > addDays(upcomingEnd, -731) ? minDate : addDays(upcomingEnd, -731);
  const calendar = [
    ["Current month", { startDate: calendarDate(year, month - 1, 1), endDate: calendarDate(year, month, 0) }],
    ["Previous month", { startDate: calendarDate(year, month - 2, 1), endDate: calendarDate(year, month - 1, 0) }],
    ["Current year", { startDate: `${year}-01-01`, endDate: `${year}-12-31` }],
    ["Previous year", { startDate: `${year - 1}-01-01`, endDate: `${year - 1}-12-31` }],
  ];
  const rolling = minDate ? [
    [start === minDate ? "From start" : "Recent & upcoming", { startDate: start, endDate: upcomingEnd }],
    ["Next 30 days", { startDate: today, endDate: addDays(today, 30) }],
    ["Next 90 days", { startDate: today, endDate: upcomingEnd }],
  ] : [
    ["Past & upcoming", { startDate: addDays(today, -14), endDate: upcomingEnd }],
    ["Past 30 days", { startDate: addDays(today, -29), endDate: today }],
    ["Next 30 days", { startDate: today, endDate: addDays(today, 30) }],
    ["Next 90 days", { startDate: today, endDate: upcomingEnd }],
  ];
  return [...calendar, ...rolling].map(([label, value]) => {
    if (minDate && value.endDate < minDate)
      return { label, value, disabled: true, title: `Before this planner started on ${formatDate(minDate, { year: "numeric" })}. Earlier activity is in Transactions.` };
    try {
      const checked = getLivePlannerRange({ ...value, today, minDate });
      return { label, value: checked, disabled: false, title: checked.startDate !== value.startDate
        ? `From the planner start on ${formatDate(checked.startDate, { year: "numeric" })} through ${formatDate(checked.endDate, { year: "numeric" })}.`
        : `${formatDate(checked.startDate, { year: "numeric" })} through ${formatDate(checked.endDate, { year: "numeric" })}, inclusive.` };
    } catch (reason) {
      return { label, value, disabled: true, title: reason.message };
    }
  });
}

export default function FinancePlannerRange({ range, today, minDate, onChange, loading = false, compact = false }) {
  const [draft, setDraft] = useState(range);
  const [error, setError] = useState("");
  const [customDatesOpen, setCustomDatesOpen] = useState(!compact);
  useEffect(() => { setDraft(range); setError(""); }, [range.startDate, range.endDate]);
  const apply = (next, preset = false) => {
    try {
      if (minDate && next.endDate && next.endDate < minDate)
        throw new Error(`Choose dates on or after the planner start, ${formatDate(minDate, { year: "numeric" })}. Earlier activity is in Transactions.`);
      const checked = getLivePlannerRange({ ...next, today, minDate });
      setError(""); setDraft(checked); onChange(checked);
      if (compact && preset) setCustomDatesOpen(false);
    } catch (reason) { setError(reason.message); setCustomDatesOpen(true); }
  };
  const presets = datePresets(today, minDate);
  const selectedPreset = compact && customDatesOpen ? "custom"
    : presets.find(({ value, disabled }) => !disabled && range.startDate === value.startDate && range.endDate === value.endDate)?.label || "custom";
  return <section className={`fp-live-range${compact ? " fp-live-range-compact" : ""}`} aria-label="Planner date range">
    <div className="fp-live-range-heading"><div><h2>{compact ? "Dates" : "Your timeline"}</h2><p>{formatDate(range.startDate, { year: "numeric" })} – {formatDate(range.endDate, { year: "numeric" })}<span className="fp-sr-only">, inclusive</span></p></div>
      {compact ? <label className="fp-live-preset-select"><span>Show</span><select aria-label="Date range preset" value={selectedPreset}
        onChange={(event) => {
          if (event.target.value === "custom") { setCustomDatesOpen(true); return; }
          const preset = presets.find(({ label }) => label === event.target.value);
          if (preset && !preset.disabled) apply(preset.value, true);
        }}>
        <option value="custom">Custom range</option>
        {presets.map(({ label, disabled, title }) => <option key={label} value={label} disabled={disabled} title={title}>{label}</option>)}
      </select></label> : <div className="fp-live-presets" role="group" aria-label="Date range presets">
        {presets.map(({ label, value, disabled, title }) => <button key={label} type="button" disabled={disabled} title={title}
          aria-pressed={!disabled && range.startDate === value.startDate && range.endDate === value.endDate}
          onClick={() => !disabled && apply(value, true)}>{label}</button>)}
      </div>}
    </div>
    <details className="fp-live-custom-dates" open={customDatesOpen}
      onToggle={(event) => setCustomDatesOpen(event.currentTarget.open)}>
      <summary>Custom dates</summary>
    <form className="fp-live-date-form" aria-label="Choose custom timeline dates" onSubmit={(event) => { event.preventDefault(); apply(draft); }}>
      <span className="fp-live-custom-label">Custom range</span>
      <label><span>From</span><input type="date" required min={minDate || "1900-01-01"} max="2200-12-31" value={draft.startDate}
        onChange={(event) => { setDraft((current) => ({ ...current, startDate: event.target.value })); setError(""); }} /></label>
      <span className="fp-live-date-arrow" aria-hidden="true">–</span>
      <label><span>Through</span><input type="date" required min={draft.startDate || "1900-01-01"} max="2200-12-31" value={draft.endDate}
        onChange={(event) => { setDraft((current) => ({ ...current, endDate: event.target.value })); setError(""); }} /></label>
      <button type="submit" className="fp-button fp-secondary">Apply dates</button>
      <small role={loading && !compact ? "status" : undefined}>{loading ? "Updating timeline…" : "Changes the view. Your saved transactions stay in place."}</small>
    </form>
    </details>
    {compact && loading && <small className="fp-live-range-updating" role="status">Updating timeline…</small>}
    {minDate && <p className="fp-inline-note">Starts {formatDate(minDate, { year: "numeric" })} with known account balances. Earlier activity remains in Transactions.</p>}
    {error && <p className="fp-live-range-error" role="alert">{error}</p>}
  </section>;
}
