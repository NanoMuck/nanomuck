import { FilePlus2, FlaskConical } from "lucide-react";
import type { ReactNode } from "react";
import { AREAS, exampleOf, PROJECT_EXAMPLES, type ProjectTemplate } from "../templates";
import { Help } from "./FieldHelp";

export const SAMPLES = PROJECT_EXAMPLES.filter(example => example.id !== "empty");
/** The name that a new project of one's own starts with, and the sample that is chosen first. */
export const NEW_PROJECT_NAME = "My project";
export const FIRST_SAMPLE: ProjectTemplate = "counter";

/** The card of the start page: a new project of one's own, or a copy of a finished example. The fields that both need are `children`; Enter in one of them is the button that submits. */
export function StartCard({ template, onTemplate, onCreate, children }: { template: ProjectTemplate; onTemplate: (next: ProjectTemplate) => void; onCreate: () => void; children: ReactNode }) {
  const own = template === "empty";
  return <form className="create-card" onSubmit={event => { event.preventDefault(); onCreate(); }}>
    <div className="start-choice" role="group" aria-label="Start with">
      <button type="button" aria-pressed={own} onClick={() => onTemplate("empty")}><FilePlus2 size={18} /><span><b>Create new project</b><small>Your own design, from nothing</small></span></button>
      <button type="button" aria-pressed={!own} onClick={() => { if (own) onTemplate(FIRST_SAMPLE); }}><FlaskConical size={18} /><span><b>Examples</b><small>{SAMPLES.length} finished designs to open and change</small></span></button>
    </div>
    {own
      ? <p>Next you choose what you build and which files you want. You can change everything later.</p>
      : <Help id="new.template"><fieldset className="example-list"><legend>Example</legend>
        <div className="example-scroll">{AREAS.filter(area => SAMPLES.some(example => example.area === area)).map(area => <section key={area} aria-label={area}><h3>{area}</h3>
          {SAMPLES.filter(example => example.area === area).map(example => <label key={example.id}>
            <input type="radio" name="example" value={example.id} checked={template === example.id} onChange={() => onTemplate(example.id)} />
            <span><b>{example.name}</b><small>{example.type}</small></span></label>)}</section>)}</div></fieldset></Help>}
    {children}
  </form>;
}

/** The project name after another choice: one that the person typed stays, one that came with a choice changes with it. */
export const nameAfter = (name: string, next: ProjectTemplate) => {
  const given = !name.trim() || name === NEW_PROJECT_NAME || SAMPLES.some(example => example.name === name);
  return given ? (next === "empty" ? NEW_PROJECT_NAME : exampleOf(next).name) : name;
};
