import formatDurationFromPeriod from "../../utils/formatDurationFromPeriod";
import PortfolioSection from "./PortfolioSection";
import { IconLinkArrow } from "./icons";

export default function EducationSection() {
  return (
    <PortfolioSection id="education" title="Education">
      <article className="education-entry">
        <span className="org-logo">
          <img src="/logos/mapua-university-logo.png" alt="" loading="lazy" />
        </span>
        <div>
          <h3 className="entry-heading">
            Mapúa University
            <span className="entry-subtitle">B.S. in Computer Engineering</span>
          </h3>
          <div className="entry-meta">
            <span>Manila, Philippines</span>
            <span>{formatDurationFromPeriod("Aug 2017 - Feb 2022")}</span>
            <a href="https://www.mapua.edu.ph" target="_blank" rel="noreferrer" aria-label="Website for Mapúa University">
              Website <IconLinkArrow />
            </a>
          </div>
          <p>Specialization in HP Unix Administration · Academic Scholar</p>
          <p className="education-grades">
            <span>GPA: 3.4 <span className="grade-divider" aria-hidden="true">|</span> GWA: 2.01</span>{" "}
            <span className="grade-scale">(1.00 Scale)</span>
          </p>
        </div>
        <span className="period">Aug 2017 – Feb 2022</span>
      </article>
    </PortfolioSection>
  );
}
