import { describe, expect, it } from "vitest";
import { COMMANDS } from "../ide/commands";
import { loadDoc } from "../ide/docs";
import { FEATURES, TAUGHT, type Taught } from "./coverage";
import { LESSONS } from "./ideLessons";

const steps = new Map(LESSONS.flatMap(lesson => lesson.steps.map(step => [step.id, step] as const)));
const listed = COMMANDS.filter(command => command.palette !== false).map(command => command.id);

async function problem(name: string, entry: Taught): Promise<string[]> {
  if ("step" in entry) return steps.has(entry.step) ? [] : [`${name}: no step ${entry.step}`];
  if ("not" in entry) return entry.not.length > 20 ? [] : [`${name}: no reason`];
  return (await loadDoc(entry.page)).includes(entry.says) ? [] : [`${name}: the page ${entry.page} does not say "${entry.says}"`];
}
const problems = async (list: Readonly<Record<string, Taught>>) => (await Promise.all(Object.entries(list).map(([name, entry]) => problem(name, entry)))).flat();

describe("everything in the search box is taught somewhere", () => {
  it("each command has an entry, and each entry a command", () => {
    expect(listed.filter(id => !(id in TAUGHT)), "commands that nothing teaches").toEqual([]);
    expect(Object.keys(TAUGHT).filter(id => !listed.includes(id)), "entries without a command").toEqual([]);
  });
  it("each step exists, and each page says what the entry claims", async () => {
    expect(await problems(TAUGHT)).toEqual([]);
  });
  it("a command that Show me runs is taught by a step, not only by a page", () => {
    const shown = new Set([...steps.values()].flatMap(step => step.go ? [step.go] : []));
    expect([...shown].filter(id => id in TAUGHT && "not" in TAUGHT[id]!)).toEqual([]);
  });
});

describe("features without a command", () => {
  it("each step exists, and each page says what the entry claims", async () => {
    expect(await problems(FEATURES)).toEqual([]);
  });
  it("a step that teaches one names it", () => {
    for (const [name, entry] of Object.entries(FEATURES)) if ("step" in entry) {
      const step = steps.get(entry.step)!;
      expect(`${step.say} ${step.more} ${step.stuck}`, name).toContain(`**${name}**`);
    }
  });
});
