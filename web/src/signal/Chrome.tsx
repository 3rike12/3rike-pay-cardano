import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { SOCIALS, SUPPORT_EMAIL, WHATSAPP_URL } from "@/lib/site";

/** The header and footer every page shares. */

const PERSONAL = [
  { label: "Invest", to: "/#invest" },
  { label: "How it works", to: "/#how" },
  { label: "What you can do", to: "/#can" },
  { label: "Safety", to: "/#safety" },
  { label: "Questions", to: "/#questions" },
  { label: "Docs", to: "/doc" },
];

const BUSINESS = [
  { label: "Getting paid", to: "/business#flow" },
  { label: "Fees", to: "/business#fees" },
  { label: "Questions", to: "/business#faq" },
  { label: "Docs", to: "/doc" },
];

export function SiteNav() {
  const { pathname, hash } = useLocation();
  const [open, setOpen] = useState(false);
  const business = pathname.startsWith("/business");
  const links = business ? BUSINESS : PERSONAL;

  // Going somewhere closes the menu.
  useEffect(() => setOpen(false), [pathname, hash]);

  const link = (item: { label: string; to: string }) => {
    const samePage = item.to.split("#")[0] === pathname && item.to.includes("#");
    // A link to a section of the page you are on is a scroll, not a navigation.
    return samePage ? (
      <a key={item.to} className="sg-plain" href={item.to} onClick={() => setOpen(false)}>
        {item.label}
      </a>
    ) : (
      <Link key={item.to} className="sg-plain" to={item.to} aria-current={pathname.startsWith(item.to) ? "page" : undefined}>
        {item.label}
      </Link>
    );
  };

  // The docs and the legal pages belong to neither side, so neither is marked there.
  const side = (
    <span className="sg-switch">
      <Link to="/" aria-current={pathname === "/" ? "page" : undefined}>
        Personal
      </Link>
      <Link to="/business" aria-current={business ? "page" : undefined}>
        Business
      </Link>
    </span>
  );

  return (
    <header className="sg-top" data-open={open || undefined}>
      <i className="sg-progress" aria-hidden="true" />
      <div className="sg-wrap">
        <Link className="sg-wordmark" to="/" aria-label="3rike Pay, home">
          <img src="/3rike-logo.png" alt="" width={556} height={164} />
          <b>Pay</b>
        </Link>
        <nav className="sg-links" aria-label="Main">
          {links.map(link)}
          {side}
          <a className="sg-btn" href={WHATSAPP_URL} target="_blank" rel="noopener noreferrer">
            <i className="sg-dot" aria-hidden="true" />
            Chat on WhatsApp
          </a>
          <button
            type="button"
            className="sg-menu"
            aria-expanded={open}
            aria-controls="sg-sheet"
            onClick={() => setOpen((was) => !was)}
          >
            {open ? "Close" : "Menu"}
          </button>
        </nav>
      </div>
      {open && (
        <nav className="sg-sheet" id="sg-sheet" aria-label="Menu">
          {links.map(link)}
          {side}
          <a className="sg-btn sg-lamp" href={WHATSAPP_URL} target="_blank" rel="noopener noreferrer">
            Chat on WhatsApp
          </a>
        </nav>
      )}
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="sg-footer">
      <div className="sg-wrap">
        <span>3rike Pay</span>
        <nav aria-label="Site">
          <Link to="/">Personal</Link>
          <Link to="/business">Business</Link>
          <Link to="/doc">Documentation</Link>
          <Link to="/terms">Terms</Link>
          <Link to="/privacy">Privacy</Link>
          <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
          {SOCIALS.map((social) => (
            <a key={social.label} href={social.href} target="_blank" rel="noopener noreferrer">
              {social.label}
            </a>
          ))}
        </nav>
      </div>
    </footer>
  );
}
