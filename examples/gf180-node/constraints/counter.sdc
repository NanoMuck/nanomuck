# Timing rules for the counter: what the chip may expect from the world outside.
# The numbers for margin, input and output are the ones the build uses when a project has no file
# of its own. They are assumptions: for a real chip, use the timing of the parts around it.

# The clock: one edge every 25 ns, which is 40 MHz.
create_clock -name clk -period 25 [get_ports clk]
# The edge may come 0.25 ns early or late.
set_clock_uncertainty 0.25 [get_clocks clk]
# The clock needs 0.15 ns to change from 0 to 1.
set_clock_transition 0.15 [get_clocks clk]

# Safety margin: every delay may be 5 % shorter or 5 % longer than calculated.
set_timing_derate -early 0.95
set_timing_derate -late 1.05
# One output may drive at most 10 inputs.
set_max_fanout 10 [current_design]

# The inputs change 5 ns after the clock edge. The reset is one of them: it acts at the edge.
set_input_delay 5 -clock clk [get_ports {rst_n enable}]
# The next chip needs the count 5 ns before its own clock edge.
set_output_delay 5 -clock clk [all_outputs]

# The cell and the load are the ones that the maker of the kit names for this cell library
# (gf180mcu_fd_sc_mcu7t5v0/config.tcl of open_pdks 5443591).
# A small inverter drives each input.
set_driving_cell -lib_cell gf180mcu_fd_sc_mcu7t5v0__inv_1 -pin ZN [all_inputs]
# Each output drives 73 fF (0.07291 pF). A chip pad is much more.
set_load 0.07291 [all_outputs]
