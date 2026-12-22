// =============================================================================
// ooo_csr.sv — Machine-mode CSR file + trap state for the OoO core
//
// Adapted from rtl/inorder/rv32_csr.sv. The difference is WHERE the
// interface is driven from: in the OoO core, CSR instructions are
// serializing and execute entirely AT COMMIT (SPEC_OOO §8, "simpler
// allowed implementation"): when a CSR op reaches the ROB head, ooo_rob
// reads the operand from the retire view (PRF[rRAT[rs1]]), presents this
// port for one cycle, the OLD value (combinational rdata) is broadcast on
// the CDB to the instruction's pd_new, and the write side effect (if any)
// commits at that same clock edge. Traps (ecall/ebreak/illegal) and MRET
// also take effect only at commit, keeping all exceptions precise.
//
// Implemented CSRs (unchanged contract):
//   0x300 mstatus (MIE/MPIE/MPP)   0x305 mtvec    0x341 mepc   0x342 mcause
//   0xB00/0xB80 mcycle(h)          0xB02/0xB82 minstret(h)     + RO mirrors
// =============================================================================
module ooo_csr (
  input  wire        clk,
  input  wire        resetn,

  // CSR op interface (driven at commit of the CSR instruction)
  input  wire [11:0] addr,
  input  wire [31:0] wdata,       // rs1 value or zero-extended uimm
  input  wire [1:0]  op,          // funct3[1:0]: 01=CSRRW 10=CSRRS 11=CSRRC
  input  wire        we,
  output reg  [31:0] rdata,       // combinational read (old value)

  // trap / mret interface (driven at commit)
  input  wire        trap_en,
  input  wire [31:0] trap_pc,
  input  wire [31:0] trap_cause,
  input  wire        mret_en,
  output wire [31:0] mtvec_o,
  output wire [31:0] mepc_o,

  // retired-instruction pulse (non-trapping commits)
  input  wire        instret_inc
);

  localparam [1:0] CSR_RW = 2'b01;
  localparam [1:0] CSR_RS = 2'b10;

  logic        mie, mpie;
  logic [1:0]  mpp;
  logic [31:0] mtvec, mepc, mcause;
  logic [63:0] mcycle, minstret;

  assign mtvec_o = mtvec;
  assign mepc_o  = mepc;

  always @* begin
    case (addr)
      12'h300:  rdata = {19'd0, mpp, 3'd0, mpie, 3'd0, mie, 3'd0};
      12'h305:  rdata = mtvec;
      12'h341:  rdata = mepc;
      12'h342:  rdata = mcause;
      12'hB00, 12'hC00: rdata = mcycle[31:0];
      12'hB80, 12'hC80: rdata = mcycle[63:32];
      12'hB02, 12'hC02: rdata = minstret[31:0];
      12'hB82, 12'hC82: rdata = minstret[63:32];
      default:  rdata = 32'd0;
    endcase
  end

  wire [31:0] write_val = (op == CSR_RW) ? wdata          :
                          (op == CSR_RS) ? (rdata | wdata) :
                                           (rdata & ~wdata);

  always_ff @(posedge clk or negedge resetn) begin
    if (!resetn) begin
      mie      <= 1'b0;
      mpie     <= 1'b0;
      mpp      <= 2'b11;
      mtvec    <= 32'd0;
      mepc     <= 32'd0;
      mcause   <= 32'd0;
      mcycle   <= 64'd0;
      minstret <= 64'd0;
    end else begin
      mcycle <= mcycle + 64'd1;
      if (instret_inc) minstret <= minstret + 64'd1;

      if (we) begin
        case (addr)
          12'h300: begin
            mie  <= write_val[3];
            mpie <= write_val[7];
            mpp  <= write_val[12:11];
          end
          12'h305: mtvec   <= {write_val[31:2], 2'b00};
          12'h341: mepc    <= {write_val[31:2], 2'b00};
          12'h342: mcause  <= write_val;
          12'hB00: mcycle[31:0]   <= write_val;
          12'hB02: minstret[31:0] <= write_val;
          default: ;
        endcase
      end

      if (trap_en) begin
        mepc   <= trap_pc;
        mcause <= trap_cause;
        mpie   <= mie;
        mie    <= 1'b0;
        mpp    <= 2'b11;
      end

      if (mret_en) begin
        mie  <= mpie;
        mpie <= 1'b1;
        mpp  <= 2'b11;
      end
    end
  end

endmodule
