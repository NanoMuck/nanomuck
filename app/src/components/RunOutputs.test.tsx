import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { Job } from "../types";
import { RunOutputs } from "./RunOutputs";

const file = (path: string) => ({ name: path.split("/").at(-1)!, path: `.wafersmith/runs/cace-1/cace/RUN_1/${path}`, mediaType: "text/plain" });
const shown = (paths: string[]) => renderToStaticMarkup(<RunOutputs job={{ id: "cace-1", kind: "characterization", status: "failed", artifacts: paths.map(file) } as unknown as Job} onOpen={() => {}} />);
const cases = (parameter: string, count: number) => Array.from({ length: count }, (_, at) => ["conditions.yaml", `${parameter}.spice`, `${parameter}_${at}.data`].map(name => `parameters/${parameter}/run_${String(at).padStart(2, "0")}/${name}`)).flat();
const count = (html: string, tag: string) => html.split(`<${tag}`).length - 1;

it("all cases of a value of a CACE run are one closed fold, and each file in it names its case", () => {
  const html = shown(["summary.md", "parameters/decision/simulation_summary.csv", ...cases("decision", 45), ...cases("offset", 2)]);
  expect([count(html, "details"), html.includes("<details class=\"run-case\" open")]).toEqual([2, false]);
  expect(html).toContain("<strong>Files of the single cases</strong><small>cace/RUN_1/parameters/decision/run_* · 135 files</small>");
  expect(html).toContain("<strong>Files of the single cases</strong><small>cace/RUN_1/parameters/offset/run_* · 6 files</small>");
  expect(count(html.split("<details")[0]!, "article")).toBe(2);
  expect(html).toContain("<strong>conditions.yaml</strong><small>cace/RUN_1/parameters/decision/run_07</small>");
});

it("the files of a run with one case stand open, and another large folder keeps its own fold", () => {
  expect(count(shown(["summary.md", ...cases("decision", 1)]), "details")).toBe(0);
  const html = shown(Array.from({ length: 4 }, (_, at) => `reports/run_1/${at}.rpt`));
  expect(html).toContain("<strong>cace/RUN_1/reports/run_1</strong><small>4 files</small>");
  expect(html).toContain('<small class="ui-sr-only">cace/RUN_1/reports/run_1</small>');
});
