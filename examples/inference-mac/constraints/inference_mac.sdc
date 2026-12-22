# Timing rules for the multiply-accumulate unit: what the chip may expect from the world outside.
# The numbers for margin, input and output are the ones the build uses when a project has no file
# of its own. They are assumptions: for a real chip, use the timing of the parts around it.

# The inference lab can put another module on top (qmac or mv_accel). So this file does not name
# the inputs one by one: every input except the clock gets the same rule.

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

# The inputs, the reset included, change 5 ns after the clock edge.
set_input_delay 5 -clock clk [all_inputs -no_clocks]
# Whoever reads the outputs needs them 5 ns before the next clock edge.
set_output_delay 5 -clock clk [all_outputs]

# A small inverter drives each input.
set_driving_cell -lib_cell sky130_fd_sc_hd__inv_2 -pin Y [all_inputs]
# Each output drives 33 fF (0.033442 pF), about one other cell. A chip pad is much more.
set_load 0.033442 [all_outputs]
