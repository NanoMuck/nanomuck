import { FILE_TYPES, type StarterKind, type StarterPlan } from "./projectStarter";
import { noTransistors } from "./transistors";

// The two texts of a project of one's own. The template brings a README and a GUIDE that speak about an example; these name the files
// that were really made. Names in ** ** are buttons, or words that the search finds (starterDocs.test.ts proves it).

/** What each file is for, in words for somebody who sees such a file for the first time. */
const WORDS: Partial<Record<StarterKind, string>> = {
  rtl: "the circuit, a small counter to begin with", verilog: "the circuit in the older Verilog", testbench: "the test: it gives the circuit its inputs and checks what comes out",
  sdc: "the clock, for the chip build", spice: "the circuit as a text for the simulator, a resistor and a capacitor to begin with", schematic: "the drawing of the circuit, empty at first",
  layout: "the drawing of the chip layers, empty at first", reference: "the circuit that the drawing is compared with, empty at first", process: "the films, materials and masks of your process", notes: "your own notes and plan",
};

export interface StarterText { path: "README.md" | "GUIDE.md"; content: string }
type Files = StarterPlan["files"];

const table = (files: Files) => files.map(file => {
  const words = file.kind && (WORDS[file.kind] ?? FILE_TYPES.find(type => type.kind === file.kind)?.label);
  return `| \`${file.path}\` | ${words ?? "a file of the project"} |`;
});

/** The first steps for what is in the project; a part that is not there is not spoken of. */
function steps(files: Files, settings: StarterPlan["settings"]): string[] {
  const path = (kind: StarterKind) => files.find(file => file.kind === kind)?.path, found: string[] = [];
  const circuit = path("rtl") ?? path("verilog"), bench = path("testbench"), spice = path("spice"), sheet = path("schematic"), drawing = path("layout"), reference = path("reference"), process = path("process");
  if (circuit) found.push(`Open \`${circuit}\`. It is a small counter that works. Change it bit by bit, or put your own circuit in its place.`);
  if (circuit && bench) found.push(
    `Press **Run simulation** (F5). The test in \`${bench}\` runs, and the waveform opens. What the test found stands in **Problems**.`,
    `When you add an input or an output to the circuit, add it to \`${bench}\` as well, and write there what has to come out.`);
  if (circuit && settings.asic) found.push(`When the simulation passes, follow the big button at the top: **Check the code**, **Check the timing** (seconds, before any layout), then **Build chip**. The clock stands in **Project settings**${path("sdc") ? ` and in \`${path("sdc")}\`` : ""}.`);
  if (spice) found.push(
    `Open \`${spice}\`. It is a resistor of 1 kΩ and a capacitor of 1 µF. Press **Run SPICE**: the curves of \`v(in)\` and \`v(out)\` open.`,
    `Change the value of \`R1\`, save, and press **Run SPICE** again. The curve gets slower or faster.`);
  const fets = noTransistors(settings.analog?.pdk) === null;
  if (sheet) found.push(`\`${sheet}\` is an empty sheet. Open it and choose the parts above it: ${fets ? "R, C, V, GND, NMOS and PMOS" : "R, C, V and GND"}. For ${fets ? "any other part" : "transistors and other parts"} search for **Open xschem**. ${spice ? `Until you choose it in **Project settings**, the simulation uses \`${spice}\`.` : "Then choose it in **Project settings**."}`);
  if (drawing) found.push(`Search for **Draw in Magic** and draw the layers in \`${drawing}\`.`);
  if (drawing && reference) found.push(`Write the parts of the drawing into \`${reference}\`. Then press **Check the layout**: it looks for broken rules and compares the drawing with the circuit. An empty drawing never passes.`);
  if (process) found.push(`Search for **Microfabrication process**. It reads \`${process}\`: fill in the films and the values of your lab. What is not known yet says so.`);
  const software = files.filter(file => ["python", "c", "cpp", "assembly", "cmake"].includes(file.kind ?? ""));
  if (software.length) found.push(`${software.map(file => `\`${file.path}\``).join(", ")} ${software.length === 1 ? "is a program" : "are programs"} for a computer, not a part of the chip. Search for **New terminal** to run ${software.length === 1 ? "it" : "them"}.${path("platformGuide") ? ` \`${path("platformGuide")}\` says how.` : ""}`);
  if (!found.length) found.push("Press the plus sign above the file list (**Add files**) and choose what you want to make: a circuit, a test, a drawing or a SPICE netlist.", "Say in **Project settings** which file is the circuit and which is the test.");
  return found;
}

/** README and GUIDE of a project that was made from the form with these files. */
export function starterDocs(name: string, { files, settings }: Pick<StarterPlan, "files" | "settings">): StarterText[] {
  const title = name.trim().replace(/\s+/g, " ").replace(/([\\`*_[\]<>#|])/g, "\\$1");
  const holds = files.length ? ["| File | What it is |", "| --- | --- |", ...table(files)] : ["There are no files yet besides these two texts and the settings file, whose name ends in `.nanomuck`."];
  return [
    { path: "README.md", content: [`# ${title}`, "", "Write here in one sentence what this project is.", "", "## Files", "", ...holds, "", "[GUIDE.md](GUIDE.md) names the first steps. You can change or delete both texts.", ""].join("\n") },
    { path: "GUIDE.md", content: [`# First steps in ${title}`, "", ...steps(files, settings).map((step, index) => `${index + 1}. ${step}`), "", "The big button at the top always names the next step. Ctrl+Shift+P opens the search. **Learn the IDE** shows the window part by part.", ""].join("\n") },
  ];
}
