// ram_copy.sv - 1024 x 32 single-port RAM (4 KB) for the chip.
//
// For synthesis it is eight gf180mcu_fd_ip_sram__sram512x8m8wm1 SRAM macros: two banks of
// 512 words, four byte-wide macros per bank. One access per cycle: with en high, the
// word at addr is read (data in the next cycle) or, where we[i] is set, byte i written.
// Without en, rdata keeps the last value read.
//
// For simulation (Verilator, Icarus) the same behaviour is a register array, so a
// testbench can preload it. verify/sram_check.sh runs both views side by side with the
// PDK's own SRAM model on random accesses to check the macro wiring.
`default_nettype none

module ram_copy (
    input  wire        clk,
    input  wire        en,
    input  wire [9:0]  addr,      // word address; addr[9] selects the bank
    input  wire [31:0] wdata,
    input  wire [3:0]  we,        // byte write enables
    output wire [31:0] rdata
);
`ifdef SYNTHESIS
    reg bank_q;                                   // bank of the last read
    always @(posedge clk) if (en) bank_q <= addr[9];
    wire [31:0] q0, q1;
    wire cen0 = ~(en & ~addr[9]);                 // active-low chip enables
    wire cen1 = ~(en &  addr[9]);

    // Bank 0 (words 0..511), one macro per byte lane. GWEN/WEN are active low.
    gf180mcu_fd_ip_sram__sram512x8m8wm1 b0_0 (.CLK(clk), .CEN(cen0), .GWEN(~we[0]),
        .WEN(8'h00), .A(addr[8:0]), .D(wdata[ 7: 0]), .Q(q0[ 7: 0]));
    gf180mcu_fd_ip_sram__sram512x8m8wm1 b0_1 (.CLK(clk), .CEN(cen0), .GWEN(~we[1]),
        .WEN(8'h00), .A(addr[8:0]), .D(wdata[15: 8]), .Q(q0[15: 8]));
    gf180mcu_fd_ip_sram__sram512x8m8wm1 b0_2 (.CLK(clk), .CEN(cen0), .GWEN(~we[2]),
        .WEN(8'h00), .A(addr[8:0]), .D(wdata[23:16]), .Q(q0[23:16]));
    gf180mcu_fd_ip_sram__sram512x8m8wm1 b0_3 (.CLK(clk), .CEN(cen0), .GWEN(~we[3]),
        .WEN(8'h00), .A(addr[8:0]), .D(wdata[31:24]), .Q(q0[31:24]));
    // Bank 1 (words 512..1023)
    gf180mcu_fd_ip_sram__sram512x8m8wm1 b1_0 (.CLK(clk), .CEN(cen1), .GWEN(~we[0]),
        .WEN(8'h00), .A(addr[8:0]), .D(wdata[ 7: 0]), .Q(q1[ 7: 0]));
    gf180mcu_fd_ip_sram__sram512x8m8wm1 b1_1 (.CLK(clk), .CEN(cen1), .GWEN(~we[1]),
        .WEN(8'h00), .A(addr[8:0]), .D(wdata[15: 8]), .Q(q1[15: 8]));
    gf180mcu_fd_ip_sram__sram512x8m8wm1 b1_2 (.CLK(clk), .CEN(cen1), .GWEN(~we[2]),
        .WEN(8'h00), .A(addr[8:0]), .D(wdata[23:16]), .Q(q1[23:16]));
    gf180mcu_fd_ip_sram__sram512x8m8wm1 b1_3 (.CLK(clk), .CEN(cen1), .GWEN(~we[3]),
        .WEN(8'h00), .A(addr[8:0]), .D(wdata[31:24]), .Q(q1[31:24]));

    assign rdata = bank_q ? q1 : q0;
`else
    reg [31:0] mem [0:1023];
    reg [31:0] q;
    always @(posedge clk) begin
        if (en) begin
            if (we[0]) mem[addr][ 7: 0] <= wdata[ 7: 0];
            if (we[1]) mem[addr][15: 8] <= wdata[15: 8];
            if (we[2]) mem[addr][23:16] <= wdata[23:16];
            if (we[3]) mem[addr][31:24] <= wdata[31:24];
            q <= mem[addr];
        end
    end
    assign rdata = q;
`endif
endmodule

`default_nettype wire
