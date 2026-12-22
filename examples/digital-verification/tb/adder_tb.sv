`timescale 1ns/1ps
module adder_tb;
logic a=0,b=0,cin=0;
wire sum,carry;
adder dut(.a(a),.b(b),.cin(cin),.sum(sum),.carry(carry));
initial begin
  $dumpfile("adder.vcd");$dumpvars(0,adder_tb);
  for(integer i=0;i<8;i++)begin
    {a,b,cin}=3'(i);#10;
    assert({carry,sum}==({1'b0,a}+{1'b0,b}+{1'b0,cin}))else $fatal;
  end
  $display("PASS: all eight full-adder input combinations");$finish;
end
endmodule
