import { useRef } from "react";
import { Route, Routes } from "react-router-dom";
import { SiteFooter, SiteNav } from "@/signal/Chrome";
import { useScrollFx } from "@/signal/motion";
import { useLenis } from "@/lib/useLenis";
import Home from "@/pages/Home";
import Business from "@/pages/Business";
import Terms from "@/pages/Terms";
import Privacy from "@/pages/Privacy";
import Doc from "@/pages/Doc";
import NotFound from "@/pages/NotFound";
import "@/styles/signal.css";

export default function App() {
  useLenis();
  // One scroll loop drives every [data-fx] element on whichever page is showing.
  const root = useRef<HTMLDivElement>(null);
  useScrollFx(root);

  return (
    <div className="sg" ref={root}>
      <a href="#main" className="sg-skip">
        Skip to content
      </a>

      <SiteNav />

      <main id="main">
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/business" element={<Business />} />
          <Route path="/doc" element={<Doc />} />
          <Route path="/doc/:slug" element={<Doc />} />
          <Route path="/terms" element={<Terms />} />
          <Route path="/privacy" element={<Privacy />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </main>

      <SiteFooter />
    </div>
  );
}
