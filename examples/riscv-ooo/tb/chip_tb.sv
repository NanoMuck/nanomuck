`timescale 1ns/1ps
`default_nettype none

// chip_tb.sv - the KRV32 out-of-order SoC running a program on the chip core.
//
// What it does, as a board with a USB-UART adapter would:
//   1. holds reset, then releases it; the bootloader in the boot ROM prints its banner;
//   2. uploads the program (sw/images/<name>.hex) over the UART RX pin with the
//      bootloader's 'L' command: length, then every byte, at 115200 baud;
//   3. the bootloader answers 'K' and enters the program (mret);
//   4. decodes the UART TX pin and prints every character;
//   5. passes on "KRV32-PASS", fails on "KRV32-FAIL", on a trap, or after a timeout.
//
// The program defaults to the self-test; choose another with +program=<path> (relative to
// the simulation run directory, .wafersmith/runs/<job>/). Pads are modelled: a GPIO pad
// reads back the chip's own output when its output is enabled, else the "board" value.
module chip_tb;
  localparam real CLK_NS   = 150.0;         // 6.67 MHz chip clock
  localparam int  BIT_CLKS = 58;            // 6.67 MHz / 115200 (UART reset divisor)
  localparam int  TIMEOUT  = 12_000_000;    // clock cycles (the upload alone is ~1.8 M)

  // The clock is left out of the waveform (Verilator tracing_off): two million cycles of
  // a toggling clock alone make a 2.4 GB file. Every other pin is recorded.
  /*verilator tracing_off*/
  reg clk = 1'b0;
  /*verilator tracing_on*/
  reg rst_n = 1'b0;
  always #(CLK_NS / 2) clk = ~clk;

  // ---- pads ---------------------------------------------------------------
  reg  [11:0] input_in;
  wire [11:0] input_pu, input_pd;
  wire [39:0] bidir_in, bidir_out, bidir_oe, bidir_cs, bidir_sl, bidir_ie, bidir_pu,
              bidir_pd;
  wire [1:0]  analog;
  reg         uart_rx = 1'b1;                // host -> chip, idles high
  wire        uart_tx = bidir_out[0];
  wire [7:0]  gpio_board = 8'hA5;            // what the "board" drives on GPIO pins
  assign bidir_in[0]    = bidir_out[0];
  assign bidir_in[8:1]  = (bidir_oe[8:1] & bidir_out[8:1]) | (~bidir_oe[8:1] & gpio_board);
  assign bidir_in[39:9] = 31'd0;
  always @* input_in = {11'd0, uart_rx};

  chip_core #(.NUM_INPUT_PADS(12), .NUM_BIDIR_PADS(40), .NUM_ANALOG_PADS(2)) dut (
    .clk(clk), .rst_n(rst_n),
    .input_in(input_in), .input_pu(input_pu), .input_pd(input_pd),
    .bidir_in(bidir_in), .bidir_out(bidir_out), .bidir_oe(bidir_oe), .bidir_cs(bidir_cs),
    .bidir_sl(bidir_sl), .bidir_ie(bidir_ie), .bidir_pu(bidir_pu), .bidir_pd(bidir_pd),
    .analog(analog)
  );

  // ---- the program to upload ------------------------------------------------
  string program_hex;
  reg [31:0] image [0:1023];
  int words;
  initial begin
    if (!$value$plusargs("program=%s", program_hex))
      program_hex = "../../../sw/images/00_selftest.hex";
    $readmemh(program_hex, image);
    // Count the words in the file (one per line). Verilator is two-state, so unloaded
    // entries read as 0, not X, and cannot mark the end of the image.
    begin
      int fd;
      string text;
      words = 0;
      fd = $fopen(program_hex, "r");
      if (fd == 0) begin
        $display("FAIL: cannot open %s", program_hex);
        $fatal(1);
      end
      while ($fgets(text, fd) != 0)
        if (text.len() > 1) words++;
      $fclose(fd);
    end
    $display("chip_tb: %s, %0d bytes to upload", program_hex, words * 4);
  end

  // ---- UART receive (chip TX pad) ------------------------------------------
  string line = "";
  bit    banner_seen = 1'b0;
  bit    acked = 1'b0;
  bit    passed = 1'b0;
  // Loop counters and locals below change every bit: keep them out of the waveform too.
  /*verilator tracing_off*/
  task automatic uart_receive(output byte value);
    @(negedge uart_tx);                       // start bit
    repeat (BIT_CLKS / 2) @(posedge clk);     // middle of the start bit
    for (int i = 0; i < 8; i++) begin
      repeat (BIT_CLKS) @(posedge clk);
      value[i] = uart_tx;
    end
    repeat (BIT_CLKS) @(posedge clk);         // stop bit
  endtask

  initial begin
    byte c;
    forever begin
      uart_receive(c);
      $write("%c", c);
      if (banner_seen && !acked && c == "K") acked = 1'b1;
      if (c == 8'h0A) begin
        if (!banner_seen && line.len() >= 10 && line.substr(0, 9) == "KRV32 BOOT")
          banner_seen = 1'b1;
        line = "";
      end else if (c != 8'h0D) begin
        line = {line, string'(c)};
        if (line == "KRV32-PASS") passed = 1'b1;
        if (line.len() >= 10 && line.substr(0, 9) == "KRV32-FAIL") begin
          #1 $display("\nFAIL: the program reported %s", line);
          $fatal(1);
        end
      end
    end
  end

  // ---- UART transmit (chip RX pad) ------------------------------------------
  task automatic uart_send(input byte value);
    uart_rx = 1'b0;                            // start bit
    repeat (BIT_CLKS) @(posedge clk);
    for (int i = 0; i < 8; i++) begin
      uart_rx = value[i];
      repeat (BIT_CLKS) @(posedge clk);
    end
    uart_rx = 1'b1;                            // stop bit
    repeat (BIT_CLKS) @(posedge clk);
  endtask

  // ---- run -------------------------------------------------------------------
  initial begin
    int unsigned length;
    $dumpfile("chip.vcd");
    $dumpvars(1, chip_tb);   // what is recorded: simulation.traceDepth (1 = these pins)
    repeat (10) @(posedge clk);
    rst_n = 1'b1;
    wait (banner_seen);
    repeat (BIT_CLKS * 2) @(posedge clk);
    // 'L', length (little endian), then the image, byte by byte, little endian.
    length = words * 4;
    uart_send("L");
    for (int i = 0; i < 4; i++) uart_send(length[8*i +: 8]);
    for (int w = 0; w < words; w++)
      for (int b = 0; b < 4; b++) uart_send(image[w][8*b +: 8]);
    wait (acked);
    $display("\nchip_tb: upload acknowledged ('K'); the program is running");
    wait (passed);
    // The self-test drove GPIO[3:0] = 0101 as outputs: check the pads themselves.
    if (bidir_oe[4:1] !== 4'hF || bidir_out[4:1] !== 4'h5) begin
      $display("\nFAIL: GPIO pads oe=%h out=%h, expected oe=F out=5", bidir_oe[4:1],
               bidir_out[4:1]);
      $fatal(1);
    end
    $display("\nPASS: KRV32 out-of-order SoC loaded the self-test over UART and ran it");
    $finish;
  end
  /*verilator tracing_on*/

  always @(posedge clk) begin
    if (rst_n && bidir_out[9]) begin
      $display("\nFAIL: the core took a trap (trap_taken pad)");
      $fatal(1);
    end
  end

  initial begin
    repeat (TIMEOUT) @(posedge clk);
    $display("\nFAIL: timeout after %0d cycles (banner %0d, upload acknowledged %0d)",
             TIMEOUT, banner_seen, acked);
    $fatal(1);
  end
endmodule

`default_nettype wire
