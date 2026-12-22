`timescale 1ns/1ps
module digital_traffic_tb;
logic clk=0,rst_n=0;
always #5 clk=~clk;
task tick;@(posedge clk);#1;endtask
wire red,green,yellow;
digital_traffic dut (.clk(clk),.rst_n(rst_n),.red(red),.green(green),.yellow(yellow));
initial begin
$dumpfile("digital_traffic.vcd");$dumpvars(0,digital_traffic_tb);
repeat(2)tick();@(negedge clk);rst_n=1;
assert(red && !green && !yellow) else $fatal;
repeat(3)tick();assert(green && !red && !yellow) else $fatal;
repeat(4)tick();assert(yellow && !red && !green) else $fatal;
repeat(2)tick();assert(red && !green && !yellow) else $fatal;
$display("PASS: Traffic-light FSM");$finish;
end
endmodule

