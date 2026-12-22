// mcu_spi: reads and writes the flash and the RAM chip over one SPI bus, bit by bit.
// SPDX-License-Identifier: Apache-2.0
//
// SPI mode 0: SCK rests at 0. MOSI changes when SCK falls, the memory looks at it when SCK rises.
// The memory changes MISO when SCK falls, and this block looks at MISO at the next fall, a whole
// SCK period later. One bit takes two clocks.
//
//   read      03h, 24 address bits, then the memory sends its bytes in address order
//   write     02h, 24 address bits, then the bytes follow
//   command   one byte only (RAM_CMD)
//
// After an instruction from flash the chip select stays low. If the next request is for the word
// behind it (req_seq), the flash just goes on sending: 32 bits instead of 64. Every other request
// first takes the chip select high for two clocks.
//
// The first request after a reset is always an instruction from flash. It begins with the byte FFh,
// which ends the "continuous read" mode in which another controller may have left the flash.
//
// There is one shift register. Bits leave it at the top (MOSI) while MISO comes in at the bottom.
// So MOSI repeats old bits while data come in. The memory does not look at them.
`default_nettype none

module mcu_spi (
    input  wire         clk,
    input  wire         rst_n,
    input  wire         req_valid,    // request; all req_ inputs stay the same until req_ready
    input  wire         req_instr,    // an instruction
    input  wire         req_seq,      // the word behind the last instruction
    input  wire         req_ram,      // 1 RAM, 0 flash
    input  wire         req_write,
    input  wire         req_cmd,      // send only the byte req_wdata[7:0]
    input  wire  [1:0]  req_size,     // 0 byte, 1 half word, 2 word
    input  wire  [23:0] req_addr,
    input  wire  [31:0] req_wdata,
    output logic        req_ready,    // 1 for one clock: done, req_rdata is valid
    output logic [31:0] req_rdata,    // value in the low bits; mcu_bus clears the others
    output logic        flash_cs_n,   // these four go to the pins straight from flip-flops
    output logic        ram_cs_n,
    output logic        sck,
    output logic        mosi,
    input  wire         miso
);
    localparam logic [1:0] IDLE = 2'd0;   // wait for a request; start it in the same clock
    localparam logic [1:0] BITS = 2'd1;   // two clocks per bit: first SCK = 0, then SCK = 1
    localparam logic [1:0] DONE = 2'd2;   // the last bit is in
    localparam logic [1:0] GAP  = 2'd3;   // chip select high; the clock after this is the second

    logic [1:0]  state;
    logic        awake;                   // the byte FFh was sent
    logic        last_part;               // 0: command and address, 1: the data or a single byte
    logic [4:0]  bits_left;               // how many more bits this part has after this one
    logic [31:0] shift;

    // The byte with the lowest address goes first.
    wire [31:0] write_bytes = {req_wdata[7:0], req_wdata[15:8], req_wdata[23:16], req_wdata[31:24]};

    wire go_on   = ~flash_cs_n & req_instr & req_seq & ~req_ram;
    // MISO floats while no memory sends, so it only counts while data come in.
    wire data_in = miso & last_part & ~req_write;

    always_ff @(posedge clk or negedge rst_n)
        if (!rst_n) begin
            state      <= IDLE;
            awake      <= 1'b0;
            last_part  <= 1'b0;
            bits_left  <= 5'd0;
            shift      <= 32'd0;
            flash_cs_n <= 1'b1;
            ram_cs_n   <= 1'b1;
            sck        <= 1'b0;
        end else
            case (state)
                IDLE:
                    if (req_valid) begin
                        if (go_on) begin                   // the first bit waits on MISO already
                            bits_left <= 5'd31;
                            sck       <= 1'b1;
                            state     <= BITS;
                        end else if (!flash_cs_n) begin    // close the flash first
                            flash_cs_n <= 1'b1;
                            state      <= GAP;
                        end else begin
                            flash_cs_n <= req_ram;
                            ram_cs_n   <= ~req_ram;
                            last_part  <= ~awake | req_cmd;
                            bits_left  <= (awake & ~req_cmd) ? 5'd31 : 5'd7;
                            state      <= BITS;
                            if (!awake)       shift <= 32'hFFFF_FFFF;
                            else if (req_cmd) shift <= write_bytes;
                            else              shift <= {7'b0000001, ~req_write, req_addr};
                        end
                    end
                BITS: begin
                    sck <= ~sck;
                    if (sck) begin                         // SCK falls: take a bit, show the next
                        shift     <= {shift[30:0], data_in};
                        bits_left <= bits_left - 5'd1;
                        if (bits_left == 5'd0) begin
                            if (last_part)
                                state <= DONE;
                            else begin
                                last_part <= 1'b1;
                                bits_left <= {req_size[1], req_size != 2'd0, 3'd7};  // 7, 15, 31
                                if (req_write) shift <= write_bytes;
                            end
                        end
                    end
                end
                DONE: begin
                    awake <= 1'b1;
                    if (awake & req_instr & ~req_ram)      // the flash stays selected
                        state <= IDLE;
                    else begin
                        flash_cs_n <= 1'b1;
                        ram_cs_n   <= 1'b1;
                        state      <= GAP;
                    end
                end
                default: state <= IDLE;                    // GAP
            endcase

    assign mosi      = shift[31];
    assign req_ready = (state == DONE) & awake;

    // The last byte that came in is the one with the highest address.
    assign req_rdata = {shift[7:0], shift[15:8],
                        req_size[1] ? shift[23:16] : shift[7:0],
                        req_size[1] ? shift[31:24] : (req_size[0] ? shift[15:8] : shift[7:0])};
endmodule
`default_nettype wire
