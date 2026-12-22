// SPDX-License-Identifier: Apache-2.0
// random_tb - the processor alone with a small memory that answers after 0 to 3 clocks. It runs
// program.hex and compares every instruction with program.trace. verify/run_checks.py starts it.
`timescale 1ns/1ps
`default_nettype none

module random_tb;
    logic clk = 1'b0;
    logic rst_n = 1'b0;
    always #10 clk = ~clk;

    wire        bus_valid, bus_instr, bus_seq, bus_write;
    wire  [1:0] bus_size;
    wire [31:0] bus_addr, bus_wdata;
    wire        bus_ready;
    logic [31:0] bus_rdata;

    mcu_core u_core (
        .clk(clk), .rst_n(rst_n),
        .bus_valid(bus_valid), .bus_instr(bus_instr), .bus_seq(bus_seq), .bus_write(bus_write),
        .bus_size(bus_size), .bus_addr(bus_addr), .bus_wdata(bus_wdata),
        .bus_ready(bus_ready), .bus_rdata(bus_rdata),
        .irq_timer(1'b0), .irq_ext(1'b0));

    // ---- memory: 4 KB of flash that repeat, 256 bytes of RAM, everything else reads 0 ----
    logic [7:0] flash [0:4095];
    logic [7:0] ram [0:255];
    initial $readmemh("program.hex", flash);

    // the data is worked out in the middle of the clock, when the address is there
    integer n;
    always @(negedge clk) begin
        bus_rdata = 32'd0;
        for (n = 0; n < (1 << bus_size); n = n + 1)
            case (bus_addr[31:24])
                8'h00:   bus_rdata[8*n +: 8] = flash[bus_addr[11:0] + n[11:0]];
                8'h01:   bus_rdata[8*n +: 8] = ram[bus_addr[7:0] + n[7:0]];
                default: ;
            endcase
    end

    // ---- answer after 0 to 3 clocks, different every time ----
    logic [1:0] left;
    logic [7:0] noise;
    assign bus_ready = bus_valid && left == 2'd0;
    always @(posedge clk) begin
        if (!rst_n) begin
            left  <= 2'd0;
            noise <= 8'h5A;
        end else begin
            noise <= {noise[6:0], noise[7] ^ noise[5] ^ noise[4] ^ noise[3]};
            if (bus_valid && left != 2'd0)
                left <= left - 2'd1;
            else
                left <= noise[1:0];
        end
    end
    always @(posedge clk)
        if (bus_ready && bus_write && bus_addr[31:24] == 8'h01) begin
            ram[bus_addr[7:0]] <= bus_wdata[7:0];
            if (bus_size != 2'd0)
                ram[bus_addr[7:0] + 8'd1] <= bus_wdata[15:8];
            if (bus_size == 2'd2) begin
                ram[bus_addr[7:0] + 8'd2] <= bus_wdata[23:16];
                ram[bus_addr[7:0] + 8'd3] <= bus_wdata[31:24];
            end
        end

    // ---- the rules of the bus ----
    logic [31:0] last_fetch;
    logic [68:0] waiting;
    logic        is_waiting, just_done;
    wire  [68:0] request = {bus_instr, bus_seq, bus_write, bus_size, bus_addr,
                            bus_write ? bus_wdata : 32'd0};
    always @(posedge clk) begin
        is_waiting <= rst_n && bus_valid && !bus_ready;
        just_done  <= rst_n && bus_ready;
        waiting    <= request;
        if (rst_n && is_waiting && (!bus_valid || request !== waiting))
            fail("a request changed before it was answered");
        if (rst_n && just_done && bus_valid)
            fail("a request follows the last one without a pause");
        if (bus_ready && bus_instr) begin
            last_fetch <= bus_addr;
            if (bus_seq && bus_addr != last_fetch + 32'd4)
                fail("bus_seq is 1, but this is not the next address");
        end
    end

    task fail(input [8*64-1:0] why);
        $display("RANDOM FAIL: %0s (address %h)", why, bus_addr);
        $fatal(1);
    endtask

    // ---- comparison ----
    wire        failed;
    wire [12:0] checked;
    trace_check #(.TRACE_FILE("program.trace")) u_trace (
        .clk(clk), .rst_n(rst_n), .enable(1'b1),
        .pc(u_core.pc), .ir(u_core.ir), .retire(u_core.retire), .trap(u_core.trap),
        .trap_cause(u_core.trap_cause), .rf_we(u_core.rf_we), .rf_waddr(u_core.rf_waddr),
        .rf_wdata(u_core.rf_wdata), .store(bus_valid && bus_write && bus_ready),
        .store_size(bus_size), .store_addr(bus_addr), .store_data(bus_wdata),
        .failed(failed), .checked(checked));

    integer clocks = 0;
    initial begin
        repeat (4) @(negedge clk);
        rst_n = 1'b1;
        while (checked != u_trace.total && !failed && clocks < 400000) begin
            @(negedge clk);
            clocks = clocks + 1;
        end
        if (failed || checked != u_trace.total) begin
            $display("RANDOM FAIL: %0d of %0d steps were right after %0d clocks",
                     checked, u_trace.total, clocks);
            $fatal(1);
        end
        $display("RANDOM PASS: %0d steps in %0d clocks", checked, clocks);
        $finish;
    end
endmodule

`default_nettype wire
