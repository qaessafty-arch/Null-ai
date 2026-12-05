import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/saira/standard.css";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource-variable/jetbrains-mono";
import "@null/ui/tokens.css";
import "@null/ui/core.css";
import "./styles/app.css";
import "./styles/themes.css";
import "./styles/motion.css";
import { App } from "./App.tsx";
import { applyAppearance, getAppearance } from "./lib/appearance.ts";
import { startPointerLight } from "./lib/pointer-light.ts";
import { AppProvider } from "./lib/store.tsx";

applyAppearance(getAppearance());
startPointerLight();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppProvider>
      <App />
    </AppProvider>
  </StrictMode>,
);

if ("serviceWorker" in navigator && import.meta.env.PROD && !window.__TAURI_INTERNALS__) {
  window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
}
