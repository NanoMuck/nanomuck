// A value of the clock ca goes straight into a memory that works with the clock cb. Alone, the
// memory can take it while it changes. With OWN_MOMENT it chooses its moment, but it knows nothing
// of ca, so that is as wrong. With HANDSHAKE the value stands still: ca says through two registers
// that it is ready, and changes it only when cb has answered through two registers.
module into_memory(input wire ca, input wire cb, input wire rst_n, input wire put,
                   input wire [3:0] d, input wire [1:0] w, input wire [1:0] r, output reg [3:0] q);
  reg [3:0] a;
  reg [3:0] store [0:3];
`ifdef HANDSHAKE
  reg ready, answer1, answer2, ready1, ready2, seen;
  wire take = ready2 != seen;
  always @(posedge ca or negedge rst_n)
    if (!rst_n) {ready, answer1, answer2} <= 0;
    else begin
      {answer2, answer1} <= {answer1, seen};
      if (put && ready == answer2) ready <= ~ready;
    end
  always @(posedge ca) if (put && ready == answer2) a <= d;
  always @(posedge cb or negedge rst_n)
    if (!rst_n) {ready1, ready2, seen} <= 0;
    else {seen, ready2, ready1} <= {ready2, ready1, ready};
`else
  always @(posedge ca) a <= d;
`ifdef OWN_MOMENT
  reg [1:0] count;
  wire take = count == 3;
  always @(posedge cb or negedge rst_n) if (!rst_n) count <= 0; else count <= count + 1'b1;
`else
  wire take = 1'b1;
`endif
`endif
  always @(posedge cb) if (take) store[w] <= a;
  always @(posedge cb) q <= store[r];
endmodule
