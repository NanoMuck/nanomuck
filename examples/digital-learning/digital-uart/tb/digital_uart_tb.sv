`timescale 1ns/1ps
module digital_uart_tb;
logic clk=0,rst_n=0;
always #5 clk=~clk;
task tick;@(posedge clk);#1;endtask
logic start=0;logic [7:0] data=0;wire tx,busy;logic [9:0] expected;
digital_uart dut (.clk(clk),.rst_n(rst_n),.start(start),.data(data),.tx(tx),.busy(busy));
initial begin
$dumpfile("digital_uart.vcd");$dumpvars(0,digital_uart_tb);
repeat(2)tick();@(negedge clk);rst_n=1;
assert(!busy && tx)else $fatal;
data=8'ha5;start=1;tick();start=0;expected={1'b1,data,1'b0};
for(integer i=0;i<10;i++)begin
for(integer cycle=0;cycle<4;cycle++)begin
assert(tx==expected[i] && busy)else $fatal;
// A one-cycle request during a frame must not replace or queue a byte.
start=(i==3 && cycle==1);data=8'h3c;tick();start=0;
end
end
assert(!busy && tx)else $fatal;
tick();assert(!busy && tx)else $fatal;
// A new request after completion is accepted; reset aborts that frame.
data=8'h00;start=1;tick();start=0;assert(busy && !tx)else $fatal;
repeat(5)tick();@(negedge clk);rst_n=0;tick();
assert(!busy && tx)else $fatal;
$display("PASS: UART transmitter");$finish;
end
endmodule
