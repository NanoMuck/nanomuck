/** Reads a Magic layout (.mag). The file is only changed by its line numbers, so all that is not read here stays in it as it is. */
export interface Box { x1: number; y1: number; x2: number; y2: number }
export interface LayoutRect extends Box { line: number; layer: string }
/** A cell that is used in this one: its outline here, and its name. An array of it is one part. */
export interface LayoutPart extends Box { line: number; cell: string; name: string; count: number }
export interface MagicLayout {
  rectangles: LayoutRect[];
  layers: string[];
  parts: LayoutPart[];
  /** What stands in the file and is not drawn. */
  labels: number; slanted: number;
  /** The size of one unit in micrometres; null when the technology is not known here. */
  micrometres: number | null;
}

/** One unit of Magic without magscale, in micrometres: the lambda of the technology in the process kits. */
const LAMBDA: Record<string, number> = { sky130A: 0.01, gf180mcuD: 0.05, "ihp-sg13g2": 0.01 };
const NO_LAYER = ["labels", "properties", "end"];
/** The same box with its lower left corner first, as Magic writes it. */
export const ordered = <B extends Box>(box: B): B => ({ ...box, x1: Math.min(box.x1, box.x2), y1: Math.min(box.y1, box.y2), x2: Math.max(box.x1, box.x2), y2: Math.max(box.y1, box.y2) });

export function parseMagic(source: string): MagicLayout {
  const layout: MagicLayout = { rectangles: [], layers: [], parts: [], labels: 0, slanted: 0, micrometres: null };
  let layer = "", tech = "", scale = 1, part: { line: number; cell: string; name: string } | null = null, turn = [1, 0, 0, 0, 1, 0], array = [0, 0, 0, 0, 0, 0];
  source.split(/\r?\n/).forEach((text, line) => {
    const section = text.match(/^<<\s+(.+?)\s+>>$/);
    if (section) { part = null; layer = section[1]; if (!layout.layers.includes(layer) && !NO_LAYER.includes(layer)) layout.layers.push(layer); return; }
    const [word, ...rest] = text.trim().split(/\s+/), numbers = rest.map(Number), given = (count: number) => numbers.length >= count && numbers.slice(0, count).every(Number.isFinite);
    if (word === "use") { part = { line, cell: rest[0] ?? "", name: rest[1] ?? rest[0] ?? "" }; turn = [1, 0, 0, 0, 1, 0]; array = [0, 0, 0, 0, 0, 0]; }
    else if (part && word === "transform" && given(6)) turn = numbers;
    else if (part && word === "array" && given(6)) array = numbers;
    else if (part && word === "box" && given(4)) {
      // The box is the cell by itself. An array repeats it to the right and up, then all of it is turned and moved.
      const { cell, name } = part, across = Math.abs(array[1] - array[0]), up = Math.abs(array[4] - array[3]);
      const whole = [[numbers[0], numbers[1]], [numbers[2], numbers[3]]].flatMap(([x, y]) => [[x, y], [x + across * array[2], y + up * array[5]]]);
      const xs = whole.flatMap(([x]) => whole.map(([, y]) => turn[0] * x + turn[1] * y + turn[2])), ys = whole.flatMap(([x]) => whole.map(([, y]) => turn[3] * x + turn[4] * y + turn[5]));
      layout.parts.push({ line: part.line, cell, name, count: (across + 1) * (up + 1), x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) });
      part = null;
    }
    else if (!layer) { if (word === "tech") tech = rest[0]; else if (word === "magscale" && given(2) && numbers[1]) scale = numbers[0] / numbers[1]; }
    else if (word === "rlabel" || word === "flabel") layout.labels += 1;
    else if (word === "tri") layout.slanted += 1;
    else {
      const rect = text.match(/^rect\s+(-?\d+)\s+(-?\d+)\s+(-?\d+)\s+(-?\d+)$/);
      if (rect) layout.rectangles.push({ line, layer, x1: Number(rect[1]), y1: Number(rect[2]), x2: Number(rect[3]), y2: Number(rect[4]) });
    }
  });
  if (LAMBDA[tech]) layout.micrometres = LAMBDA[tech] * scale;
  return layout;
}

export const rectLine = (rect: Box) => `rect ${rect.x1} ${rect.y1} ${rect.x2} ${rect.y2}`;
/** The file with some lines changed; its line ends stay. */
export const withLines = (source: string, change: (lines: string[]) => void): string => {
  const lines = source.split(/\r?\n/); change(lines);
  return lines.join(source.includes("\r\n") ? "\r\n" : "\n");
};

/** Puts a new shape into the lines and returns its place. Magic writes the shapes first, then the parts, the labels and the end:
 *  the shape goes behind the others of its layer, and a new layer before the first part. */
export function addRectangle(lines: string[], layer: string, rect: Box): number {
  let section = lines.indexOf(`<< ${layer} >>`);
  if (section < 0) {
    const first = lines.findIndex((text) => /^use\s|^<<\s+(labels|properties|end)\s+>>/.test(text));
    section = first < 0 ? lines.length - (lines.at(-1) ? 0 : 1) : first;
    lines.splice(section, 0, `<< ${layer} >>`);
  }
  let place = section + 1;
  while (/^(rect|tri)\s/.test(lines[place] ?? "")) place += 1;
  lines.splice(place, 0, rectLine(rect));
  return place;
}

/** What a person should know about the parts and the rest of the file that is not drawn as shapes. */
export function aboutLayout({ parts, labels, slanted }: MagicLayout): string {
  const inside = parts.reduce((sum, part) => sum + part.count, 0), some = (count: number, one: string, more: string) => count ? [`${count} ${count === 1 ? one : more}`] : [];
  const left = [...some(slanted, "slanted shape", "slanted shapes"), ...some(labels, "label", "labels")];
  return [...some(inside, "part inside: its outline and name are drawn here. Open in native Magic to see and change it.", "parts inside: their outlines and names are drawn here. Open in native Magic to see and change them."),
    ...(left.length ? [`Not drawn here: ${left.join(" and ")}.`] : [])].join(" ");
}
