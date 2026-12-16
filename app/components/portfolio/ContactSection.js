import { IconGitHub, IconLinkedIn, IconLinkArrow, IconMail, IconPhone } from "./icons";
import { SidebarAnalyticsPanel } from "./SidebarAnalytics";

export function SocialLinks() {
  return (
    <div className="socials">
      <a href="https://github.com/laurenceburce" target="_blank" rel="noreferrer" aria-label="GitHub Profile">
        <IconGitHub />
      </a>
      <a href="https://www.linkedin.com/in/laurence-burce" target="_blank" rel="noreferrer" aria-label="LinkedIn Profile">
        <IconLinkedIn />
      </a>
    </div>
  );
}

export default function ContactSection({ analytics }) {
  return (
    <footer id="contact" className="folio-width">
      <div className="reach-out reveal">
        <h2>Get in touch<span>.</span></h2>
        <div className="contact-links">
          <a href="mailto:laurenceburce@gmail.com"><IconMail />laurenceburce@gmail.com</a>
          <a href="tel:+16196350470"><IconPhone />+1 619 635 0470</a>
          <SocialLinks />
        </div>
      </div>
      <div className="colophon">
        <a href="#home">Laurence Alec Burce <IconLinkArrow up /></a>
        <SidebarAnalyticsPanel analytics={analytics} />
      </div>
    </footer>
  );
}
