`timescale 1ns/1ps
// Stage 3 bench: the input vectors of generated/vectors.svh (24 glyph images, then directed
// overflow / saturation / rounding-tie vectors) through the matrix-vector accelerator.
//
// Per vector: COLS input writes, one start pulse, then clocks until `done`. The bench compares, bit
// for bit against the Python reference (ref/qref.py via ref/gen_vectors.py), every accumulator,
// every requantised output and the class, checks the latency against the published formula
// ROWS * (COLS / LANES) + 1, and at the end the overflow / saturation event counters. With
// SB_WEIGHT_MEM = 1 it first loads the weights (ROWS * COLS writes) through the weight port.
// It counts cycles with a cycle counter and prints exactly one `SB_RESULT {json}` line, before
// $fatal on a failure, so the numbers exist even for a failing run. If the vectors were generated
// for other parameters than the ones compiled in, that is reported (params_match false).
`include "sb_params.svh"

module mv_accel_tb;
  localparam int DATA_BITS  = `SB_DATA_BITS;
  localparam int ACC_BITS   = `SB_MV_ACC_BITS;
  localparam int LANES      = `SB_LANES;
  localparam int ROWS       = `SB_ROWS;
  localparam int COLS       = `SB_COLS;
  localparam int SHIFT      = `SB_SHIFT;
  localparam int ROUND      = `SB_ROUND;
  localparam int SAT        = `SB_SAT;
  localparam int OUT_BITS   = `SB_OUT_BITS;
  localparam int WEIGHT_MEM = `SB_WEIGHT_MEM;
  localparam int ROW_W      = $clog2(ROWS);
  localparam int COL_W      = $clog2(COLS);
  localparam int WIDX_W     = $clog2(ROWS * COLS);
  localparam int PRED_LAT   = ROWS * (COLS / LANES) + 1;   // the published formula

  `include "vectors.svh"
  `include "expected_counts.svh"
  `include "weights.svh"

  logic clk = 1'b0;
  always #5 clk = ~clk;
  logic rst_n = 1'b0;
  logic in_we = 1'b0;
  logic [COL_W-1:0] in_addr = '0;
  logic signed [DATA_BITS-1:0] in_data = '0;
  logic w_we = 1'b0;
  logic [WIDX_W-1:0] w_addr = '0;
  logic signed [DATA_BITS-1:0] w_data = '0;
  logic start = 1'b0;
  wire busy;
  wire done;
  wire [ROWS*ACC_BITS-1:0] acc_flat;
  wire [ROWS*OUT_BITS-1:0] out_flat;
  wire [ROW_W-1:0] class_idx;
  wire [15:0] ovf_count, sat_count;

  mv_accel #(.DATA_BITS(DATA_BITS), .ACC_BITS(ACC_BITS), .LANES(LANES), .ROWS(ROWS),
             .COLS(COLS), .SHIFT(SHIFT), .ROUND(ROUND), .SAT(SAT), .OUT_BITS(OUT_BITS),
             .WEIGHT_MEM(WEIGHT_MEM)) dut (
    .clk(clk), .rst_n(rst_n), .in_we(in_we), .in_addr(in_addr), .in_data(in_data),
    .w_we(w_we), .w_addr(w_addr), .w_data(w_data), .start(start), .busy(busy), .done(done),
    .acc_flat(acc_flat), .out_flat(out_flat), .class_idx(class_idx),
    .ovf_count(ovf_count), .sat_count(sat_count));

  int cycles = 0;
  int load_cycles = 0;
  int measured_latency = 0;
  int mismatches = 0;
  int images_seen = 0;
  int rtl_correct = 0;
  bit have_first = 1'b0;
  int first_index = 0;
  string first_field = "";
  int first_expected = 0;
  int first_actual = 0;
  bit params_ok = 1'b1;
  string stale = "";

  function automatic int acc_at(input int r);
    logic signed [ACC_BITS-1:0] value;
    value = acc_flat[r*ACC_BITS +: ACC_BITS];
    return int'(value);
  endfunction

  function automatic int out_at(input int r);
    logic signed [OUT_BITS-1:0] value;
    value = out_flat[r*OUT_BITS +: OUT_BITS];
    return int'(value);
  endfunction

  // One clock: drive on the line above, call step(), read the outputs after it.
  task automatic step();
    @(posedge clk);
    #1;
    cycles = cycles + 1;
  endtask

  task automatic note(input int index, input string field, input int expected, input int actual);
    mismatches = mismatches + 1;
    if (!have_first) begin
      have_first = 1'b1;
      first_index = index;
      first_field = field;
      first_expected = expected;
      first_actual = actual;
    end
  endtask

  task automatic check_params();
    if (SB_GEN_MV_DATA_BITS != DATA_BITS) stale = {stale, " SB_DATA_BITS"};
    if (SB_GEN_MV_ACC_BITS != ACC_BITS) stale = {stale, " SB_ACC_BITS"};
    if (SB_GEN_MV_LANES != LANES) stale = {stale, " SB_LANES"};
    if (SB_GEN_MV_ROWS != ROWS) stale = {stale, " SB_ROWS"};
    if (SB_GEN_MV_COLS != COLS) stale = {stale, " SB_COLS"};
    if (SB_GEN_MV_SHIFT != SHIFT) stale = {stale, " SB_SHIFT"};
    if (SB_GEN_MV_ROUND != ROUND) stale = {stale, " SB_ROUND"};
    if (SB_GEN_MV_SAT != SAT) stale = {stale, " SB_SAT"};
    if (SB_GEN_MV_OUT_BITS != OUT_BITS) stale = {stale, " SB_OUT_BITS"};
    if (SB_GEN_MV_WEIGHT_MEM != WEIGHT_MEM) stale = {stale, " SB_WEIGHT_MEM"};
    params_ok = (stale == "");
  endtask

  task automatic report_and_finish();
    string tail;
    string ok_text;
    tail = "";
    if (have_first)
      tail = $sformatf(",\"first_mismatch\":{\"vector\":%0d,\"field\":\"%s\",\"expected\":%0d,\"actual\":%0d}",
                       first_index, first_field, first_expected, first_actual);
    ok_text = params_ok ? "true" : "false";
    if (mismatches == 0 && params_ok)
      $display("PASS: accelerator matches the reference on %0d vectors (%0d images), %0d cycles per inference, counters ovf %0d sat %0d",
               SB_NVEC, SB_NIMAGES, measured_latency, ovf_count, sat_count);
    else if (!params_ok)
      $display("FAIL: vectors.svh was generated for other parameters than the ones compiled in (differ:%s); run ref/gen_vectors.py again", stale);
    else
      $display("FAIL: %0d mismatches against the reference", mismatches);
    $display("SB_RESULT {\"bench\":\"mv_accel_tb\",\"vectors\":%0d,\"images\":%0d,\"mismatches\":%0d,\"cycles_per_inference\":%0d,\"predicted_cycles_per_inference\":%0d,\"load_cycles\":%0d,\"input_cycles_per_vector\":%0d,\"total_cycles\":%0d,\"ovf\":%0d,\"sat\":%0d,\"expected_ovf\":%0d,\"expected_sat\":%0d,\"rtlAccuracy\":{\"correct\":%0d,\"total\":%0d},\"params_match\":%s,\"params\":{\"SB_DATA_BITS\":%0d,\"SB_ACC_BITS\":%0d,\"SB_LANES\":%0d,\"SB_ROWS\":%0d,\"SB_COLS\":%0d,\"SB_SHIFT\":%0d,\"SB_ROUND\":%0d,\"SB_SAT\":%0d,\"SB_OUT_BITS\":%0d,\"SB_WEIGHT_MEM\":%0d}%s}",
             SB_NVEC, SB_NIMAGES, mismatches, measured_latency, PRED_LAT, load_cycles, COLS, cycles,
             ovf_count, sat_count, SB_EXP_MV_OVF, SB_EXP_MV_SAT, rtl_correct, images_seen, ok_text,
             DATA_BITS, ACC_BITS, LANES, ROWS, COLS, SHIFT, ROUND, SAT, OUT_BITS, WEIGHT_MEM, tail);
    if (mismatches != 0 || !params_ok)
      $fatal(1, "mv_accel_tb failed: %0d mismatches, vector parameters %s", mismatches,
             params_ok ? "match" : "differ");
    $finish;
  endtask

  int latency;

  initial begin
    $dumpfile("mv_accel.vcd");
    $dumpvars(0, mv_accel_tb);
    check_params();
    repeat (3) @(posedge clk);
    #1;
    rst_n = 1'b1;
    cycles = 0;

    // The weight RAM is loaded once; the ROM needs no cycles.
    if (WEIGHT_MEM != 0) begin
      for (int i = 0; i < ROWS * COLS; i++) begin
        w_we = 1'b1;
        w_addr = WIDX_W'(i);
        w_data = sb_weight_rom(WIDX_W'(i));
        step();
      end
      w_we = 1'b0;
    end
    load_cycles = cycles;

    for (int v = 0; v < SB_NVEC; v++) begin
      for (int i = 0; i < COLS; i++) begin
        in_we = 1'b1;
        in_addr = COL_W'(i);
        in_data = DATA_BITS'(SB_X[v*COLS + i]);
        step();
        if (i == 0 && v > 0 && done) note(v, "done lasted more than one clock", 0, 1);
      end
      in_we = 1'b0;
      start = 1'b1;
      step();
      start = 1'b0;
      if (!busy) note(v, "busy after start", 1, 0);
      latency = 0;
      do begin
        step();
        latency = latency + 1;
      end while (!done && latency < PRED_LAT + 16);
      if (!done) begin
        note(v, "done (timed out)", PRED_LAT, latency);
      end else begin
        if (busy) note(v, "busy while done", 0, 1);
        if (v == 0) measured_latency = latency;
        if (latency != PRED_LAT) note(v, "cycles_per_inference", PRED_LAT, latency);
        for (int r = 0; r < ROWS; r++) begin
          if (acc_at(r) != SB_EXP_ACC[v*ROWS + r])
            note(v, $sformatf("acc[%0d]", r), SB_EXP_ACC[v*ROWS + r], acc_at(r));
          if (out_at(r) != SB_EXP_OUT[v*ROWS + r])
            note(v, $sformatf("out[%0d]", r), SB_EXP_OUT[v*ROWS + r], out_at(r));
        end
        if (int'(class_idx) != SB_EXP_CLASS[v]) note(v, "class", SB_EXP_CLASS[v], int'(class_idx));
        if (SB_LABEL[v] >= 0) begin
          images_seen = images_seen + 1;
          if (int'(class_idx) == SB_LABEL[v]) rtl_correct = rtl_correct + 1;
        end
      end
    end
    if (int'(ovf_count) != SB_EXP_MV_OVF) note(-1, "ovf_count", SB_EXP_MV_OVF, int'(ovf_count));
    if (int'(sat_count) != SB_EXP_MV_SAT) note(-1, "sat_count", SB_EXP_MV_SAT, int'(sat_count));
    report_and_finish();
  end
endmodule
