// =============================================================================
// ooo_decode.sv — RV32IM + Zicsr decode (combinational decoder + bundle reg)
//
// Consumes the F2 bundle from ooo_fetch, produces the renamed-instruction
// bundle for ooo_rename (registered; one instruction in flight here).
//
// Decode tables are adapted from the verified in-order core (rv32_core.sv).
// Additional OoO duties:
//   * Non-BTB JAL is resolved STATICALLY here (immediate known): the fetch
//     is redirected (dec_red_*) and the bundle's prediction is patched to
//     "taken, pc+imm" so EX sees a correct prediction and does not reflush.
//   * Classifies: FU, ROB op_type, exception cause, RAS call/ret events,
//     and whether the instruction needs an RS entry / STQ entry / neither
//     (serializing instructions: CSR ops, MRET, ECALL/EBREAK/illegal — they
//     get a ROB entry only and execute/trap at commit; FENCE is a NOP).
//   * rd=x0 destinations: rd_valid=0 -> no preg allocation, writes dropped
//     (fixed-dummy choice documented in SPEC_OOO §3; RATs never map x0).
// =============================================================================
`include "ooo_defs.vh"

module ooo_decode (
  input  wire        clk,
  input  wire        resetn,

  // F2 bundle from fetch
  input  wire        f2_valid,
  input  wire [31:0] f2_pc,
  input  wire [31:0] f2_instr,
  input  wire        f2_pred_taken,
  input  wire [31:0] f2_pred_target,
  input  wire [`GHR_W-1:0] f2_ghr_snap,
  input  wire        f2_btb_hit,
  input  wire [1:0]  f2_btb_type,
  output wire        dec_ready,        // consuming F2 this cycle

  // static JAL redirect (BTB miss)
  output wire        dec_red_valid,
  output wire [31:0] dec_red_target,

  // downstream flush (mispredict / trap) kills the decode bundle
  input  wire        flush,

  // decoded bundle to rename
  output reg         d_valid,
  output reg  [31:0] d_pc,
  output reg  [1:0]  d_fu,
  output reg  [3:0]  d_alu_op,
  output reg  [2:0]  d_f3,
  output reg  [1:0]  d_a_sel,
  output reg         d_b_imm,          // ALU operand B = immediate
  output reg         d_uses_rs1,
  output reg         d_uses_rs2,
  output reg  [4:0]  d_rs1,
  output reg  [4:0]  d_rs2,
  output reg  [4:0]  d_rd,
  output reg         d_rd_valid,       // writes a real (non-x0) destination
  output reg  [31:0] d_imm,
  output reg  [2:0]  d_op_type,        // ROB op_type
  output reg  [3:0]  d_exc,
  output reg         d_pred_taken,
  output reg  [31:0] d_pred_target,
  output reg  [`GHR_W-1:0] d_ghr_snap,
  output reg         d_is_call,        // RAS push at rename
  output reg         d_is_ret,         // RAS pop at rename
  output reg         d_need_rs,
  output reg         d_need_stq,
  output reg  [11:0] d_csr_addr,

  input  wire        ren_ready         // rename consumes the bundle this cycle
);

  assign dec_ready = !d_valid || ren_ready;

  // ------------------------------------------------------------------
  // Combinational decode of the F2 instruction
  // ------------------------------------------------------------------
  wire [6:0] opcode = f2_instr[6:0];
  wire [2:0] funct3 = f2_instr[14:12];
  wire [6:0] funct7 = f2_instr[31:25];
  wire [4:0] rs1    = f2_instr[19:15];
  wire [4:0] rs2    = f2_instr[24:20];
  wire [4:0] rd     = f2_instr[11:7];
  wire [11:0] imm12 = f2_instr[31:20];

  wire [31:0] imm_i = {{20{f2_instr[31]}}, f2_instr[31:20]};
  wire [31:0] imm_s = {{20{f2_instr[31]}}, f2_instr[31:25], f2_instr[11:7]};
  wire [31:0] imm_b = {{19{f2_instr[31]}}, f2_instr[31], f2_instr[7],
                       f2_instr[30:25], f2_instr[11:8], 1'b0};
  wire [31:0] imm_u = {f2_instr[31:12], 12'd0};
  wire [31:0] imm_j = {{11{f2_instr[31]}}, f2_instr[31], f2_instr[19:12],
                       f2_instr[20], f2_instr[30:21], 1'b0};

  localparam [6:0] OP_LUI     = 7'b0110111;
  localparam [6:0] OP_AUIPC   = 7'b0010111;
  localparam [6:0] OP_JAL     = 7'b1101111;
  localparam [6:0] OP_JALR    = 7'b1100111;
  localparam [6:0] OP_BRANCH  = 7'b1100011;
  localparam [6:0] OP_LOAD    = 7'b0000011;
  localparam [6:0] OP_STORE   = 7'b0100011;
  localparam [6:0] OP_OPIMM   = 7'b0010011;
  localparam [6:0] OP_OP      = 7'b0110011;
  localparam [6:0] OP_MISCMEM = 7'b0001111;
  localparam [6:0] OP_SYSTEM  = 7'b1110011;

  // CSR legality (mirrors in-order core)
  wire csr_known =
      (imm12 == 12'h300) || (imm12 == 12'h305) ||
      (imm12 == 12'h341) || (imm12 == 12'h342) ||
      (imm12 == 12'hB00) || (imm12 == 12'hB02) ||
      (imm12 == 12'hB80) || (imm12 == 12'hB82) ||
      (imm12 == 12'hC00) || (imm12 == 12'hC02) ||
      (imm12 == 12'hC80) || (imm12 == 12'hC82);
  wire csr_ro =
      (imm12 == 12'hB80) || (imm12 == 12'hB82) ||
      (imm12 == 12'hC00) || (imm12 == 12'hC02) ||
      (imm12 == 12'hC80) || (imm12 == 12'hC82);
  wire csr_will_write = (funct3[1:0] == 2'b01) || (rs1 != 5'd0);

  logic        c_reg_write, c_is_branch, c_is_jal, c_is_jalr;
  logic        c_is_load, c_is_store, c_is_mdu, c_is_csr;
  logic        c_is_mret, c_illegal;
  logic        c_uses_rs1, c_uses_rs2, c_b_imm;
  logic [1:0]  c_a_sel;
  logic [3:0]  c_alu_op;
  logic [31:0] c_imm;

  always @* begin
    c_reg_write = 1'b0;
    c_is_branch = 1'b0;
    c_is_jal    = 1'b0;
    c_is_jalr   = 1'b0;
    c_is_load   = 1'b0;
    c_is_store  = 1'b0;
    c_is_mdu    = 1'b0;
    c_is_csr    = 1'b0;
    c_is_mret   = 1'b0;
    c_illegal   = 1'b0;
    c_uses_rs1  = 1'b0;
    c_uses_rs2  = 1'b0;
    c_b_imm     = 1'b0;
    c_a_sel     = `A_RS1;
    c_alu_op    = `ALU_ADD;
    c_imm       = imm_i;

    case (opcode)
      OP_LUI: begin
        c_reg_write = 1'b1;
        c_a_sel     = `A_ZERO;
        c_b_imm     = 1'b1;
        c_alu_op    = `ALU_ADD;
        c_imm       = imm_u;
      end

      OP_AUIPC: begin
        c_reg_write = 1'b1;
        c_a_sel     = `A_PC;
        c_b_imm     = 1'b1;
        c_alu_op    = `ALU_ADD;
        c_imm       = imm_u;
      end

      OP_JAL: begin
        c_reg_write = 1'b1;              // rd = PC+4
        c_is_jal    = 1'b1;
        c_imm       = imm_j;
      end

      OP_JALR: begin
        if (funct3 == 3'b000) begin
          c_reg_write = 1'b1;            // rd = PC+4
          c_is_jalr   = 1'b1;
          c_uses_rs1  = 1'b1;
          c_imm       = imm_i;
        end else c_illegal = 1'b1;
      end

      OP_BRANCH: begin
        c_is_branch = 1'b1;
        c_uses_rs1  = 1'b1;
        c_uses_rs2  = 1'b1;
        c_imm       = imm_b;
        case (funct3)
          3'b000, 3'b001, 3'b100, 3'b101, 3'b110, 3'b111: ;
          default: c_illegal = 1'b1;
        endcase
      end

      OP_LOAD: begin
        c_uses_rs1 = 1'b1;
        c_imm      = imm_i;
        case (funct3)
          3'b000, 3'b001, 3'b010, 3'b100, 3'b101: begin
            c_is_load   = 1'b1;
            c_reg_write = 1'b1;
          end
          default: c_illegal = 1'b1;
        endcase
      end

      OP_STORE: begin
        c_uses_rs1 = 1'b1;
        c_uses_rs2 = 1'b1;               // rs2 = store data
        c_imm      = imm_s;
        case (funct3)
          3'b000, 3'b001, 3'b010: c_is_store = 1'b1;
          default: c_illegal = 1'b1;
        endcase
      end

      OP_OPIMM: begin
        c_reg_write = 1'b1;
        c_uses_rs1  = 1'b1;
        c_b_imm     = 1'b1;
        c_imm       = imm_i;
        case (funct3)
          3'b000: c_alu_op = `ALU_ADD;
          3'b001: begin
            if (funct7 == 7'b0000000) c_alu_op = `ALU_SLL;
            else c_illegal = 1'b1;
          end
          3'b010: c_alu_op = `ALU_SLT;
          3'b011: c_alu_op = `ALU_SLTU;
          3'b100: c_alu_op = `ALU_XOR;
          3'b101: begin
            if (funct7 == 7'b0000000)      c_alu_op = `ALU_SRL;
            else if (funct7 == 7'b0100000) c_alu_op = `ALU_SRA;
            else c_illegal = 1'b1;
          end
          3'b110: c_alu_op = `ALU_OR;
          default: c_alu_op = `ALU_AND;
        endcase
      end

      OP_OP: begin
        c_uses_rs1 = 1'b1;
        c_uses_rs2 = 1'b1;
        case (funct7)
          7'b0000000: begin
            c_reg_write = 1'b1;
            case (funct3)
              3'b000: c_alu_op = `ALU_ADD;
              3'b001: c_alu_op = `ALU_SLL;
              3'b010: c_alu_op = `ALU_SLT;
              3'b011: c_alu_op = `ALU_SLTU;
              3'b100: c_alu_op = `ALU_XOR;
              3'b101: c_alu_op = `ALU_SRL;
              3'b110: c_alu_op = `ALU_OR;
              default: c_alu_op = `ALU_AND;
            endcase
          end
          7'b0100000: begin
            if (funct3 == 3'b000) begin
              c_reg_write = 1'b1;
              c_alu_op    = `ALU_SUB;
            end else if (funct3 == 3'b101) begin
              c_reg_write = 1'b1;
              c_alu_op    = `ALU_SRA;
            end else c_illegal = 1'b1;
          end
          7'b0000001: begin                 // RV32M
            c_reg_write = 1'b1;
            c_is_mdu    = 1'b1;
          end
          default: c_illegal = 1'b1;
        endcase
      end

      OP_MISCMEM: ;                       // FENCE / FENCE.I: plain NOP

      OP_SYSTEM: begin
        if (funct3 == 3'b000) begin
          if (imm12 == 12'h302) begin
            c_is_mret = 1'b1;
          end else if ((imm12 == 12'h000) || (imm12 == 12'h001)) begin
            // ECALL / EBREAK: trap at commit, no destination
            c_illegal = 1'b0;             // flagged via d_exc below
          end else c_illegal = 1'b1;
        end else if (funct3 != 3'b100) begin
          c_is_csr    = 1'b1;
          c_reg_write = 1'b1;             // rd = old CSR value
          c_uses_rs1  = ~funct3[2];       // reg forms read rs1
          if (!csr_known)                     c_illegal = 1'b1;
          else if (csr_ro && csr_will_write)  c_illegal = 1'b1;
        end else c_illegal = 1'b1;
      end

      default: c_illegal = 1'b1;
    endcase
  end

  // exception cause
  wire is_ecall  = (opcode == OP_SYSTEM) && (funct3 == 3'b000) && (imm12 == 12'h000);
  wire is_ebreak = (opcode == OP_SYSTEM) && (funct3 == 3'b000) && (imm12 == 12'h001);
  wire [3:0] c_exc = is_ecall  ? `EXC_ECALL  :
                     is_ebreak ? `EXC_EBREAK :
                     c_illegal ? `EXC_ILLEGAL : `EXC_NONE;

  // FU select
  wire [1:0] c_fu = c_is_mdu  ? `FU_MDU  :
                    c_is_load ? `FU_LSU  : `FU_ALU;

  // ROB op_type
  wire [2:0] c_op_type = c_is_branch ? `RT_BRANCH :
                         c_is_jal    ? `RT_JAL    :
                         c_is_jalr   ? `RT_JALR   :
                         c_is_load   ? `RT_LOAD   :
                         c_is_store  ? `RT_STORE  :
                         c_is_csr    ? `RT_CSR    :
                         c_is_mret   ? `RT_MRET   : `RT_ALU;

  // serializing / ROB-only classes never enter an RS
  wire c_serial = c_is_csr || c_is_mret || (c_exc != `EXC_NONE);
  wire c_need_rs  = !c_serial && !c_is_store;
  wire c_need_stq = !c_serial && c_is_store;

  wire c_rd_valid = c_reg_write && (rd != 5'd0) && (c_exc == `EXC_NONE);

  // RAS events (rename applies them)
  wire c_is_call = (c_is_jal || c_is_jalr) && ((rd == 5'd1) || (rd == 5'd5)) &&
                   (c_exc == `EXC_NONE);
  wire c_is_ret  = c_is_jalr && !c_is_call && ((rs1 == 5'd1) || (rs1 == 5'd5)) &&
                   (c_exc == `EXC_NONE);

  // ------------------------------------------------------------------
  // Static JAL redirect (BTB miss): known target, no need to wait for EX
  // ------------------------------------------------------------------
  wire [31:0] jal_target = f2_pc + imm_j;
  assign dec_red_valid  = f2_valid && dec_ready && !flush &&
                          c_is_jal && !c_illegal && !f2_pred_taken;
  assign dec_red_target = jal_target;

  // ------------------------------------------------------------------
  // Decode pipeline register
  // ------------------------------------------------------------------
  always_ff @(posedge clk or negedge resetn) begin
    if (!resetn) begin
      d_valid      <= 1'b0;
      d_pc         <= 32'd0;
      d_fu         <= `FU_ALU;
      d_alu_op     <= `ALU_ADD;
      d_f3         <= 3'd0;
      d_a_sel      <= `A_RS1;
      d_b_imm      <= 1'b0;
      d_uses_rs1   <= 1'b0;
      d_uses_rs2   <= 1'b0;
      d_rs1        <= 5'd0;
      d_rs2        <= 5'd0;
      d_rd         <= 5'd0;
      d_rd_valid   <= 1'b0;
      d_imm        <= 32'd0;
      d_op_type    <= `RT_ALU;
      d_exc        <= `EXC_NONE;
      d_pred_taken <= 1'b0;
      d_pred_target<= 32'd0;
      d_ghr_snap   <= {`GHR_W{1'b0}};
      d_is_call    <= 1'b0;
      d_is_ret     <= 1'b0;
      d_need_rs    <= 1'b0;
      d_need_stq   <= 1'b0;
      d_csr_addr   <= 12'd0;
    end else if (flush) begin
      d_valid <= 1'b0;
    end else if (dec_ready) begin
      d_valid      <= f2_valid;
      d_pc         <= f2_pc;
      d_fu         <= c_fu;
      d_alu_op     <= c_alu_op;
      d_f3         <= funct3;
      d_a_sel      <= c_a_sel;
      d_b_imm      <= c_b_imm;
      d_uses_rs1   <= c_uses_rs1;
      d_uses_rs2   <= c_uses_rs2;
      d_rs1        <= rs1;
      d_rs2        <= rs2;
      d_rd         <= rd;
      d_rd_valid   <= c_rd_valid;
      d_imm        <= c_imm;
      d_op_type    <= c_op_type;
      d_exc        <= c_exc;
      // a statically redirected JAL is now "predicted taken, pc+imm"
      d_pred_taken <= dec_red_valid ? 1'b1        : f2_pred_taken;
      d_pred_target<= dec_red_valid ? jal_target  : f2_pred_target;
      d_ghr_snap   <= f2_ghr_snap;
      d_is_call    <= c_is_call;
      d_is_ret     <= c_is_ret;
      d_need_rs    <= c_need_rs;
      d_need_stq   <= c_need_stq;
      d_csr_addr   <= imm12;
    end
  end

endmodule
