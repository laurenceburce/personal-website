import { useEffect, useRef } from "react";
import createWave from "./createWave";

export default function useHeroMotion(theme) {
  const hero = useRef(null);
  const scene = useRef(null);

  useEffect(() => {
    const section = hero.current;
    const field = section.querySelector(".wave-field");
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

    function paint(dt) {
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
      wave.draw(t, x * 0.032 * a, (y * 0.018 + scroll * 0.13) * a, light);
    }

    function tick(now) {
      if (!visible || document.hidden || still) return;
      frame = requestAnimationFrame(tick);
      const ms = now - last;
      if (ms >= 1000 / 30 - 1) {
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
      if (!visible || still || event.pointerType === "touch") return;
      targetX = 2 * event.clientX / window.innerWidth - 1;
      targetY = 2 * event.clientY / window.innerHeight - 1;
    }
    function reset() { targetX = targetY = 0; }
    function changeMotion(event) {
      still = event.matches || embedded;
      reset();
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
      if (!visible) reset();
      refresh();
    }, { threshold: 0.15 });
    view.observe(section);
    section.addEventListener("pointermove", follow, { passive: true });
    section.addEventListener("pointerleave", reset);
    motion.addEventListener("change", changeMotion);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      scene.current = null;
      size.disconnect();
      view.disconnect();
      cancelAnimationFrame(frame);
      section.removeEventListener("pointermove", follow);
      section.removeEventListener("pointerleave", reset);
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
