import { useEffect, useRef } from "react";
import { isMagnifierView, notifyMagnifier } from "./magnifierSync";

const TAU = 2 * Math.PI;
const FRAME_MS = 1000 / 30;

export default function BackgroundEffects({ theme }) {
  const ref = useRef(null);
  const field = useRef([]);

  useEffect(() => {
    if (isMagnifierView()) return;
    const canvas = ref.current;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const light = theme === "light";
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const pointer = { active: false, x: 0, y: 0, radius: 160 };
    const particles = field.current;
    let width = window.innerWidth;
    let height = window.innerHeight;
    let range;
    let frame = 0;
    let last = 0;

    function createParticle() {
      const depth = Math.random();
      const angle = Math.random() * TAU;
      const speed = 3 + 7 * depth;
      return {
        x: Math.random() * width, y: Math.random() * height,
        vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed,
        depth, proximity: 0
      };
    }

    function advance(p, dt) {
      const dx = p.x - pointer.x;
      const dy = p.y - pointer.y;
      const distance = pointer.active ? Math.hypot(dx, dy) : pointer.radius;
      p.proximity = Math.max(0, 1 - distance / pointer.radius);
      // Repel gently near a pointer or touch, then resume the original drift.
      const push = 80 * p.proximity ** 2 / Math.max(1, distance);
      p.x += (p.vx + dx * push) * dt;
      p.y += (p.vy + dy * push) * dt;
      if ((p.x < 0 && p.vx < 0) || (p.x > width && p.vx > 0)) p.vx *= -1;
      if ((p.y < 0 && p.vy < 0) || (p.y > height && p.vy > 0)) p.vy *= -1;
      p.x = Math.max(0, Math.min(width, p.x));
      p.y = Math.max(0, Math.min(height, p.y));
    }

    function paint(dt) {
      ctx.clearRect(0, 0, width, height);
      for (const p of particles) advance(p, dt);

      ctx.strokeStyle = light ? "#38818e" : "#5dcfdf";
      ctx.lineWidth = 0.85;
      for (let i = 0; i < particles.length; i++) {
        const a = particles[i];
        for (let j = i + 1; j < particles.length; j++) {
          const b = particles[j];
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const squared = dx * dx + dy * dy;
          if (squared > range * range) continue;
          const fade = 1 - Math.sqrt(squared) / range;
          ctx.globalAlpha = fade * (0.26 + 0.54 * Math.max(a.proximity, b.proximity));
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
      }

      for (const p of particles) {
        const r = 0.65 + 1.4 * p.depth + p.proximity;
        ctx.fillStyle = light ? "#187887" : "#82e8ef";
        if (p.depth > 0.7 || p.proximity) {
          ctx.globalAlpha = 0.07 + p.proximity * 0.1;
          ctx.beginPath();
          ctx.arc(p.x, p.y, r * 2.4, 0, TAU);
          ctx.fill();
        }
        ctx.globalAlpha = Math.min(1, 0.32 + 0.48 * p.depth + p.proximity);
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, TAU);
        ctx.fill();
      }
      notifyMagnifier("background");
    }

    function animate(now) {
      const elapsed = now - last;
      if (elapsed >= FRAME_MS - 1) {
        last = now;
        paint(Math.min(elapsed, 60) / 1000);
      }
      frame = requestAnimationFrame(animate);
    }

    function refresh() {
      cancelAnimationFrame(frame);
      if (document.hidden) return;
      pointer.active = false;
      paint(0);
      if (motion.matches || window.self !== window.top) return;
      last = performance.now();
      frame = requestAnimationFrame(animate);
    }

    function resize() {
      const dpr = Math.min(window.devicePixelRatio, 1.5);
      // Keep the constellation in place on theme changes and mobile toolbar resizes.
      const sx = window.innerWidth / width;
      const sy = window.innerHeight / height;
      for (const p of particles) {
        p.x *= sx;
        p.y *= sy;
      }
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      range = width < 740 ? 110 : 158;
      const count = Math.min(180, Math.max(45, Math.round(width * height / 8200)));
      if (particles.length > count) particles.length = count;
      while (particles.length < count) particles.push(createParticle());
      refresh();
    }

    function follow(event) {
      pointer.active = true;
      pointer.x = event.clientX;
      pointer.y = event.clientY;
      pointer.radius = event.buttons ? 205 : 165;
    }
    function reset() { pointer.active = false; }

    resize();
    window.addEventListener("resize", resize);
    window.addEventListener("pointermove", follow, { passive: true });
    window.addEventListener("pointerdown", follow, { passive: true });
    window.addEventListener("pointerup", reset);
    window.addEventListener("pointercancel", reset);
    document.documentElement.addEventListener("pointerleave", reset);
    window.addEventListener("blur", reset);
    document.addEventListener("visibilitychange", refresh);
    motion.addEventListener("change", refresh);

    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", follow);
      window.removeEventListener("pointerdown", follow);
      window.removeEventListener("pointerup", reset);
      window.removeEventListener("pointercancel", reset);
      document.documentElement.removeEventListener("pointerleave", reset);
      window.removeEventListener("blur", reset);
      document.removeEventListener("visibilitychange", refresh);
      motion.removeEventListener("change", refresh);
    };
  }, [theme]);

  return <canvas ref={ref} className="particle-canvas" aria-hidden="true" />;
}
