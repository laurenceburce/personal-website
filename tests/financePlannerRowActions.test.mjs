import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createElement } from "react";

const require = createRequire(import.meta.url);
const filename = fileURLToPath(new URL("../app/finance/FinancePlannerRowActions.js", import.meta.url));
const { code } = require("next/dist/build/swc").transformSync(readFileSync(filename, "utf8"), {
  filename, jsc: { parser: { syntax: "ecmascript", jsx: true },
    transform: { react: { runtime: "automatic" } }, target: "es2022" }, module: { type: "commonjs" },
});
function load(react, window, document, createPortal = (child) => child) {
  const module = { exports: {} };
  new Function("require", "module", "exports", "window", "document", code)((specifier) => {
    if (specifier === "react" && react) return react;
    if (specifier === "react-dom") return { createPortal };
    if (specifier.endsWith(".css")) return {};
    return require(specifier);
  }, module, module.exports, window, document);
  return module.exports;
}
const { getPlannerRowActionMenuPosition: position } = load();
const viewport = { left: 0, top: 0, width: 1000, height: 600 };

test("row action placement keeps left and right edge menus on screen and flips above bottom rows", () => {
  const size = { width: 220, height: 160 };
  const first = position({ left: -30, top: 20, bottom: 40 }, size, viewport);
  assert.equal(first.left, 8);
  assert.equal(first.top, 44);
  const right = position({ left: 980, top: 20, bottom: 40 }, size, viewport);
  assert.equal(right.left, 772);
  assert.equal(right.left + right.width, 992);
  const bottom = position({ left: 100, top: 570, bottom: 590 }, size, viewport);
  assert.equal(bottom.top, 406);
  assert.ok(bottom.top + size.height < 570);
});

test("screen rectangles need no table zoom conversion and small visual viewports constrain menu height", () => {
  const zoomedTrigger = { left: 102.5, top: 80, bottom: 96 };
  const placed = position(zoomedTrigger, { width: 220, height: 160 }, viewport);
  assert.equal(placed.left, 102.5, "use the trigger's already-zoomed screen coordinate directly");
  assert.equal(placed.width, 220, "the portaled panel remains at its readable, unzoomed width");
  const small = { left: 20, top: 100, width: 320, height: 240 };
  const menu = position({ left: 300, top: 280, bottom: 300 }, { width: 220, height: 500 }, small);
  assert.equal(menu.left, 112);
  assert.equal(menu.top, 108);
  assert.equal(menu.maxHeight, 168);
  assert.ok(menu.top + menu.maxHeight <= small.top + small.height - 8);
});

