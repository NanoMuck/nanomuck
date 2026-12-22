// ============================================================================
// tb_core_trace.sv — core-level co-sim testbench for the OoO RV32IM core
// (iverilog -g2012, compile rtl/ooo/*.sv with -DOOO_TRACE).
//
// Environment (mirrors sim_ooo/README_TRACE.md and the ISS memory map):
//   * 64 KiB RAM at 0x1000_0000, preloaded from a word-hex image (+HEX=<f>,
//     one 32-bit LE word per line, as produced by tools/bin2hex.py).
//   * Synchronous (1-cycle) read latency on BOTH ports, matching bram_ram /
//     Xilinx BRAM — the timing model the core was designed against.
//   * UART region 0x4000_0000..0x4000_00FF: reads return 0 (empty RX,
//     TX not busy — same as the ISS with no --rx-file); TXDATA writes are
//     captured to a transcript file (+UART=<f>), NOT to the trace.
//   * Other unmapped reads return 0xDEAD_BEEF (imem: 0x0000_0013 NOP).
//
// Termination: the RTL trace must be EXACTLY as long as the ISS golden
// trace. Pass +EXPECT=<iss trace line count> (wc -l iss_trace.txt); the TB
// counts the trace lines the core emits (1 per commit, +1 per trap T line,
// +1 per RAM store S line, via hierarchical probes) and $finishes exactly
// when EXPECT is reached — a correct core cannot overshoot or undershoot
// without trace_diff flagging it. +TIMEOUT=<cycles> (default 2M) watchdog.
//
// Register dump: at finish, x1..x31 are read back through rRAT + PRF
// (hierarchical probes) and written as "R xN=%08x" lines to +REG=<f>
// (default rtl_trace.txt.reg) for direct diff against iss_trace.txt.reg.
//
// The C/S/T lines themselves are $display'ed by the RTL `ifdef OOO_TRACE
// hooks (ooo_rob.sv); stdout of this TB is the RTL trace (plus TB messages
// on lines starting with "TB:" which must be filtered out — run through
//   grep -E '^[CST] ' > rtl_trace.txt
// ============================================================================
`timescale 1ns/1ps

module tb_core_trace;

  localparam [31:0] RAM_BASE = 32'h1000_0000;

  reg clk = 1'b0;
  reg resetn = 1'b0;
  always #5 clk = ~clk;                    // 100 MHz

  wire [31:0] imem_addr, dmem_addr, dmem_wdata;
  wire [3:0]  dmem_wstrb;
  wire        dmem_req, trap_taken;
  reg  [31:0] imem_rdata, dmem_rdata;

  rv32_core dut (
    .clk(clk), .resetn(resetn),
    .imem_addr(imem_addr), .imem_rdata(imem_rdata),
    .dmem_addr(dmem_addr), .dmem_wdata(dmem_wdata),
    .dmem_wstrb(dmem_wstrb), .dmem_req(dmem_req),
    .dmem_rdata(dmem_rdata),
    .trap_taken(trap_taken)
  );

  // ------------------------------------------------------------------
  // RAM (word addressed) + preload
  // ------------------------------------------------------------------
  reg [31:0] mem [0:16383];
  reg [8*256-1:0] hex_file;
  integer wi;

  initial begin
    // Zero fill, exactly like the ISS RAM model (never-written locations
    // read as 0; a committed fetch of 0x00000000 is an illegal-instruction
    // trap on both sides — never reached by generated programs).
    for (wi = 0; wi < 16384; wi = wi + 1) mem[wi] = 32'h0000_0000;
    if ($value$plusargs("HEX=%s", hex_file)) begin
      $readmemh(hex_file, mem);
    end else begin
      $display("TB: FATAL no +HEX=<file> plusarg");
      $finish;
    end
  end

  // ------------------------------------------------------------------
  // imem port: synchronous read (1-cycle), unmapped -> NOP
  // ------------------------------------------------------------------
  always @(posedge clk) begin
    if (imem_addr[31:16] == 16'h1000)
      imem_rdata <= mem[imem_addr[15:2]];
    else
      imem_rdata <= 32'h0000_0013;
  end

  // ------------------------------------------------------------------
  // dmem port: synchronous read (1-cycle) + byte-lane writes
  // ------------------------------------------------------------------
  wire is_ram  = (dmem_addr[31:16] == 16'h1000);
  wire is_uart = (dmem_addr[31:8]  == 24'h400000);

  integer uart_fd;
  reg [8*256-1:0] uart_file;

  always @(posedge clk) begin
    if (dmem_req && is_ram) begin
      if (dmem_wstrb[0]) mem[dmem_addr[15:2]][ 7: 0] <= dmem_wdata[ 7: 0];
      if (dmem_wstrb[1]) mem[dmem_addr[15:2]][15: 8] <= dmem_wdata[15: 8];
      if (dmem_wstrb[2]) mem[dmem_addr[15:2]][23:16] <= dmem_wdata[23:16];
      if (dmem_wstrb[3]) mem[dmem_addr[15:2]][31:24] <= dmem_wdata[31:24];
    end
    if (dmem_req && is_ram)
      dmem_rdata <= mem[dmem_addr[15:2]];
    else if (dmem_req && is_uart)
      dmem_rdata <= 32'd0;              // RX empty, TX idle (ISS convention)
    else
      dmem_rdata <= 32'hDEAD_BEEF;      // unmapped / no-req hold value
  end

  // UART TXDATA capture (program output; never traced)
  always @(posedge clk) begin
    if (resetn && dmem_req && is_uart && (dmem_wstrb != 4'b0000) &&
        (dmem_addr[7:0] == 8'h00)) begin
      $fwrite(uart_fd, "%c", dmem_wdata[7:0]);
      $fflush(uart_fd);
    end
  end

  // ------------------------------------------------------------------
  // Trace-line accounting + termination
  //   C: 1 per commit (norm/store/csr/mret/trap)
  //   T: 1 per trap commit
  //   S: 1 per RAM store commit (UART/unmapped stores are untraced)
  // ------------------------------------------------------------------
  integer expect_lines = -1;
  integer timeout_cycles = 2000000;
  reg [31:0] entry_pc = 32'h1000_0000;
  integer line_count = 0;
  integer cyc = 0;

  wire tb_commit      = dut.u_rob.any_commit;
  wire tb_trap        = dut.u_rob.trap_commit;
  wire tb_store_ram   = dut.u_rob.store_commit &&
                        (dmem_addr[31:16] == 16'h1000);

  always @(posedge clk) begin
    if (resetn) begin
      cyc <= cyc + 1;
      line_count <= line_count + (tb_commit    ? 1 : 0)
                               + (tb_trap      ? 1 : 0)
                               + (tb_store_ram ? 1 : 0);
      if ((expect_lines > 0) &&
          (line_count + (tb_commit    ? 1 : 0)
                      + (tb_trap      ? 1 : 0)
                      + (tb_store_ram ? 1 : 0) == expect_lines)) begin
        $display("TB: EXPECT %0d trace lines reached at cycle %0d",
                 expect_lines, cyc + 1);
        dump_regs;
        $finish;
      end
      if (cyc >= timeout_cycles) begin
        $display("TB: TIMEOUT after %0d cycles (%0d/%0d trace lines)",
                 cyc, line_count, expect_lines);
        dump_regs;
        $finish;
      end
    end
  end

  // ------------------------------------------------------------------
  // Final register dump via rRAT + PRF (retire view = architectural state)
  // ------------------------------------------------------------------
  integer reg_fd;
  reg [8*256-1:0] reg_file;
  integer ri;
  reg [5:0]  rtag;

  task dump_regs;
    begin
      if (reg_fd) begin
        for (ri = 1; ri < 32; ri = ri + 1) begin
          rtag = dut.u_rename.rrat[ri];
          $fwrite(reg_fd, "R x%0d=%08x\n", ri, dut.u_prf.prf[rtag]);
        end
        $fflush(reg_fd);
      end
    end
  endtask

  // ------------------------------------------------------------------
  // Reset + plusargs
  // ------------------------------------------------------------------
  initial begin
    if (!$value$plusargs("UART=%s", uart_file)) uart_file = "rtl_trace.txt.uart";
    if (!$value$plusargs("REG=%s",  reg_file))  reg_file  = "rtl_trace.txt.reg";
    uart_fd = $fopen(uart_file, "w");
    reg_fd  = $fopen(reg_file, "w");
    if ($value$plusargs("EXPECT=%d",  expect_lines))  ;
    if ($value$plusargs("TIMEOUT=%d", timeout_cycles)) ;
    if ($value$plusargs("ENTRY=%h",   entry_pc))      ;
    repeat (20) @(posedge clk);
    @(negedge clk);
    // Backdoor entry point: on the SoC the core boots from ROM at 0x0 and
    // the bootloader jumps to RAM; the core-level TB enters the preloaded
    // RAM program directly (matches the ISS entry pc = 0x1000_0000).
    dut.u_fetch.pc_reg = entry_pc;
    resetn = 1'b1;
  end

endmodule
