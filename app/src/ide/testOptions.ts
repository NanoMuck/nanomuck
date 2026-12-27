import type { ProjectTest } from "../types";

/** What a test can be given, with the limits of the project file (schemas/project.schema.json). */
export const MOST_OPTIONS = 32, LONGEST_OPTION = 200, HIGHEST_NUMBER = 2147483647;
const OPTION = /^\+[A-Za-z_][A-Za-z0-9_]*(=[A-Za-z0-9_.,:/@-]*)?$/;

/** The options in a text with one of them in each line. */
export const optionsOf = (text: string): string[] => text.split("\n").map(line => line.trim()).filter(Boolean);

/** Why a test cannot have these options with this random number, else empty. */
export function optionProblem(options: string[], seed?: ProjectTest["seed"]): string {
  const wrong = options.find(option => !OPTION.test(option));
  if (wrong) return `"${wrong.length > 60 ? `${wrong.slice(0, 60)}\u2026` : wrong}" cannot be an option. Write +NAME or +NAME=value, for example +LEN=20. A value has no spaces, only letters, digits and _ . , : / @ -`;
  if (options.some(option => option.length > LONGEST_OPTION)) return `An option can have ${LONGEST_OPTION} characters.`;
  if (options.length > MOST_OPTIONS) return `A test can have ${MOST_OPTIONS} options.`;
  return seed !== undefined && options.some(option => option.split("=")[0] === "+seed") ? "The test has a random number and the option +seed. Use one of them." : "";
}

/** A random number that nobody has chosen, out of all of them: Verilator begins with poor values for small ones. */
export const drawNumber = (): number => 1 + Math.floor(Math.random() * HIGHEST_NUMBER);
