/**
 * Minimap options for every editor. Monaco writes a "section header" into the minimap for each folding-marker region,
 * and its SystemVerilog grammar marks `module`, `function`, `begin` and others as regions: the first line of a module
 * appeared there in oversized letters. Headers of explicit `MARK:` comments stay.
 */
export const minimapOptions = (enabled: boolean) => ({ enabled, showRegionSectionHeaders: false });
