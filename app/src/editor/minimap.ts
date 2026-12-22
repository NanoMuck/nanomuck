/**
 * Minimap options for every editor. Monaco writes a "section header" into the minimap for each folding-marker region,
 * and its SystemVerilog grammar marks `module`, `function`, `begin` and others as regions: the first line of a module
 * appeared there in oversized letters. Headers of explicit `MARK:` comments stay.
 */
export const minimapOptions = (enabled: boolean) => ({ enabled, showRegionSectionHeaders: false });

/** What the kind of the file decides. A text to read always wraps and has no overview over its lines. In Verilog and VHDL a single ' belongs to a number ('1, 8'hFF) and never closes. */
export function editorOptionsFor(path: string, { wordWrap, minimap }: { wordWrap: boolean; minimap: boolean }) {
  const text = /\.(md|markdown|txt)$/i.test(path), hdl = /\.(v|vh|sv|svh|vhd|vhdl)$/i.test(path);
  return { minimap: minimapOptions(minimap && !text), wordWrap: wordWrap || text ? "on" as const : "off" as const,
    ...(hdl ? { autoClosingQuotes: "never" as const, autoSurround: "brackets" as const } : {}) };
}
