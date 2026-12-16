import EntryList from "./EntryList";
import PortfolioSection from "./PortfolioSection";
import { Skills } from "./SkillsSection";
import { IconGitHub } from "./icons";

const icons = {
  browser: <path d="M3 5h18v14H3zM3 9h18M6 7h.1M9 7h.1M10 12l-2 2 2 2m4-4 2 2-2 2" />,
  messages: <path d="M3 4h14v11H8l-5 4zM7 8h6m-6 3h3m11-3v13l-4-3h-6" />,
  reports: <path d="M3 4v16h18M7 16v-5m5 5V5m5 11V8" />,
  sensor: <path d="M12 21v-8m0 4c0-5 3-7 8-7 0 5-3 7-8 7Zm0 2c0-4-3-6-8-6 0 4 3 6 8 6ZM9 9a4 4 0 0 1 6 0M6 6a8 8 0 0 1 12 0" />
};

function projectSummary(project) {
  return (
    <>
      <span className="project-mark">
        <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor"
          strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          {icons[project.icon]}
        </svg>
      </span>
      <span className="entry-heading">
        {project.title}
        <span className="entry-subtitle">{[project.association, project.period].filter(Boolean).join(" · ")}</span>
      </span>
    </>
  );
}

function projectDetails(project) {
  return (
    <>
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
    </>
  );
}

export default function ProjectsSection({ projects }) {
  return (
    <PortfolioSection id="projects" title="Projects">
      <EntryList kind="project" entries={projects} summary={projectSummary} details={projectDetails} />
    </PortfolioSection>
  );
}
