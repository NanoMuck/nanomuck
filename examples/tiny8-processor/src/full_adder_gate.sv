// One bit of addition made from logic-gate primitives.
module full_adder_gate (
  input  wire a, b, cin,
  output wire sum, cout
);
  wire propagate, generate_bit, carry_bit;
  xor (propagate, a, b);
  xor (sum, propagate, cin);
  and (generate_bit, a, b);
  and (carry_bit, propagate, cin);
  or  (cout, generate_bit, carry_bit);
endmodule
