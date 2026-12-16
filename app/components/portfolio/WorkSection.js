import formatDurationFromPeriod from "../../utils/formatDurationFromPeriod";
import EntryList from "./EntryList";
import PortfolioSection from "./PortfolioSection";
import { IconLinkArrow } from "./icons";

function workSummary(entry) {
  return (
    <>
      <span className="org-logo">
        <img src={entry.logoUrl} alt="" loading="lazy" />
      </span>
      <span className="entry-heading">
        {entry.company}
        <span className="entry-subtitle">
          {entry.roles.map((role) => role.title).join(" · ")}
        </span>
      </span>
      <span className="period">{entry.period.replace(" - ", " – ")}</span>
    </>
  );
}

function workDetails(entry, currentMonth) {
  return (
    <>
      <div className="entry-meta">
        <span>{entry.location}</span>
        {currentMonth && <span>{formatDurationFromPeriod(entry.period, currentMonth)}</span>}
        <a href={entry.website} target="_blank" rel="noreferrer" aria-label={`Website for ${entry.company}`}>
          Website <IconLinkArrow />
        </a>
      </div>
      {entry.roles.map((role) => (
        <div className="job" key={role.title}>
          {entry.roles.length > 1 && (
            <h4>{role.title} <span className="period">{role.period}</span></h4>
          )}
          <ul>
            {role.summary.map((item) => <li key={item}>{item}</li>)}
          </ul>
        </div>
      ))}
    </>
  );
}

export default function WorkSection({ timeline, currentMonth }) {
  return (
    <PortfolioSection id="work" title="Experience">
      <EntryList kind="work" entries={timeline} summary={workSummary}
        details={entry => workDetails(entry, currentMonth)} />
    </PortfolioSection>
  );
}
