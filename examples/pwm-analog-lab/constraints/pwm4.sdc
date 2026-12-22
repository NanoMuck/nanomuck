# Timing rules for the PWM: what the chip may expect from the world outside.
# The numbers for margin, input and output are the ones the build uses when a project has no file
# of its own. They are assumptions: for a real chip, use the timing of the parts around it.

# The clock: one edge every 10 ns, which is 100 MHz.
create_clock -name clk -period 10 [get_ports clk]
# The edge may come 0.25 ns early or late.
set_clock_uncertainty 0.25 [get_clocks clk]
# The clock needs 0.15 ns to change from 0 to 1.
set_clock_transition 0.15 [get_clocks clk]

# Safety margin: every delay may be 5 % shorter or 5 % longer than calculated.
set_timing_derate -early 0.95
set_timing_derate -late 1.05
# One output may drive at most 10 inputs.
set_max_fanout 10 [current_design]

# The inputs change 2 ns after the clock edge. The reset is one of them: it acts at the edge.
set_input_delay 2 -clock clk [get_ports {rst_n duty[*]}]
# The filter needs no exact time. 2 ns keeps the output in step with the clock.
set_output_delay 2 -clock clk [all_outputs]

# A small inverter drives each input.
set_driving_cell -lib_cell sky130_fd_sc_hd__inv_2 -pin Y [all_inputs]
# The output drives 33 fF (0.033442 pF), about one other cell. The filter of this lab has 100 kOhm
# in front of its capacitor, so it loads the output much less than its 10 pF suggest.
set_load 0.033442 [all_outputs]
