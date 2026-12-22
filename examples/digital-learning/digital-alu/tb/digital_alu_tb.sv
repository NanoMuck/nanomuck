`timescale 1ns/1ps
module digital_alu_tb;
logic clk=0,rst_n=0;
always #5 clk=~clk;
task tick;@(posedge clk);#1;endtask
logic [7:0] a=0,b=0;logic [1:0] op=0;wire [7:0] result;wire carry;
digital_alu dut (.clk(clk),.rst_n(rst_n),.a(a),.b(b),.op(op),.result(result),.carry(carry));
initial begin
$dumpfile("digital_alu.vcd");$dumpvars(0,digital_alu_tb);
repeat(2)tick();@(negedge clk);rst_n=1;
a=255;b=1;op=0;tick();assert(result==0 && carry) else $fatal;
a=3;b=5;op=1;tick();assert(result==8'hfe && !carry) else $fatal;
a=8'h0f;b=8'hf0;op=2;tick();assert(result==0) else $fatal;
op=3;tick();assert(result==255) else $fatal;
$display("PASS: Registered 8-bit ALU");$finish;
end
endmodule

