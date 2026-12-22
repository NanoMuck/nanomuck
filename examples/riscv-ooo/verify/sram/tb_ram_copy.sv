// tb_ram_copy.sv - checks the SRAM-macro view of rtl/asic/ram_copy.sv.
//
// Compiled with -DSYNTHESIS and the PDK's functional model of
// gf180mcu_fd_ip_sram__sram512x8m8wm1, so ram_copy is exactly the eight-macro netlist
// that synthesis builds. Random reads, writes and byte writes across both banks are
// compared with a plain reference array. Any wiring error (bank select, active-low
// enables, byte lanes, the read mux) shows up as a mismatch.
`timescale 1ns/1ps
module tb_ram_copy;
  reg clk = 1'b0;
  always #50 clk = ~clk;                     // 10 MHz: well inside the model's timing

  reg         en = 1'b0;
  reg  [9:0]  addr = 10'd0;
  reg  [31:0] wdata = 32'd0;
  reg  [3:0]  we = 4'd0;
  wire [31:0] rdata;

  ram_copy dut (.clk(clk), .en(en), .addr(addr), .wdata(wdata), .we(we), .rdata(rdata));

  reg [31:0] model [0:1023];
  reg [31:0] expected;
  integer i, ops, reads = 0, writes = 0, errors = 0, seed = 1;

  initial begin
    if (!$value$plusargs("OPS=%d", ops)) ops = 20000;
    // The PDK model arms itself only after it sees CEN rise after time zero (it tracks a
    // delayed copy of CEN; a level set at time zero produces no event). Toggle each bank's
    // CEN once, as power-up does: en=1 enables bank 0, then bank 1, then neither.
    en = 1'b1; addr = 10'h000;
    #10 addr = 10'h200;
    #10 en = 1'b0;
    repeat (3) @(negedge clk);
    // Fill every word so reads are defined.
    for (i = 0; i < 1024; i = i + 1) begin
      @(negedge clk);
      en = 1'b1; addr = i; we = 4'hF; wdata = $random(seed);
      model[i] = wdata;
    end
    @(negedge clk); en = 1'b0; we = 4'h0;
    for (i = 0; i < ops; i = i + 1) begin
      @(negedge clk);
      en = 1'b1;
      addr = $random(seed);
      if ($random(seed) & 1) begin
        we = $random(seed);
        if (we == 4'h0) we = 4'h1;
        wdata = $random(seed);
        if (we[0]) model[addr][ 7: 0] = wdata[ 7: 0];
        if (we[1]) model[addr][15: 8] = wdata[15: 8];
        if (we[2]) model[addr][23:16] = wdata[23:16];
        if (we[3]) model[addr][31:24] = wdata[31:24];
        writes = writes + 1;
      end else begin
        we = 4'h0;
        expected = model[addr];
        @(negedge clk);                      // data arrives the cycle after the read
        en = 1'b0;
        if (rdata !== expected) begin
          errors = errors + 1;
          if (errors <= 5)
            $display("MISMATCH addr %0d: got %08x expected %08x", addr, rdata, expected);
        end
        reads = reads + 1;
      end
    end
    if (errors == 0) $display("PASS: %0d reads, %0d writes match the reference", reads, writes);
    else $display("FAIL: %0d of %0d reads mismatched", errors, reads);
    $finish;
  end
endmodule
