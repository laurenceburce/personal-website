// The same-origin magnifier is a view of the current page, not a second
// simulation. Only the open tool subscribes to canvas paints.
export function isMagnifierView() {
  return window.self !== window.top && window.frameElement?.classList.contains("ft-mag-iframe");
}

export const MAGNIFIER_READY = "portfolio:magnifier-ready";

const subscribers = new Set();

export function notifyMagnifier(layer) {
  for (const update of subscribers) update(layer);
}

export function subscribeMagnifier(update) {
  subscribers.add(update);
  return () => subscribers.delete(update);
}

// Blit only the lens footprint at native resolution. Keep it in its original
// stacking context, beneath the page text, gradients, masks and controls.
function mirrorCrop(source, target, x, y, size) {
  if (!source || !target || !source.width) return;
  const rect = source.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const sx = source.width / rect.width;
  const sy = source.height / rect.height;
  const left = Math.floor((x - rect.left - size / 2) * sx);
  const top = Math.floor((y - rect.top - size / 2) * sy);
  const width = Math.ceil(size * sx) + 2;
  const height = Math.ceil(size * sy) + 2;
  if (left > source.width || top > source.height || left + width < 0 || top + height < 0) {
    target.hidden = true;
    return;
  }
  target.hidden = false;
  if (target.width !== width) target.width = width;
  if (target.height !== height) target.height = height;
  target.style.left = `${left / sx}px`;
  target.style.top = `${top / sy}px`;
  target.style.width = `${width / sx}px`;
  target.style.height = `${height / sy}px`;
  const ctx = target.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(source, left, top, width, height, 0, 0, width, height);
}

export function syncMagnifierScene(view, pointer, size, layer) {
  if (!view?.documentElement?.dataset.magnifier || !pointer.visible || document.hidden) return;
  const theme = document.documentElement.dataset.theme;
  if (view.documentElement.dataset.theme !== theme) view.documentElement.dataset.theme = theme;
  const { clientX: x, clientY: y } = pointer;
  if (layer !== "hero") {
    mirrorCrop(document.querySelector(".particle-canvas"), view.querySelector(".particle-canvas"), x, y, size);
  }
  if (layer === "background") return;
  const source = document.querySelector(".wave-field canvas");
  const target = view.querySelector(".wave-field canvas");
  mirrorCrop(source, target, x, y, size);
  if (y - size / 2 > document.querySelector(".vista").getBoundingClientRect().bottom) return;
  const selector = ".intro .name-part, .intro .role, .intro .lede";
  const copy = view.querySelectorAll(selector);
  document.querySelectorAll(selector).forEach((el, i) => {
    if (copy[i]) copy[i].style.cssText = el.style.cssText;
  });
}
