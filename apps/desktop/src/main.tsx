import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { HashRouter } from "react-router";

import { App } from "@/app";
import { DesktopBootstrap } from "@/components/desktop-bootstrap";
import { LocaleProvider } from "@/components/locale-provider";
import { promptForStartupUpdate } from "@/lib/app-update";
import "@/styles.css";

const root = document.getElementById("root");

if (!root) {
  throw new Error("Desktop root element was not found.");
}

createRoot(root).render(
  <StrictMode>
    <LocaleProvider>
      <DesktopBootstrap>
        <HashRouter>
          <App />
        </HashRouter>
      </DesktopBootstrap>
    </LocaleProvider>
  </StrictMode>,
);

void promptForStartupUpdate();
