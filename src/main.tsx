import "@fontsource-variable/inter";
import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { domAnimation, LazyMotion, MotionConfig } from "motion/react";
import { App } from "./app/App";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {/* Only the core animation features, to keep the bundle small. `strict` enforces `m.*`. */}
    <LazyMotion features={domAnimation} strict>
      {/* Follows the system "reduce motion" setting. */}
      <MotionConfig reducedMotion="user">
        <App />
      </MotionConfig>
    </LazyMotion>
  </StrictMode>
);
