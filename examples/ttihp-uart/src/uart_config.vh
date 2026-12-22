// The settings of the serial line. Receiver, transmitter and both tests read them from here.
// Each value is a default: a define of the same name in the project settings wins.

// How many clock edges one bit lasts, 4 to 255. With 16 and a clock of 1.8432 MHz the line runs at
// 115200 bits per second.
`ifndef UART_CLOCKS_PER_BIT
`define UART_CLOCKS_PER_BIT 8'd16
`endif

// The check bit after the eight data bits: 0 none, 1 odd, 2 even.
`ifndef UART_PARITY
`define UART_PARITY 2'd0
`endif
