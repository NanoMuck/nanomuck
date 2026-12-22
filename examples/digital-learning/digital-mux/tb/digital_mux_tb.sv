`timescale 1ns/1ps
module digital_mux_tb;
logic clk=0,rst_n=0;
always #5 clk=~clk;
task tick;@(posedge clk);#1;endtask
logic sel=0; logic [7:0] a=0,b=0; wire [7:0] y;
digital_mux dut (.clk(clk),.rst_n(rst_n),.sel(sel),.a(a),.b(b),.y(y));
initial begin
$dumpfile("digital_mux.vcd");$dumpvars(0,digital_mux_tb);
repeat(2)tick();@(negedge clk);rst_n=1;
a=8'h3c; b=8'h96; sel=0; tick(); assert(y==a) else $fatal; sel=1; tick(); assert(y==b) else $fatal;
$display("PASS: Registered 8-bit mux");$finish;
end
endmodule

