module adder_reference(input wire a, b, cin, output wire sum, carry);
  assign {carry, sum} = {1'b0, a} + {1'b0, b} + {1'b0, cin};
endmodule
