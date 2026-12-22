# SPEC_OOO.md — Out-of-Order RV32IM Core (Single Source of Truth)

Project `kv260-rv32-ooo`. An out-of-order (OoO) speculative RV32IM core, drop-in replacement
for the in-order core of `kv260-rv32-soc`. Everything outside the core (SoC, bootloader,
software, Vivado flow, testbench infra) is REUSED UNCHANGED — contracts below are sacred.

## 0. Non-negotiable contracts (from v1, unchanged)
- Module name `rv32_core`, EXACT ports:
  ```
  module rv32_core(
    input  wire        clk, resetn,
    output wire [31:0] imem_addr,  input wire [31:0] imem_rdata,   // sync read: addr cyc N → data cyc N+1
    output wire [31:0] dmem_addr,  output wire [31:0] dmem_wdata,
    output wire [3:0]  dmem_wstrb, output wire dmem_req, input wire [31:0] dmem_rdata, // sync read
    output wire        trap_taken
  );
  ```
- ISA: RV32IM + Zicsr subset (mstatus, mtvec, mepc, mcause, mcycle, minstret + high halves,
  CSRRW/S/C + imm forms, MRET, ECALL, EBREAK, FENCE=nop). Reset PC=0.
- Memory map / boot protocol / SoC: see repo SPEC.md — unchanged.
- Toolchain: iverilog -g2012, synthesizable subset only (logic/always_ff/always_comb/localparam/
  enums OK; NO packages/interfaces/structs/unions/assertions/unique case). Shared macros via
  `rtl/ooo/ooo_defs.vh` `include file.

## 1. Microarchitecture overview
Single-fetch/single-rename/single-commit OoO (width=1 front/back, up to 2 issue/cycle into FUs).
This width demonstrates ALL mechanisms (prediction, renaming, Tomasulo, ROB, scoreboard-busy
tracking) while staying verifiable. Target: 100 MHz on xck26.

Pipeline: F1 (PC select + predict) → F2 (imem rdata arrives, skid) → DEC → REN (RAT + free-list +
ROB + RS alloc) → ISSUE (RS wakeup & select, PRF read) → EX (ALU 1c | MDU multi | LSU 2c) →
CDB (1 broadcast port, arbitrated) → COMPLETE (ROB mark done) → COMMIT (ROB head, in-order).

### Sizes
- Physical registers: 64 (p6). 32 arch (a5) mapped via RAT.
- ROB: 32 entries. Free list: 32 entries (p6 FIFO, init = p32..p63).
- Reservation stations: 8 unified entries (all FU types share one RS array; simplest correct Tomasulo).
- Store queue: 8 entries. Load "queue": load valid-bits via STQ age check (see §6).
- Predictor: GHR 8-bit; PHT 256×2-bit; BTB 64-entry direct-mapped {valid,tag[25:0],target[31:0],type[1:0]};
  RAS 8×32. Branch resolves in EX (branch FU = ALU).

## 2. Front-end (fetch + predict)
- F1: next-PC mux. Priority: commit-redirect (trap/mret/CSR) > EX-redirect (mispredict) > RAS-pop
  (ret) > BTB-hit-predicted-target > PC+4.
- gshare: PHT index = PC[9:2] ^ GHR. Predict-taken if PHT[idx] MSB. Direction used only for
  conditional branches (identified AFTER decode — F1/F2 doesn't know opcode yet: predict for
  BTB-hit branches; BTB entry type tells branch vs jal vs jalr/ret).
- BTB lookup in F1 with F1 PC; hit → predicted target in F1 (0-delay redirect) if type=jal/branch
  and (type!=branch || PHT says taken). JALR/ret → RAS top.
- Non-BTB JAL (first time): resolve in DEC (static, imm known) → redirect from DEC, predict "taken".
- Snapshot: GHR value at fetch stored with instruction into DEC/REN and ROB entry (for restore).
- Update: on branch completion (EX): update PHT (from actual outcome), BTB (alloc on taken),
  RAS push/pop was speculative in F1 — repaired on mispredict via copy in ROB (store RAS ptr).

## 3. Rename (REN)
Structures: speculative RAT 32×6b; retire RAT 32×6b; free list 32×6b FIFO (head/tail/count);
busy table 64×1b (scoreboard: phys-reg pending-write bits — set at rename, cleared on CDB).
- Per instruction: rs1/rs2 → sRAT → src tags (p6) + ready bits (!busy || forwarded later).
  rd (if any) → allocate free preg pd_new; record (rd, pd_old=sRAT[rd], pd_new) into ROB entry;
  sRAT[rd] ← pd_new; busy[pd_new] ← 1. rd=x0 → no alloc, writes dropped (pd_new = PREG_ZERO? use
  allocated preg but never committed to aRAT; simplest: still allocate, never used — or assign
  fixed dummy. Choose: allocate normally, commit ignores x0).
- Stall REN if ROB full OR free list empty OR RS full OR (store && STQ full).
- Checkpoints: none — recovery by ROB walk (§7).

## 4. ROB (32 entries, circular)
Entry: {valid, pc[31:0], op_type[3:0] (ALU/BRANCH/JAL/JALR/LOAD/STORE/CSR/ECALL/EBREAK/MRET),
rd[4:0], pd_new[5:0], pd_old[5:0], done, exc[3:0] (0=none,2=illegal,3=ebreak,11=ecall),
ghr_snap[7:0], ras_ptr_snap[2:0], store_addr/data handled in STQ}.
- Alloc at REN (tail++). CDB marks done + delivers value to PRF (value lives in PRF, not ROB).
- COMMIT (head, done, 1/cycle): if exc → trap: flush ALL (§7), mtvec redirect, mepc=pc,
  mcause=exc, trap_taken pulse. Else: if rd!=x0: retire RAT[rd]=pd_new, free pd_old (push to
  free list) — EXCEPT if pd_old currently == sRAT mapping needed... standard: free pd_old always
  at commit (it is no longer referenced by any younger instruction because renaming guarantees
  younger refs point to pd_new or later; pd_old kept alive until commit precisely for recovery).
  busy[pd_new] already cleared by CDB. CSR ops execute AT COMMIT (serializing, §8). Stores: head
  store → issue dmem write from STQ (§6), then retire. head++.
- mcycle/minstret counters live in CSR module; minstret++ per committed non-trapping instr.

## 5. Tomasulo issue + CDB
- RS entry: {valid, fu[1:0] (0=ALU/branch, 1=MDU, 2=LSU-load), op[5:0], pc, pd_new, rob_idx[4:0],
  q1[5:0], q2[5:0], r1, r2 (ready), v1[31:0], v2[31:0], imm[31:0], ghr_snap, ras_snap, shamt/use_imm flags}.
- ISSUE: oldest-ready selection (priority encoder by alloc age = RS slot order is fine).
  On grant: read PRF[v←preg] for operands marked ready-by-rename but not yet captured... simpler
  capture-at-issue: values read from PRF at issue for ready operands; CDB-snooped for pending ones
  (q tags matched against CDB tag → capture). Operands may ALSO be captured directly from CDB in
  the same cycle the instruction waits in RS (standard Tomasulo snoop).
- FUs: ALU 1-cycle pipelined (also branches/jumps: compute target+cond, compare vs prediction →
  mispredict signal + correct target). MDU: reuse in-order design — comb mul (all 4 variants,
  result after 1c) + iterative div (busy ~34c; MDU not pipelined across divs; muls may proceed if
  MDU free — simplest: MDU accepts new op only when idle). LSU: loads only (stores never enter RS
  as executable — store data/addr computed in ALU? No: stores go to STQ at REN with src tags; their
  addr+data are captured like RS operands in STQ entries snooping CDB; store EXECUTES (dmem write)
  only at commit (§6)).
- CDB: 1 port {tag p6, value, rob_idx}. Arbitration priority: MDU > LSU > ALU (longest latency
  first). Losers retry next cycle (ALU is 1c pipelined but its RESULT may wait for CDB — hold in
  per-FU output reg until granted). Broadcast: PRF[tag]←value (if tag != mapped-x0 dummy... all
  pd_new are real preg; x0-dest writes still broadcast, harmless), busy[tag]←0, RS/STQ snoop,
  ROB[rob_idx].done←1.

## 6. Memory: STQ + loads (conservative disambiguation)
- STQ entry (8): {valid, rob_idx, pd_new(none for stores—reuse field for nothing), aq1/q2 tags+ready,
  addr, data, committed, written}. Addr = v1+imm, data = v2 (rs2). Captured via CDB snoop like RS.
- LOAD issue condition: no OLDER STQ entry with (addr unresolved) — if older store addr known and
  differs (all older known-addrs differ) → load may proceed; if any older store addr unknown →
  load waits (re-check each cycle). If older store addr matches → forwarding: load takes STQ data
  (if data ready) else waits. (Store-to-load forwarding, byte/halfword merges: implement word-
  aligned forwarding only when same address AND same size; otherwise stall load until store
  written to memory, then read memory — correctness first.)
- dmem access: loads use port in EX (addr cyc N, rdata N+1 → LSU captures, drives CDB request).
  Store commit writes: 1/cycle from COMMIT stage. LOAD vs STORE-commit port contention: commit
  write has priority (stores are rare and blocking them blocks retirement).
- Misaligned: not supported (GCC won't emit for our code); ignore.

## 7. Recovery (mispredict / trap)
Branch mispredict (from EX, with rob_idx): actions next cycle:
- Flush: F1/F2/DEC/REN pipeline regs; all RS entries with rob_idx younger than branch (age
  comparison via ROB tail/head circular index); younger STQ entries; MDU killed if its op younger.
- sRAT restore: walk ROB from tail backward to branch+1: for each entry with rd-valid, sRAT[rd]←
  pd_old. Free list: rebuild by pushing back pd_new of those same entries (or recompute count).
  ROB tail ← branch+1. GHR ← ghr_snap (then update with actual outcome). RAS ptr ← ras_snap.
- Redirect PC to correct target (fall-through or computed target).
Trap at commit / mret: total flush (all RS/STQ/ROB cleared, sRAT ← retire RAT, free list rebuilt
from retire RAT — complement of mapped preg set + pd of x0..x31 = p0..p31 convention: INITIALLY
arch reg i ↔ preg i (p0..p31 never freed), free list starts p32..p63. On total flush rebuild:
free = p32..p63 minus pd_new mappings currently in retire RAT — since after flush sRAT=rRAT and
rRAT only references p0..p31 ∪ committed p32+, walk p32..p63 and mark free unless in rRAT).
Design the free list as a bitmask 32b + count for trivial rebuild.

## 8. CSR / system instructions
CSR ops, ECALL, EBREAK, MRET, FENCE: renamed like normal instrs (rd alloc for CSR reads) but
marked serializing — issued only when their ROB entry is HEAD (all older done). CSR read value
→ CDB → PRF as normal. CSR write side-effects happen at commit. Simpler allowed implementation:
when a serializing instr reaches head, execute it entirely at commit (read operands from PRF via
pd... rs operands: read arch regs from retire view = PRF[rRAT[rs]]). Choose ONE, document it.

## 9. File list (rtl/ooo/)
- `ooo_defs.vh` — macros: PREG_W=6, ROB_W=5, sizes, op encodings, FU codes.
- `rv32_core.sv` — top: instantiates all, exact v1 port contract.
- `ooo_fetch.sv` — F1/F2, PC mux, BTB, gshare PHT, RAS, skid buffer.
- `ooo_decode.sv` — full RV32IM+Zicsr decode → {fu, op, rs1, rs2, rd, imm, is_store, is_branch,
  is_jal, is_jalr, is_serializing, exc_if_illegal}.
- `ooo_rename.sv` — sRAT, rRAT, free list (bitmask), busy table, ROB alloc handshake, RS alloc.
- `ooo_rob.sv` — ROB storage, commit logic, recovery walk, trap interface.
- `ooo_rs.sv` — 8 unified reservation stations, age-priority select, CDB snoop.
- `ooo_prf.sv` — 64×32 regfile, ≥2 read + 1 write (DFF-based), CDB write.
- `ooo_alu.sv` — ALU + branch resolution + jump targets (reuse v1 alu logic where possible).
- `ooo_mdu.sv` — mul/div unit (adapt rtl/inorder/rv32_muldiv.sv).
- `ooo_lsu.sv` — load pipeline + STQ + forwarding + dmem port arbitration + store commit writes.
- `ooo_csr.sv` — CSR file, mcycle/minstret, trap state (adapt rtl/inorder/rv32_csr.sv).
Tests: `sim_ooo/` unit TBs + co-sim harness (verification stage owns final).

## 10. Debug/verification hooks (REQUIRED)
- Compile-time `ifdef OOO_TRACE: at each commit $display("C %08x %02d %08x", pc, rd, value_written)
  (rd=32 for no-rd), and for store commit "S %08x %08x" (addr,data w/ mask applied as full word).
  This is the co-sim trace. Also "T %08x" on trap_taken.
- `ifdef OOO_DEBUG: per-stage stall counters, mispredict counter (readable via $display at end).

## 11. Performance target
CPI on 03_benchmark must be ≤ in-order core's CPI (measured 5.5 incl. UART wait loops; compare
on a compute-only loop — verification will build a compute benchmark printing mcycle delta).
