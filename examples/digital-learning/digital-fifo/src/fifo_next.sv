// Decides which requests the queue accepts and how many words it holds after the next clock edge.
// There is no register here: the outputs follow the inputs.
module fifo_next (
  input  logic       wr,
  input  logic       rd,
  input  logic [2:0] level,
  output logic       take_write,
  output logic       take_read,
  output logic [2:0] next_level
);
  // A read needs a word.
  assign take_read  = rd && level != 3'd0;
  // A write needs a free place. A read in the same cycle makes one.
  assign take_write = wr && (level != 3'd4 || take_read);
  assign next_level = level + {2'b00, take_write} - {2'b00, take_read};
endmodule
