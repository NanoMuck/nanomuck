/*
 * boot.c — KRV32 UART bootloader (lives in 4KB Boot ROM @ 0x0000_0000)
 *
 * Reset PC = 0. A tiny asm _start sets the stack (top of the 4 KB RAM, 0x1000_1000)
 * and calls boot_main(). Everything (text + rodata) stays in ROM; there are
 * deliberately NO initialized globals and NO .bss (ROM is read-only and RAM
 * contents are unknown at reset). The stack in RAM is safe to use.
 *
 * Protocol (115200 8N1; the UART resets to chip clock / 115200), after banner "KRV32 BOOT\r\n":
 *   'L' (0x4C): host sends uint32 little-endian length N (<= 3840 on the ASIC), then N
 *               payload bytes -> stored at 0x1000_0000; boot replies 'K' and
 *               jumps to 0x1000_0000.
 *   'E' (0x45): echo the next byte back (host link test).
 *   'R' (0x52): jump to 0x1000_0000 (run whatever is already in RAM).
 *
 * Build: riscv-none-elf-gcc -march=rv32im -mabi=ilp32 -Os -ffreestanding
 *        -nostdlib -nostartfiles -fno-builtin -msmall-data-limit=0
 *        -T boot.ld boot.c
 */

#include <stdint.h>

/* ---- Memory map (SPEC.md section 2 — do not change) ---- */
#define RAM_BASE        0x10000000u
#define RAM_SIZE        0x00001000u   /* NanoMuck ASIC: 4 KB */
#define STACK_RESERVE   0x00000100u   /* top 256 B hold this loader's stack */

#define UART_BASE       0x40000000u
#define UART_TXDATA     (*(volatile uint32_t *)(UART_BASE + 0x00u)) /* W  */
#define UART_RXDATA     (*(volatile uint32_t *)(UART_BASE + 0x04u)) /* R, clears rx_valid */
#define UART_STATUS     (*(volatile uint32_t *)(UART_BASE + 0x08u)) /* R: b0 rx_valid, b1 tx_busy */
#define UART_STATUS_RX_VALID  0x1u
#define UART_STATUS_TX_BUSY   0x2u

/* ---- Minimal UART primitives ---- */
static void uart_putc(uint8_t c)
{
    while (UART_STATUS & UART_STATUS_TX_BUSY) { /* wait for !tx_busy */ }
    UART_TXDATA = (uint32_t)c;
}

static uint8_t uart_getc(void)
{
    while (!(UART_STATUS & UART_STATUS_RX_VALID)) { /* poll rx_valid */ }
    return (uint8_t)(UART_RXDATA & 0xFFu);          /* read clears rx_valid */
}

static void uart_puts(const char *s)
{
    while (*s) {
        uart_putc((uint8_t)*s++);
    }
}

/* uint32 little-endian from the wire (matches struct.pack('<I', n) on host) */
static uint32_t uart_get_u32_le(void)
{
    uint32_t v;
    v  = (uint32_t)uart_getc();
    v |= (uint32_t)uart_getc() << 8;
    v |= (uint32_t)uart_getc() << 16;
    v |= (uint32_t)uart_getc() << 24;
    return v;
}

/* Transfer control to the program in RAM (jalr under the hood). If the
 * application ever returns, we fall back to the command loop. */
static void run_ram(void)
{
    /* NanoMuck ASIC: enter the program with mret rather than a jump. The chip keeps
     * an instruction copy and a data copy of RAM (rtl/asic/asic_ram.sv); the instruction
     * copy takes stores only while fetch runs outside RAM. mret takes effect when it
     * commits, after every earlier store has been written, so the out-of-order core
     * cannot start fetching the program before all of it is in the instruction copy.
     * If the program returns (crt0 jumps to 0), we are back in this loader. */
    __asm__ volatile("csrw mepc, %0\n\tmret" : : "r"(RAM_BASE) : "memory");
}

void boot_main(void)
{
    uart_puts("KRV32 BOOT\r\n");

    for (;;) {
        uint8_t cmd = uart_getc();

        if (cmd == 'L') {
            uint32_t len = uart_get_u32_le();
            uint8_t *dst = (uint8_t *)RAM_BASE;
            uint32_t i;

            for (i = 0; i < len; i++) {
                uint8_t b = uart_getc();
                if (i < RAM_SIZE - STACK_RESERVE) { /* never over our own stack */
                    dst[i] = b;
                }
            }
            uart_putc('K');             /* ack */
            run_ram();                  /* jump to 0x1000_0000 */
        } else if (cmd == 'E') {
            uart_putc(uart_getc());     /* echo next byte back */
        } else if (cmd == 'R') {
            run_ram();                  /* jump to 0x1000_0000 */
        }
        /* unknown bytes are ignored */
    }
}

/*
 * Reset entry. Must be the first bytes of the ROM image (boot.ld puts
 * .text.start at ORIGIN and ENTRY(_start)). No globals are touched here,
 * so no data/bss init is required.
 */
__asm__(
    "    .section .text.start, \"ax\", @progbits\n"
    "    .globl _start\n"
    "    .type  _start, @function\n"
    "_start:\n"
    "    li   sp, 0x10001000\n"   /* NanoMuck ASIC: top of 4 KB RAM */
    "    call boot_main\n"
    "1:  j    1b\n"               /* boot_main never returns */
    "    .size _start, . - _start\n"
);
