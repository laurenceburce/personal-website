import { useEffect, useRef } from "react";
import createWave from "./createWave";
import { isMagnifierView, MAGNIFIER_READY, notifyMagnifier } from "./magnifierSync";

export default function useHeroMotion(theme) {
  const hero = useRef(null);
  const scene = useRef(null);

  useEffect(() => {
    const section = hero.current;
    const field = section.querySelector(".wave-field");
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
    let visible = false;
    let frame = 0, last = 0, elapsed = 0;
    let targetX = 0, targetY = 0, x = 0, y = 0;
    let height = 1, amplitude = 1;
    // Three successive low-pass filters store position and energy. The head
    // follows the hand, the crest and trough take progressively longer.
    const wake = new Float32Array(9);
    const response = [14, 7, 4.5];
    let input = null, contact = null;
    let moving = false, impulse = 0;

    function updateWake(dt) {
      // Sample the field only on new input. Scrolling under a stationary
      // pointer leaves the fading wave attached to the water.
      if (input) {
        const rect = field.getBoundingClientRect();
        const u = (input.x - rect.left) / rect.width;
        const v = (input.y - rect.top) / rect.height;
        input = null;
        if (u >= 0 && u <= 1 && v >= 0 && v <= 1) {
          if (!contact && !moving) {
            for (let i = 0; i < wake.length; i += 3) {
              wake[i] = u;
              wake[i + 1] = v;
            }
            impulse = 0.75;
          }
          contact = { x: u, y: v };
          moving = true;
        } else {
          contact = null;
        }
      }
      if (!moving) return;
      // Lag estimates speed without amplifying event timing noise.
      let px = contact?.x ?? wake[0], py = contact?.y ?? wake[1];
      const lag = Math.hypot(px - wake[0], (py - wake[1]) * 0.52);
      let strength = contact ? Math.max(impulse, 1 - Math.exp(-32 * lag)) : 0;
      impulse *= Math.exp(-dt * 6);
      for (let i = 0; i < wake.length; i += 3) {
        const follow = 1 - Math.exp(-dt * response[i / 3]);
        wake[i] += (px - wake[i]) * follow;
        wake[i + 1] += (py - wake[i + 1]) * follow;
        wake[i + 2] += (strength - wake[i + 2]) * (i ? follow : 1 - Math.exp(-dt * 8));
        px = wake[i];
        py = wake[i + 1];
        strength = wake[i + 2];
      }
      if (Math.max(wake[2], wake[5], wake[8], impulse) < 0.002) {
        wake[2] = wake[5] = wake[8] = 0;
        moving = false;
      }
    }

    function clearWake() {
      wake.fill(0);
      input = contact = null;
      moving = false;
    }

    function paint(dt) {
      const ease = 1 - Math.exp(-dt * 4);
      x += (targetX - x) * ease;
      y += (targetY - y) * ease;
      const scroll = Math.min(1, Math.max(0, window.scrollY / height));
      const t = still ? 0 : elapsed;
      const a = still ? 0 : amplitude;
      const rise = Math.sin(t * 0.82) * 4 - scroll * 46;
      const shift = Math.sin(t * 0.51) * 2 + x * 9;
      if (input || moving) updateWake(dt);

      // Leave the actions in normal flow while the three text planes drift.
      words.forEach((word, i) => {
        const phase = t * 0.94 - i * 0.84;
        const lift = (rise + Math.sin(phase) * 3.2 + 6 * y) * a;
        const dx = (shift + (1 - i) * x * 2) * a;
        word.style.transform = still ? "" : `translate(${dx}px, ${lift}px)`;
      });
      lede.style.translate = still ? "" : `${shift * a * 0.36}px ${(rise + 3 * y) * a * 0.42}px`;
      role.style.translate = still ? "" : `${shift * a * 0.62}px ${(rise + 4 * y) * a * 0.68}px`;
      wave.draw(t, x * 0.032 * a, (y * 0.018 + scroll * 0.13) * a, light, wake);
      notifyMagnifier("hero");
    }

    function tick(now) {
      if (!visible || document.hidden || still) return;
      frame = requestAnimationFrame(tick);
      const ms = now - last;
      if (ms >= 1000 / (moving ? 60 : 30) - 1) {
        const dt = Math.min(ms, 90) / 1000;
        elapsed += dt;
        last = now;
        paint(dt);
      }
    }

    function refresh() {
      cancelAnimationFrame(frame);
      if (!visible || document.hidden) return;
      paint(0);
      if (still) return;
      last = performance.now();
      frame = requestAnimationFrame(tick);
    }

    function follow(event) {
      if (!visible || still || !event.isPrimary) return;
      if (!section.contains(event.target) && !event.target.closest?.(".ft-mag-touch-surface")) {
        reset();
        return;
      }
      input = { x: event.clientX, y: event.clientY };
      if (event.pointerType === "touch") return;
      targetX = 2 * event.clientX / window.innerWidth - 1;
      targetY = 2 * event.clientY / window.innerHeight - 1;
    }
    function reset() { targetX = targetY = 0; input = contact = null; }
    function release(event) { if (event.pointerType !== "mouse") reset(); }
    function changeMotion(event) {
      still = event.matches || embedded;
      reset();
      x = y = 0;
      clearWake();
      refresh();
    }

    scene.current = { setLight(value) { light = value; refresh(); } };
    const size = new ResizeObserver(() => {
      height = section.clientHeight;
      amplitude = Math.min(1, field.clientWidth / 780);
      wave.resize();
      refresh();
    });
    size.observe(field);
    // Section anchors leave the last strip of the hero behind the fixed header.
    const view = new IntersectionObserver(([entry]) => {
      visible = entry.intersectionRatio >= 0.15;
      if (!visible) { reset(); clearWake(); }
      refresh();
    }, { threshold: 0.15 });
    view.observe(section);
    window.addEventListener("pointermove", follow, { passive: true });
    window.addEventListener("pointerdown", follow, { passive: true });
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", reset);
    window.addEventListener("blur", reset);
    document.documentElement.addEventListener("pointerleave", reset);
    motion.addEventListener("change", changeMotion);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      scene.current = null;
      size.disconnect();
      view.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", follow);
      window.removeEventListener("pointerdown", follow);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", reset);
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

  return hero;
}
