// SPDX-License-Identifier: Apache-2.0
// trace_check - compares every finished instruction and every trap of the processor with the
// golden trace that verify/rv32e_model.py wrote, and stops at the first difference.
`timescale 1ns/1ps
`default_nettype none

module trace_check #(
    parameter TRACE_FILE = "../../../sw/images/selftest.trace"
) (
    input  wire         clk, rst_n, enable,
    input  wire  [24:2] pc,
    input  wire  [31:0] ir,
    input  wire         retire, trap,
    input  wire  [31:0] trap_cause,
    input  wire         rf_we,
    input  wire   [3:0] rf_waddr,
    input  wire  [31:0] rf_wdata,
    input  wire         store,
    input  wire   [1:0] store_size,
    input  wire  [31:0] store_addr, store_data,
    output logic        failed,
    output logic [12:0] checked
);
    // ---- the golden trace: one line = five words  pc, kind, value, address, data ----
    logic [159:0] golden [0:4095];
    logic  [12:0] total;                 // lines in the file; all are right when checked == total

    initial begin : load
        integer file, got, count;
        reg [8*64-1:0] text;
        count = 0;
        file = $fopen(TRACE_FILE, "r");
        if (file == 0) begin
            $display("TRACE FAIL: cannot open %s. Build the program again with sw/asm.py and", TRACE_FILE);
            $display("            the trace with verify/rv32e_model.py (see GUIDE.md).");
            $fatal(1);
        end
        got = $fgets(text, file);
        while (got != 0) begin
            if (got > 1) count = count + 1;
            got = $fgets(text, file);
        end
        $fclose(file);
        if (count < 1 || count > 4096) begin
            $display("TRACE FAIL: %s has %0d lines, allowed are 1 to 4096", TRACE_FILE, count);
            $fatal(1);
        end
        $readmemh(TRACE_FILE, golden, 0, count - 1);
        total = count[12:0];
    end

    // ---- what the instruction did since the last retire or trap, this clock included ----
    logic        old_write, old_store;
    logic  [3:0] old_reg;
    logic  [1:0] old_size;
    logic [31:0] old_value, old_addr, old_data;

    wire         new_write = rf_we && rf_waddr != 4'd0;
    wire         did_write = new_write || old_write;
    wire         did_store = store || old_store;
    wire   [3:0] the_reg   = new_write ? rf_waddr : old_reg;
    wire  [31:0] the_value = new_write ? rf_wdata : old_value;
    wire   [1:0] the_size  = store ? store_size : old_size;
    wire  [31:0] the_addr  = store ? store_addr : old_addr;
    wire  [31:0] the_data  = store ? store_data : old_data;

    // the same five words as in the file
    wire  [31:0] word_pc    = {7'd0, pc, 2'b00};
    wire  [31:0] word_kind  = trap      ? 32'hF000_0000 :
                              did_store ? {4'h1, 26'd0, the_size} :
                              did_write ? {28'd0, the_reg} : 32'd0;
    wire  [31:0] word_value = trap ? trap_cause : (did_write && !did_store) ? the_value : 32'd0;
    wire  [31:0] word_addr  = (did_store && !trap) ? the_addr : 32'd0;
    wire  [31:0] word_data  = (trap || !did_store) ? 32'd0 :
                              the_size == 2'd0 ? {24'd0, the_data[7:0]} :
                              the_size == 2'd1 ? {16'd0, the_data[15:0]} : the_data;
    wire [159:0] seen = {word_pc, word_kind, word_value, word_addr, word_data};

    // things that are wrong whatever the trace says
    wire twice    = (new_write && old_write) || (store && old_store) || (did_write && did_store);
    wire unwanted = trap && (retire || did_write || did_store);
    wire [159:0] wanted = golden[checked[11:0]];

    task show(input [8*11-1:0] who, input [159:0] line);
        case (line[127:124])
            4'hF:    $display("  %s at %h: trap, cause %h", who, line[159:128], line[95:64]);
            4'h1:    $display("  %s at %h: store of size %0d, %h to address %h", who,
                              line[159:128], line[97:96], line[31:0], line[63:32]);
            default:
                if (line[99:96] == 4'd0)
                    $display("  %s at %h: no register written", who, line[159:128]);
                else
                    $display("  %s at %h: x%0d = %h", who, line[159:128], line[99:96], line[95:64]);
        endcase
    endtask

    always @(posedge clk) begin
        if (!rst_n) begin
            failed    <= 1'b0;
            checked   <= 13'd0;
            old_write <= 1'b0;
            old_store <= 1'b0;
        end else if (enable && !failed && checked != total) begin
            if (retire || trap) begin
                old_write <= 1'b0;
                old_store <= 1'b0;
                if (seen !== wanted || twice || unwanted) begin
                    failed <= 1'b1;
                    $display("TRACE FAIL: instruction %0d of %0d is wrong (word %h)",
                             checked + 13'd1, total, ir);
                    show("should be: ", wanted);
                    show("the chip:  ", seen);
                    if (twice)
                        $display("  one instruction wrote two things");
                    if (unwanted)
                        $display("  a trapped instruction changed a register or the memory, or also finished");
                    $display("  Find the address in the .lst file beside the program image.");
                end else begin
                    checked <= checked + 13'd1;
                end
            end else begin
                if (twice) begin
                    failed <= 1'b1;
                    $display("TRACE FAIL: after %0d instructions, one instruction wrote two things (at %h)",
                             checked, word_pc);
                end
                old_write <= did_write;
                old_store <= did_store;
                old_reg   <= the_reg;
                old_value <= the_value;
                old_size  <= the_size;
                old_addr  <= the_addr;
                old_data  <= the_data;
            end
        end
    end
endmodule

`default_nettype wire
