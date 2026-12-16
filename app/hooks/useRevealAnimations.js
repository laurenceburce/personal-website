"use client";

import { useEffect } from "react";

export default function useRevealAnimations() {
  useEffect(() => {
    if (window.self !== window.top || !window.IntersectionObserver) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (reduced.matches) return;

    // Content stays visible without JavaScript, on deep links and in the magnifier.
    const observer = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        target.classList.remove("pending");
        observer.unobserve(target);
      }
    }, { rootMargin: "0px 0px 36px" });

    const sections = document.querySelectorAll(".portfolio .reveal");
    sections.forEach((section) => {
      if (section.getBoundingClientRect().top >= window.innerHeight) {
        section.classList.add("pending");
        observer.observe(section);
      }
    });
    return () => {
      observer.disconnect();
      sections.forEach((section) => section.classList.remove("pending"));
    };
  }, []);
}
