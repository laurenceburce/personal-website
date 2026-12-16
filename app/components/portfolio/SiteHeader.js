import { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import useScrollProgress from "../../hooks/useScrollProgress";
import { SocialLinks } from "./ContactSection";
import ThemeSwitch from "./ThemeSwitch";

export default function SiteHeader({ navItems, activeSectionId, theme, onThemeChange }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const header = useRef(null);
  const toggle = useRef(null);
  const progress = useScrollProgress();

  useEffect(() => {
    const update = () => setScrolled(window.scrollY > 16);
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    function dismiss(event) {
      if (!header.current.contains(event.target)) setMenuOpen(false);
    }
    function close() {
      setMenuOpen(false);
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
      window.removeEventListener("resize", close);
    };
  }, [menuOpen]);

  return (
    <header
      ref={header}
      className="masthead"
      data-solid={scrolled || menuOpen}
      onKeyDown={(event) => {
        if (menuOpen && event.key === "Escape") {
          setMenuOpen(false);
          toggle.current.focus();
        }
      }}
    >
      <div className="folio-width masthead-inner">
        <a href="#home" className="monogram" aria-label="LAB – Laurence Alec Burce home" onClick={() => setMenuOpen(false)}>
          LAB<span>.</span>
        </a>
        <div className="header-actions">
          <SocialLinks />
          <ThemeSwitch theme={theme} onChange={onThemeChange} />
          <button
            ref={toggle}
            type="button"
            aria-controls="portfolio-nav"
            aria-expanded={menuOpen}
            aria-label={menuOpen ? "Close menu" : "Open menu"}
            className="nav-toggle"
            onClick={() => setMenuOpen(!menuOpen)}
          >
            <span /><span />
          </button>
        </div>
        <nav id="portfolio-nav" data-open={menuOpen} aria-label="Main navigation">
          {navItems.map(({ id, label }) => (
            <a key={id} href={`#${id}`} aria-current={id === activeSectionId ? "location" : undefined}
              onClick={() => setMenuOpen(false)}>
              {label}
            </a>
          ))}
        </nav>
      </div>
      <motion.div className="reading-progress" aria-hidden="true" style={{ scaleX: progress }} />
    </header>
  );
}
