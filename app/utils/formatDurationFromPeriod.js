const monthIndexByName = {
  january: 0,
  jan: 0,
  february: 1,
  feb: 1,
  march: 2,
  mar: 2,
  april: 3,
  apr: 3,
  may: 4,
  june: 5,
  jun: 5,
  july: 6,
  jul: 6,
  august: 7,
  aug: 7,
  september: 8,
  sep: 8,
  sept: 8,
  october: 9,
  oct: 9,
  november: 10,
  nov: 10,
  december: 11,
  dec: 11
};

function parseMonth(value) {
  const match = value.trim().toLowerCase().match(/^([a-z]+)\.?\s+(\d{4})$/);
  if (!match) return null;
  const month = monthIndexByName[match[1]];
  return Number.isInteger(month) ? Number(match[2]) * 12 + month : null;
}

function monthRange(period, current) {
  const [from, to] = (period || "").split(/\s*[-–—]\s*/);
  if (!from || !to) return null;
  const start = parseMonth(from);
  const end = to.trim().toLowerCase() === "present" ? current : parseMonth(to);
  return start === null || end === null || end < start ? null : { start, end };
}

export function completedExperienceYears(timeline, today = new Date()) {
  const current = today.getFullYear() * 12 + today.getMonth();
  const worked = new Set();
  for (const { period } of timeline) {
    const range = monthRange(period, current);
    if (!range) continue;
    // Count each completed calendar month once, including a past role's final month.
    const stop = Math.min(range.end + 1, current);
    for (let month = range.start; month < stop; month++) worked.add(month);
  }
  return Math.floor(worked.size / 12);
}

export default function formatDurationFromPeriod(period, now = new Date()) {
  const range = monthRange(period, now.getFullYear() * 12 + now.getMonth());
  if (!range) return period;
  const totalMonths = Math.max(1, range.end - range.start);
  const years = Math.floor(totalMonths / 12);
  const months = totalMonths % 12;

  if (years > 0 && months > 0) {
    return `${years} year${years === 1 ? "" : "s"} ${months} month${months === 1 ? "" : "s"}`;
  }

  if (years > 0) {
    return `${years} year${years === 1 ? "" : "s"}`;
  }

  return `${months} month${months === 1 ? "" : "s"}`;
}
