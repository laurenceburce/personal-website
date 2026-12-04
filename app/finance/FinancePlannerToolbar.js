"use client";

import { useEffect, useId, useRef, useState } from "react";
import "./finance-planner-toolbar.css";

const SIZE = 54;
const MARGIN = 12;
const clamp = (value, min, max) => Math.max(min, Math.min(value, Math.max(min, max)));
const fitPosition = (position) => ({
  x: clamp(position.x, MARGIN, window.innerWidth - SIZE - MARGIN),
  y: clamp(position.y, MARGIN, window.innerHeight - SIZE - MARGIN),
});

function ToolsIcon() {
  return <svg aria-hidden="true" width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
    <rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/>
    <rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>
  </svg>;
}

export default function FinancePlannerToolbar({
  children, filtersOpen = false, onToggleFilters, onCloseFilters, filterCount = 0,
  onAddTransaction, busy = false, footer,
}) {
  const [position, setPosition] = useState(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const root = useRef(null);
  const launcher = useRef(null);
  const menu = useRef(null);
  const panel = useRef(null);
  const positionRef = useRef(null);
  const dragCleanup = useRef(null);
  const suppressClick = useRef(false);
  const restoreFocusOnClose = useRef(true);
  const previousFiltersOpen = useRef(false);
  const callbacks = useRef({ onCloseFilters });
  callbacks.current = { onCloseFilters };
  const id = useId();
  const menuId = `${id}-planner-tools`;
  const filtersId = `${id}-planner-filters`;

  const focusLauncher = () => launcher.current?.focus({ preventScroll: true });
  const closeTools = ({ restoreFocus = true } = {}) => {
    setMenuOpen(false);
    if (filtersOpen) callbacks.current.onCloseFilters?.();
    if (restoreFocus) focusLauncher();
  };

  useEffect(() => {
    const fit = () => {
      root.current?.style.setProperty("--fpt-tools-viewport-height", `${window.visualViewport?.height || window.innerHeight}px`);
      root.current?.style.setProperty("--fpt-tools-viewport-top", `${window.visualViewport?.offsetTop || 0}px`);
      const next = fitPosition(positionRef.current || {
        x: window.innerWidth - SIZE - 24,
        y: window.innerWidth <= 740 ? window.innerHeight - SIZE - 90 : window.innerHeight * .62,
      });
      positionRef.current = next;
      setPosition(next);
    };
    fit();
    window.addEventListener("resize", fit);
    window.addEventListener("orientationchange", fit);
    window.visualViewport?.addEventListener("resize", fit);
    window.visualViewport?.addEventListener("scroll", fit);
    return () => {
      window.removeEventListener("resize", fit);
      window.removeEventListener("orientationchange", fit);
      window.visualViewport?.removeEventListener("resize", fit);
      window.visualViewport?.removeEventListener("scroll", fit);
      dragCleanup.current?.();
    };
  }, []);

  useEffect(() => {
    if (menuOpen) menu.current?.querySelector("button:not(:disabled)")?.focus({ preventScroll: true });
  }, [menuOpen]);

  useEffect(() => {
    if (filtersOpen) {
      restoreFocusOnClose.current = true;
      setMenuOpen(false);
      const visibleControl = (selector) => [...(panel.current?.querySelectorAll(selector) || [])]
        .find((element) => element.getClientRects().length);
      (visibleControl("input:not(:disabled), select:not(:disabled)") ||
        visibleControl('[role="tab"][aria-selected="true"]') || panel.current)?.focus({ preventScroll: true });
    } else if (previousFiltersOpen.current && restoreFocusOnClose.current) focusLauncher();
    previousFiltersOpen.current = filtersOpen;
  }, [filtersOpen]);

  useEffect(() => {
    if (!menuOpen && !filtersOpen) return;
    const outside = (event) => {
      if (!root.current?.contains(event.target)) {
        // Preserve the focus of the control the user chose outside the toolbar.
        setMenuOpen(false);
        restoreFocusOnClose.current = false;
        if (filtersOpen) callbacks.current.onCloseFilters?.();
      }
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [menuOpen, filtersOpen]);

  const startDrag = (event) => {
    if (event.button !== 0 || !positionRef.current) return;
    dragCleanup.current?.();
    suppressClick.current = false;
    const target = event.currentTarget;
    const origin = positionRef.current;
    const pointerId = event.pointerId;
    const start = { x: event.clientX, y: event.clientY };
    let moved = false;
    try { target.setPointerCapture(pointerId); } catch { /* Pointer capture is optional. */ }
    const move = (nextEvent) => {
      if (nextEvent.pointerId !== pointerId) return;
      const dx = nextEvent.clientX - start.x;
      const dy = nextEvent.clientY - start.y;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) moved = true;
      if (!moved) return;
      suppressClick.current = true;
      const next = fitPosition({ x: origin.x + dx, y: origin.y + dy });
      positionRef.current = next;
      setPosition(next);
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", cancel);
      try { if (target.hasPointerCapture?.(pointerId)) target.releasePointerCapture(pointerId); } catch { /* The pointer may already be released. */ }
      dragCleanup.current = null;
    };
    const end = (nextEvent) => {
      if (nextEvent.pointerId !== pointerId) return;
      cleanup();
    };
    const cancel = (nextEvent) => {
      if (nextEvent.pointerId !== pointerId) return;
      suppressClick.current = true;
      cleanup();
    };
    dragCleanup.current = cleanup;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", cancel);
  };

  const onKeyDown = (event) => {
    if (event.key === "Escape" && (menuOpen || filtersOpen)) {
      event.preventDefault();
      event.stopPropagation();
      closeTools();
    }
    if (menuOpen && ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      const items = [...menu.current.querySelectorAll("button:not(:disabled)")];
      if (!items.length) return;
      event.preventDefault();
      const current = items.indexOf(document.activeElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
        : (current + (event.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
      items[next].focus();
    }
  };

  const rightSide = position ? position.x > windowWidth() / 2 : true;
  const menuStyle = position ? {
    left: clamp(rightSide ? position.x - 212 : position.x + SIZE + 10, MARGIN, windowWidth() - 212),
    top: clamp(position.y - 12, MARGIN, windowHeight() - 150),
  } : undefined;
  const panelTop = position ? clamp(position.y - 100, MARGIN, Math.min(100, windowHeight() - 300)) : MARGIN;
  const panelStyle = position ? {
    [rightSide ? "right" : "left"]: MARGIN,
    top: `calc(var(--fpt-tools-viewport-top, 0px) + ${panelTop}px)`,
    maxHeight: `calc(var(--fpt-tools-viewport-height, 100dvh) - ${panelTop + MARGIN}px - env(safe-area-inset-bottom, 0px))`,
  } : undefined;

  return <div className="fpt-floating-tools" ref={root} onKeyDown={onKeyDown}>
    <button type="button" className={`fpt-tools-launcher${menuOpen || filtersOpen ? " fpt-tools-active" : ""}`}
      ref={launcher} style={position ? { left: position.x, top: position.y } : undefined}
      aria-label="Planner tools" aria-expanded={menuOpen || filtersOpen} aria-controls={filtersOpen ? filtersId : menuId}
      title="Planner tools · drag to move" onPointerDown={startDrag}
      onClick={(event) => {
        if (suppressClick.current && event.detail !== 0) { suppressClick.current = false; return; }
        suppressClick.current = false;
        if (filtersOpen) { restoreFocusOnClose.current = false; callbacks.current.onCloseFilters?.(); }
        setMenuOpen((open) => !open);
      }}>
      <ToolsIcon />
      {filterCount > 0 && <span className="fpt-tools-badge" aria-label={`${filterCount} active filters`}>{filterCount}</span>}
    </button>
    <div className="fpt-tools-menu" ref={menu} id={menuId} style={menuStyle} hidden={!menuOpen}
      role="group" aria-label="Planner actions">
      <button type="button" disabled={busy || !onAddTransaction} onClick={() => {
        setMenuOpen(false);
        // The transaction dialog restores focus to this stable launcher when closed.
        focusLauncher();
        onAddTransaction?.();
      }}>
        <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M12 5v14M5 12h14"/></svg>
        <span>Add transaction</span>
      </button>
      <button type="button" aria-expanded={filtersOpen} aria-controls={filtersId}
        onClick={() => { setMenuOpen(false); onToggleFilters?.(); }}>
        <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M4 7h16M7 12h10M10 17h4"/></svg>
        <span>Filters</span>{filterCount > 0 && <span className="fpt-tools-filter-count">{filterCount}</span>}
      </button>
    </div>
    <section className="fpt-tools-panel" ref={panel} id={filtersId} style={panelStyle} hidden={!filtersOpen}
      aria-label="Planner filters" tabIndex={-1}>
      <header><div><strong>Planner filters</strong><small>Activity, columns and timeline.</small></div>
        <button type="button" aria-label="Close planner filters" onClick={() => closeTools()}>
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="m6 6 12 12M6 18 18 6"/></svg>
        </button>
      </header>
      <div className="fpt-tools-panel-body">{children}</div>
      {footer && <div className="fpt-tools-panel-footer">{footer}</div>}
    </section>
  </div>;
}

// Called only after the mount effect has established a browser position.
function windowWidth() { return window.innerWidth; }
function windowHeight() { return window.visualViewport?.height || window.innerHeight; }
