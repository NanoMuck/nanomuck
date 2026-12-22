// Tiny8: an eight-bit accumulator CPU with a 16-word program address space.
module tiny8_cpu (
  input  logic clk,
  input  logic rst_n,
  output logic [7:0] output_data,
  output logic output_valid,
  output logic halted
);
  logic [3:0] pc;
  logic [7:0] accumulator;
  logic [11:0] instruction;
  wire [7:0] alu_result;
  wire unused_carry;

  program_rom rom (.address(pc), .instruction(instruction));
  gate_alu8 alu (
    .a(accumulator), .b(instruction[7:0]),
    .operation(instruction[11:8] == 4'h3 ? 2'd1 :
               instruction[11:8] == 4'h4 ? 2'd2 : 2'd0),
    .result(alu_result), .carry_out(unused_carry)
  );

  always_ff @(posedge clk) begin
    if (!rst_n) begin
      pc <= 4'd0;
      accumulator <= 8'd0;
      output_data <= 8'd0;
      output_valid <= 1'b0;
      halted <= 1'b0;
    end else begin
      output_valid <= 1'b0;
      if (!halted) begin
        pc <= pc + 4'd1;
        case (instruction[11:8])
          4'h1: accumulator <= instruction[7:0];      // LDI
          4'h2: accumulator <= alu_result;            // ADD
          4'h3: accumulator <= alu_result;            // XOR
          4'h4: accumulator <= alu_result;            // AND
          4'h5: begin output_data <= accumulator; output_valid <= 1'b1; end
          4'h6: pc <= instruction[3:0];               // JMP
          4'h7: if (accumulator != 8'd0) pc <= instruction[3:0]; // JNZ
          4'hf: halted <= 1'b1;
          default: ;                                  // NOP
        endcase
      end
    end
  end
endmodule
