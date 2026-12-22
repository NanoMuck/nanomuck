# UART transmitter

Start with [GUIDE.md](GUIDE.md) for prerequisites, the file map, step-by-step workflow,
expected observations, safe experiments, troubleshooting and completion limits.

Level: Advanced. Type: Serial interface / protocol.

This is a synthesizable learning block, not a finished packaged chip or a tapeout-qualified design.

## Learn and run in NanoMuck

1. Read src/digital_uart.sv. Identify its inputs, state and outputs. The reset is active-low.
2. Open tb/digital_uart_tb.sv. It contains self-checking assertions; the simulation must fail if a checked behavior is broken.
3. Select Simulate. Expect “PASS: UART transmitter”, then inspect digital_uart.vcd in the waveform tab. Compare signals against the testbench checks.
4. Open Characterization & signoff and Run RTL lint. Inspect warnings; a completed tool run is not automatically a clean result.
5. Run Clock / reset review. This example uses one clock. Its reset and external inputs still need engineering review; no qualified CDC claim is made.
6. Draft constraints. The starter clock is 10 ns. Specify real interface budgets before claiming timing closure; do not invent false paths.
7. Open ASIC Flow and Build ASIC with the installed SKY130A PDK. This runs real synthesis, floorplanning, placement, clock-tree synthesis, routing and checks. Native failures are retained, not hidden.
8. Inspect mapped Verilog in the gate schematic. Open the final ODB in native OpenROAD and GDS in native KLayout inside the IDE. Explore timing reports and highlight reported path nets.
9. Read every DRC/LVS/timing result before exporting GDS. A generated GDS is only a block-level output; selecting a shuttle, integrating pads/power/ESD, and target-specific signoff are separate work.

## Experiment

Change a boundary condition and rerun simulation before rebuilding ASIC. Check the reset, output latency, wraparound and full/empty or busy behavior where applicable. Keep the original passing test as a reference.

## Design contract

UART: 8 data bits, no parity, one stop bit; four clock cycles per bit. Requests while busy are ignored. A real UART receiver and clock tolerance checks are not included.

The included testbench demonstrates selected behaviors, not exhaustive functional coverage. The physical-flow configuration is runnable input, not a claim that this new example already has passing GDS signoff.
