// The ADD path is eight chained full adders; logic operations are bit gates.
module gate_alu8 (
  input  wire [7:0] a, b,
  input  wire [1:0] operation, // 0=ADD, 1=XOR, 2=AND
  output wire [7:0] result,
  output wire carry_out
);
  wire [8:0] carry;
  wire [7:0] add_result, xor_result, and_result;
  assign carry[0] = 1'b0;
  for (genvar bit_index = 0; bit_index < 8; bit_index++) begin : bits
    full_adder_gate adder (
      .a(a[bit_index]), .b(b[bit_index]), .cin(carry[bit_index]),
      .sum(add_result[bit_index]), .cout(carry[bit_index+1])
    );
    xor (xor_result[bit_index], a[bit_index], b[bit_index]);
    and (and_result[bit_index], a[bit_index], b[bit_index]);
  end
  assign result = operation == 2'd0 ? add_result :
                  operation == 2'd1 ? xor_result : and_result;
  assign carry_out = carry[8];
endmodule
