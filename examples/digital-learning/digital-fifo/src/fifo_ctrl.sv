// The memory of the control side: where to write next, where to read next, how many words wait.
module fifo_ctrl (
  input  logic       clk,
  input  logic       rst_n,
  input  logic       wr,
  input  logic       rd,
  output logic       take_write,
  output logic       take_read,
  output logic [1:0] write_at,
  output logic [1:0] read_at,
  output logic [2:0] level,
  output logic       full,
  output logic       empty
);
  logic [2:0] next_level;

  fifo_next decide (
    .wr(wr), .rd(rd), .level(level),
    .take_write(take_write), .take_read(take_read), .next_level(next_level)
  );

  always_ff @(posedge clk) begin
    if (!rst_n) begin
      write_at <= 2'd0;
      read_at <= 2'd0;
      level <= 3'd0;
    end else begin
      // Two bits count 0, 1, 2, 3 and then 0 again: the four places form a ring.
      if (take_write) write_at <= write_at + 2'd1;
      if (take_read) read_at <= read_at + 2'd1;
      level <= next_level;
    end
  end

  assign full = level == 3'd4;
  assign empty = level == 3'd0;
endmodule
