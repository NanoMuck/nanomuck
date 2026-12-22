// mcu_timer: counts clocks and raises an alarm at a chosen time.
// SPDX-License-Identifier: Apache-2.0
//
//   register 0  TIME          counts every clock
//   register 1  TIMECMP       the time of the alarm; writing it also clears the alarm
//   register 2  TIMER_STATUS  bit 0: the alarm, set when TIME equals TIMECMP
//
// The alarm only compares for "equal". A TIMECMP that has passed already matches again after
// 2^32 clocks, so a program sets it a little ahead of TIME.
`default_nettype none

module mcu_timer (
    input  wire         clk,
    input  wire         rst_n,
    input  wire         sel,          // 1 for one clock: the program reads or writes a register
    input  wire         write,
    input  wire  [1:0]  reg_no,
    input  wire  [31:0] wdata,
    output logic [31:0] rdata,
    output logic        irq
);
    logic [31:0] now;
    logic [31:0] alarm_time;
    logic        alarm;

    always_ff @(posedge clk or negedge rst_n)
        if (!rst_n) begin
            now        <= 32'd0;
            alarm_time <= 32'hFFFF_FFFF;
            alarm      <= 1'b0;
        end else begin
            now <= now + 32'd1;
            if (sel & write & (reg_no == 2'd1)) begin
                alarm_time <= wdata;
                alarm      <= 1'b0;
            end else if (now == alarm_time)
                alarm <= 1'b1;
        end

    always_comb
        case (reg_no)
            2'd0:    rdata = now;
            2'd1:    rdata = alarm_time;
            2'd2:    rdata = {31'd0, alarm};
            default: rdata = 32'd0;
        endcase

    assign irq = alarm;
endmodule
`default_nettype wire
