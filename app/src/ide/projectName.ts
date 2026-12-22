import { hdlNameProblem, windowsNameProblem } from "./fileNames";

/**
 * The one check of a project name in the window. The service refuses the same names
 * (ProjectCreateRequest.name in daemon/nanomuckd/models.py); saying it at the field saves a
 * person from a refusal after the click.
 */
const PROJECT_NAME = /^[A-Za-z0-9][A-Za-z0-9 _.-]*$/;
const LONGEST = 128;

export const PROJECT_NAME_RULE =
  "Use English letters, digits, spaces, dots, underscores and hyphens; start with a letter or digit.";

/** Why this name cannot be used, in one sentence, or null when it can. */
export function projectNameProblem(name: string): string | null {
  if (!name) return "Enter a project name.";
  if (name.length > LONGEST) return `Use at most ${LONGEST} characters.`;
  if (!PROJECT_NAME.test(name)) return PROJECT_NAME_RULE;
  // Windows drops a space or a dot at the end of a folder name, so the folder would not be the one that was named.
  return windowsNameProblem(name);
}

/** The name of a project as the name of its module, circuit or cell: "Traffic Light" gives traffic_light. */
export function moduleNameFrom(project: string): string {
  const name = project.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (!name) return "my_design";
  return /^[a-z]/.test(name) && !hdlNameProblem(name) && !windowsNameProblem(name) ? name : `my_${name}`;
}
