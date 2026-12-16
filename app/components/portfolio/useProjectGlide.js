import { useEffect, useState } from "react";

// Embla v8's distance primitive advances its own track, looped slides and
// selected index together. Hand control back to its snap physics for gestures.
function advance(engine, pixels) {
  engine.scrollBody.useDuration(0);
  engine.scrollTo.distance(-pixels, false);
}

export default function useProjectGlide(carousel, expanded) {
  const [playing, setPlaying] = useState(false);
  const [reading, setReading] = useState(false);
  const [focused, setFocused] = useState(false);
  const enabled = playing && !expanded && !reading && !focused;

  useEffect(() => {
    if (!carousel) return;
    // Reinitializing after a breakpoint normally jumps to the nearest card.
    // Keep the fraction travelled when resizing partway through a glide.
    let progress = null;
    function remember() {
      progress = carousel.internalEngine().scrollBody.duration() === 0 ? carousel.scrollProgress() : null;
    }
    function restore() {
      if (progress === null) return;
      const engine = carousel.internalEngine();
      const distance = (progress - carousel.scrollProgress()) * engine.limit.length;
      advance(engine, engine.scrollTarget.shortcut(distance, 0));
    }
    carousel.on("scroll", remember).on("reInit", restore);
    return () => { carousel.off("scroll", remember).off("reInit", restore); };
  }, [carousel]);

  useEffect(() => {
    if (!carousel) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const preference = () => {
      if (motion.matches) carousel.scrollTo(carousel.selectedScrollSnap(), true);
      setPlaying(!motion.matches);
    };
    preference();
    motion.addEventListener("change", preference);
    return () => motion.removeEventListener("change", preference);
  }, [carousel]);

  useEffect(() => {
    if (!carousel || !enabled) return;
    let visible = false;
    let frame = 0, last = 0, speed = 0, resumeAt = 0;
    let advancing = false;

    function tick(now) {
      frame = requestAnimationFrame(tick);
      const dt = Math.max(0, Math.min(0.064, (now - last) / 1000));
      last = now;
      const engine = carousel.internalEngine();
      if (now < resumeAt || engine.dragHandler.pointerDown() || !engine.scrollBody.settled()) {
        speed = 0;
        return;
      }
      const cruise = Math.min(38, engine.slideRects[0].width / 10);
      speed += (cruise - speed) * (1 - Math.exp(-dt * 4));
      advancing = true;
      advance(engine, speed * dt);
      advancing = false;
    }

    function resume() {
      cancelAnimationFrame(frame);
      if (!visible || document.hidden) return;
      speed = 0;
      last = performance.now();
      frame = requestAnimationFrame(tick);
    }
    function manual() {
      if (!advancing) resumeAt = performance.now() + 1450;
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      resume();
    });
    observer.observe(carousel.rootNode());
    carousel.on("pointerUp", manual).on("select", manual);
    document.addEventListener("visibilitychange", resume);
    return () => {
      observer.disconnect();
      carousel.off("pointerUp", manual).off("select", manual);
      document.removeEventListener("visibilitychange", resume);
      cancelAnimationFrame(frame);
    };
  }, [carousel, enabled]);

  return { playing, setPlaying, enabled, setReading, setFocused };
}
