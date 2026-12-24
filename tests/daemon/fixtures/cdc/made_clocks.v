// The clocks of both memories are made from ca, one by a gate and one by a register. What takes a
// value over here has a fixed time to the moment when it changes. The structure does not show it.
// With APART the gate stands behind cb, a clock of its own: only the enable comes from ca. With
// NOT_KNOWN nothing else uses cb, so it cannot be told which input of the gate is the clock.
module made_clocks(input wire ca, input wire cb, input wire en, input wire [3:0] d,
                   input wire [1:0] w, input wire [1:0] r, output reg [3:0] q,
                   output reg [3:0] p, output reg ticks);
  reg [3:0] a;
  reg half = 0;
  reg on;
  reg [3:0] store [0:3];
  reg [3:0] other [0:3];
`ifdef APART
  wire gated = cb & on;
`elsif NOT_KNOWN
  wire gated = cb & on;
`else
  wire gated = ca & en;
`endif
  always @(posedge ca) a <= d;
  always @(posedge ca) on <= en;
  always @(posedge ca) half <= ~half;
`ifndef NOT_KNOWN
  always @(posedge cb) ticks <= en;
`endif
  always @(posedge gated) store[w] <= a;
  always @(posedge half) other[w] <= a;
  always @(posedge gated) q <= store[r];
  always @(posedge half) p <= other[r];
endmodule
