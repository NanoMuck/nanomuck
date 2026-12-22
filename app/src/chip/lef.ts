/** One cell of a LEF. `pins` are its power and its ground pin, when it has exactly one of each: more are not guessed at. */
export interface LefCell { cell: string; size?: [number, number]; pins?: [string, string] }

/** The cells (MACRO) of a LEF, for a block that is placed from this file. */
export function lefCells(text: string): LefCell[] {
  return [...text.matchAll(/^[ \t]*MACRO[ \t]+(\S+)\s*?$([\s\S]*?)^[ \t]*END[ \t]+\1\s*?$/gm)].map(([, cell, body]) => {
    const size = /^[ \t]*SIZE\s+([\d.]+)\s+BY\s+([\d.]+)\s*;/m.exec(body!);
    const pins = [...body!.matchAll(/^[ \t]*PIN[ \t]+(\S+)\s*?$([\s\S]*?)^[ \t]*END[ \t]+\1\s*?$/gm)];
    const supply = (use: string) => pins.filter(([, , pin]) => new RegExp(`^[ \\t]*USE\\s+${use}\\s*;`, "m").test(pin!)).map(([, name]) => name!);
    const [power, ground] = [supply("POWER"), supply("GROUND")];
    return { cell: cell!, ...(size ? { size: [Number(size[1]), Number(size[2])] as [number, number] } : {}), ...(power.length === 1 && ground.length === 1 ? { pins: [power[0]!, ground[0]!] as [string, string] } : {}) };
  });
}
