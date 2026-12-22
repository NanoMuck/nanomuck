import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { AppErrorBoundary } from "./components/AppErrorBoundary";
import "./editor/monaco";
import "./styles.css";
import { keepDroppedFilesOut } from "./ide/fileDrop";
import { loadPreferences } from "./ide/preferences";
import { showLook } from "./ide/theme";

keepDroppedFilesOut(window);
// Before the first picture: the app itself sets the colours only after it, which showed the dark ones for a moment.
const { theme, palette } = loadPreferences();
showLook(theme, palette);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppErrorBoundary><App /></AppErrorBoundary>
  </StrictMode>,
);
