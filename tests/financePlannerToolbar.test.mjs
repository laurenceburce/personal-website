import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createElement } from "react";

const require = createRequire(import.meta.url);
const filename = fileURLToPath(new URL("../app/finance/FinancePlannerToolbar.js", import.meta.url));
const { code } = require("next/dist/build/swc").transformSync(readFileSync(filename, "utf8"), {
  filename,
  jsc: { parser: { syntax: "ecmascript", jsx: true }, transform: { react: { runtime: "automatic" } }, target: "es2022" },
  module: { type: "commonjs" },
});

function find(node, predicate) {
  if (Array.isArray(node)) return node.map((child) => find(child, predicate)).find(Boolean);
  if (node && typeof node === "object") return predicate(node) ? node : find(node.props?.children, predicate);
}
const classNode = (tree, className) => find(tree, (node) => node.props?.className?.split(" ").includes(className));
const action = (tree, label) => find(tree, (node) => node.type === "button" &&
  (node.props["aria-label"] === label || find(node.props.children, (child) => child.type === "span" && child.props.children === label)));
const emit = (target, type, properties = {}) => {
  const event = new Event(type);
  for (const [key, value] of Object.entries(properties)) Object.defineProperty(event, key, { value });
  target.dispatchEvent(event);
};

function harness(options = {}) {
  const slots = [], domNodes = new Map();
  let cursor = 0, effects = [], tree;
  const document = new EventTarget();
  const visualViewport = Object.assign(new EventTarget(), { height: options.height || 800, offsetTop: 0 });
  const window = Object.assign(new EventTarget(), { innerWidth: options.width || 1200, innerHeight: options.height || 800, visualViewport });
  const calls = { add: 0, close: 0 };
  const focusable = (visible = true) => ({ getClientRects: () => visible ? [{}] : [], focus() { document.activeElement = this; } });
  const search = focusable(), menuAdd = focusable(), menuFilters = focusable();
  const hiddenSearch = focusable(false), activeTab = focusable();
  const props = {
    children: createElement("input", { type: "search", defaultValue: "Open AI" }), filtersOpen: false,
    onToggleFilters() { props.filtersOpen = !props.filtersOpen; },
    onCloseFilters() { props.filtersOpen = false; calls.close++; },
    onAddTransaction() { calls.add++; }, ...options.props,
  };
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], (value) => { slots[index] = typeof value === "function" ? value(slots[index]) : value; }];
    },
    useRef(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = { current: initial };
      return slots[index];
    },
    useId: () => "test-toolbar",
    useEffect(effect, dependencies) {
      const index = cursor++;
      const previous = slots[index];
      if (!previous || dependencies.some((value, i) => !Object.is(value, previous.dependencies[i]))) {
        effects.push(() => { previous?.cleanup?.(); slots[index] = { dependencies, cleanup: effect() }; });
      }
    },
  };
  const module = { exports: {} };
  new Function("require", "module", "exports", "window", "document", code)((specifier) => {
    if (specifier === "react") return react;
    if (specifier.endsWith(".css")) return {};
    return require(specifier);
  }, module, module.exports, window, document);
  function mount(node) {
    if (Array.isArray(node)) return node.forEach(mount);
    if (!node || typeof node !== "object") return;
    const ref = node.props?.ref;
    if (ref) {
      if (!domNodes.has(ref)) {
        const element = { ...focusable(), style: { setProperty() {} }, contains: (target) => [...domNodes.values()].includes(target),
          setPointerCapture() {}, hasPointerCapture: () => false,
          querySelector: (selector) => selector.startsWith("button") ? menuAdd : search,
          querySelectorAll: (selector) => selector.startsWith("input") ? options.noVisibleFields ? [hiddenSearch] : [hiddenSearch, search]
            : selector.startsWith('[role="tab"]') ? [activeTab] : [menuAdd, menuFilters],
        };
        domNodes.set(ref, element);
      }
      ref.current = domNodes.get(ref);
    }
    mount(node.props?.children);
  }
  function render() {
    cursor = 0; effects = [];
    tree = module.exports.default(props);
    mount(tree);
    effects.forEach((effect) => effect());
    return tree;
  }
  render(); render();
  return { render, props, calls, window, document, visualViewport, search, hiddenSearch, activeTab, menuAdd, menuFilters,
    get tree() { return tree; },
    get launcher() { return classNode(tree, "fpt-tools-launcher"); },
    unmount() { slots.forEach((slot) => slot?.cleanup?.()); },
  };
}

