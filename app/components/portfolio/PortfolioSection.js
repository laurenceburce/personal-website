export default function PortfolioSection({ id, title, children }) {
  return (
    <section className="folio-section folio-width reveal" id={id} aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`}>{title}</h2>
      <div className="section-content">{children}</div>
    </section>
  );
}
