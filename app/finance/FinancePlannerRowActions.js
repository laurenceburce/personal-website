"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./finance-planner-row-actions.css";

const MARGIN = 8;
const GAP = 4;
const MENU_WIDTH = 220;
const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));

/** Coordinates come from screen-space rectangles, outside the table's CSS zoom. */
export function getPlannerRowActionMenuPosition(anchor, menu, viewport) {
  const leftEdge = (viewport.left || 0) + MARGIN;
  const topEdge = (viewport.top || 0) + MARGIN;
  const rightEdge = (viewport.left || 0) + viewport.width - MARGIN;
  const bottomEdge = (viewport.top || 0) + viewport.height - MARGIN;
  const width = Math.max(1, Math.min(menu.width || MENU_WIDTH, MENU_WIDTH, rightEdge - leftEdge));
  const availableHeight = Math.max(1, bottomEdge - topEdge);
  const height = Math.min(menu.height || 1, availableHeight);
  const below = Math.max(0, bottomEdge - anchor.bottom - GAP);
  const above = Math.max(0, anchor.top - GAP - topEdge);
  const openBelow = height <= below || (height > above && below >= above);
  const maxHeight = Math.max(1, Math.min(availableHeight, (openBelow ? below : above) || availableHeight));
  const shownHeight = Math.min(height, maxHeight);
  return {
    left: clamp(anchor.left, leftEdge, rightEdge - width),
    top: clamp(openBelow ? anchor.bottom + GAP : anchor.top - GAP - shownHeight, topEdge, bottomEdge - shownHeight),
    width,
    maxHeight,
  };
}

function viewportBounds() {
  const viewport = window.visualViewport;
  return { left: viewport?.offsetLeft || 0, top: viewport?.offsetTop || 0,
    width: viewport?.width || window.innerWidth, height: viewport?.height || window.innerHeight };
}

export default function FinancePlannerRowActions({ label, containerRef, children }) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState(null);
  const trigger = useRef(null);
  const menu = useRef(null);
  const active = useRef(false);
  const id = useId();
  const panelId = `${id}-row-actions`;
  const close = (restoreFocus = false) => {
    if (!active.current) return;
    active.current = false;
    setOpen(false);
    setPosition(null);
    if (restoreFocus && trigger.current?.isConnected !== false)
      trigger.current?.focus({ preventScroll: true });
  };

  useLayoutEffect(() => {
    if (!open || !menu.current || !trigger.current) return;
    const rectangle = menu.current.getBoundingClientRect();
    setPosition(getPlannerRowActionMenuPosition(trigger.current.getBoundingClientRect(), {
      width: rectangle.width || MENU_WIDTH,
      height: Math.max(rectangle.height, menu.current.scrollHeight || 0),
    }, viewportBounds()));
  }, [open, children]);
  const ready = open && position != null;
  useLayoutEffect(() => {
    if (ready) (menu.current?.querySelector("button:not(:disabled)") || menu.current)?.focus({ preventScroll: true });
  }, [ready]);

  useEffect(() => {
    if (!open) return;
    const inside = (target) => trigger.current?.contains(target) || menu.current?.contains(target);
    const outside = (event) => { if (!inside(event.target)) close(); };
    const scroll = (event) => { if (!menu.current?.contains(event.target)) close(); };
    const changed = () => close();
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    document.addEventListener("scroll", scroll, true);
    window.addEventListener("scroll", scroll);
    window.addEventListener("resize", changed);
    window.addEventListener("orientationchange", changed);
    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", changed);
    viewport?.addEventListener("scroll", changed);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("scroll", scroll, true);
      window.removeEventListener("scroll", scroll);
      window.removeEventListener("resize", changed);
      window.removeEventListener("orientationchange", changed);
      viewport?.removeEventListener("resize", changed);
      viewport?.removeEventListener("scroll", changed);
    };
  }, [open]);
  useEffect(() => () => { active.current = false; }, []);

  const keyDown = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const buttons = [...menu.current.querySelectorAll("button:not(:disabled)")];
    if (!buttons.length) return;
    event.preventDefault();
    event.stopPropagation();
    const current = buttons.indexOf(document.activeElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
      : current < 0 ? event.key === "ArrowUp" ? buttons.length - 1 : 0
        : (current + (event.key === "ArrowUp" ? -1 : 1) + buttons.length) % buttons.length;
    buttons[next].focus({ preventScroll: true });
  };

  return <details className="fpt-action-menu" open={open}>
    <summary ref={trigger} aria-label={`Actions for ${label}`} aria-expanded={open} aria-controls={panelId}
      onClick={(event) => {
        event.preventDefault();
        if (active.current) close(true);
        else if (containerRef.current) {
          active.current = true;
          setPosition(null);
          setOpen(true);
        }
      }}>•••</summary>
    {open && containerRef.current ? createPortal(<div ref={menu} id={panelId} className="fpt-row-action-popover"
      role="group" aria-label={`Actions for ${label}`} tabIndex={-1}
      style={position ? { ...position, visibility: "visible" } : { left: 0, top: 0, width: MENU_WIDTH, visibility: "hidden" }}
      onKeyDown={keyDown} onClickCapture={(event) => {
        const button = event.target.closest?.("button");
        // Establish the dialog's return target without removing its action
        // before the child's click handler has received this event.
        if (button && !button.disabled && menu.current?.contains(button) && trigger.current?.isConnected !== false)
          trigger.current?.focus({ preventScroll: true });
      }} onClick={(event) => {
        const button = event.target.closest?.("button");
        if (button && !button.disabled && menu.current?.contains(button)) close();
      }}>{children}</div>, containerRef.current) : <div id={panelId} hidden>{children}</div>}
  </details>;
}
