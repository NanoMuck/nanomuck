// An asynchronous FIFO. Its pointers cross in Gray code through two registers in a row. With
// BINARY they cross as plain numbers, with BARE without the two registers: both are wrong. With
// SHOWN the word goes straight to an output, so no register takes it over.
module fifo(input wire wclk, input wire wrst_n, input wire push, input wire [3:0] din,
            output wire full, input wire rclk, input wire rrst_n, input wire pop,
`ifdef SHOWN
            output wire [3:0] dout, output wire empty);
`else
            output reg [3:0] dout, output wire empty);
`endif
  reg [3:0] store [0:3];
  reg [2:0] wbin, wptr, rbin, rptr, wr1, wr2, rw1, rw2;
  wire [2:0] wnext = wbin + {2'b0, push & ~full};
  wire [2:0] rnext = rbin + {2'b0, pop & ~empty};
`ifdef BINARY
  wire [2:0] wcode = wnext, rcode = rnext;
  assign full = wptr == {~wr2[2], wr2[1:0]};
`else
  wire [2:0] wcode = wnext ^ (wnext >> 1), rcode = rnext ^ (rnext >> 1);
  assign full = wptr == {~wr2[2:1], wr2[0]};
`endif
  assign empty = rptr == rw2;
  always @(posedge wclk or negedge wrst_n)
    if (!wrst_n) {wbin, wptr} <= 0;
    else {wbin, wptr} <= {wnext, wcode};
  always @(posedge rclk or negedge rrst_n)
    if (!rrst_n) {rbin, rptr} <= 0;
    else {rbin, rptr} <= {rnext, rcode};
`ifdef BARE
  always @* {wr2, wr1, rw2, rw1} = {rptr, rptr, wptr, wptr};
`else
  always @(posedge wclk or negedge wrst_n)
    if (!wrst_n) {wr2, wr1} <= 0;
    else {wr2, wr1} <= {wr1, rptr};
  always @(posedge rclk or negedge rrst_n)
    if (!rrst_n) {rw2, rw1} <= 0;
    else {rw2, rw1} <= {rw1, wptr};
`endif
  always @(posedge wclk) if (push & ~full) store[wbin[1:0]] <= din;
`ifdef SHOWN
  assign dout = store[rbin[1:0]];
`else
  always @(posedge rclk) if (pop & ~empty) dout <= store[rbin[1:0]];
`endif
endmodule
