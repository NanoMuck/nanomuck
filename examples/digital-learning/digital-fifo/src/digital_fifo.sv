// A queue for four bytes: first in, first out. An accepted read puts the oldest byte on dout at the
// next clock edge. A write to a full queue and a read from an empty queue are ignored.
module digital_fifo (
  input  logic       clk,
  input  logic       rst_n,
  input  logic       wr,
  input  logic       rd,
  input  logic [7:0] din,
  output logic [7:0] dout,
  output logic [2:0] level,
  output logic       full,
  output logic       empty
);
  logic       take_write, take_read;
  logic [1:0] write_at, read_at;
  logic [7:0] word0, word1, word2, word3;
  logic [7:0] oldest;

  fifo_ctrl control (
    .clk(clk), .rst_n(rst_n), .wr(wr), .rd(rd),
    .take_write(take_write), .take_read(take_read),
    .write_at(write_at), .read_at(read_at),
    .level(level), .full(full), .empty(empty)
  );

  // The four words need no reset: the control block never reads a place before it was written.
  always_ff @(posedge clk) begin
    if (take_write) begin
      case (write_at)
        2'd0: word0 <= din;
        2'd1: word1 <= din;
        2'd2: word2 <= din;
        default: word3 <= din;
      endcase
    end
  end

  always_comb begin
    case (read_at)
      2'd0: oldest = word0;
      2'd1: oldest = word1;
      2'd2: oldest = word2;
      default: oldest = word3;
    endcase
  end

  always_ff @(posedge clk) begin
    if (!rst_n)
      dout <= 8'd0;
    else if (take_read)
      dout <= oldest;
  end
endmodule
