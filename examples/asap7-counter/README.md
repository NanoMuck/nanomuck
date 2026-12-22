# ASAP7 Counter (learning)

Start with [GUIDE.md](GUIDE.md) for prerequisites, the file map, step-by-step workflow,
expected observations, safe experiments, troubleshooting and completion limits.

The Counter Lab built on **ASAP7**, a predictive 7 nm FinFET PDK from Arizona State University
and Arm, with OpenROAD-flow-scripts (ORFS) instead of LibreLane.

* **Build ASIC** runs the ORFS stages (synthesis, floorplan, placement, clock tree, routing,
  finish) with the OpenROAD, Yosys and KLayout of the managed runtime. ORFS is pinned to the
  revision that matches them and is fetched on first use (~220 MB).
* The clock is 0.5 ns (2 GHz). ASAP7's libraries work in picoseconds; NanoMuck converts.
* The checklist reports routing DRC and timing. Signoff DRC, LVS and equivalence are not
  performed, and the build is **never** accepted for fabrication: no foundry makes ASAP7.
