// Each instruction is {4-bit opcode, 8-bit immediate}.
// Edit these words to write a different program; unused addresses halt.
module program_rom (
  input  wire [3:0] address,
  output logic [11:0] instruction
);
  always_comb begin
    case (address)
      4'h0: instruction = 12'h103; // LDI 3
      4'h1: instruction = 12'h205; // ADD 5 -> 8
      4'h2: instruction = 12'h301; // XOR 1 -> 9
      4'h3: instruction = 12'h500; // OUT 9
      4'h4: instruction = 12'h102; // LDI 2
      4'h5: instruction = 12'h204; // ADD 4 -> 6
      4'h6: instruction = 12'h500; // OUT 6
      default: instruction = 12'hf00; // HALT
    endcase
  end
endmodule
