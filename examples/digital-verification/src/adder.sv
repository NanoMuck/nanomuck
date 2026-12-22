// One-bit gate full-adder: compare it with an independently written specification.
`timescale 1ns/1ps
module adder(input wire a, b, cin, output wire sum, carry);
  assign sum = a ^ b ^ cin;
  assign carry = (a & b) | (cin & (a ^ b));
endmodule
