// Stage 3: matrix-vector accelerator. ROWS outputs, each a dot product over COLS inputs, LANES
// multiply-accumulates per clock, requantisation and argmax. Plain synthesizable SystemVerilog:
// no vendor primitives, no clock generation, synchronous active-low reset like inference_mac.
//
// Interface
//   in_we/in_addr/in_data   write one input element per clock (a vector takes COLS writes)
//   w_we/w_addr/w_data      write one weight per clock when WEIGHT_MEM = 1 (index = row * COLS +
//                           column; ROWS * COLS writes); ignored when the weights are the ROM
//   start                   one pulse while idle (busy low) begins an inference; ignored while busy
//   busy                    high from the clock after start until the clock after done
//   done                    one-clock pulse; acc_flat, out_flat and class_idx are valid then and
//                           stay valid until the next start
//   acc_flat / out_flat     ROWS accumulators (ACC_BITS each) / requantised outputs (OUT_BITS each),
//                           row r in bits [r*WIDTH +: WIDTH]
//   class_idx               argmax of the outputs; the lowest index wins a tie
//   ovf_count / sat_count   accumulator overflow events / requantised values that did not fit
//                           OUT_BITS, counted since reset (16 bits, stop at 65535)
//
// Arithmetic (ref/qref.py is the bit-exact model): per clock, the LANES products of one group of
// columns are summed exactly and added to the row's accumulator, which wraps (SAT=0) or clamps
// (SAT=1) at ACC_BITS; the first group of a row starts from 0. After the last group the row is
// requantised (sb_requant) and stored. Clamping is not associative, so the lane count can change
// where an accumulator clamps; wrapping gives the same result for every lane count.
//
// Cycles: an inference takes ROWS * (COLS / LANES) + 1 clocks, counted from the clock edge after
// the one that samples `start` up to and including the edge after which `done` is high.
// WEIGHT_MEM = 0: the weights are constants in logic (generated/weights.svh, from the trained
// model). WEIGHT_MEM = 1: a register array loaded through the weight port.
`include "sb_params.svh"

module mv_accel #(
  parameter int DATA_BITS  = `SB_DATA_BITS,
  parameter int ACC_BITS   = `SB_MV_ACC_BITS,
  parameter int LANES      = `SB_LANES,
  parameter int ROWS       = `SB_ROWS,
  parameter int COLS       = `SB_COLS,
  parameter int SHIFT      = `SB_SHIFT,
  parameter int ROUND      = `SB_ROUND,
  parameter int SAT        = `SB_SAT,
  parameter int OUT_BITS   = `SB_OUT_BITS,
  parameter int WEIGHT_MEM = `SB_WEIGHT_MEM
) (
  input  logic                              clk,
  input  logic                              rst_n,
  input  logic                              in_we,
  input  logic [$clog2(COLS)-1:0]           in_addr,
  input  logic signed [DATA_BITS-1:0]       in_data,
  input  logic                              w_we,
  input  logic [$clog2(ROWS*COLS)-1:0]      w_addr,
  input  logic signed [DATA_BITS-1:0]       w_data,
  input  logic                              start,
  output logic                              busy,
  output logic                              done,
  output logic [ROWS*ACC_BITS-1:0]          acc_flat,
  output logic [ROWS*OUT_BITS-1:0]          out_flat,
  output logic [$clog2(ROWS)-1:0]           class_idx,
  output logic [15:0]                       ovf_count,
  output logic [15:0]                       sat_count
);
  `SB_CHECK_COMMON(DATA_BITS, ACC_BITS, SHIFT, ROUND, SAT, OUT_BITS)
  if (LANES < 1 || LANES > 12) begin : g_check_lanes
    $error("SB_LANES must be 1..12, got %0d", LANES);
  end
  if (ROWS < 2) begin : g_check_rows
    $error("SB_ROWS must be at least 2, got %0d", ROWS);
  end
  if (LANES >= 1 && COLS % LANES != 0) begin : g_check_lanes_divide_cols
    $error("SB_LANES (%0d) must divide SB_COLS (%0d)", LANES, COLS);
  end
  if (WEIGHT_MEM != 0 && WEIGHT_MEM != 1) begin : g_check_weight_mem
    $error("SB_WEIGHT_MEM must be 0 (ROM) or 1 (weight RAM), got %0d", WEIGHT_MEM);
  end

  localparam int GROUPS = COLS / LANES;
  localparam int ROW_W  = $clog2(ROWS);
  localparam int GRP_W  = (GROUPS > 1) ? $clog2(GROUPS) : 1;
  localparam int COL_W  = $clog2(COLS);
  localparam int WIDX_W = $clog2(ROWS * COLS);
  localparam int PROD_W = 2 * DATA_BITS;
  localparam int SUM_W  = PROD_W + $clog2(LANES) + 1;           // exact sum of LANES products
  localparam int EXT_W  = ((SUM_W > ACC_BITS) ? SUM_W : ACC_BITS) + 1;
  localparam logic signed [ACC_BITS-1:0] ACC_MAX = {1'b0, {(ACC_BITS-1){1'b1}}};
  localparam logic signed [ACC_BITS-1:0] ACC_MIN = {1'b1, {(ACC_BITS-1){1'b0}}};

  // The weight ROM function (sb_weight_rom) and its parameter check come from the generated file.
  `include "weights.svh"

  // ---- input buffer, read ports and weight storage -------------------------------------------
  logic signed [DATA_BITS-1:0] xbuf [0:COLS-1];
  always_ff @(posedge clk) begin
    if (in_we) xbuf[in_addr] <= in_data;
  end

  logic [WIDX_W-1:0] widx;   // flat weight index of lane 0: row * COLS + column
  logic [COL_W-1:0]  col;    // column of lane 0
  wire [LANES*DATA_BITS-1:0] xvals;
  wire [LANES*DATA_BITS-1:0] wvals;

  for (genvar l = 0; l < LANES; l++) begin : g_read
    assign xvals[l*DATA_BITS +: DATA_BITS] = xbuf[col + COL_W'(l)];
  end

  if (WEIGHT_MEM != 0) begin : g_ram
    logic signed [DATA_BITS-1:0] wmem [0:ROWS*COLS-1];
    always_ff @(posedge clk) begin
      if (w_we) wmem[w_addr] <= w_data;
    end
    for (genvar l = 0; l < LANES; l++) begin : g_lane
      assign wvals[l*DATA_BITS +: DATA_BITS] = wmem[widx + WIDX_W'(l)];
    end
  end else begin : g_rom
    // The write port does nothing for a ROM (the name keeps the RTL lint quiet about it).
    wire unused_weight_port = &{1'b0, w_we, w_addr, w_data};
    for (genvar l = 0; l < LANES; l++) begin : g_lane
      assign wvals[l*DATA_BITS +: DATA_BITS] = sb_weight_rom(widx + WIDX_W'(l));
    end
  end

  // ---- datapath: LANES products, their exact sum, accumulate, wrap or clamp ------------------
  wire [LANES*PROD_W-1:0] prods;
  for (genvar l = 0; l < LANES; l++) begin : g_mul
    wire signed [DATA_BITS-1:0] xv = xvals[l*DATA_BITS +: DATA_BITS];
    wire signed [DATA_BITS-1:0] wv = wvals[l*DATA_BITS +: DATA_BITS];
    wire signed [PROD_W-1:0] pv = xv * wv;
    assign prods[l*PROD_W +: PROD_W] = pv;
  end

  logic signed [EXT_W-1:0] group_sum;
  always_comb begin
    group_sum = '0;
    for (int l = 0; l < LANES; l++)
      group_sum = group_sum + EXT_W'($signed(prods[l*PROD_W +: PROD_W]));
  end

  logic signed [ACC_BITS-1:0] acc;       // running accumulator of the current row
  logic [ROW_W-1:0] row;
  logic [GRP_W-1:0] grp;

  wire first_group = (grp == '0);
  wire last_group  = (grp == GRP_W'(GROUPS - 1));
  wire last_row    = (row == ROW_W'(ROWS - 1));

  wire signed [EXT_W-1:0] base  = first_group ? '0 : EXT_W'(acc);
  wire signed [EXT_W-1:0] exact = base + group_sum;
  wire [EXT_W-ACC_BITS:0] upper = exact[EXT_W-1:ACC_BITS-1];
  wire in_range = (&upper) | ~(|upper);     // exact fits ACC_BITS when its top bits all agree
  wire overflow = ~in_range;
  wire signed [ACC_BITS-1:0] next_acc =
      in_range ? exact[ACC_BITS-1:0]
               : (SAT != 0) ? (exact[EXT_W-1] ? ACC_MIN : ACC_MAX)
                            : exact[ACC_BITS-1:0];

  wire signed [OUT_BITS-1:0] requantized;
  wire requantized_clipped;
  sb_requant #(.ACC_BITS(ACC_BITS), .OUT_BITS(OUT_BITS), .SHIFT(SHIFT), .ROUND(ROUND),
               .SAT(SAT)) requant (
    .acc(next_acc), .out(requantized), .clipped(requantized_clipped));

  // ---- argmax of the stored outputs (strict compare: the lowest index wins a tie) ------------
  logic [ROW_W-1:0] best;
  always_comb begin
    best = '0;
    for (int r = 1; r < ROWS; r++)
      if ($signed(out_flat[r*OUT_BITS +: OUT_BITS]) > $signed(out_flat[best*OUT_BITS +: OUT_BITS]))
        best = ROW_W'(r);
  end

  // ---- control --------------------------------------------------------------------------------
  logic running;
  logic finishing;
  assign busy = running | finishing;

  always_ff @(posedge clk) begin
    if (!rst_n) begin
      running <= 1'b0;
      finishing <= 1'b0;
      done <= 1'b0;
      row <= '0;
      grp <= '0;
      col <= '0;
      widx <= '0;
      acc <= '0;
      class_idx <= '0;
      ovf_count <= '0;
      sat_count <= '0;
      acc_flat <= '0;
      out_flat <= '0;
    end else begin
      done <= 1'b0;
      if (finishing) begin
        finishing <= 1'b0;
        done <= 1'b1;
        class_idx <= best;
      end else if (running) begin
        if (overflow && ovf_count != 16'hFFFF) ovf_count <= ovf_count + 16'd1;
        widx <= widx + WIDX_W'(LANES);
        if (last_group) begin
          acc_flat[row*ACC_BITS +: ACC_BITS] <= next_acc;
          out_flat[row*OUT_BITS +: OUT_BITS] <= requantized;
          if (requantized_clipped && sat_count != 16'hFFFF) sat_count <= sat_count + 16'd1;
          grp <= '0;
          col <= '0;
          if (last_row) begin
            running <= 1'b0;
            finishing <= 1'b1;
            row <= '0;
            widx <= '0;
          end else begin
            row <= row + 1'b1;
          end
        end else begin
          acc <= next_acc;
          grp <= grp + 1'b1;
          col <= col + COL_W'(LANES);
        end
      end else if (start) begin
        running <= 1'b1;
        row <= '0;
        grp <= '0;
        col <= '0;
        widx <= '0;
      end
    end
  end
endmodule
