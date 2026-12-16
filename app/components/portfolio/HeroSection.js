import { IconMail } from "./icons";

export default function HeroSection() {
  return (
    <section id="home" className="vista" aria-labelledby="portfolio-name" tabIndex={-1}>
      <div className="mountains" aria-hidden="true">
        <div className="sun" />
        <div className="meteor" />
        <div className="meteor meteor-small" />
      </div>
      <div className="folio-width">
        <div className="intro">
          <p className="role">Software Engineer</p>
          <h1 id="portfolio-name">Laurence<br /> Alec Burce<span>.</span></h1>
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
      <a className="explore" href="#about" aria-label="Scroll to About">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </a>
    </section>
  );
}
