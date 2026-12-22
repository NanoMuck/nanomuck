`timescale 1ns/1ps
module digital_traffic(input logic clk,rst_n,output logic red,green,yellow);
logic [1:0] state,timer;
always_ff @(posedge clk or negedge rst_n)
if(!rst_n)begin state<=0;timer<=0;end
else case(state)
0: if(timer==2)begin state<=1;timer<=0;end else timer<=timer+2'd1;
1: if(timer==3)begin state<=2;timer<=0;end else timer<=timer+2'd1;
2: if(timer==1)begin state<=0;timer<=0;end else timer<=timer+2'd1;
default:begin state<=0;timer<=0;end
endcase
assign red=state==0;assign green=state==1;assign yellow=state==2;
endmodule

