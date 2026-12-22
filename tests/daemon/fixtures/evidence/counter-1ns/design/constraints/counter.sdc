# Timing constraints for counter.
# Written by NanoMuck as a starting point from the design's ports. Each value
# below is an ASSUMPTION: replace it with the timing of the devices this chip
# talks to. Build acceptance reports any port or register left unconstrained.

# Clock: 100 MHz on clk.
create_clock -name clk -period 1 [get_ports clk]
set_clock_uncertainty 0.25 [all_clocks]
set_clock_transition 0.15 [all_clocks]

# Inputs: how long after the clock edge the driving device's data is valid.
# Assumed 20 % of the period (2 ns), as LibreLane assumes.
set_input_delay -clock clk -max 2 [get_ports {enable}]
set_input_delay -clock clk -min 0 [get_ports {enable}]
set_input_transition 0.15 [get_ports {enable}]

# Reset: timed like any input here. If the reset is asynchronous to the clock and
# synchronised inside the design, replace these with:
#   set_false_path -from [get_ports {rst_n}]
set_input_delay -clock clk -max 2 [get_ports {rst_n}]
set_input_delay -clock clk -min 0 [get_ports {rst_n}]

# Outputs: the setup time (max) and hold time (min) the receiving device needs.
# Assumed 20 % of the period (2 ns) setup and 0 ns hold.
set_output_delay -clock clk -max 2 [get_ports {count[*]}]
set_output_delay -clock clk -min 0 [get_ports {count[*]}]
# Load on each output: 33 fF (a pad or a short board trace is
# much larger; use the real value).
set_load 0.033 [get_ports {count[*]}]
