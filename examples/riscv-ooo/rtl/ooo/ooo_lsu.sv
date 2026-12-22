// =============================================================================
// ooo_lsu.sv — load pipeline + store queue (STQ) + dmem port arbitration
//
// STORES: never issued to an FU. They are allocated into the 8-entry STQ at
// rename; address operands (v1 = rs1 base, + imm) and data (v2 = rs2) are
// captured exactly like RS operands (CDB snoop). When both are ready the
// STQ entry is "complete" and the store's ROB entry is marked done
// (persistent done-request, drained one per cycle). The dmem WRITE happens
// only at commit (SPEC_OOO §6): ooo_rob pulses com_store_* for the head
// store, the STQ drives the port for one cycle, then frees the entry.
//
// LOADS (conservative disambiguation, SPEC_OOO §6): a load candidate from
// the RS is accepted only when
//   1. the dmem port is free (a committing store has priority),
//   2. the 1-deep load pipe can take it,
//   3. every OLDER STQ entry has its address resolved (else wait),
//   4. for older matching-address stores: the YOUNGEST older match with the
//      same size forwards its data (store-to-load forwarding); a match with
//      different size or not-yet-ready data blocks the load until the store
//      has been committed to memory (stall-then-read-memory),
//   5. peripheral loads (addr >= 0x4000_0000: UART/GPIO with read side
//      effects) are NON-SPECULATIVE: issued only when the load is the ROB
//      head, i.e. no older instruction can still flush it (documented
//      choice; RAM/ROM loads speculate freely).
//
// Timing: accept cycle N presents dmem_addr (sync read); cycle N+1 the rdata
// (or forwarded data) is extended and driven onto the CDB request until
// granted (CDB priority MDU > LSU > ALU).
// =============================================================================
`include "ooo_defs.vh"

module ooo_lsu (
  input  wire        clk,
  input  wire        resetn,

  // STQ allocation from rename
  input  wire        ren_stq_valid,
  input  wire [`ROB_W-1:0] stq_rob_idx,
  input  wire [`PREG_W-1:0] stq_q1,
  input  wire [`PREG_W-1:0] stq_q2,
  input  wire        stq_r1,
  input  wire        stq_r2,
  input  wire [31:0] stq_v1,
  input  wire [31:0] stq_v2,
  input  wire [31:0] stq_imm,
  input  wire [2:0]  stq_f3,
  output wire        stq_full,

  // CDB snoop + load result broadcast
  input  wire        cdb_valid,
  input  wire [`PREG_W-1:0] cdb_tag,
  input  wire [31:0] cdb_value,
  output wire        lsu_cdb_req,
  output wire [`PREG_W-1:0] lsu_cdb_tag,
  output wire [31:0] lsu_cdb_value,
  output wire [`ROB_W-1:0] lsu_cdb_rob,
  input  wire        lsu_cdb_grant,

  // load issue candidate from RS
  input  wire        iss_ld_valid,
  input  wire [2:0]  iss_ld_f3,
  input  wire [31:0] iss_ld_v1,
  input  wire [31:0] iss_ld_imm,
  input  wire [`PREG_W-1:0] iss_ld_pd_tag,
  input  wire [`ROB_W-1:0] iss_ld_rob_idx,
  output wire        lsu_accept,

  // dmem port (sync read; sync write on commit)
  output wire [31:0] dmem_addr,
  output wire [31:0] dmem_wdata,
  output wire [3:0]  dmem_wstrb,
  output wire        dmem_req,
  input  wire [31:0] dmem_rdata,

  // store commit (from ooo_rob; head store, port has priority)
  input  wire        com_store_valid,
  input  wire [`ROB_W-1:0] com_store_rob,

  // store-done to ROB (persistent request, drained one per cycle)
  output wire        stq_done_valid,
  output wire [`ROB_W-1:0] stq_done_rob,

  // flush / recovery
  input  wire        flush_valid,
  input  wire [`ROB_W-1:0] flush_idx,
  input  wire [`ROB_W-1:0] rob_head,
  input  wire        tflush
);

  // ------------------------------------------------------------------
  // STQ storage
  // ------------------------------------------------------------------
  logic [`N_STQ-1:0]  sq_valid;
  logic [`ROB_W-1:0]  sq_rob_idx [0:`N_STQ-1];
  logic [`PREG_W-1:0] sq_q1      [0:`N_STQ-1];
  logic [`PREG_W-1:0] sq_q2      [0:`N_STQ-1];
  logic               sq_r1      [0:`N_STQ-1];
  logic               sq_r2      [0:`N_STQ-1];
  logic [31:0]        sq_v1      [0:`N_STQ-1];
  logic [31:0]        sq_v2      [0:`N_STQ-1];
  logic [31:0]        sq_imm     [0:`N_STQ-1];
  logic [2:0]         sq_f3      [0:`N_STQ-1];
  logic               sq_complete[0:`N_STQ-1];
  logic               sq_done_sent[0:`N_STQ-1];

  assign stq_full = &sq_valid;

  reg [`STQ_W-1:0] alloc_slot;
  integer ka;
  always @* begin
    alloc_slot = `STQ_W'd0;
    for (ka = `N_STQ-1; ka >= 0; ka = ka - 1)
      if (!sq_valid[ka]) alloc_slot = ka[`STQ_W-1:0];
  end

  wire [`N_STQ-1:0] sq_killed;
  genvar g;
  generate
    for (g = 0; g < `N_STQ; g = g + 1) begin : gen_sqkill
      assign sq_killed[g] = flush_valid &&
                            `OOO_YOUNGER(sq_rob_idx[g], flush_idx, rob_head);
    end
  endgenerate

  // store address (valid once r1 set)
  wire [31:0] sq_addr [0:`N_STQ-1];
  generate
    for (g = 0; g < `N_STQ; g = g + 1) begin : gen_sqaddr
      assign sq_addr[g] = sq_v1[g] + sq_imm[g];
    end
  endgenerate

  // ------------------------------------------------------------------
  // Completion tracking -> ROB done (persistent done request)
  // ------------------------------------------------------------------
  wire [`N_STQ-1:0] n_r1, n_r2, newly_complete, done_req;
  generate
    for (g = 0; g < `N_STQ; g = g + 1) begin : gen_sqdone
      assign n_r1[g] = sq_r1[g] || (cdb_valid && (sq_q1[g] == cdb_tag));
      assign n_r2[g] = sq_r2[g] || (cdb_valid && (sq_q2[g] == cdb_tag));
      assign newly_complete[g] = sq_valid[g] && !sq_complete[g] &&
                                 n_r1[g] && n_r2[g] && !sq_killed[g];
      assign done_req[g] = sq_valid[g] &&
                           ((sq_complete[g] && !sq_done_sent[g]) || newly_complete[g]);
    end
  endgenerate

  reg [`STQ_W-1:0] done_sel;
  reg              done_any;
  integer kb;
  always @* begin
    done_sel = `STQ_W'd0;
    done_any = 1'b0;
    for (kb = `N_STQ-1; kb >= 0; kb = kb - 1)
      if (done_req[kb]) begin done_sel = kb[`STQ_W-1:0]; done_any = 1'b1; end
  end
  assign stq_done_valid = done_any;
  assign stq_done_rob   = sq_rob_idx[done_sel];

  // ------------------------------------------------------------------
  // Load disambiguation (combinational against the RS candidate)
  // ------------------------------------------------------------------
  wire [31:0]       ld_addr = iss_ld_v1 + iss_ld_imm;
  wire [`ROB_W-1:0] ld_age  = iss_ld_rob_idx - rob_head;

  // Per-entry age + candidacy, computed IN PARALLEL (ages wrap consistently:
  // all live entries are within one ROB window of rob_head).
  wire [`ROB_W-1:0] e_age  [0:`N_STQ-1];
  wire [`N_STQ-1:0] e_older, e_cand, e_unres;
  generate
    for (g = 0; g < `N_STQ; g = g + 1) begin : gen_disamb
      assign e_age[g]   = sq_rob_idx[g] - rob_head;
      assign e_older[g] = sq_valid[g] && !sq_killed[g] && (e_age[g] < ld_age);
      assign e_unres[g] = e_older[g] && !sq_r1[g];
      assign e_cand[g]  = e_older[g] && sq_r1[g] &&
                          (sq_addr[g][31:2] == ld_addr[31:2]);
    end
  endgenerate

  // older store with unresolved address -> must stall (parallel OR tree)
  wire older_unknown = |e_unres;

  // Youngest candidate (largest age) selected by a BALANCED TREE, not a
  // serial priority loop: 8 entries -> 4+2+1 combine levels. The serial
  // 8-deep compare/select chain was the 100 MHz critical path (attempt 4:
  // WNS -0.52 ns, 33 logic levels, rob_head -> fwd mux).
  // Each node carries {cand, idx}; winner = candidate with the larger age.
  function automatic [`STQ_W:0] younger(input [`STQ_W:0] a, input [`STQ_W:0] b);
    if (!a[`STQ_W])      younger = b;
    else if (!b[`STQ_W]) younger = a;
    else younger = (e_age[a[`STQ_W-1:0]] >= e_age[b[`STQ_W-1:0]]) ? a : b;
  endfunction

  wire [`STQ_W:0] y0 = younger({e_cand[0], `STQ_W'd0}, {e_cand[1], `STQ_W'd1});
  wire [`STQ_W:0] y1 = younger({e_cand[2], `STQ_W'd2}, {e_cand[3], `STQ_W'd3});
  wire [`STQ_W:0] y2 = younger({e_cand[4], `STQ_W'd4}, {e_cand[5], `STQ_W'd5});
  wire [`STQ_W:0] y3 = younger({e_cand[6], `STQ_W'd6}, {e_cand[7], `STQ_W'd7});
  wire [`STQ_W:0] y4 = younger(y0, y1);
  wire [`STQ_W:0] y5 = younger(y2, y3);
  wire [`STQ_W:0] y6 = younger(y4, y5);

  wire              match_found = y6[`STQ_W];
  wire [`STQ_W-1:0] match_idx   = y6[`STQ_W-1:0];

  // forward only on EXACT same byte address AND same size; anything else
  // stalls until the store commits to memory
  wire match_fwd_ok = match_found &&
                      (sq_addr[match_idx] == ld_addr) &&
                      (sq_f3[match_idx] == iss_ld_f3) &&
                      (sq_r2[match_idx] ||
                       (cdb_valid && (sq_q2[match_idx] == cdb_tag)));

  // youngest-match forward data (raw store data of the matched entry)
  wire [31:0] fwd_data = !match_found ? 32'd0 :
      ((cdb_valid && (sq_q2[match_idx] == cdb_tag) && !sq_r2[match_idx])
       ? cdb_value : sq_v2[match_idx]);

  wire        periph_load = (ld_addr[31:28] == 4'h4);   // 0x4000_xxxx MMIO
  wire        periph_ok   = !periph_load || (iss_ld_rob_idx == rob_head);

  // Declared before first use: xsim (unlike iverilog/Vivado synthesis)
  // rejects use-before-declaration. Body is in the pipe-register block below.
  logic               pipe_valid;

  wire        pipe_free   = !pipe_valid || lsu_cdb_grant;

  wire        dis_block   = older_unknown || (match_found && !match_fwd_ok);

  assign lsu_accept = iss_ld_valid && pipe_free && !com_store_valid &&
                      periph_ok && !dis_block && !tflush;

  // ------------------------------------------------------------------
  // dmem port drive (commit store has priority over loads)
  // ------------------------------------------------------------------
  reg [`STQ_W-1:0] com_sel;
  reg              com_found;
  integer me;
  always @* begin
    com_sel   = `STQ_W'd0;
    com_found = 1'b0;
    for (me = 0; me < `N_STQ; me = me + 1)
      if (sq_valid[me] && (sq_rob_idx[me] == com_store_rob)) begin
        com_sel   = me[`STQ_W-1:0];
        com_found = 1'b1;
      end
  end

  wire [31:0] com_addr = sq_addr[com_sel];
  reg  [3:0]  com_wstrb;
  reg  [31:0] com_wdata;
  always @* begin
    case (sq_f3[com_sel][1:0])
      2'b00: begin                                  // SB
        com_wstrb = 4'b0001 << com_addr[1:0];
        com_wdata = {24'd0, sq_v2[com_sel][7:0]} << {com_addr[1:0], 3'b000};
      end
      2'b01: begin                                  // SH
        com_wstrb = com_addr[1] ? 4'b1100 : 4'b0011;
        com_wdata = {16'd0, sq_v2[com_sel][15:0]} << {com_addr[1], 4'b0000};
      end
      default: begin                                // SW
        com_wstrb = 4'b1111;
        com_wdata = sq_v2[com_sel];
      end
    endcase
  end

  wire store_fire = com_store_valid && com_found;

  assign dmem_addr  = store_fire ? com_addr : ld_addr;
  assign dmem_wdata = com_wdata;
  assign dmem_wstrb = store_fire ? com_wstrb : 4'b0000;
  assign dmem_req   = store_fire || (lsu_accept && !(match_found && match_fwd_ok));

  // ------------------------------------------------------------------
  // Load pipe register (accept at N, data + CDB request at N+1)
  // ------------------------------------------------------------------
  // pipe_valid itself is declared above (before its first use in pipe_free).
  logic [`PREG_W-1:0] pipe_tag;
  logic [`ROB_W-1:0]  pipe_rob;
  logic [2:0]         pipe_f3;
  logic [1:0]         pipe_addr_low;
  logic               pipe_is_fwd;
  logic [31:0]        pipe_fwd_data;
  // Memory data is valid only in the FIRST pipe cycle (sync read, 1-cycle
  // latency after accept). If the CDB grant is delayed (MDU/CSR priority),
  // dmem_rdata moves on — so the arriving word is registered and held until
  // the grant. (Bug fix: a stalled CDB request re-derived the load value
  // combinationally from the CURRENT dmem_rdata -> stale/garbage loads.)
  logic [31:0]        pipe_rdata;
  logic               pipe_rdata_valid;

  wire pipe_killed = flush_valid &&
                     `OOO_YOUNGER(pipe_rob, flush_idx, rob_head);

  // extension of the value that arrives (memory word or forwarded raw data);
  // memory word: fresh from the bus in the first pipe cycle, the registered
  // copy afterwards while the CDB request waits.
  wire [31:0] mem_word = pipe_rdata_valid ? pipe_rdata : dmem_rdata;
  // Forwarded data is the store's RAW rs2 value (not lane-shifted), and
  // forwarding only fires on an EXACT same-address same-size match, so the
  // relevant byte/half is always in the LOW bits of pipe_fwd_data; memory
  // data is lane-aligned and extracted by the byte lane. (Bug fix: using
  // the lane extractor on raw forwarded data zeroed/duplicated lanes for
  // sb/sh at nonzero offsets, e.g. lh x,off2 after sh x,off2 -> 0.)
  wire [31:0] raw_val  = pipe_is_fwd ? pipe_fwd_data : mem_word;
  wire [7:0]  ld_byte  = pipe_is_fwd ? raw_val[7:0]
                                     : raw_val[pipe_addr_low[1:0] * 8 +: 8];
  wire [15:0] ld_half  = pipe_is_fwd ? raw_val[15:0]
                                     : raw_val[pipe_addr_low[1] * 16 +: 16];
  reg  [31:0] ld_ext;
  always @* begin
    case (pipe_f3)
      3'b000:  ld_ext = {{24{ld_byte[7]}}, ld_byte};   // LB
      3'b001:  ld_ext = {{16{ld_half[15]}}, ld_half};  // LH
      3'b010:  ld_ext = raw_val;                       // LW
      3'b100:  ld_ext = {24'd0, ld_byte};              // LBU
      3'b101:  ld_ext = {16'd0, ld_half};              // LHU
      default: ld_ext = raw_val;
    endcase
  end

  assign lsu_cdb_req   = pipe_valid && !pipe_killed;
  assign lsu_cdb_tag   = pipe_tag;
  assign lsu_cdb_value = ld_ext;
  assign lsu_cdb_rob   = pipe_rob;

  // ------------------------------------------------------------------
  // Sequential
  // ------------------------------------------------------------------
  integer i;
  always_ff @(posedge clk or negedge resetn) begin
    if (!resetn) begin
      sq_valid <= {`N_STQ{1'b0}};
      for (i = 0; i < `N_STQ; i = i + 1) begin
        sq_r1[i]        <= 1'b0;
        sq_r2[i]        <= 1'b0;
        sq_complete[i]  <= 1'b0;
        sq_done_sent[i] <= 1'b0;
      end
      pipe_valid <= 1'b0;
      pipe_rdata_valid <= 1'b0;
    end else if (tflush) begin
      sq_valid   <= {`N_STQ{1'b0}};
      pipe_valid <= 1'b0;
      pipe_rdata_valid <= 1'b0;
    end else begin
      // ---- STQ: CDB snoop, completion, done drain, commit free, alloc --
      for (i = 0; i < `N_STQ; i = i + 1) begin
        if (sq_valid[i] && cdb_valid) begin
          if (!sq_r1[i] && (sq_q1[i] == cdb_tag)) begin
            sq_v1[i] <= cdb_value;
            sq_r1[i] <= 1'b1;
          end
          if (!sq_r2[i] && (sq_q2[i] == cdb_tag)) begin
            sq_v2[i] <= cdb_value;
            sq_r2[i] <= 1'b1;
          end
        end
        if (newly_complete[i]) sq_complete[i] <= 1'b1;
        if (done_any && (done_sel == i[`STQ_W-1:0]) && !newly_complete[i])
          sq_done_sent[i] <= 1'b1;
        if (sq_killed[i] || (store_fire && (com_sel == i[`STQ_W-1:0])))
          sq_valid[i] <= 1'b0;
      end

      if (ren_stq_valid) begin
        sq_valid[alloc_slot]     <= 1'b1;
        sq_rob_idx[alloc_slot]   <= stq_rob_idx;
        sq_q1[alloc_slot]        <= stq_q1;
        sq_q2[alloc_slot]        <= stq_q2;
        sq_r1[alloc_slot]        <= stq_r1;
        sq_r2[alloc_slot]        <= stq_r2;
        sq_v1[alloc_slot]        <= stq_v1;
        sq_v2[alloc_slot]        <= stq_v2;
        sq_imm[alloc_slot]       <= stq_imm;
        sq_f3[alloc_slot]        <= stq_f3;
        sq_complete[alloc_slot]  <= 1'b0;
        sq_done_sent[alloc_slot] <= 1'b0;
      end

      // ---- load pipe ----
      if (pipe_killed || lsu_cdb_grant)
        pipe_valid <= 1'b0;
      // hold the arriving memory word when the CDB grant is delayed
      if (pipe_valid && !pipe_killed && !lsu_cdb_grant &&
          !pipe_is_fwd && !pipe_rdata_valid) begin
        pipe_rdata       <= dmem_rdata;
        pipe_rdata_valid <= 1'b1;
      end
      if (lsu_accept) begin
        pipe_valid    <= 1'b1;
        pipe_tag      <= iss_ld_pd_tag;
        pipe_rob      <= iss_ld_rob_idx;
        pipe_f3       <= iss_ld_f3;
        pipe_addr_low <= ld_addr[1:0];
        pipe_is_fwd   <= match_found && match_fwd_ok;
        pipe_fwd_data <= fwd_data;
        pipe_rdata_valid <= 1'b0;
      end
    end
  end

  // NOTE: the co-sim store trace (S line) is emitted by ooo_rob at store
  // commit, where the S-before-C ordering required by sim_ooo/README_TRACE.md
  // is deterministic (same always block); the dmem bus view is passed to the
  // ROB via its `ifdef OOO_TRACE trace_st_* ports.

endmodule
