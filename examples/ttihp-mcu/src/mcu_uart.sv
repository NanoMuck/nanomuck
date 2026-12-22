// mcu_uart: sends and receives bytes on one wire each: start bit 0, 8 data bits, stop bit 1.
// SPDX-License-Identifier: Apache-2.0
//
//   register 0  UART_DATA    write: send this byte (ignored while busy); read: last byte received
//   register 1  UART_STATUS  bit 0 ready to send, bit 1 a byte waits, bit 2 a byte was lost: a new
//                            one came before the last one was read. Writing a 1 clears bit 2
//   register 2  UART_DIV     clocks per bit
//   register 3  UART_IE      bit 0: interrupt while a byte waits
//
// The lowest data bit goes first. The receiver waits for the line to fall, goes to the middle of
// the start bit and from there looks once per bit.
`default_nettype none

module mcu_uart (
    input  wire         clk,
    input  wire         rst_n,
    input  wire         sel,          // 1 for one clock: the program reads or writes a register
    input  wire         write,
    input  wire  [1:0]  reg_no,
    input  wire  [11:0] wdata,
    output logic [31:0] rdata,
    output logic        irq,
    input  wire         rxd,          // already in step with the clock
    output logic        txd
);
    logic [11:0] divisor;

    wire write_data   = sel &  write & (reg_no == 2'd0);
    wire read_data    = sel & ~write & (reg_no == 2'd0);
    wire write_status = sel &  write & (reg_no == 2'd1);

    // ---- Send ----------------------------------------------------------------------------------
    logic [8:0]  tx_shift;            // bit 0 is on the wire
    logic [3:0]  tx_bits;             // bits still to send, with start and stop; 0 = ready
    logic [11:0] tx_clocks;           // clocks until the next bit

    wire tx_ready = tx_bits == 4'd0;

    always_ff @(posedge clk or negedge rst_n)
        if (!rst_n) begin
            tx_shift  <= 9'h1FF;
            tx_bits   <= 4'd0;
            tx_clocks <= 12'd0;
        end else if (tx_ready) begin
            if (write_data) begin
                tx_shift  <= {wdata[7:0], 1'b0};
                tx_bits   <= 4'd10;
                tx_clocks <= divisor;
            end
        end else if (tx_clocks == 12'd1) begin
            tx_shift  <= {1'b1, tx_shift[8:1]};
            tx_bits   <= tx_bits - 4'd1;
            tx_clocks <= divisor;
        end else
            tx_clocks <= tx_clocks - 12'd1;

    assign txd = tx_shift[0];

    // ---- Receive -------------------------------------------------------------------------------
    logic [7:0]  rx_shift;
    logic [3:0]  rx_bits;             // bits still to come, with start and stop; 0 = waiting
    logic [11:0] rx_clocks;           // clocks until the middle of the next bit
    logic [7:0]  rx_data;
    logic        rx_waits;
    logic        rx_lost;
    logic        enable;

    wire rx_look = (rx_bits != 4'd0) & (rx_clocks == 12'd1);
    wire rx_done = rx_look & (rx_bits == 4'd1) & rxd;     // without a stop bit the byte is dropped

    always_ff @(posedge clk or negedge rst_n)
        if (!rst_n) begin
            rx_shift  <= 8'd0;
            rx_bits   <= 4'd0;
            rx_clocks <= 12'd0;
        end else if (rx_bits == 4'd0) begin
            if (!rxd) begin
                rx_bits   <= 4'd10;
                rx_clocks <= {1'b0, divisor[11:1]};
            end
        end else if (rx_look) begin
            rx_shift  <= {rxd, rx_shift[7:1]};
            rx_clocks <= divisor;
            // A start bit that is gone in its middle was only a short pulse.
            rx_bits   <= ((rx_bits == 4'd10) & rxd) ? 4'd0 : (rx_bits - 4'd1);
        end else
            rx_clocks <= rx_clocks - 12'd1;

    always_ff @(posedge clk or negedge rst_n)
        if (!rst_n) begin
            divisor  <= 12'd217;
            enable   <= 1'b0;
            rx_data  <= 8'd0;
            rx_waits <= 1'b0;
            rx_lost  <= 1'b0;
        end else begin
            if (sel & write & (reg_no == 2'd2)) divisor <= wdata;
            if (sel & write & (reg_no == 2'd3)) enable  <= wdata[0];
            if (read_data)                      rx_waits <= 1'b0;
            if (write_status & wdata[2])        rx_lost  <= 1'b0;
            if (rx_done) begin
                rx_data  <= rx_shift;
                rx_waits <= 1'b1;
                if (rx_waits & ~read_data) rx_lost <= 1'b1;
            end
        end

    always_comb
        case (reg_no)
            2'd0:    rdata = {24'd0, rx_data};
            2'd1:    rdata = {29'd0, rx_lost, rx_waits, tx_ready};
            2'd2:    rdata = {20'd0, divisor};
            default: rdata = {31'd0, enable};
        endcase

    assign irq = enable & rx_waits;
endmodule
`default_nettype wire
