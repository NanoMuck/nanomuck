// tb_arch.sv - runs one riscv-arch-test program on the KRV32 out-of-order core.
//
//   +HEX=<image.hex>   flat image from address 0 (word hex, as scripts/bin2hex.py writes)
//   +SIG=<file>        where to write the signature
//   +BEGIN=<hex>, +END=<hex>   begin_signature / end_signature addresses (from llvm-nm)
//
// 4 MB RAM at address 0 (the jal test jumps across 1 MB), one-cycle
// synchronous reads on both ports (the core's memory
// contract). A store to 0xF000_0000 (RVMODEL_HALT) ends the test: the testbench writes
// the words in [BEGIN, END) one per line, as the reference outputs are written.
`timescale 1ns/1ps
module tb_arch;
  reg clk = 1'b0;
  reg resetn = 1'b0;
  always #5 clk = ~clk;

  wire [31:0] imem_addr, dmem_addr, dmem_wdata;
  wire [3:0]  dmem_wstrb;
  wire        dmem_req, trap_taken;
  reg  [31:0] imem_rdata, dmem_rdata;

  rv32_core dut (
    .clk(clk), .resetn(resetn),
    .imem_addr(imem_addr), .imem_rdata(imem_rdata),
    .dmem_addr(dmem_addr), .dmem_wdata(dmem_wdata),
    .dmem_wstrb(dmem_wstrb), .dmem_req(dmem_req),
    .dmem_rdata(dmem_rdata), .trap_taken(trap_taken)
  );

  reg [31:0] mem [0:1048575];
  reg [8*512-1:0] hex_file, sig_file;
  reg [31:0] sig_begin, sig_end;
  integer i, fd, cycles = 0, timeout = 2000000;

  initial begin
    for (i = 0; i < 1048576; i = i + 1) mem[i] = 32'h0000_0000;
    if (!$value$plusargs("HEX=%s", hex_file) || !$value$plusargs("SIG=%s", sig_file) ||
        !$value$plusargs("BEGIN=%h", sig_begin) || !$value$plusargs("END=%h", sig_end)) begin
      $display("TB: usage +HEX= +SIG= +BEGIN= +END=");
      $finish;
    end
    void'($value$plusargs("TIMEOUT=%d", timeout));
    $readmemh(hex_file, mem);
    repeat (5) @(posedge clk);
    resetn = 1'b1;
  end

  wire imem_ram = (imem_addr[31:22] == 10'h000);
  wire dmem_ram = (dmem_addr[31:22] == 10'h000);

  always @(posedge clk) begin
    imem_rdata <= imem_ram ? mem[imem_addr[21:2]] : 32'h0000_0013;
    if (dmem_req && dmem_ram) begin
      if (dmem_wstrb[0]) mem[dmem_addr[21:2]][ 7: 0] <= dmem_wdata[ 7: 0];
      if (dmem_wstrb[1]) mem[dmem_addr[21:2]][15: 8] <= dmem_wdata[15: 8];
      if (dmem_wstrb[2]) mem[dmem_addr[21:2]][23:16] <= dmem_wdata[23:16];
      if (dmem_wstrb[3]) mem[dmem_addr[21:2]][31:24] <= dmem_wdata[31:24];
    end
    dmem_rdata <= (dmem_req && dmem_ram) ? mem[dmem_addr[21:2]] : 32'h0000_0000;
  end

  always @(posedge clk) begin
    if (resetn) begin
      cycles = cycles + 1;
      if (dmem_req && dmem_wstrb != 4'b0000 && dmem_addr == 32'hF000_0000) begin
        // Let the store commit settle, then dump.
        repeat (2) @(posedge clk);
        fd = $fopen(sig_file, "w");
        for (i = sig_begin; i < sig_end; i = i + 4)
          $fwrite(fd, "%08x\n", mem[i[21:2]]);
        $fclose(fd);
        $display("TB: halt after %0d cycles, signature %0d words", cycles,
                 (sig_end - sig_begin) / 4);
        $finish;
      end
      if (trap_taken) $display("TB: trap at cycle %0d", cycles);
      if (cycles >= timeout) begin
        $display("TB: TIMEOUT after %0d cycles", cycles);
        $finish;
      end
    end
  end
endmodule
