`timescale 1ns/1ps
module digital_uart(input logic clk,rst_n,start,input logic [7:0] data,output logic tx,busy);
logic [9:0] frame;logic [3:0] left;logic [1:0] divider;
assign tx=busy?frame[0]:1'b1;
always_ff @(posedge clk or negedge rst_n)
if(!rst_n)begin frame<=10'h3ff;left<=0;divider<=0;busy<=0;end
else if(!busy)begin
if(start)begin frame<={1'b1,data,1'b0};left<=10;divider<=0;busy<=1;end
end else if(divider==3)begin
divider<=0;frame<={1'b1,frame[9:1]};left<=left-4'd1;if(left==1)busy<=0;
end else divider<=divider+2'd1;
endmodule

