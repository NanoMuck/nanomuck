# Timing of the tile for the build: one clock of 25 ns (40 MHz).
#
# The values for margin, fan-out, drivers and load are those that the build uses without this file.
# The input and output times are 20 % of the clock: the path from a pin to the first register and
# from the last register to a pin. What happens outside the chip is explained in the guide.
# The period must be the same as asic.clock.periodNs in the project settings.
create_clock -name clk -period 25 [get_ports clk]
set_clock_uncertainty 0.25 [get_clocks clk]
set_clock_transition 0.15 [get_clocks clk]
set_timing_derate -early 0.95
set_timing_derate -late 1.05
set_max_fanout 10 [current_design]
set_input_delay 5 -clock clk [get_ports {ui_in[*] uio_in[*] ena rst_n}]
set_output_delay 5 -clock clk [all_outputs]
set_driving_cell -lib_cell sg13cmos5l_buf_4 -pin X [all_inputs]
set_load 0.006 [all_outputs]
