// =============================================================================
// ooo_defs.vh — shared macros for the out-of-order RV32IM core
// (include-file only; no packages per SPEC_OOO toolchain rules)
// =============================================================================
`ifndef OOO_DEFS_VH
`define OOO_DEFS_VH

// ---- structure sizes -------------------------------------------------------
`define PREG_W   6            // physical register index width (64 pregs)
`define N_PREG   64
`define ROB_W    5            // ROB index width (32 entries)
`define N_ROB    32
`define RS_W     3            // reservation-station index width (8 entries)
`define N_RS     8
`define STQ_W    3            // store-queue index width (8 entries)
`define N_STQ    8
`define GHR_W    8            // global history register width
`define N_PHT    256
`define N_BTB    64
`define RAS_W    3            // RAS pointer width (8 entries)
`define N_RAS    8

// ---- functional units ------------------------------------------------------
`define FU_ALU   2'd0         // integer ALU + branches + jumps
`define FU_MDU   2'd1         // mul/div
`define FU_LSU   2'd2         // loads (stores live in the STQ, never issued)

// ---- ALU op encoding (matches in-order core) --------------------------------
`define ALU_ADD  4'd0
`define ALU_SUB  4'd1
`define ALU_SLL  4'd2
`define ALU_SLT  4'd3
`define ALU_SLTU 4'd4
`define ALU_XOR  4'd5
`define ALU_SRL  4'd6
`define ALU_SRA  4'd7
`define ALU_OR   4'd8
`define ALU_AND  4'd9

// ---- ALU operand-A select ---------------------------------------------------
`define A_RS1    2'd0
`define A_PC     2'd1
`define A_ZERO   2'd2

// ---- ROB op_type ------------------------------------------------------------
`define RT_ALU    3'd0
`define RT_BRANCH 3'd1
`define RT_JAL    3'd2
`define RT_JALR   3'd3
`define RT_LOAD   3'd4
`define RT_STORE  3'd5
`define RT_CSR    3'd6
`define RT_MRET   3'd7

// ---- exception causes -------------------------------------------------------
`define EXC_NONE    4'd0
`define EXC_ILLEGAL 4'd2
`define EXC_EBREAK  4'd3
`define EXC_ECALL   4'd11

// ---- BTB entry types --------------------------------------------------------
`define BTB_BRANCH 2'd0
`define BTB_JAL    2'd1
`define BTB_JALR   2'd2       // jalr / return -> predicted via RAS top

// ---- circular ROB age test: is x strictly younger than b (head = h)? -------
// valid entries live in [h, tail); distance (x-h) mod 32 > (b-h) mod 32.
`define OOO_YOUNGER(x, b, h) (((x) - (h)) > ((b) - (h)))

`endif // OOO_DEFS_VH
