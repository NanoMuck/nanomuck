// What must always be true for the control block of the queue. The solver tries every value of wr,
// rd and rst_n at every clock edge. Nothing is assumed about them.
module fifo_assert (
  input wire clk,
  input wire rst_n,
  input wire wr,
  input wire rd
);
  wire take_write, take_read, full, empty;
  wire [1:0] write_at, read_at;
  wire [2:0] level;

  fifo_ctrl dut (
    .clk(clk), .rst_n(rst_n), .wr(wr), .rd(rd),
    .take_write(take_write), .take_read(take_read),
    .write_at(write_at), .read_at(read_at),
    .level(level), .full(full), .empty(empty)
  );

  // Count the accepted requests here too, from the rules and not from the circuit: a write needs a
  // free place or a read in the same cycle, a read needs a word. The counters go from 7 to 0; their
  // difference stays right, because the queue holds at most 4.
  reg [2:0] writes, reads;
  always @(posedge clk) begin
    if (!rst_n) begin
      writes <= 3'd0;
      reads <= 3'd0;
    end else begin
      if (wr && (!full || rd)) writes <= writes + 3'd1;
      if (rd && !empty) reads <= reads + 3'd1;
    end
  end

  wire good = level <= 3'd4 && level == writes - reads && level[1:0] == write_at - read_at;

  // The proof goes from one clock edge to the next: after a reset, and after every edge that started
  // in a good state, the state must be good. So from the first reset on it is good for ever.
  reg good_before;
  initial good_before = 1'b0;
  always @(posedge clk) good_before <= good || !rst_n;

  always @* if (good_before) begin
    assert (level <= 3'd4);                         // never more than four words
    assert (!(full && empty));                      // never full and empty together
    assert (level == writes - reads);               // nothing lost, nothing invented
    assert (level[1:0] == write_at - read_at);      // the two places fit the number of words
  end
endmodule
