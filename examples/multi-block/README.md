# Multi-block Lab

Start with [GUIDE.md](GUIDE.md) for prerequisites, the file map, step-by-step workflow,
expected observations, safe experiments, troubleshooting and completion limits.

A chip is rarely one flat block. This lab hardens a small block once and places two copies
of it in a top design:

| Part | What it is |
| --- | --- |
| `blocks/count4.v` | The block: a 4-bit counter, declared under `blocks.count4` |
| `src/dual_counter.v` | The top: two `count4` instances (`u_a`, `u_b`) plus XOR glue logic |
| `asic.macros` | Where each instance goes (origin in µm; NanoMuck snaps it to the routing-track grid) |
| `tb/dual_counter_tb.sv` | Verilator test of the whole design, blocks included |

## Steps

1. Search (Ctrl+Shift+P) for **Simulate RTL**. The testbench sees the block RTL too.
2. Search for **Build block** and choose `count4`. This hardens it on its own (60 × 60 µm). Its power grid
   and routing stay below the top level's straps, and its own DRC, LVS and timing must
   pass.
3. Search for **Build ASIC**. This builds the top level:
   * places `u_a` and `u_b` from the block's accepted, current build;
   * connects their power pins to the top power grid;
   * routes the glue logic;
   * checks the whole layout.

If you edit `blocks/count4.v` or the block settings, the block must be rebuilt before the
top can be built again. An out-of-date macro is never assembled.

## What is checked where

* **Inside each block:** its own build checks DRC, LVS and timing.
* **At the top level:** DRC, XOR and the power grid run on the full layout, including the
  macros' GDS. LVS treats each macro as a black box connected at its pins, and timing uses
  the block's extracted parasitics.
* **The "Hardened blocks" check:** lists which block build each macro came from.

Supported on SKY130A; pad rings and shuttle targets cannot yet be combined with blocks.
