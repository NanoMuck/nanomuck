// =============================================================================
// ooo_prf.sv — physical register file, 64 x 32
//
// DFF-based (register array), one synchronous write port driven by the CDB,
// four asynchronous read ports:
//   1/2: rename-stage source operand capture (rs1/rs2 physical tags)
//   3  : commit-time CSR operand read (PRF[rRAT[rs1]] — retire view)
//   4  : commit-time trace/retire value read (PRF[pd_new of head])
//
// p0 is hardwired to zero: arch x0 maps to p0 forever (rd=x0 instructions
// never allocate, never update any RAT), so writes to tag 0 are suppressed
// and reads return 0. Each physical register is written exactly once per
// allocation lifetime (single CDB writer), so values captured at rename or
// snooped from the CDB are stable forever afterwards.
// =============================================================================
`include "ooo_defs.vh"

module ooo_prf (
  input  wire                  clk,
  input  wire                  resetn,

  // write port (CDB broadcast)
  input  wire                  we,
  input  wire [`PREG_W-1:0]    waddr,
  input  wire [31:0]           wdata,

  // read ports 1/2 — rename source capture
  input  wire [`PREG_W-1:0]    raddr1,
  input  wire [`PREG_W-1:0]    raddr2,
  output wire [31:0]           rdata1,
  output wire [31:0]           rdata2,

  // read port 3 — commit CSR operand (tag = rRAT[rs1])
  input  wire [`PREG_W-1:0]    raddr3,
  output wire [31:0]           rdata3,

  // read port 4 — commit trace value (tag = pd_new of committing instr)
  input  wire [`PREG_W-1:0]    raddr4,
  output wire [31:0]           rdata4
);

  logic [31:0] prf [0:`N_PREG-1];

  integer i;
  always_ff @(posedge clk or negedge resetn) begin
    if (!resetn) begin
      for (i = 0; i < `N_PREG; i = i + 1) prf[i] <= 32'd0;
    end else if (we && (waddr != `PREG_W'd0)) begin
      prf[waddr] <= wdata;
    end
  end

  // Asynchronous reads with p0 tie-off and same-cycle CDB write bypass
  // (a commit reading the value its own CDB broadcast is writing sees the
  // new data; rename capturing an operand whose CDB lands this cycle is
  // handled by the rename CDB bypass, this is belt-and-braces).
  assign rdata1 = (raddr1 == `PREG_W'd0)      ? 32'd0 :
                  (we && (waddr == raddr1))   ? wdata : prf[raddr1];
  assign rdata2 = (raddr2 == `PREG_W'd0)      ? 32'd0 :
                  (we && (waddr == raddr2))   ? wdata : prf[raddr2];
  assign rdata3 = (raddr3 == `PREG_W'd0)      ? 32'd0 :
                  (we && (waddr == raddr3))   ? wdata : prf[raddr3];
  assign rdata4 = (raddr4 == `PREG_W'd0)      ? 32'd0 :
                  (we && (waddr == raddr4))   ? wdata : prf[raddr4];

endmodule
