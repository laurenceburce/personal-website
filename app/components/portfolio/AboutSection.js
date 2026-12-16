import PortfolioSection from "./PortfolioSection";

export default function AboutSection({ years }) {
  return (
    <PortfolioSection id="about" title="About me">
      <p>
        I’m a software engineer
        {years > 0 && <> with <strong>{years}+ {years === 1 ? "year" : "years"} of experience</strong></>}{" "}
        building enterprise software. Previously, I worked for <strong>Oracle</strong> on
        SaaS ERP products. I built backend services, improved test coverage,
        and supported production systems.
      </p>
      <p>
        Currently, I work at <strong>Maxx Potential</strong> as an AI &amp; Automation
        Engineer II and am contracted to <strong>Altria</strong>. I build internal
        AI assistants, develop tools that check content for compliance, and
        automate workflows.
      </p>
      <p>
        I use Python, JavaScript, FastAPI, PostgreSQL, and Microsoft Copilot Studio most often.
      </p>
    </PortfolioSection>
  );
}
