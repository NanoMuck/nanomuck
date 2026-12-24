// The memories of a small processor: registers with a reset, a RAM and a program that is only read.
module one_clock(input wire clk, input wire rst, input wire we, input wire [1:0] at,
                 input wire [3:0] d, output reg [3:0] q);
  reg [3:0] regs [0:3];
  reg [3:0] ram [0:3];
  reg [3:0] program_rom [0:3];
  reg [1:0] pc;
  integer i;
  initial $readmemb("program.mem", program_rom);
  always @(posedge clk)
    if (rst) begin
      pc <= 0; q <= 0;
      for (i = 0; i < 4; i = i + 1) regs[i] <= 0;
    end else begin
      pc <= pc + 1'b1;
      if (we) begin regs[at] <= program_rom[pc] ^ d; ram[pc] <= regs[at]; end
      q <= ram[at];
    end
endmodule
