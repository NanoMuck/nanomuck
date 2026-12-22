// model_test.h - riscv-arch-test target macros for the KRV32 out-of-order core.
//
// The tests are linked at address 0 (the core's reset PC) by link_arch.ld and run in
// verify/arch/tb_arch.sv. At the end a test stores to HALT_ADDR; the testbench then
// writes the words between begin_signature and end_signature to the signature file,
// which arch-test.sh compares with the official reference output.
#ifndef _COMPLIANCE_MODEL_H
#define _COMPLIANCE_MODEL_H

#define HALT_ADDR 0xF0000000

#define RVMODEL_DATA_SECTION \
        .pushsection .tohost,"aw",@progbits;                \
        .align 8; .global tohost; tohost: .dword 0;         \
        .align 8; .global fromhost; fromhost: .dword 0;     \
        .popsection;                                        \
        .align 8; .global begin_regstate; begin_regstate:   \
        .word 128;                                          \
        .align 8; .global end_regstate; end_regstate:       \
        .word 4;

// Tell the testbench to dump the signature and stop.
#define RVMODEL_HALT                                        \
        li t0, HALT_ADDR;                                   \
        li t1, 1;                                           \
        sw t1, 0(t0);                                       \
  self_loop:  j self_loop;

#define RVMODEL_DATA_BEGIN                                  \
  .align 4; .global begin_signature; begin_signature:

#define RVMODEL_DATA_END                                    \
  .align 4; .global end_signature; end_signature:           \
  RVMODEL_DATA_SECTION

// Everything is in one RAM: nothing to copy at boot.
#define RVMODEL_BOOT

#define RVMODEL_IO_INIT
#define RVMODEL_IO_WRITE_STR(_R, _STR)
#define RVMODEL_IO_CHECK()
#define RVMODEL_IO_ASSERT_GPR_EQ(_S, _R, _I)
#define RVMODEL_IO_ASSERT_SFPR_EQ(_F, _R, _I)
#define RVMODEL_IO_ASSERT_DFPR_EQ(_D, _R, _I)

// No interrupts on this core.
#define RVMODEL_SET_MSW_INT
#define RVMODEL_CLEAR_MSW_INT
#define RVMODEL_CLEAR_MTIMER_INT
#define RVMODEL_CLEAR_MEXT_INT

#endif // _COMPLIANCE_MODEL_H
