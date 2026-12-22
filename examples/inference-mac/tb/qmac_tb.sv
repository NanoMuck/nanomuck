`timescale 1ns/1ps
// Stage 2 bench: the directed streams of generated/vectors.svh through the quantised MAC.
//
// Every stream is a list of (feature, weight) terms. The bench checks, bit for bit against the
// Python reference (ref/qref.py via ref/gen_vectors.py): the accumulated result, the requantised
// output, the result_valid timing, the idle cycles (valid=0 must hold the accumulator) and the
// overflow / saturation event counters. It prints exactly one `SB_RESULT {json}` line, before
// $fatal on a failure, so the numbers are available even for a failing run. If the vectors were
// generated for other parameters than the ones compiled in, that is reported (params_match).
`include "sb_params.svh"

module qmac_tb;
  localparam int DATA_BITS = `SB_DATA_BITS;
  localparam int ACC_BITS  = `SB_QMAC_ACC_BITS;
  localparam int SHIFT     = `SB_SHIFT;
  localparam int ROUND     = `SB_ROUND;
  localparam int SAT       = `SB_SAT;
  localparam int OUT_BITS  = `SB_OUT_BITS;

  `include "vectors.svh"
  `include "expected_counts.svh"

  logic clk = 1'b0;
  always #5 clk = ~clk;
  logic rst_n = 1'b0;
  logic valid = 1'b0, first = 1'b0, last = 1'b0;
  logic signed [DATA_BITS-1:0] feature = '0, weight = '0;
  wire signed [ACC_BITS-1:0] result;
  wire signed [OUT_BITS-1:0] quantized;
  wire result_valid;
  wire [15:0] ovf_count, sat_count;

  qmac #(.DATA_BITS(DATA_BITS), .ACC_BITS(ACC_BITS), .SHIFT(SHIFT), .ROUND(ROUND),
         .SAT(SAT), .OUT_BITS(OUT_BITS)) dut (
    .clk(clk), .rst_n(rst_n), .valid(valid), .first(first), .last(last),
    .feature(feature), .weight(weight), .result(result), .quantized(quantized),
    .result_valid(result_valid), .ovf_count(ovf_count), .sat_count(sat_count));

  int cycles = 0;
  int mismatches = 0;
  bit have_first = 1'b0;
  int first_index = 0;
  string first_field = "";
  int first_expected = 0;
  int first_actual = 0;
  bit params_ok = 1'b1;
  string stale = "";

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
    if (SB_GEN_Q_DATA_BITS != DATA_BITS) stale = {stale, " SB_DATA_BITS"};
    if (SB_GEN_Q_ACC_BITS != ACC_BITS) stale = {stale, " SB_ACC_BITS"};
    if (SB_GEN_Q_SHIFT != SHIFT) stale = {stale, " SB_SHIFT"};
    if (SB_GEN_Q_ROUND != ROUND) stale = {stale, " SB_ROUND"};
    if (SB_GEN_Q_SAT != SAT) stale = {stale, " SB_SAT"};
    if (SB_GEN_Q_OUT_BITS != OUT_BITS) stale = {stale, " SB_OUT_BITS"};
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
      $display("PASS: quantised MAC matches the reference on %0d streams (%0d terms), counters ovf %0d sat %0d",
               SB_Q_STREAMS, SB_Q_TERMS, ovf_count, sat_count);
    else if (!params_ok)
      $display("FAIL: vectors.svh was generated for other parameters than the ones compiled in (differ:%s); run ref/gen_vectors.py again", stale);
    else
      $display("FAIL: %0d mismatches against the reference", mismatches);
    $display("SB_RESULT {\"bench\":\"qmac_tb\",\"vectors\":%0d,\"terms\":%0d,\"mismatches\":%0d,\"total_cycles\":%0d,\"ovf\":%0d,\"sat\":%0d,\"expected_ovf\":%0d,\"expected_sat\":%0d,\"params_match\":%s,\"params\":{\"SB_DATA_BITS\":%0d,\"SB_ACC_BITS\":%0d,\"SB_SHIFT\":%0d,\"SB_ROUND\":%0d,\"SB_SAT\":%0d,\"SB_OUT_BITS\":%0d}%s}",
             SB_Q_STREAMS, SB_Q_TERMS, mismatches, cycles, ovf_count, sat_count,
             SB_EXP_Q_OVF, SB_EXP_Q_SAT, ok_text,
             DATA_BITS, ACC_BITS, SHIFT, ROUND, SAT, OUT_BITS, tail);
    if (mismatches != 0 || !params_ok)
      $fatal(1, "qmac_tb failed: %0d mismatches, vector parameters %s", mismatches,
             params_ok ? "match" : "differ");
    $finish;
  endtask

  int offset;

  initial begin
    $dumpfile("qmac.vcd");
    $dumpvars(0, qmac_tb);
    check_params();
    repeat (3) @(posedge clk);
    #1;
    rst_n = 1'b1;
    cycles = 0;
    offset = 0;
    for (int s = 0; s < SB_Q_STREAMS; s++) begin
      for (int t = 0; t < SB_Q_LEN[s]; t++) begin
        valid = 1'b1;
        first = (t == 0);
        last = (t == SB_Q_LEN[s] - 1);
        feature = DATA_BITS'(SB_Q_X[offset + t]);
        weight = DATA_BITS'(SB_Q_W[offset + t]);
        step();
        if (result_valid !== last) note(s, "result_valid", int'(last), int'(result_valid));
        if (last) begin
          if (int'(result) != SB_Q_ACC[s]) note(s, "result", SB_Q_ACC[s], int'(result));
          if (int'(quantized) != SB_Q_OUT[s]) note(s, "quantized", SB_Q_OUT[s], int'(quantized));
        end
        if (s % 3 == 2 && t == 0 && SB_Q_LEN[s] >= 2) begin
          // an idle cycle in the middle of the stream: valid=0 holds the accumulator
          valid = 1'b0;
          first = 1'b0;
          last = 1'b0;
          step();
          if (result_valid !== 1'b0) note(s, "result_valid during an idle cycle", 0, int'(result_valid));
        end
      end
      offset = offset + SB_Q_LEN[s];
      valid = 1'b0;
      first = 1'b0;
      last = 1'b0;
      step();
      if (result_valid !== 1'b0) note(s, "result_valid after the stream", 0, int'(result_valid));
    end
    if (int'(ovf_count) != SB_EXP_Q_OVF) note(-1, "ovf_count", SB_EXP_Q_OVF, int'(ovf_count));
    if (int'(sat_count) != SB_EXP_Q_SAT) note(-1, "sat_count", SB_EXP_Q_SAT, int'(sat_count));
    report_and_finish();
  end
endmodule
