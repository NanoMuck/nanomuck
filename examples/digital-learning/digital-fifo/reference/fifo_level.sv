// The same decision as src/fifo_next.sv, written as a table from the rules. Reference equivalence
// proves that both give the same answer for every input.
module fifo_level (
  input  logic       wr,
  input  logic       rd,
  input  logic [2:0] level,
  output logic       take_write,
  output logic       take_read,
  output logic [2:0] next_level
);
  always_comb begin
    take_write = wr;
    take_read = rd;
    next_level = level;
    case ({wr, rd})
      2'b01: if (level == 3'd0) take_read = 1'b0;    // nothing to read
             else next_level = level - 3'd1;
      2'b10: if (level == 3'd4) take_write = 1'b0;   // no free place
             else next_level = level + 3'd1;
      2'b11: if (level == 3'd0) begin                // only the write: the word arrives too late
               take_read = 1'b0;
               next_level = 3'd1;
             end
      default: ;
    endcase
  end
endmodule
