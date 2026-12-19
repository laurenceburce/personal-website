import { useEffect } from "react";
import { IconMail } from "./icons";
import useHeroMotion from "./useHeroMotion";
import WaveViewer from "./WaveViewer";

export default function HeroSection({ theme }) {
  const { hero, moveWater } = useHeroMotion(theme);

  useEffect(() => {
    // Some WebKit builds render every Manrope weight at its thinnest setting.
    // Test the loaded face so the heading stays bold on those devices.
    document.fonts.ready.then(() => {
      if (!hero.current) return;
      const ctx = document.createElement("canvas").getContext("2d");
      if (!ctx) return;
      const family = getComputedStyle(hero.current).fontFamily;
      const width = weight => {
        ctx.font = `${weight} 72px ${family}`;
        return ctx.measureText("Laurence").width;
      };
      if (width(400) === width(800)) hero.current.classList.add("system-type");
    });
  }, [hero]);

  return (
    <section ref={hero} id="home" className="vista" aria-labelledby="portfolio-name" tabIndex={-1}>
      <div className="wave-field" aria-hidden="true" />
      <div className="folio-width">
        <div className="intro">
          <p className="role">Software Engineer</p>
          <h1 id="portfolio-name">
            <span className="name-part">Laurence</span>{" "}
            <span className="name-tail">
              <span className="name-part">Alec</span>{" "}
              <span className="name-part">Burce<b>.</b></span>
            </span>
          </h1>
          <p className="lede">
            I build enterprise applications, backend services, and AI tools that simplify everyday work.
          </p>
          <div className="hero-actions">
            <a href="#projects" className="folio-button primary">
              View projects
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M4 12h16m-7-7 7 7-7 7" />
              </svg>
            </a>
            <a href="#contact" className="folio-button secondary"><IconMail />Get in touch</a>
          </div>
          <p className="location">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
              <path d="M20 10c0 5.6-8 12-8 12S4 15.6 4 10a8 8 0 1 1 16 0Z" />
              <circle cx="12" cy="10" r="2.8" />
            </svg>
            Santee, California
          </p>
        </div>
      </div>
      <WaveViewer moveWater={moveWater} />
      <a className="explore" href="#about" aria-label="Scroll to About">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </a>
    </section>
  );
}
