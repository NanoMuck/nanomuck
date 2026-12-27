// Ways out of a block before its end: return, break, continue, disable.
module early (
  input  logic       clk,
  input  logic [3:0] req,
  input  logic [1:0] sel,
  output logic [2:0] first,
  output logic [3:0] pick,
  output logic [2:0] ones,
  output logic [1:0] named,
  output logic [2:0] plain
);
  function automatic logic [3:0] by_if(input logic [1:0] x);
    if (x == 0)
      return 4'd1;
    if (x == 1) begin
      return 4'd2;
    end else begin
      return 4'd3;
    end
  endfunction

  function automatic logic [3:0] by_case(input logic [1:0] x);
    case (x)
      2'd0: return 4'd4;
      2'd1: return 4'd5;
      2'd2: begin
        return 4'd6;
      end
      default: by_case = 4'd7;
    endcase
  endfunction

  always_comb begin
    first = 3'd4;
    for (int i = 0; i < 4; i++) begin
      if (req[i]) begin
        first = 3'(i);
        break;
      end
    end
  end

  always_ff @(posedge clk) begin
    if (req[0])
      pick <= by_if(sel);
    else
      pick <= by_case(sel);
  end

  always_comb begin
    ones = 0;
    for (int i = 0; i < 4; i++) begin
      if (!req[i])
        continue;
      ones = ones + 1;
    end
  end

  always_comb begin : search
    named = 0;
    if (req == 4'd9) begin
      named = 2'd1;
      disable search;
    end
    named = 2'd2;
  end

  // Without a way out: the control. The last way never comes.
  always_ff @(posedge clk) begin
    if (sel == 2'd3)
      plain <= 3'd1;
    else if (req == 4'd15)
      plain <= 3'd2;
    else if (req == 4'd14)
      plain <= 3'd5;
    else
      plain <= 3'd3;
  end
endmodule
