// The page of e2e/wave-analog.spec.ts: the analog document on files read by URL, inside the app's own stylesheet.
// `?src=<url>` opens a file and `&name=` names it. W5b adds `&phase=<url>` (the job's phase.csv) and any number of
// `&run=<name>|<url>` (the runs offered to "Overlay run...", as the host would pass them).
import { createRoot } from "react-dom/client";
import { AnalogDocument } from "../../src/wave/ui/analog";
import "../../src/styles.css";
import "../../src/wave/wave.css";

const params = new URLSearchParams(window.location.search);
const source = (name: string, url: string) => ({ url, name, key: name });
const name = params.get("name") ?? "analog-1m.csv";
const phase = params.get("phase");
const companions = phase ? [{ name: "phase.csv", src: source("phase.csv", phase) }] : [];
const runs = params.getAll("run").map((value) => {
  const bar = value.indexOf("|");
  const file = value.slice(0, bar);
  return { label: file, src: source(file, value.slice(bar + 1)) };
});
createRoot(document.getElementById("root")!).render(
  <div style={{ width: "100vw", height: "100vh" }}>
    <AnalogDocument src={source(name, params.get("src")!)} companions={companions} overlayCandidates={runs} />
  </div>,
);
