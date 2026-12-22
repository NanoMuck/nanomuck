// asic_ram.sv - the chip's main RAM: 4 KB, built from GF180MCU SRAM macros.
//
// The core needs instruction fetch and data access every cycle, at a fixed one-cycle
// latency, with no wait signal (on the FPGA a dual-port block RAM provides that).
// GF180MCU's SRAM macros have one port. So the chip keeps TWO copies of the RAM, each
// 4 KB (rtl/asic/ram_copy.sv, eight macros each):
//
//   * the data copy serves every load and store;
//   * the instruction copy serves instruction fetch, and takes each store too, in any
//     cycle in which fetch is not reading RAM.
//
// While the bootloader runs (from the boot ROM) fetch never reads RAM, so a program it
// loads lands in both copies. The bootloader then enters the program with mret, which
// takes effect only when it commits, after every earlier store has been written. From
// then on fetch reads the instruction copy, and loads/stores use the data copy. The
// instruction copy is not updated by stores while code runs from RAM: self-modifying
// code is not supported (RV32IM has no FENCE.I).
//
// Same timing as the block RAM: address in cycle N, data in cycle N+1.
`default_nettype none

module asic_ram (
    input  wire        clk,
    input  wire        a_en,      // instruction fetch from RAM this cycle
    input  wire [9:0]  addr_a,    // word address (instruction fetch)
    output wire [31:0] rdata_a,
    input  wire        b_en,      // load or store to RAM this cycle
    input  wire [9:0]  addr_b,    // word address (data)
    input  wire [31:0] wdata_b,
    input  wire [3:0]  we_b,      // per-byte write enables (0000 = read)
    output wire [31:0] rdata_b
);
    wire store       = b_en && (we_b != 4'b0000);
    wire i_take_store = store && !a_en;           // fetch elsewhere: copy the store

    ram_copy u_icopy (
        .clk   (clk),
        .en    (a_en || i_take_store),
        .addr  (a_en ? addr_a : addr_b),
        .wdata (wdata_b),
        .we    (a_en ? 4'b0000 : we_b),
        .rdata (rdata_a)
    );

    ram_copy u_dcopy (
        .clk   (clk),
        .en    (b_en),
        .addr  (addr_b),
        .wdata (wdata_b),
        .we    (we_b),
        .rdata (rdata_b)
    );
endmodule

`default_nettype wire
