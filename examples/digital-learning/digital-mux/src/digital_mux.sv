`timescale 1ns/1ps
module digital_mux(input logic clk, rst_n, sel, input logic [7:0] a,b, output logic [7:0] y);
always_ff @(posedge clk or negedge rst_n) if(!rst_n) y <= 0; else y <= sel ? b : a;
endmodule

