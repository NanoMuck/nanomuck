// spi_tb: mcu_spi alone, with the models of both memory chips.
// SPDX-License-Identifier: Apache-2.0
//
// It checks the data of every kind of access and counts the clocks that each one takes. The memory
// models check the protocol at the same time. At the end come 400 random accesses, compared with
// a copy of the RAM and with a small calculation of the clocks.
`timescale 1ns/1ps
`default_nettype none

module spi_tb;
    localparam logic [1:0] BYTE = 2'd0;
    localparam logic [1:0] HALF = 2'd1;
    localparam logic [1:0] WORD = 2'd2;

    logic        clk = 1'b0;
    logic        rst_n = 1'b0;
    logic        req_valid = 1'b0;
    logic        req_instr = 1'b0;
    logic        req_seq = 1'b0;
    logic        req_ram = 1'b0;
    logic        req_write = 1'b0;
    logic        req_cmd = 1'b0;
    logic [1:0]  req_size = WORD;
    logic [23:0] req_addr = 24'd0;
    logic [31:0] req_wdata = 32'd0;
    wire         req_ready;
    wire  [31:0] req_rdata;
    wire         flash_cs_n, ram_cs_n, sck, mosi;

    always #20 clk = ~clk;

    // ---- Both memories on the same wires -------------------------------------------------------
    // While no memory sends, the wire can be anything: here it is a random bit.
    logic noise = 1'b0;
    wire  flash_miso, flash_sending, ram_miso, ram_sending;
    wire  miso = flash_sending ? flash_miso : (ram_sending ? ram_miso : noise);
    always @(negedge clk) noise = 1'($urandom_range(1));

    mcu_spi dut (
        .clk(clk), .rst_n(rst_n),
        .req_valid(req_valid), .req_instr(req_instr), .req_seq(req_seq), .req_ram(req_ram),
        .req_write(req_write), .req_cmd(req_cmd), .req_size(req_size), .req_addr(req_addr),
        .req_wdata(req_wdata), .req_ready(req_ready), .req_rdata(req_rdata),
        .flash_cs_n(flash_cs_n), .ram_cs_n(ram_cs_n), .sck(sck), .mosi(mosi), .miso(miso));

    spi_flash_model u_flash (
        .rst_n(rst_n), .cs_n(flash_cs_n), .sck(sck), .mosi(mosi),
        .miso(flash_miso), .sending(flash_sending),
        .wp_n(1'b1), .hold_n(1'b1), .other_cs_n(ram_cs_n));

    spi_ram_model u_ram (
        .rst_n(rst_n), .cs_n(ram_cs_n), .sck(sck), .mosi(mosi),
        .miso(ram_miso), .sending(ram_sending));

    // ---- Both selects have to be high for two clocks between two accesses ----------------------
    int high = 2;
    always @(negedge clk)
        if (!rst_n)                        high = 2;
        else if (flash_cs_n && ram_cs_n)   high = high + 1;
        else begin
            if (high == 1) $fatal(1, "FAIL: spi_tb: the select was high for only one clock");
            high = 0;
        end

    // ---- One request ---------------------------------------------------------------------------
    int          accesses = 0;
    int          clocks = 0;               // from the first clock of the request to req_ready
    logic [31:0] answer = 32'd0;

    task automatic access(input logic [1:0] kind, input logic seq, input logic ram,
                          input logic [1:0] size, input logic [23:0] addr,
                          input logic [31:0] data);
        // kind: 0 read, 1 write, 2 instruction, 3 command
        req_valid = 1'b1;
        req_instr = kind == 2'd2;
        req_seq   = seq;
        req_ram   = ram;
        req_write = kind == 2'd1 || kind == 2'd3;
        req_cmd   = kind == 2'd3;
        req_size  = size;
        req_addr  = addr;
        req_wdata = data;
        clocks    = 1;
        @(negedge clk);
        while (!req_ready) begin
            clocks = clocks + 1;
            if (clocks > 300) $fatal(1, "FAIL: spi_tb: no answer after 300 clocks");
            @(negedge clk);
        end
        clocks = clocks + 1;
        answer = req_rdata;
        case (size)                        // mcu_bus clears the upper bits
            BYTE:    answer = {24'd0, answer[7:0]};
            HALF:    answer = {16'd0, answer[15:0]};
            default: answer = req_rdata;
        endcase
        @(negedge clk);
        if (req_ready) $fatal(1, "FAIL: spi_tb: req_ready is 1 for more than one clock");
        req_valid = 1'b0;                  // at least one clock without a request
        req_wdata = $urandom;
        req_addr  = 24'($urandom);
        accesses  = accesses + 1;
        @(negedge clk);
    endtask

    task automatic check(input logic [31:0] wanted, input int wanted_clocks);
        if (answer !== wanted)
            $fatal(1, "FAIL: spi_tb: access %0d read %h, not %h", accesses, answer, wanted);
        if (clocks != wanted_clocks)
            $fatal(1, "FAIL: spi_tb: access %0d took %0d clocks, not %0d", accesses, clocks,
                   wanted_clocks);
    endtask

    task automatic check_ram(input logic [15:0] addr, input logic [7:0] wanted);
        if (u_ram.memory[addr] !== wanted)
            $fatal(1, "FAIL: spi_tb: RAM byte %h is %h, not %h", addr, u_ram.memory[addr], wanted);
    endtask

    // The flash holds a pattern in which every byte of the first 64 KB depends on its address.
    function automatic logic [7:0] pattern(input logic [15:0] addr);
        pattern = (addr[7:0] ^ 8'h5A) + addr[15:8] + {addr[3:0], 4'd0};
    endfunction
    function automatic logic [31:0] pattern_word(input logic [15:0] addr);
        pattern_word = {pattern(addr + 16'd3), pattern(addr + 16'd2), pattern(addr + 16'd1),
                        pattern(addr)};
    endfunction

    // ---- Random accesses -----------------------------------------------------------------------
    logic [7:0]  copy [0:255];             // what the RAM has to hold
    logic [23:0] fetched = 24'd0;          // address of the last instruction
    logic        open = 1'b0;              // the flash is still selected
    logic [1:0]  r_kind = 2'd0;
    logic        r_seq = 1'b0;
    logic        r_ram = 1'b0;
    logic [1:0]  r_size = 2'd0;
    logic [23:0] r_addr = 24'd0;
    logic [31:0] r_data = 32'd0;
    logic [31:0] wanted = 32'd0;
    int          need = 0;

    task automatic random_access;
        r_kind = 2'($urandom_range(2));
        r_seq  = r_kind == 2'd2 && $urandom_range(3) != 0;
        r_ram  = r_kind == 2'd1 || (!r_seq && $urandom_range(1) == 1);
        r_size = (r_kind == 2'd2) ? WORD : 2'($urandom_range(2));
        r_data = $urandom;
        r_addr = r_seq ? (fetched + 24'd4) : {16'd0, 8'($urandom_range(255))};
        if (r_size == WORD) r_addr[1:0] = 2'd0;
        if (r_size == HALF) r_addr[0]   = 1'b0;
        if (r_ram) wanted = {copy[r_addr[7:0] + 8'd3], copy[r_addr[7:0] + 8'd2],
                             copy[r_addr[7:0] + 8'd1], copy[r_addr[7:0]]};
        else       wanted = pattern_word(r_addr[15:0]);
        if (r_size == BYTE) wanted = {24'd0, wanted[7:0]};
        if (r_size == HALF) wanted = {16'd0, wanted[15:0]};

        need = 66 + ((r_size == WORD) ? 64 : ((r_size == HALF) ? 32 : 16));
        if (open && r_seq) need = 65;
        else if (open)     need = need + 2;

        access(r_kind, r_seq, r_ram, r_size, r_addr, r_data);
        if (r_kind == 2'd1) begin
            answer = wanted;               // a write has no answer, only its clocks count
            copy[r_addr[7:0]] = r_data[7:0];
            if (r_size != BYTE) copy[r_addr[7:0] + 8'd1] = r_data[15:8];
            if (r_size == WORD) begin
                copy[r_addr[7:0] + 8'd2] = r_data[23:16];
                copy[r_addr[7:0] + 8'd3] = r_data[31:24];
            end
        end
        check(wanted, need);
        open = r_kind == 2'd2 && !r_ram;
        if (r_kind == 2'd2 && !r_ram) fetched = r_addr;
        repeat ($urandom_range(5)) @(negedge clk);
    endtask

    initial begin
        for (int i = 0; i < 65536; i++) u_flash.memory[i[15:0]] = pattern(i[15:0]);
        for (int i = 0; i < 256; i++) copy[i[7:0]] = 8'hA5;
        repeat (4) @(negedge clk);
        if ({flash_cs_n, ram_cs_n, sck} !== 3'b110)
            $fatal(1, "FAIL: spi_tb: in reset both selects have to be 1 and SCK 0");
        rst_n = 1'b1;
        repeat (3) @(negedge clk);

        // The first request sends the byte FFh first (19 clocks), then it is a normal one.
        access(2'd2, 1'b0, 1'b0, WORD, 24'h000000, 32'd0);
        check(pattern_word(16'h0000), 149);
        // Straight code: 65 clocks per word, also after a pause.
        access(2'd2, 1'b1, 1'b0, WORD, 24'h000004, 32'd0);
        check(pattern_word(16'h0004), 65);
        repeat (9) @(negedge clk);
        access(2'd2, 1'b1, 1'b0, WORD, 24'h000008, 32'd0);
        check(pattern_word(16'h0008), 65);
        // A jump closes the open flash first: 2 clocks more.
        access(2'd2, 1'b0, 1'b0, WORD, 24'h001234, 32'd0);
        check(pattern_word(16'h1234), 132);

        // Data from flash, each size. The first one finds the flash open, then it is closed.
        access(2'd0, 1'b0, 1'b0, BYTE, 24'h000103, 32'd0);
        check({24'd0, pattern(16'h0103)}, 84);
        access(2'd0, 1'b0, 1'b0, HALF, 24'h000106, 32'd0);
        check({16'd0, pattern(16'h0107), pattern(16'h0106)}, 98);
        access(2'd0, 1'b0, 1'b0, WORD, 24'h000108, 32'd0);
        check(pattern_word(16'h0108), 130);
        // After a load the flash is closed: the next word of the program needs its address again.
        access(2'd2, 1'b1, 1'b0, WORD, 24'h001238, 32'd0);
        check(pattern_word(16'h1238), 130);

        // Wake the RAM with 66h and 99h, then write and read it.
        access(2'd3, 1'b0, 1'b1, WORD, 24'h000030, 32'h1234_5666);
        check(answer, 20);
        access(2'd3, 1'b0, 1'b1, BYTE, 24'h000030, 32'h1234_5699);
        check(answer, 18);
        access(2'd1, 1'b0, 1'b1, WORD, 24'h000010, 32'h8765_4321);
        check(answer, 130);
        check_ram(16'h000F, 8'hA5);
        check_ram(16'h0010, 8'h21);        // the low byte is at the low address
        check_ram(16'h0011, 8'h43);
        check_ram(16'h0012, 8'h65);
        check_ram(16'h0013, 8'h87);
        check_ram(16'h0014, 8'hA5);
        access(2'd0, 1'b0, 1'b1, WORD, 24'h000010, 32'd0);
        check(32'h8765_4321, 130);
        access(2'd1, 1'b0, 1'b1, HALF, 24'h000012, 32'h5555_BEEF);
        check(answer, 98);
        access(2'd1, 1'b0, 1'b1, BYTE, 24'h000011, 32'h5555_5577);
        check(answer, 82);
        access(2'd0, 1'b0, 1'b1, WORD, 24'h000010, 32'd0);
        check(32'hBEEF_7721, 130);
        access(2'd0, 1'b0, 1'b1, HALF, 24'h000012, 32'd0);
        check(32'h0000_BEEF, 98);
        access(2'd0, 1'b0, 1'b1, BYTE, 24'h000013, 32'd0);
        check(32'h0000_00BE, 82);
        check_ram(16'h0014, 8'hA5);
        // An instruction from RAM closes the RAM every time. "The next word" is no shortcut there.
        access(2'd2, 1'b0, 1'b1, WORD, 24'h000010, 32'd0);
        check(32'hBEEF_7721, 130);
        if (ram_cs_n !== 1'b1)
            $fatal(1, "FAIL: spi_tb: the RAM stays selected after an instruction");
        access(2'd2, 1'b1, 1'b1, WORD, 24'h000014, 32'd0);
        check(32'hA5A5_A5A5, 130);

        // The last word of the flash, then the first word of the RAM: the address goes straight on,
        // but it is another chip.
        access(2'd2, 1'b0, 1'b0, WORD, 24'hFFFFFC, 32'd0);
        check(32'hFFFF_FFFF, 130);
        access(2'd2, 1'b1, 1'b1, WORD, 24'h000000, 32'd0);
        check(32'hA5A5_A5A5, 132);

        for (int i = 0; i < 256; i++) copy[i[7:0]] = u_ram.memory[i[15:0]];
        repeat (400) random_access;
        for (int i = 0; i < 256; i++) check_ram(i[15:0], copy[i[7:0]]);

        // A reset in the middle of an access releases both memories at once.
        req_valid = 1'b1;
        req_write = 1'b0;
        req_instr = 1'b1;
        req_seq   = 1'b0;
        req_ram   = 1'b0;
        repeat (30) @(negedge clk);
        if (flash_cs_n !== 1'b0) $fatal(1, "FAIL: spi_tb: the flash is not selected");
        rst_n = 1'b0;
        #1;
        if ({flash_cs_n, ram_cs_n, sck} !== 3'b110)
            $fatal(1, "FAIL: spi_tb: a reset has to release the memories");

        $display("PASS: spi_tb: %0d accesses had the right data and the right number of clocks.",
                 accesses);
        $finish;
    end
endmodule
`default_nettype wire
