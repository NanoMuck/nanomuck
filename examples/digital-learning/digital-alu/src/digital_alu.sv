`timescale 1ns/1ps
module digital_alu(input logic clk,rst_n, input logic [7:0] a,b, input logic [1:0] op, output logic [7:0] result, output logic carry);
always_ff @(posedge clk or negedge rst_n)
if(!rst_n) begin result<=0;carry<=0;end
else case(op)
0: {carry,result} <= {1'b0,a}+{1'b0,b};
1: begin result<=a-b;carry<=a>=b;end
2: begin result<=a&b;carry<=0;end
3: begin result<=a^b;carry<=0;end
endcase
endmodule

