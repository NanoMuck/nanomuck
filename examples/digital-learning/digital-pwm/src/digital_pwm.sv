`timescale 1ns/1ps
module digital_pwm(input logic clk,rst_n,input logic [3:0] duty,output logic pwm,output logic [3:0] phase);
always_ff @(posedge clk or negedge rst_n) if(!rst_n) phase<=0;else phase<=phase+4'd1;
assign pwm = phase < duty;
endmodule

