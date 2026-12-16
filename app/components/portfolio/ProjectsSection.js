import useEmblaCarousel from "embla-carousel-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Skills } from "./SkillsSection";
import { IconGitHub } from "./icons";
import { isMagnifierView } from "./magnifierSync";
import ProjectArt from "./ProjectArt";
import useProjectGlide from "./useProjectGlide";

const number = value => String(value).padStart(2, "0");

function ProjectDetails({ project, index, expanded, close }) {
  return (
    <div id={`project-details-${index}`} hidden={!expanded} inert={!expanded}
      role="region" aria-labelledby={`project-title-${index}`} className="project-panel" tabIndex={-1}>
      <button type="button" onClick={close} aria-label="Close project details" className="project-close">
        <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <path d="M4 4l12 12M4 16 16 4" />
        </svg>
      </button>
      <div>
        <span className="project-meta">{[project.association, project.period].filter(Boolean).join(" · ")}</span>
        <h3 id={`project-title-${index}`}>{project.title}</h3>
      </div>
      <div>
        <p>{project.description}</p>
        <Skills items={project.tech} />
        {(project.link || project.paper) && (
          <div className="project-links">
            {project.link && (
              <a href={project.link} target="_blank" rel="noreferrer" data-project={project.title}>
                <IconGitHub />View repository <span aria-hidden="true">↗</span>
              </a>
            )}
            {project.paper && (
              <a href={project.paper} target="_blank" rel="noreferrer" data-project={project.title}>
                IEEE research paper <span aria-hidden="true">↗</span>
              </a>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Arrow({ next, onClick }) {
  return (
    <button type="button" aria-label={next ? "Next project" : "Previous project"}
      aria-controls="project-gallery" onClick={onClick}>
      <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor"
        strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={next ? "M4 12h16m-7-7 7 7-7 7" : "M20 12H4m7-7-7 7 7 7"} />
      </svg>
    </button>
  );
}

export default function ProjectsSection({ projects }) {
  const section = useRef(null);
  const [active, setActive] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [viewport, carousel] = useEmblaCarousel({
    align: "start", loop: true, watchFocus: false, duration: 24,
    breakpoints: { "(prefers-reduced-motion: reduce)": { duration: 0 } }
  });
  const { playing, setPlaying, enabled, setReading, setFocused } = useProjectGlide(carousel, expanded);
  const attach = useCallback(node => {
    if (!isMagnifierView()) viewport(node);
  }, [viewport]);

  useEffect(() => {
    if (!carousel) return;
    const select = () => setActive(carousel.selectedScrollSnap());
    carousel.on("select", select).on("reInit", select);
    return () => { carousel.off("select", select).off("reInit", select); };
  }, [carousel]);

  useEffect(() => {
    if (!isMagnifierView()) return;
    // Follow the actual track and looped slides, even partway through a drag.
    const source = window.parent.document.querySelector("#projects");
    const targets = section.current.querySelectorAll(".project-track, .project-slide");
    const originals = source.querySelectorAll(".project-track, .project-slide");
    function mirror(changes) {
      originals.forEach((el, i) => {
        if (targets[i].style.transform !== el.style.transform) targets[i].style.transform = el.style.transform;
      });
      if (changes?.every(change => change.attributeName === "style")) return;
      setActive(Number(source.dataset.current));
      setExpanded(source.dataset.open === "true");
      setPlaying(source.dataset.playing === "true");
    }
    const observer = new MutationObserver(mirror);
    observer.observe(source, { attributes: true, subtree: true, attributeFilter: ["style", "data-current", "data-open", "data-playing"] });
    mirror();
    return () => observer.disconnect();
  }, [setPlaying]);

  useEffect(() => {
    if (!isMagnifierView()) window.dispatchEvent(new Event("portfolio:project-selection-changed"));
  }, [active, expanded]);

  function choose(index, keyboard) {
    const opening = !expanded || active !== index;
    carousel?.scrollTo(index);
    setActive(index);
    setExpanded(opening);
    if (!opening) return;
    requestAnimationFrame(() => {
      const panel = document.getElementById(`project-details-${index}`);
      if (!panel) return;
      if (keyboard) panel.focus({ preventScroll: true });
      if (panel.getBoundingClientRect().bottom > window.innerHeight) {
        panel.scrollIntoView({ block: "nearest" });
      }
    });
  }

  function close() {
    setExpanded(false);
    section.current.querySelectorAll(".project-toggle")[active].focus();
  }

  function togglePlayback() {
    if (playing) carousel?.scrollTo(active);
    setPlaying(!playing);
  }

  function navigate(event) {
    if (event.key === "Escape" && expanded) { close(); return; }
    if (!carousel || event.altKey || event.metaKey || event.ctrlKey) return;
    const card = event.target.closest(".project-toggle");
    const start = card ? Number(card.dataset.index) : active;
    const keys = { ArrowLeft: start - 1, ArrowRight: start + 1, Home: 0, End: projects.length - 1 };
    if (!(event.key in keys) || event.target.closest(".project-panel")) return;
    event.preventDefault();
    const next = (keys[event.key] + projects.length) % projects.length;
    carousel.scrollTo(next);
    if (card) section.current.querySelectorAll(".project-toggle")[next].focus({ preventScroll: true });
  }

  return (
    <section ref={section} id="projects" className="folio-section folio-width reveal"
      aria-roledescription="carousel" aria-labelledby="projects-heading" onKeyDown={navigate}
      onFocus={e => setFocused(e.target.matches(":focus-visible") && !e.target.closest(".project-play"))}
      onBlur={() => setFocused(false)}
      data-current={active} data-open={expanded} data-playing={playing}>
      <div className="project-bar">
        <h2 id="projects-heading">Projects</h2>
        <div className="project-controls">
          <span aria-live={enabled ? "off" : "polite"} aria-atomic="true" className="project-count">
            <span aria-hidden="true"><strong>{number(active + 1)}</strong> / {number(projects.length)}</span>
            <span className="sr-only">{`Project ${active + 1} of ${projects.length}: ${projects[active].title}`}</span>
          </span>
          <button className="project-play" type="button" aria-controls="project-gallery"
            aria-label={playing ? "Pause project carousel" : "Play project carousel"}
            onClick={togglePlayback}>
            <svg width="18" height="18" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
              {playing ? <><rect x="4" y="3" width="4" height="14" rx="1" /><rect x="12" y="3" width="4" height="14" rx="1" /></>
                : <path d="M5 3.7a1 1 0 0 1 1.5-.86l10.4 6.3a1 1 0 0 1 0 1.72l-10.4 6.3A1 1 0 0 1 5 16.3Z" />}
            </svg>
          </button>
          <Arrow onClick={() => carousel?.scrollPrev()} />
          <Arrow next onClick={() => carousel?.scrollNext()} />
        </div>
      </div>
      <div className="project-viewport" id="project-gallery" ref={attach}
        onPointerMove={e => {
          // Scrolling a card underneath a resting mouse isn't a reading gesture.
          if (e.pointerType === "mouse" && (e.movementX || e.movementY)) setReading(true);
        }}
        onPointerLeave={() => setReading(false)}>
        <div className="project-track">
          {projects.map((project, i) => {
            const open = expanded && i === active;
            return (
              <div key={project.title} className="project-slide" role="group" aria-roledescription="slide"
                aria-label={`${i + 1} of ${projects.length}`}>
                <article className="project-card">
                  <ProjectArt icon={project.icon} />
                  <div className="project-copy">
                    <span className="project-meta">{[project.association, project.period].filter(Boolean).join(" · ")}</span>
                    <h3>
                      <button className="project-toggle" data-index={i} type="button"
                        aria-expanded={open} aria-controls={`project-details-${i}`}
                        onFocus={e => {
                          if (e.target.matches(":focus-visible")) carousel?.scrollTo(i);
                        }}
                        onClick={e => choose(i, e.detail === 0)}>
                        {project.shortTitle || project.title}
                      </button>
                    </h3>
                    <p>{project.summary}</p>
                    <div className="project-stack">{project.tech.slice(0, 3).join("  ·  ")}</div>
                    <div aria-hidden="true" className="project-more">
                      {open ? "Close details" : "View details"}<span className="expand-icon" />
                    </div>
                  </div>
                </article>
              </div>
            );
          })}
        </div>
      </div>
      <div className="section-content">
        {projects.map((project, i) => (
          <ProjectDetails key={project.title} project={project} index={i}
            expanded={expanded && i === active} close={close} />
        ))}
      </div>
    </section>
  );
}
