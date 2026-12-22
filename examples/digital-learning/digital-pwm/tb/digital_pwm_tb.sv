`timescale 1ns/1ps
module digital_pwm_tb;
logic clk=0,rst_n=0;
always #5 clk=~clk;
task tick;@(posedge clk);#1;endtask
logic [3:0] duty=0;wire pwm;wire [3:0] phase;integer high_count;
digital_pwm dut (.clk(clk),.rst_n(rst_n),.duty(duty),.pwm(pwm),.phase(phase));
initial begin
$dumpfile("digital_pwm.vcd");$dumpvars(0,digital_pwm_tb);
repeat(2)tick();@(negedge clk);rst_n=1;
duty=5; high_count=0;repeat(16)begin tick();if(pwm)high_count++;end
assert(high_count==5) else $fatal;duty=0;tick();assert(!pwm) else $fatal;
$display("PASS: 4-bit PWM controller");$finish;
end
endmodule