test("planner tools retain filter fields, open the filters, and return keyboard focus on Escape", () => {
  const app = harness({ props: { filterCount: 2 } });
  assert.equal(classNode(app.tree, "fpt-tools-panel").props.hidden, true);
  const input = find(app.tree, (node) => node.type === "input");
  assert.equal(input.props.defaultValue, "Open AI");
  app.launcher.props.onClick({ detail: 0 });
  app.render();
  assert.equal(app.document.activeElement, app.menuAdd);
  action(app.tree, "Filters").props.onClick();
  app.render();
  assert.equal(classNode(app.tree, "fpt-tools-panel").props.hidden, false);
  assert.equal(app.document.activeElement, app.search);
  assert.equal(find(app.tree, (node) => node.type === "input"), input);
  const escape = { key: "Escape", preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } };
  app.tree.props.onKeyDown(escape);
  app.render();
  assert.equal(escape.prevented, true);
  assert.equal(escape.stopped, true, "Escape is consumed before a surrounding full-screen planner can exit");
  assert.equal(classNode(app.tree, "fpt-tools-panel").props.hidden, true);
  assert.equal(app.document.activeElement, app.launcher.props.ref.current);
  app.unmount();
});

test("opening the panel skips hidden section fields and falls back to the selected tab when needed", () => {
  const app = harness({ props: { filtersOpen: true } });
  assert.equal(app.document.activeElement, app.search);
  assert.notEqual(app.document.activeElement, app.hiddenSearch);
  app.unmount();
  const tabsOnly = harness({ noVisibleFields: true, props: { filtersOpen: true } });
  assert.equal(tabsOnly.document.activeElement, tabsOnly.activeTab);
  tabsOnly.unmount();
});

test("dragging stays inside the viewport and does not open actions on release", () => {
  const app = harness();
  const launcher = app.launcher;
  launcher.props.onPointerDown({ button: 0, pointerId: 1, clientX: 1130, clientY: 500, currentTarget: launcher.props.ref.current });
  emit(app.window, "pointermove", { pointerId: 1, clientX: -500, clientY: 9000 });
  emit(app.window, "pointerup", { pointerId: 1 });
  app.render();
  assert.deepEqual(app.launcher.props.style, { left: 12, top: 734 });
  app.launcher.props.onClick({ detail: 1 });
  app.render();
  assert.equal(classNode(app.tree, "fpt-tools-menu").props.hidden, true);
  app.launcher.props.onClick({ detail: 0 });
  app.render();
  assert.equal(classNode(app.tree, "fpt-tools-menu").props.hidden, false, "Keyboard activation still works after dragging");
  app.window.innerWidth = 320;
  app.window.innerHeight = 480;
  emit(app.window, "resize");
  app.render();
  assert.deepEqual(app.launcher.props.style, { left: 12, top: 414 });
  assert.ok(classNode(app.tree, "fpt-tools-menu").props.style.left <= 108);
  app.unmount();
});

test("pointer cancellation and unmount remove active drag listeners", () => {
  const app = harness();
  const begin = () => app.launcher.props.onPointerDown({ button: 0, pointerId: 8, clientX: 1130, clientY: 500, currentTarget: app.launcher.props.ref.current });
  begin();
  emit(app.window, "pointercancel", { pointerId: 8 });
  const before = app.launcher.props.style;
  emit(app.window, "pointermove", { pointerId: 8, clientX: 20, clientY: 20 });
  app.render();
  assert.deepEqual(app.launcher.props.style, before);
  begin();
  app.unmount();
  emit(app.window, "pointermove", { pointerId: 8, clientX: 20, clientY: 20 });
  app.render();
  assert.deepEqual(app.launcher.props.style, before);
});

test("outside dismissal preserves the chosen control's focus and Add transaction closes actions", () => {
  const app = harness({ props: { filtersOpen: true } });
  const outside = { focus() {} };
  app.document.activeElement = outside;
  emit(app.document, "pointerdown", { target: outside });
  app.render();
  assert.equal(app.props.filtersOpen, false);
  assert.equal(app.document.activeElement, outside);
  app.launcher.props.onClick({ detail: 0 });
  app.render();
  action(app.tree, "Add transaction").props.onClick();
  app.render();
  assert.equal(app.calls.add, 1);
  assert.equal(classNode(app.tree, "fpt-tools-menu").props.hidden, true);
  assert.equal(app.document.activeElement, app.launcher.props.ref.current);
  app.unmount();
});

test("mobile filter panel follows a smaller visual viewport when the keyboard opens", () => {
  const app = harness({ width: 390, height: 844, props: { filtersOpen: true } });
  assert.equal(app.launcher.props.style.top, 700);
  app.visualViewport.height = 320;
  app.visualViewport.offsetTop = 40;
  emit(app.visualViewport, "resize");
  app.render();
  assert.equal(classNode(app.tree, "fpt-tools-panel").props.style.top, "calc(var(--fpt-tools-viewport-top, 0px) + 20px)");
  assert.equal(classNode(app.tree, "fpt-tools-panel").props.style.maxHeight, "calc(var(--fpt-tools-viewport-height, 100dvh) - 32px - env(safe-area-inset-bottom, 0px))");
  app.unmount();
});
