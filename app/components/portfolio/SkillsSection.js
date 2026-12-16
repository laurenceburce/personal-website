import PortfolioSection from "./PortfolioSection";

export function Skills({ items }) {
  return (
    <ul className="tech-list">
      {items.map((tech) => <li key={tech}>{tech}</li>)}
    </ul>
  );
}

export default function SkillsSection({ skillGroups }) {
  return (
    <PortfolioSection id="skills" title="Skills">
      <div className="skill-grid">
        {skillGroups.map((group) => (
          <article key={group.title}>
            <h3>{group.title}</h3>
            <Skills items={group.items} />
          </article>
        ))}
      </div>
    </PortfolioSection>
  );
}
