import { api } from "../api/client";
import type { ProjectInfo, ProjectModule, ProjectModules } from "../types";
import { forAnotherTop } from "./projectStarter";
import { isFurtherTest } from "./testList";

type Descriptor = ProjectInfo["descriptor"];

/** The settings that name the module with which a run begins (daemon/nanomuckd/start_checks.py has the same names). */
const OFFERED = ["design.top", "simulation.top", "digitalVerification.formal.top"] as const;
const ALSO_SET = ["digitalVerification.equivalence.referenceTop", "digitalVerification.equivalence.candidateTop"];
export type TopPlace = typeof OFFERED[number] | `simulation.moreTests.${number}.top`;
export const isTopPlace = (path: string): path is TopPlace => (OFFERED as readonly string[]).includes(path) || (isFurtherTest(path) && path.split(".").length === 4 && path.endsWith(".top"));
/** Whether a test starts at this place, the first one or a further one. */
export const ofTest = (at: TopPlace) => at === "simulation.top" || isFurtherTest(at);

const plain = (path: string) => path.trim().replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
/** The Verilog files that a run which begins at this place reads. */
export function filesAt(descriptor: Partial<Descriptor>, at: TopPlace): string[] {
  if (at === "digitalVerification.formal.top") return (descriptor.digitalVerification?.formal?.sources ?? []).map(plain);
  const { sources = [], testbenches = [] } = descriptor.design ?? {}, blocks = Object.values(descriptor.blocks ?? {}).flatMap(block => block?.sources ?? []);
  return [...sources, ...blocks, ...ofTest(at) ? benchesOf(descriptor, at, testbenches) : []].map(plain);
}
/** The test files that this test gets: not those that only other tests name. With one test it gets all of them. */
function benchesOf({ simulation }: Partial<Descriptor>, at: TopPlace, testbenches: string[]): string[] {
  const tests = [simulation, ...simulation?.moreTests ?? []].map(test => (test?.files ?? []).map(plain)), number = at === "simulation.top" ? 0 : Number(at.split(".")[2]) + 1;
  return testbenches.filter(file => tests[number]?.includes(plain(file)) || !tests.some(files => files.includes(plain(file))));
}

export interface TopChoice {
  /** Those that can stand at this place, the best one first. */ fits: ProjectModule[];
  /** The other modules of the same files. */ others: ProjectModule[];
  /** The name in the field is in no file that the run reads. False as well when that is not known. */ missing: boolean;
  /** Where the module lies instead: a file that is not on the list. */ elsewhere?: string;
}

/** What the listed files offer for the field at `at`. For a simulation the tests come first, for a circuit what no other module has inside. */
export function topChoice(found: ProjectModules, descriptor: Partial<Descriptor>, at: TopPlace, name: string): TopChoice {
  const files = new Set([...filesAt(descriptor, at), ...found.included]), seen = new Set<string>();
  const here = found.modules.filter(module => files.has(module.file) && !seen.has(module.name) && seen.add(module.name));
  const fit = (module: ProjectModule) => ofTest(at) ? module.test : !module.test && module.ports > 0;
  // A proof has a module of its own around the circuit; the circuit alone comes after it.
  const last = (module: ProjectModule) => Number(module.used) * 2 + Number(at === "digitalVerification.formal.top" && module.name === descriptor.design?.top);
  const fits = here.filter(fit).sort((a, b) => last(a) - last(b));
  const missing = Boolean(name) && found.complete && !here.some(module => module.name === name);
  return { fits, others: here.filter(module => !fit(module)), missing, elsewhere: missing ? found.modules.find(module => module.name === name)?.file : undefined };
}

/** The modules in files that these settings do not name anywhere and that no other file brings in. Not those whose name a file of this run has as well. */
export function notUsed(found: ProjectModules, descriptor: Partial<Descriptor>, at: TopPlace): ProjectModule[] {
  const files = new Set([...filesAt(descriptor, at), ...found.included]), here = new Set(found.modules.filter(module => files.has(module.file)).map(module => module.name));
  const { formal, equivalence } = descriptor.digitalVerification ?? {}, checked = new Set([...formal?.sources ?? [], ...equivalence?.referenceSources ?? [], ...equivalence?.candidateSources ?? []].map(plain));
  return found.modules.filter(module => !files.has(module.file) && !checked.has(module.file) && !here.has(module.name));
}

/** The project settings with another module at the top, or null when there is no such place or nothing changes. */
export function withTop(descriptor: Descriptor, at: string, name: string): Descriptor | null {
  if (!isTopPlace(at) && !ALSO_SET.includes(at)) return null;
  const next = structuredClone(descriptor), keys = at.split("."), last = keys.pop()!;
  const place = keys.reduce<Record<string, unknown> | undefined>((inside, key) => inside?.[key] as Record<string, unknown> | undefined, next as unknown as Record<string, unknown>);
  if (!place || place[last] === name) return null;
  place[last] = name;
  return at === "design.top" ? forAnotherTop(next) : next;
}

const TOP_WORDS: Record<string, string> = { "design.top": "The design", "simulation.top": "The simulation", "digitalVerification.formal.top": "The proof" };
/** What begins with the module at this place, for a message: "The simulation starts with cpu_tb now." */
export const topWords = (at: string): string => TOP_WORDS[at] ?? (isFurtherTest(at) ? "The test" : "The comparison");

const waiting = new Map<string, Promise<ProjectModules | null>>();
/** The modules of a project, or null when they cannot be read: then nothing is offered and nothing is claimed. Fields that ask at the same time share one answer. */
export function projectModules(descriptorPath: string): Promise<ProjectModules | null> {
  const asked = waiting.get(descriptorPath);
  if (asked) return asked;
  const answer = Promise.resolve().then(() => api.projectModules(descriptorPath)).catch(() => null).finally(() => waiting.delete(descriptorPath));
  waiting.set(descriptorPath, answer);
  return answer;
}
