import { useEffect, useRef } from "react";
import createWave from "./createWave";
import { isMagnifierView, MAGNIFIER_READY, notifyMagnifier } from "./magnifierSync";

const WAVE_HOLD_MS = 220;
const TAP_MS = 320;

function withinTapRadius(input, event) {
  const radius = input.touch ? 8 : 4;
  return Math.hypot(event.clientX - input.x, event.clientY - input.y) <= radius;
}

export default function useHeroMotion(theme) {
  const hero = useRef(null);
  const scene = useRef(null);

  useEffect(() => {
    const section = hero.current;
    const inline = section.querySelector(".wave-field");
    let field = inline;
    if (isMagnifierView()) {
      document.documentElement.dataset.magnifier = "true";
      const canvas = document.createElement("canvas");
      canvas.style.position = "absolute";
      field.appendChild(canvas);
      window.parent.dispatchEvent(new Event(MAGNIFIER_READY));
      return () => canvas.remove();
    }
    const wave = createWave(field);
    const heading = section.querySelector("h1");
    const words = heading.querySelectorAll(".name-part");
    const lede = section.querySelector(".lede");
    const role = section.querySelector(".role");
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const embedded = window.self !== window.top;
    let still = motion.matches || embedded;
    let light = document.documentElement.dataset.theme === "light";
    let heroVisible = false;
    let frame = 0, last = 0, elapsed = 0;
    let targetX = 0, targetY = 0, x = 0, y = 0;
    let height = 1, amplitude = 1;
    const pointer = { x: 0, y: 0, dx: 0, dy: 0, radius: 165, active: false, strength: 0, dt: 0 };
    let input = null;

    function updatePointer(dt) {
      pointer.dt = dt;
      pointer.active = false;
      pointer.dx = pointer.dy = 0;
      if (input && dt) {
        // Measure the stroke in client coordinates. Scrolling or resizing the
        // field under a stationary mouse shouldn't send particles flying.
        const rect = field.getBoundingClientRect();
        const u = input.x - rect.left, v = input.y - rect.top;
        const dx = input.x - input.lastX, dy = input.y - input.lastY;
        if (u >= 0 && u <= rect.width && v >= 0 && v <= rect.height && (dx || dy || input.pressed)) {
          pointer.active = true;
          pointer.x = u;
          pointer.y = v;
          pointer.dx = dx;
          pointer.dy = dy;
          pointer.radius = input.pressed ? 205 : 165;
          pointer.strength += (1 - pointer.strength) * (1 - Math.exp(-dt * 7));
        }
        input.lastX = input.x;
        input.lastY = input.y;
        if (input.released) input = null;
      }
      if (!pointer.active && pointer.strength) {
        pointer.strength *= Math.exp(-dt * 3);
        if (pointer.strength < 0.001) pointer.strength = 0;
      }
    }

    function paint(dt) {
      updatePointer(dt);
      if (field !== inline) {
        wave.draw(elapsed, 0, light, pointer);
        return;
      }
      const ease = 1 - Math.exp(-dt * 4);
      x += (targetX - x) * ease;
      y += (targetY - y) * ease;
      const scroll = Math.min(1, Math.max(0, window.scrollY / height));
      const t = still ? 0 : elapsed;
      const a = still ? 0 : amplitude;
      const rise = Math.sin(t * 0.82) * 4 - scroll * 46;
      const shift = Math.sin(t * 0.51) * 2 + x * 9;

      // Leave the actions in normal flow while the three text planes drift.
      words.forEach((word, i) => {
        const phase = t * 0.94 - i * 0.84;
        const lift = (rise + Math.sin(phase) * 3.2 + 6 * y) * a;
        const dx = (shift + (1 - i) * x * 2) * a;
        word.style.transform = still ? "" : `translate(${dx}px, ${lift}px)`;
      });
      lede.style.translate = still ? "" : `${shift * a * 0.36}px ${(rise + 3 * y) * a * 0.42}px`;
      role.style.translate = still ? "" : `${shift * a * 0.62}px ${(rise + 4 * y) * a * 0.68}px`;
      // Only scroll moves the camera. Pointer movement drives the water directly.
      wave.draw(elapsed, scroll * 0.13 * a, light, pointer);
      notifyMagnifier("hero");
    }

    function waterVisible() {
      return heroVisible || field !== inline;
    }

    function tick(now) {
      if (!waterVisible() || document.hidden || still) return;
      frame = requestAnimationFrame(tick);
      const ms = now - last;
      if (ms >= 1000 / (pointer.strength > 0.1 ? 60 : 30) - 1) {
        const dt = Math.min(ms, 90) / 1000;
        elapsed += dt;
        last = now;
        paint(dt);
      }
    }

    function refresh() {
      cancelAnimationFrame(frame);
      if (!waterVisible() || document.hidden) return;
      paint(0);
      if (still) return;
      last = performance.now();
      frame = requestAnimationFrame(tick);
    }

    function follow(event) {
      if (!waterVisible() || still) return;
      const touch = event.pointerType === "touch";
      const down = event.type === "pointerdown";
      if (!event.isPrimary) {
        // Give a second finger to the browser for pinch zoom.
        if (touch && down) input = null;
        return;
      }
      const target = touch || field !== inline ? field : section;
      if (!target.contains(event.target) && !event.target.closest?.(".ft-mag-touch-surface")) {
        reset();
        return;
      }
      // Start a click at the press, even when the mouse was already hovering.
      if (down || !input || input.released || input.id !== event.pointerId) {
        // Touch pointers implicitly capture their starting element. Don't
        // start a stroke halfway through a scroll or after a pinch.
        if (touch && !down) return;
        input = {
          id: event.pointerId, lastX: event.clientX, lastY: event.clientY,
          touch, started: event.timeStamp,
          tap: down && event.button === 0 && field.contains(event.target)
        };
      } else if (input.tap) {
        // Ignore small movements until a drag starts. A return stroke that
        // ends where it began must still count as a drag.
        if (withinTapRadius(input, event)) return;
        input.tap = false;
      }
      input.x = event.clientX;
      input.y = event.clientY;
      input.pressed = Boolean(event.buttons);
      if (touch) return;
      targetX = 2 * event.clientX / window.innerWidth - 1;
      targetY = 2 * event.clientY / window.innerHeight - 1;
    }
    function handleTouchMove(event) {
      if (!input?.touch || event.touches.length !== 1 || !event.cancelable) return;
      // Decide once, before the browser starts panning. A brief hold lets a
      // vertical stroke start in the water. An immediate vertical swipe scrolls.
      input.held ??= event.timeStamp - input.started >= WAVE_HOLD_MS;
      if (input.held) event.preventDefault();
    }
    function reset() {
      targetX = targetY = 0;
      if (input) input.released = true;
    }
    function release(event) {
      if (event.pointerId !== input?.id) return;
      if (event.type === "pointercancel") {
        input = null;
        reset();
        return;
      }
      if (input.tap && !input.released && event.button === 0 && field.contains(event.target) &&
          event.timeStamp - input.started <= TAP_MS && withinTapRadius(input, event)) {
        const rect = field.getBoundingClientRect();
        wave.splash((input.x - rect.left) / rect.width, (input.y - rect.top) / rect.height);
        pointer.strength = 1;
        input.pressed = false;
      }
      input.tap = false;
      // Let the next frame consume any movement just before release.
      if (event.pointerType !== "mouse") reset();
      else input.pressed = false;
    }
    function changeMotion(event) {
      still = event.matches || embedded;
      reset();
      input = null;
      x = y = 0;
      pointer.strength = 0;
      refresh();
    }

    const size = new ResizeObserver(() => {
      if (!field.clientWidth || !field.clientHeight) return;
      height = section.clientHeight;
      amplitude = Math.min(1, field.clientWidth / 780);
      wave.resize();
      refresh();
    });
    size.observe(field);
    scene.current = {
      setLight(value) { light = value; refresh(); },
      moveWater(container) {
        // Keep the same canvas, particle positions and in-flight waves.
        size.unobserve(field);
        field = container || inline;
        wave.attach(field);
        input = null;
        reset();
        size.observe(field);
      }
    };
    // Section anchors leave the last strip of the hero behind the fixed header.
    const view = new IntersectionObserver(([entry]) => {
      heroVisible = entry.intersectionRatio >= 0.15;
      if (!waterVisible()) { reset(); input = null; pointer.strength = 0; }
      refresh();
    }, { threshold: 0.15 });
    view.observe(section);
    inline.addEventListener("touchmove", handleTouchMove, { passive: false });
    window.addEventListener("pointermove", follow, { passive: true });
    window.addEventListener("pointerdown", follow, { passive: true });
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    window.addEventListener("blur", reset);
    document.documentElement.addEventListener("pointerleave", reset);
    motion.addEventListener("change", changeMotion);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      scene.current = null;
      size.disconnect();
      view.disconnect();
      cancelAnimationFrame(frame);
      inline.removeEventListener("touchmove", handleTouchMove);
      window.removeEventListener("pointermove", follow);
      window.removeEventListener("pointerdown", follow);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      window.removeEventListener("blur", reset);
      document.documentElement.removeEventListener("pointerleave", reset);
      motion.removeEventListener("change", changeMotion);
      document.removeEventListener("visibilitychange", refresh);
      wave.dispose();
    };
  }, []);

  useEffect(() => {
    scene.current?.setLight(theme === "light");
  }, [theme]);

  return { hero, moveWater: container => scene.current?.moveWater(container) };
}
