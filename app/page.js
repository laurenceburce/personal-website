"use client";

import { useEffect } from "react";
import "./portfolio.css";
import ContactSection from "./components/portfolio/ContactSection";
import FloatingToolbar from "./components/FloatingToolbar";
import AboutSection from "./components/portfolio/AboutSection";
import BackgroundEffects from "./components/portfolio/BackgroundEffects";
import EducationSection from "./components/portfolio/EducationSection";
import HeroSection from "./components/portfolio/HeroSection";
import ProjectsSection from "./components/portfolio/ProjectsSection";
import SiteHeader from "./components/portfolio/SiteHeader";
import SkillsSection from "./components/portfolio/SkillsSection";
import WorkSection from "./components/portfolio/WorkSection";
import { navItems, projects, skillGroups, timeline } from "./data/portfolio";
import useActiveSection from "./hooks/useActiveSection";
import useCurrentMonth from "./hooks/useCurrentMonth";
import usePortfolioAnalytics from "./hooks/usePortfolioAnalytics";
import useRevealAnimations from "./hooks/useRevealAnimations";
import useThemePreference from "./hooks/useThemePreference";
import { trackAnalyticsEvent } from "./utils/analyticsClient";
import { completedExperienceYears } from "./utils/formatDurationFromPeriod";

export default function Home() {
  const { theme, setTheme } = useThemePreference();
  const activeSectionId = useActiveSection(navItems);
  const analytics = usePortfolioAnalytics();
  const currentMonth = useCurrentMonth();

  useRevealAnimations();

  useEffect(() => {
    const sectionIdMap = {
      home: "Home",
      about: "About",
      work: "Work",
      education: "Education",
      skills: "Skills",
      projects: "Projects",
      contact: "Contact"
    };

    const getSection = (link) => {
      if (link.closest("header")) return "Header";
      for (const [id, name] of Object.entries(sectionIdMap)) {
        if (link.closest(`#${id}`)) return name;
      }
      return "Link";
    };

    const handleLinkClick = (event) => {
      const link = event.target?.closest?.("a[href]");
      if (!link) return;
      if (link.dataset.analyticsSkip) return;

      const ariaLabel = link.getAttribute("aria-label") || "";
      const text = link.textContent?.trim() || "";
      const raw = (ariaLabel || text).replace(/\s+/g, " ").trim();
      const href = link.getAttribute("href") || "";
      const directContact = /^(mailto|tel):/i.test(href);
      const destination = directContact ? link.protocol : (link.href || href);

      if (link.dataset.project) {
        const type = link.href.includes("ieeexplore") ? "IEEE Paper" : "GitHub";
        const title = link.dataset.project.slice(0, 48 - type.length).trimEnd();
        trackAnalyticsEvent(`${title}: ${type}`, destination.slice(0, 200));
        return;
      }

      let label = raw;
      if (/^(GitHub|LinkedIn)\s+Profile$/i.test(raw)) label = raw.replace(/\s+Profile$/i, "");
      else if (href.startsWith("mailto:")) label = "Email";
      else if (href.startsWith("tel:")) label = "Phone";
      if (!label) return;

      const section = getSection(link);
      trackAnalyticsEvent(`${section}: ${label}`.slice(0, 50), destination.slice(0, 200));
    };

    document.addEventListener("click", handleLinkClick, true);
    return () => document.removeEventListener("click", handleLinkClick, true);
  }, []);

  return (
    <div className="portfolio">
      <BackgroundEffects theme={theme} />
      <a className="skip-link" href="#home">Skip to content</a>
      <SiteHeader
        navItems={navItems}
        activeSectionId={activeSectionId}
        theme={theme}
        onThemeChange={() => setTheme(theme === "dark" ? "light" : "dark")}
      />
      <main>
        <HeroSection theme={theme} />
        <AboutSection years={currentMonth && completedExperienceYears(timeline, currentMonth)} />
        <WorkSection timeline={timeline} currentMonth={currentMonth} />
        <EducationSection />
        <SkillsSection skillGroups={skillGroups} />
        <ProjectsSection projects={projects} />
      </main>
      <ContactSection analytics={analytics} />
      <FloatingToolbar />
    </div>
  );
}
