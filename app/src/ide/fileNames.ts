/** The rules for names of files, folders, projects and modules. The service keeps the same rule for the names of projects
 * (daemon/nanomuckd/models.py). The saved views of the waveform viewer repair their names silently and keep their own rule. */

/** Names that Windows keeps for devices, alone or before a point. */
const DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?=\.|$)/i;

/** Why Windows cannot use one name (one part of a path), or null. */
export function windowsNameProblem(name: string): string | null {
  const device = DEVICE.exec(name)?.[1];
  if (device) return `Windows keeps the name ${device} for itself. Choose another name.`;
  if (/[<>:"|?*\x00-\x1f]/.test(name)) return 'The name contains characters Windows does not allow: < > : " | ? *';
  if (/[ .]$/.test(name)) return "Do not end the name with a space or a dot.";
  return null;
}

const words = (text: string) => new Set(text.split(" "));
const VERILOG = words("always and assign automatic begin buf bufif0 bufif1 case casex casez cell cmos config deassign default defparam design disable edge else end endcase endconfig endfunction endgenerate endmodule endprimitive endspecify endtable endtask event for force forever fork function generate genvar highz0 highz1 if ifnone incdir include initial inout input instance integer join large liblist library localparam macromodule medium module nand negedge nmos nor noshowcancelled not notif0 notif1 or output parameter pmos posedge primitive pull0 pull1 pulldown pullup pulsestyle_ondetect pulsestyle_onevent rcmos real realtime reg release repeat rnmos rpmos rtran rtranif0 rtranif1 scalared showcancelled signed small specify specparam strong0 strong1 supply0 supply1 table task time tran tranif0 tranif1 tri tri0 tri1 triand trior trireg unsigned use uwire vectored wait wand weak0 weak1 while wire wor xnor xor "
  + "accept_on alias always_comb always_ff always_latch assert assume before bind bins binsof bit break byte chandle checker class clocking const constraint context continue cover covergroup coverpoint cross dist do endchecker endclass endclocking endgroup endinterface endpackage endprogram endproperty endsequence enum eventually expect export extends extern final first_match foreach forkjoin global iff ignore_bins illegal_bins implements implies import inside int interconnect interface intersect join_any join_none let local logic longint matches modport nettype new nexttime null package packed priority program property protected pure rand randc randcase randsequence ref reject_on restrict return s_always s_eventually s_nexttime s_until s_until_with sequence shortint shortreal soft solve static string strong struct super sync_accept_on sync_reject_on tagged this throughout timeprecision timeunit type typedef union unique unique0 until until_with untyped var virtual void wait_order weak wildcard with within");
const VHDL = words("abs access after alias all and architecture array assert attribute begin block body buffer bus case component configuration constant disconnect downto else elsif end entity exit file for function generate generic group guarded if impure in inertial inout is label library linkage literal loop map mod nand new next nor not null of on open or others out package port postponed procedure process protected pure range record register reject rem report return rol ror select severity shared signal sla sll sra srl subtype then to transport type unaffected units until use variable wait when while with xnor xor");

/** Why a module cannot have this name, or null. VHDL does not tell capital letters apart, Verilog does. */
export function hdlNameProblem(name: string, language: "verilog" | "vhdl" = "verilog"): string | null {
  return (language === "vhdl" ? VHDL.has(name.toLowerCase()) : VERILOG.has(name)) ? `'${name}' is a word of the language. Choose another name.` : null;
}

/** The name with one of `endings`. A right one stays, a `known` other one gives way to the first, and anything else behind a point is a part of the name. */
export function withEnding(name: string, endings: readonly string[], known: readonly string[] = []): string {
  const ends = (list: readonly string[]) => [...list].sort((a, b) => b.length - a.length).find(ending => ending && name.toLowerCase().endsWith(ending.toLowerCase()) && name.length > ending.length);
  if (!endings[0] || ends(endings)) return name;
  const wrong = ends(known);
  return (wrong ? name.slice(0, -wrong.length) : name) + endings[0];
}