class Target extends EventTarget {
  listeners = new Set();
  addEventListener(name, handler, options) { super.addEventListener(name, handler, options); this.listeners.add(handler); }
  removeEventListener(name, handler, options) { super.removeEventListener(name, handler, options); this.listeners.delete(handler); }
}
function emit(target, name, properties = {}) {
  const event = new Event(name);
  for (const [key, value] of Object.entries(properties)) Object.defineProperty(event, key, { value });
  target.dispatchEvent(event);
}
function find(node, predicate) {
  if (Array.isArray(node)) return node.map((child) => find(child, predicate)).find(Boolean);
  if (node && typeof node === "object") return predicate(node) ? node : find(node.props?.children, predicate);
}
function harness(options = {}) {
  const slots = [], refs = new Map(), order = [];
  let cursor = 0, layouts = [], effects = [], dirty = false, tree;
  const document = new Target();
  const visualViewport = Object.assign(new Target(), { width: options.width || 1000, height: options.height || 600,
    offsetLeft: options.left || 0, offsetTop: options.top || 0 });
  const window = Object.assign(new Target(), { innerWidth: 1000, innerHeight: 600, visualViewport });
  const container = { name: "planner-section-outside-table" };
  let menuNode;
  const focusable = (name, disabled = false) => ({ name, disabled, isConnected: true,
    focus() {
      if (name.startsWith("action")) assert.equal(menuNode.style.visibility, "visible", "focus follows committed placement");
      order.push(`focus:${name}`); document.activeElement = this; emit(document, "focusin", { target: this });
    }, closest(selector) { return selector === "button" ? this : null; },
  });
  const first = focusable("action-first"), disabled = focusable("action-disabled", true), last = focusable("action-last");
  const menuScroll = {};
  const children = [createElement("button", { key: 1, onClick() {
    order.push("action"); assert.equal(document.activeElement?.name, "trigger"); options.onAction?.(document);
  } }, "Edit"),
    createElement("button", { key: 2, disabled: true }, "Disabled"), createElement("button", { key: 3 }, "Delete")];
  const hookEffect = (queue, effect, dependencies) => {
    const index = cursor++, previous = slots[index];
    if (!previous || dependencies.some((value, i) => !Object.is(value, previous.dependencies[i])))
      queue.push(() => { previous?.cleanup?.(); slots[index] = { dependencies, cleanup: effect() }; });
  };
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], (value) => {
        const next = typeof value === "function" ? value(slots[index]) : value;
        if (!Object.is(next, slots[index])) { slots[index] = next; dirty = true; }
      }];
    },
    useRef(initial) { const index = cursor++; if (!(index in slots)) slots[index] = { current: initial }; return slots[index]; },
    useId: () => "row-test",
    useLayoutEffect: (effect, dependencies) => hookEffect(layouts, effect, dependencies),
    useEffect: (effect, dependencies) => hookEffect(effects, effect, dependencies),
  };
  const Component = load(react, window, document, (child, target) => ({ type: "portal", container: target, props: { children: child } })).default;
  const props = { label: "Coffee", children, containerRef: { current: container } };
  function mount(node, used) {
    if (Array.isArray(node)) return node.forEach((child) => mount(child, used));
    if (!node || typeof node !== "object") return;
    const ref = node.props?.ref;
    if (ref) {
      used.add(ref);
      if (!refs.has(ref)) {
        const isTrigger = node.type === "summary";
        const element = Object.assign(focusable(isTrigger ? "trigger" : "panel"), {
          style: {}, scrollHeight: options.menuHeight || 160,
          contains(target) { return target === this || (!isTrigger && [first, disabled, last, menuScroll].includes(target)); },
          getBoundingClientRect: () => isTrigger ? options.anchor || { left: 100, top: 200, bottom: 220 }
            : { width: 220, height: Math.min(options.menuHeight || 160, options.height || 600) },
          querySelector: () => options.allDisabled ? null : first,
          querySelectorAll: () => options.allDisabled ? [] : [first, last],
        });
        refs.set(ref, element);
        if (!isTrigger) menuNode = element;
      }
      ref.current = refs.get(ref);
      Object.assign(ref.current.style, node.props.style);
    }
    mount(node.props?.children, used);
  }
  function render() {
    let attempts = 0;
    do {
      dirty = false; cursor = 0; layouts = []; effects = [];
      tree = Component(props);
      const used = new Set(); mount(tree, used);
      for (const ref of refs.keys()) if (!used.has(ref)) ref.current = null;
      layouts.forEach((effect) => effect()); effects.forEach((effect) => effect());
      assert.ok(++attempts < 10, "component settles without a placement render loop");
    } while (dirty);
    return tree;
  }
  render();
  return { render, props, order, document, window, visualViewport, container, first, disabled, last, menuScroll,
    get tree() { return tree; }, get trigger() { return find(tree, (node) => node.type === "summary"); },
    get panel() { return find(tree, (node) => node.props?.className === "fpt-row-action-popover"); },
    open() { this.trigger.props.onClick({ preventDefault() {} }); render(); },
    unmount() { slots.forEach((slot) => slot?.cleanup?.()); },
  };
}

