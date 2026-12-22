/*
 * 04_perf — compute-only OoO-vs-in-order comparison benchmark.
 *
 * 500 iterations of a mul/div/load/store/ALU/branch mix. No UART (or any
 * MMIO) inside the measured loop: the loop is pure compute + RAM traffic
 * through the 256-byte data window, so the measured CPI reflects the core
 * pipeline, not peripheral waits.
 *
 * Prints the mcycle and minstret deltas around the loop plus the CPI as an
 * integer fraction, then "DONE" (checked by sim_ooo/tb_core_perf.sv).
 *
 * Build:  make -C sw perf      (needs tools_dl toolchain on PATH)
 * Run:    sim_ooo/run_perf.sh  (rtl/ooo vs rtl/inorder, core-level TB)
 */
#include "hal.h"

#define ITERS   500u
#define WIN     64u                     /* 64 words = 256 B window */

static volatile uint32_t win[WIN];      /* data window (bss, in RAM) */

int main(void)
{
    uint32_t a = 0x12345678u;
    uint32_t b = 0x0000BEEFu;
    uint32_t acc = 0;

    for (uint32_t i = 0; i < WIN; i = i + 1u) {
        win[i] = i * 37u + 1u;
    }

    uint32_t c0 = cycle_count();
    uint32_t r0 = instret_count();

    for (uint32_t i = 0; i < ITERS; i = i + 1u) {
        /* LCG step: MUL + ADD, keeps a full-width */
        a = a * 1103515245u + 12345u;
        /* multiply-accumulate into the window: MUL + LOAD + STORE */
        uint32_t idx = (a >> 26u) & (WIN - 1u);
        uint32_t v   = win[idx];
        uint32_t p   = v * b;                   /* MUL (signed mix below) */
        win[(idx + 7u) & (WIN - 1u)] = p + acc; /* STORE */
        acc += p ^ win[(idx + 3u) & (WIN - 1u)];/* LOAD + XOR + ADD */
        /* a divide every iteration (34-cycle MDU op to overlap) */
        acc += a / (b | 1u);
        /* data-dependent branch: exercise the predictor */
        if ((acc & 7u) == 3u) {
            acc ^= (acc >> 4u);
        } else {
            acc += (acc << 1u);
        }
        /* xorshift on b, keep it nonzero and odd */
        b = (b ^ (b << 5u)) | 1u;
        /* signed mul mix: MULH path */
        acc += (uint32_t)((int32_t)a * (int32_t)b);
    }

    uint32_t r1 = instret_count();
    uint32_t c1 = cycle_count();

    uint32_t cycles = c1 - c0;
    uint32_t insts  = r1 - r0;
    uint32_t cpi_x1000 = insts ? (cycles * 1000u) / insts : 0u;

    printf("04_perf: compute-only mul/div/load/store mix\n");
    printf("iterations   = %u\n", ITERS);
    printf("acc          = %u\n", acc);
    printf("cycles       = %u\n", cycles);
    printf("instructions = %u\n", insts);
    printf("CPI = %u.", cpi_x1000 / 1000u);
    {
        uint32_t frac = cpi_x1000 % 1000u;
        if (frac < 100u) {
            uart_putc('0');
        }
        if (frac < 10u) {
            uart_putc('0');
        }
        printf("%u\n", frac);
    }
    printf("DONE\n");
    return 0;
}
