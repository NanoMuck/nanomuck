import { useEffect, useState } from "react";
import { inWords } from "../ide/projectTests";
import { isFurtherTest } from "../ide/testList";
import { notUsed, ofTest, projectModules, topChoice, type TopPlace } from "../ide/topModules";
import type { ProjectInfo, ProjectModule, ProjectModules } from "../types";
import "./top-module-choice.css";

/** Below the name of a top module: the modules of the listed files to choose from, and what to do about a name that none of them has. The name can still be typed. */
export function TopModuleChoice({ at, value, draft, descriptorPath, change, label = isFurtherTest(at) ? "Module for this test" : `Module for ${at}`, bringsFile = false }: {
  at: TopPlace; value: string; /** The settings as they stand in the window, saved or not. */ draft: Partial<ProjectInfo["descriptor"]>; descriptorPath: string; change: (name: string) => void;
  /** What a screen reader calls the list. */ label?: string;
  /** Offers the tests in files that the project does not use yet, too. The window around it adds the file of the one that is chosen, and says so. */ bringsFile?: boolean;
}) {
  const [found, setFound] = useState<ProjectModules | null>(null);
  useEffect(() => {
    let alive = true;
    setFound(null);
    if (descriptorPath) void projectModules(descriptorPath).then(answer => { if (alive) setFound(answer); });
    return () => { alive = false; };
  }, [descriptorPath]);
  if (!found) return null;
  const name = value.trim(), { fits, others, missing, elsewhere } = topChoice(found, draft, at, name), all = [...fits, ...others], first = fits[0];
  const unused = bringsFile ? notUsed(found, draft, at) : [], more = unused.filter((module, index) => module.test && unused.findIndex(one => one.test && one.name === module.name) === index);
  const nowhere = missing && !unused.some(module => module.name === name);
  if (!all.length && !more.length && !nowhere) return null;
  const option = (module: ProjectModule) => <option key={module.name} value={module.name}>{`${module.name} (${more.includes(module) ? inWords(unused.filter(one => one.name === module.name).map(one => one.file)) : module.file})`}</option>;
  const tests = ofTest(at);
  return <div className="top-module-choice">
    {all.length + more.length > 0 && <label>Or choose a module{bringsFile ? "" : " of the listed files"}
      <select aria-label={label} value={[...all, ...more].some(module => module.name === name) ? name : ""} onChange={event => { if (event.target.value) change(event.target.value); }}>
        <option value="">Choose…</option>
        {fits.length > 0 && <optgroup label={tests ? "Tests" : at === "design.top" ? "Circuits" : "Modules"}>{fits.map(option)}</optgroup>}
        {others.length > 0 && <optgroup label={tests ? "No tests: nothing drives their inputs" : "Tests"}>{others.map(option)}</optgroup>}
        {more.length > 0 && <optgroup label="Tests in files that the project does not use yet">{more.map(option)}</optgroup>}
      </select></label>}
    {nowhere && <p role="status" className="settings-warning">{elsewhere ? `The module ${name} is in ${elsewhere}, and this file is not on the list here.` : `None of the listed files has a module called ${name}.`}
      {first && <> <button type="button" onClick={() => change(first.name)}>Use {first.name}</button></>}</p>}
  </div>;
}
