// RTL bodies for the purely combinational reference chips, used by the SystemVerilog export
// (docs/NAND_COURSE_ARCHITECTURE.md section 9: "expanded from a small RTL template table for the
// pure-combinational ones or refused with a clear error"). The port list of each module is generated
// from the chip's pins, so only the statements are written here. Written independently of the
// TypeScript behaviour in chips/*.ts; the tests evaluate these statements and compare.

export const SV_COMBINATIONAL_TEMPLATES: Readonly<Record<string, readonly string[]>> = {
  Not: ["assign out = ~in;"],
  And: ["assign out = a & b;"],
  Or: ["assign out = a | b;"],
  Xor: ["assign out = a ^ b;"],
  Mux: ["assign out = sel ? b : a;"],
  DMux: [
    "assign a = sel ? 1'b0 : in;",
    "assign b = sel ? in : 1'b0;",
  ],
  Not16: ["assign out = ~in;"],
  And16: ["assign out = a & b;"],
  Or16: ["assign out = a | b;"],
  Mux16: ["assign out = sel ? b : a;"],
  Or8Way: ["assign out = |in;"],
  Mux4Way16: ["assign out = sel[1] ? (sel[0] ? d : c) : (sel[0] ? b : a);"],
  Mux8Way16: [
    "assign out = sel[2] ? (sel[1] ? (sel[0] ? h : g) : (sel[0] ? f : e))",
    "                    : (sel[1] ? (sel[0] ? d : c) : (sel[0] ? b : a));",
  ],
  DMux4Way: [
    "assign a = (sel == 2'd0) ? in : 1'b0;",
    "assign b = (sel == 2'd1) ? in : 1'b0;",
    "assign c = (sel == 2'd2) ? in : 1'b0;",
    "assign d = (sel == 2'd3) ? in : 1'b0;",
  ],
  DMux8Way: [
    "assign a = (sel == 3'd0) ? in : 1'b0;",
    "assign b = (sel == 3'd1) ? in : 1'b0;",
    "assign c = (sel == 3'd2) ? in : 1'b0;",
    "assign d = (sel == 3'd3) ? in : 1'b0;",
    "assign e = (sel == 3'd4) ? in : 1'b0;",
    "assign f = (sel == 3'd5) ? in : 1'b0;",
    "assign g = (sel == 3'd6) ? in : 1'b0;",
    "assign h = (sel == 3'd7) ? in : 1'b0;",
  ],
  HalfAdder: [
    "assign sum = a ^ b;",
    "assign carry = a & b;",
  ],
  FullAdder: [
    "assign sum = a ^ b ^ c;",
    "assign carry = (a & b) | (a & c) | (b & c);",
  ],
  Add16: ["assign out = a + b;"],
  Inc16: ["assign out = in + 16'h0001;"],
  ALU: [
    "wire [15:0] x1 = zx ? 16'h0000 : x;",
    "wire [15:0] x2 = nx ? ~x1 : x1;",
    "wire [15:0] y1 = zy ? 16'h0000 : y;",
    "wire [15:0] y2 = ny ? ~y1 : y1;",
    "wire [15:0] r = f ? (x2 + y2) : (x2 & y2);",
    "assign out = no ? ~r : r;",
    "assign zr = (out == 16'h0000);",
    "assign ng = out[15];",
  ],
};

/** Words that cannot be used as SystemVerilog identifiers (IEEE 1800-2017 annex B). */
export const SV_KEYWORDS: ReadonlySet<string> = new Set((
  "accept_on alias always always_comb always_ff always_latch and assert assign assume automatic before begin bind bins binsof bit break "
  + "buf bufif0 bufif1 byte case casex casez cell chandle checker class clocking cmos config const constraint context continue cover "
  + "covergroup coverpoint cross deassign default defparam design disable dist do edge else end endcase endchecker endclass endclocking "
  + "endconfig endfunction endgenerate endgroup endinterface endmodule endpackage endprimitive endprogram endproperty endsequence endspecify "
  + "endtable endtask enum event eventually expect export extends extern final first_match for force foreach forever fork forkjoin function "
  + "generate genvar global highz0 highz1 if iff ifnone ignore_bins illegal_bins implements implies import incdir include initial inout input "
  + "inside instance int integer interconnect interface intersect join join_any join_none large let liblist library local localparam logic "
  + "longint macromodule matches medium modport module nand negedge nettype new nexttime nmos nor noshowcancelled not notif0 notif1 null or "
  + "output package packed parameter pmos posedge primitive priority program property protected pull0 pull1 pulldown pullup "
  + "pulsestyle_ondetect pulsestyle_onevent pure rand randc randcase randsequence rcmos real realtime ref reg reject_on release repeat "
  + "restrict return rnmos rpmos rtran rtranif0 rtranif1 s_always s_eventually s_nexttime s_until s_until_with scalared sequence shortint "
  + "shortreal showcancelled signed small soft solve specify specparam static string strong strong0 strong1 struct super supply0 supply1 "
  + "sync_accept_on sync_reject_on table tagged task this throughout time timeprecision timeunit tran tranif0 tranif1 tri tri0 tri1 triand "
  + "trior trireg type typedef union unique unique0 unsigned until until_with untyped use uwire var vectored virtual void wait wait_order "
  + "wand weak weak0 weak1 while wildcard wire with within wor xnor xor"
).split(/\s+/));
