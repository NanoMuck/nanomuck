# Timing rules for the counter: what the chip may expect from the world outside.
# The numbers for margin, input and output are the ones the build uses when a project has no file
# of its own. They are assumptions: for a real chip, use the timing of the parts around it.

# The clock: one edge every 20 ns, which is 50 MHz.
create_clock -name clk -period 20 [get_ports clk]
# The edge may come 0.25 ns early or late.
set_clock_uncertainty 0.25 [get_clocks clk]
# The clock needs 0.15 ns to change from 0 to 1.
set_clock_transition 0.15 [get_clocks clk]

# Safety margin: every delay may be 5 % shorter or 5 % longer than calculated.
set_timing_derate -early 0.95
set_timing_derate -late 1.05
# One output may drive at most 10 inputs.
set_max_fanout 10 [current_design]

# The inputs change 4 ns after the clock edge. The reset is one of them: it acts at the edge.
set_input_delay 4 -clock clk [get_ports {rst_n enable}]
# The next chip needs the count 4 ns before its own clock edge.
set_output_delay 4 -clock clk [all_outputs]

# The cell and the load are the ones that the maker of the kit names for this cell library
# (libs.tech/librelane/sg13g2_stdcell/config.tcl of IHP-Open-PDK c4b8b4e).
# A buffer drives each input.
set_driving_cell -lib_cell sg13g2_buf_4 -pin X [all_inputs]
# Each output drives 6 fF (0.006 pF). A chip pad is much more.
set_load 0.006 [all_outputs]
