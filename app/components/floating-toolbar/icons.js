const keyPaths = {
  Shift: "M4 12l8-9 8 9h-5v8H9v-8z",
  Enter: "M20 5v9H4m5-5-5 5 5 5",
  Backspace: "M9 5h11a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-7-7z M12 9l6 6m0-6-6 6"
};

export function KeyIcon({ name }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={keyPaths[name]} />
    </svg>
  );
}

export function IcoGrid() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="5" cy="5" r="2" /><circle cx="12" cy="5" r="2" /><circle cx="19" cy="5" r="2" />
      <circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" />
      <circle cx="5" cy="19" r="2" /><circle cx="12" cy="19" r="2" /><circle cx="19" cy="19" r="2" />
    </svg>
  );
}

export function IcoCalc() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="4" y="2" width="16" height="20" rx="2.5" stroke="currentColor" strokeWidth="1.7" />
      <rect x="7" y="6" width="10" height="3" rx="1" fill="currentColor" opacity="0.6" />
      <circle cx="8" cy="13" r="1.1" fill="currentColor" /><circle cx="12" cy="13" r="1.1" fill="currentColor" /><circle cx="16" cy="13" r="1.1" fill="currentColor" />
      <circle cx="8" cy="17" r="1.1" fill="currentColor" /><circle cx="12" cy="17" r="1.1" fill="currentColor" /><circle cx="16" cy="17" r="1.1" fill="currentColor" />
    </svg>
  );
}

export function IcoPen() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M14.5 3.5 20.5 9.5l-10 10.5L4 21.5l1.5-6.5 9-11.5Z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
      <path d="m14.5 3.5 6 6" stroke="currentColor" strokeWidth="1.7" />
    </svg>
  );
}

export function IcoKeyboard() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="2" y="6" width="20" height="13" rx="2" stroke="currentColor" strokeWidth="1.7" />
      <circle cx="6.5" cy="11.5" r="1" fill="currentColor" /><circle cx="10" cy="11.5" r="1" fill="currentColor" />
      <circle cx="14" cy="11.5" r="1" fill="currentColor" /><circle cx="17.5" cy="11.5" r="1" fill="currentColor" />
      <circle cx="6.5" cy="15" r="1" fill="currentColor" />
      <rect x="9" y="14" width="7" height="2" rx="1" fill="currentColor" opacity="0.6" />
      <circle cx="17.5" cy="15" r="1" fill="currentColor" />
    </svg>
  );
}

export function IcoMag() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="10.5" cy="10.5" r="6.5" stroke="currentColor" strokeWidth="1.7" />
      <path d="m15.5 15.5 5 5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <path d="M10.5 7.5v6M7.5 10.5h6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

export function IcoClose() {
  return (
    <svg width="11" height="11" viewBox="0 0 11 11" fill="none" aria-hidden="true">
      <path d="M1 1l9 9M10 1 1 10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

export function IcoHistory() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 4.5v3.75l2.5 2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function IcoMail() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="2" y="4" width="20" height="16" rx="2" stroke="currentColor" strokeWidth="1.7" />
      <path d="M2 7l10 7 10-7" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
    </svg>
  );
}
