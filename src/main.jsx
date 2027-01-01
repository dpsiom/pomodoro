import { createRoot, hydrateRoot } from "react-dom/client";
import "../timer-theme.css";
import "../style.css";
import { PomodoroApp } from "./App.jsx";

const rootElement = document.getElementById("root");
const app = <PomodoroApp appVersion={__APP_VERSION__} />;

if (rootElement.hasChildNodes()) {
  hydrateRoot(rootElement, app);
} else {
  createRoot(rootElement).render(app);
}
