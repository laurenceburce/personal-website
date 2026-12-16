import { useEffect, useState } from "react";

// Each row can stay open while the reader compares entries. Mirror the open
// rows in the magnifier's same-origin iframe, including when it loads mid-read.
function useOpenRows(kind) {
  const [open, setOpen] = useState([]);
  const storageKey = `portfolio:magnifier:selected-${kind}`;
  const message = `portfolio:${kind}-selection`;
  const changed = `${message}-changed`;

  useEffect(() => {
    if (window.self === window.top) return;
    function sync(value) {
      if (!value) return setOpen([]);
      setOpen(String(value).split(",").map(Number));
    }
    function receive(event) {
      if (event.origin === window.location.origin && event.data?.type === message) {
        sync(event.data.selected);
      }
    }
    try {
      sync(window.localStorage.getItem(storageKey));
    } catch {}
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [storageKey, message]);

  useEffect(() => {
    if (window.self !== window.top) return;
    try {
      if (open.length) window.localStorage.setItem(storageKey, open.join(","));
      else window.localStorage.removeItem(storageKey);
      window.dispatchEvent(new CustomEvent(changed));
    } catch {}
  }, [open, storageKey, changed]);

  const toggle = (index) => setOpen((rows) => rows.includes(index)
    ? rows.filter((row) => row !== index)
    : [...rows, index]);
  return { open, toggle };
}

export default function EntryList({ kind, entries, summary, details }) {
  const { open, toggle } = useOpenRows(kind);
  return entries.map((entry, index) => {
    const expanded = open.includes(index);
    const id = `${kind}-details-${index}`;
    return (
      <article className="entry" key={entry.title || entry.company}>
        <h3>
          <button
            type="button"
            className="entry-toggle"
            aria-expanded={expanded}
            aria-controls={id}
            onClick={() => toggle(index)}
          >
            {summary(entry)}
            <span className="expand-icon" aria-hidden="true" />
          </button>
        </h3>
        <div className="entry-body" id={id} inert={!expanded}>
          <div className="entry-clip">
            <div className="entry-inner">{details(entry)}</div>
          </div>
        </div>
      </article>
    );
  });
}