test("actions remain mounted through capture and the row handler, then close without taking dialog focus", () => {
  const dialog = { name: "dialog" };
  const app = harness({ anchor: { left: 3, top: 500, bottom: 520 }, onAction(document) { document.activeElement = dialog; } });
  assert.equal(app.trigger.props["aria-expanded"], false);
  assert.ok(find(app.tree, (node) => node.props?.id === app.trigger.props["aria-controls"] && node.props.hidden));
  app.open();
  const portal = find(app.tree, (node) => node.type === "portal");
  assert.equal(portal.container, app.container);
  assert.equal(app.panel.props.style.left, 8);
  assert.equal(app.panel.props.style.top, 336);
  assert.equal(app.document.activeElement, app.first);
  const click = { target: app.first };
  app.panel.props.onClickCapture(click);
  app.render();
  assert.ok(app.panel, "capture must leave the action mounted for its click handler");
  assert.equal(app.trigger.props["aria-expanded"], true);
  app.props.children[0].props.onClick();
  app.render();
  assert.ok(app.panel, "the child's action runs before menu dismissal");
  assert.equal(app.document.activeElement, dialog);
  app.panel.props.onClick(click);
  app.render();
  assert.equal(app.trigger.props["aria-expanded"], false);
  assert.equal(app.panel, undefined);
  assert.equal(app.document.activeElement, dialog, "bubble dismissal must not restore focus over an opened dialog");
  assert.deepEqual(app.order.slice(-2), ["focus:trigger", "action"]);
  app.unmount();
});

test("keyboard navigation skips disabled actions, wraps, and Escape restores the trigger without exiting fullscreen", () => {
  const app = harness(); app.open();
  const key = (name) => {
    const event = { key: name, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } };
    app.panel.props.onKeyDown(event); return event;
  };
  key("ArrowDown"); assert.equal(app.document.activeElement, app.last);
  key("ArrowDown"); assert.equal(app.document.activeElement, app.first);
  key("End"); assert.equal(app.document.activeElement, app.last);
  key("Home"); assert.equal(app.document.activeElement, app.first);
  key("ArrowUp"); assert.equal(app.document.activeElement, app.last);
  const escape = key("Escape"); app.render();
  assert.equal(escape.prevented, true); assert.equal(escape.stopped, true);
  assert.equal(app.document.activeElement.name, "trigger");
  assert.equal(app.panel, undefined);
  app.unmount();
});

test("outside pointer/focus and ancestor scrolling dismiss without stealing focus while menu scrolling stays open", () => {
  for (const event of ["pointerdown", "focusin", "scroll"]) {
    const app = harness(); app.open();
    emit(app.document, "scroll", { target: app.menuScroll }); app.render();
    assert.ok(app.panel, "the actions themselves can scroll");
    const outside = { name: "outside" }; app.document.activeElement = outside;
    emit(app.document, event, { target: outside }); app.render();
    assert.equal(app.panel, undefined, event);
    assert.equal(app.document.activeElement, outside);
    app.unmount();
  }
});

test("resize and visual viewport changes dismiss menus and unmount removes all listeners", () => {
  for (const event of ["resize", "orientationchange", "scroll", "viewport-resize", "viewport-scroll"]) {
    const app = harness(); app.open();
    assert.ok(app.document.listeners.size > 0);
    emit(event.startsWith("viewport-") ? app.visualViewport : app.window, event.replace("viewport-", "")); app.render();
    assert.equal(app.panel, undefined, event);
    assert.equal(app.document.listeners.size, 0);
    assert.equal(app.window.listeners.size, 0);
    assert.equal(app.visualViewport.listeners.size, 0);
    app.unmount();
  }
  const app = harness(); app.open(); app.unmount();
  assert.equal(app.document.listeners.size, 0);
  assert.equal(app.window.listeners.size, 0);
  assert.equal(app.visualViewport.listeners.size, 0);
});
