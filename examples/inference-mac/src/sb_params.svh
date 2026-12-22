// sb_params.svh: defaults and elaboration-time checks shared by the quantised inference lab's RTL.
//
// Every value can be overridden on the command line (-DSB_DATA_BITS=4 ...). NanoMuck passes the
// project's design.defines that way, and the lab panel's Apply writes the parameters there.
// Meaning, ranges and cycle formula: ai/inference-lab.json, README.md and docs/INFERENCE_LAB.md.
// Nothing here is a vendor primitive or a clock: it is plain preprocessor text.
`ifndef SB_PARAMS_SVH
`define SB_PARAMS_SVH

`ifndef SB_DATA_BITS
  `define SB_DATA_BITS 8     // signed width of features and weights, 4..12
`endif
`ifndef SB_LANES
  `define SB_LANES 4         // multiply-accumulates per clock; must divide SB_COLS
`endif
`ifndef SB_ROWS
  `define SB_ROWS 4          // outputs (classes); fixed by the trained model
`endif
`ifndef SB_COLS
  `define SB_COLS 36         // inputs (6x6 pixels); fixed by the trained model
`endif
`ifndef SB_SHIFT
  `define SB_SHIFT 9         // right shift of the requantiser, 0..16
`endif
`ifndef SB_ROUND
  `define SB_ROUND 1         // 0 truncate (floor), 1 half up, 2 nearest even
`endif
`ifndef SB_SAT
  `define SB_SAT 1           // 0 wrap, 1 saturate (accumulator and output)
`endif
`ifndef SB_OUT_BITS
  `define SB_OUT_BITS 8      // signed output width, 4..12
`endif
`ifndef SB_WEIGHT_MEM
  `define SB_WEIGHT_MEM 0    // 0 weights are constants in logic (ROM), 1 loadable register array
`endif

// Accumulator width: 24 bits for the quantised MAC and 20 for the accelerator unless SB_ACC_BITS
// is given (12..32), in which case both use it.
`ifdef SB_ACC_BITS
  `define SB_QMAC_ACC_BITS `SB_ACC_BITS
  `define SB_MV_ACC_BITS `SB_ACC_BITS
`else
  `define SB_QMAC_ACC_BITS 24
  `define SB_MV_ACC_BITS 20
`endif

// Width of a flat weight index (row * COLS + column).
`define SB_WINDEX_BITS $clog2(`SB_ROWS * `SB_COLS)

// Elaboration-time checks, written at module scope with the module's own parameters. A refused
// combination stops compilation with a message that names the parameter. The generate blocks are
// named so that `verilator -Wall` (the IDE's RTL lint) reports nothing for them.
`define SB_CHECK_COMMON(P_DATA, P_ACC, P_SHIFT, P_ROUND, P_SAT, P_OUT) \
  if ((P_DATA) < 4 || (P_DATA) > 12) begin : g_check_data_bits \
    $error("SB_DATA_BITS must be 4..12, got %0d", (P_DATA)); \
  end \
  if ((P_ACC) < 12 || (P_ACC) > 32) begin : g_check_acc_bits \
    $error("SB_ACC_BITS must be 12..32, got %0d", (P_ACC)); \
  end \
  if ((P_ACC) < 2 * (P_DATA)) begin : g_check_acc_holds_product \
    $error("SB_ACC_BITS (%0d) must be at least 2 * SB_DATA_BITS (%0d)", (P_ACC), 2 * (P_DATA)); \
  end \
  if ((P_SHIFT) < 0 || (P_SHIFT) > 16) begin : g_check_shift \
    $error("SB_SHIFT must be 0..16, got %0d", (P_SHIFT)); \
  end \
  if ((P_ROUND) < 0 || (P_ROUND) > 2) begin : g_check_round \
    $error("SB_ROUND must be 0 (truncate), 1 (half up) or 2 (nearest even), got %0d", (P_ROUND)); \
  end \
  if ((P_SAT) != 0 && (P_SAT) != 1) begin : g_check_sat \
    $error("SB_SAT must be 0 (wrap) or 1 (saturate), got %0d", (P_SAT)); \
  end \
  if ((P_OUT) < 4 || (P_OUT) > 12) begin : g_check_out_bits \
    $error("SB_OUT_BITS must be 4..12, got %0d", (P_OUT)); \
  end

`endif
