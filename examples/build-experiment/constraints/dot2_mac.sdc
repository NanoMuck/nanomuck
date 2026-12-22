# Timing rules for the dot-product unit: what the chip may expect from the world outside.
# The numbers for margin, input and output are the ones the build uses when a project has no file
# of its own. They are assumptions: for a real chip, use the timing of the parts around it.

# The build passes the clock period of the project in CLOCK_PERIOD. A fixed number here would win
# over the project, and an experiment with another period would change nothing.
create_clock -name clk -period $::env(CLOCK_PERIOD) [get_ports clk]
# The edge may come 0.25 ns early or late.
set_clock_uncertainty 0.25 [get_clocks clk]
# The clock needs 0.15 ns to change from 0 to 1.
set_clock_transition 0.15 [get_clocks clk]

# Safety margin: every delay may be 5 % shorter or 5 % longer than calculated.
set_timing_derate -early 0.95
set_timing_derate -late 1.05
# One output may drive at most 10 inputs.
set_max_fanout 10 [current_design]

# The inputs change after 20 % of the period: 3 ns when the period is 15 ns.
set_input_delay [expr 0.2 * $::env(CLOCK_PERIOD)] -clock clk [get_ports {rst_n clear valid a0[*] b0[*] a1[*] b1[*]}]
# Whoever reads the outputs needs them the same time before the next clock edge.
set_output_delay [expr 0.2 * $::env(CLOCK_PERIOD)] -clock clk [all_outputs]

# A small inverter drives each input.
set_driving_cell -lib_cell sky130_fd_sc_hd__inv_2 -pin Y [all_inputs]
# Each output drives 33 fF (0.033442 pF), about one other cell. A chip pad is much more.
set_load 0.033442 [all_outputs]
