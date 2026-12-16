export default function ThemeSwitch({ theme, onChange }) {
  return (
    <button
      type="button"
      className="folio-theme"
      onClick={onChange}
      aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
    >
      <svg key={theme} width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {theme === "dark" ? (
          <>
            <circle cx="12" cy="12" r="4.5" />
            <path d="M12 1v2.6M12 20.4V23M1 12h2.6M20.4 12H23M4.2 4.2 6 6m12 12 1.8 1.8M4.2 19.8 6 18M18 6l1.8-1.8" />
          </>
        ) : <path d="M21 14.5A9.6 9.6 0 0 1 9.5 3a9.4 9.4 0 1 0 11.5 11.5Z" />}
      </svg>
    </button>
  );
}
