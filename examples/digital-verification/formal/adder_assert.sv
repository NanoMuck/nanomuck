// All input combinations are unconstrained. No assumptions hide failing cases.
module adder_assert(input wire a, b, cin);
  wire sum, carry;
  adder dut (.a(a), .b(b), .cin(cin), .sum(sum), .carry(carry));
  always @* assert ({carry, sum} == ({1'b0, a} + {1'b0, b} + {1'b0, cin}));
endmodule
