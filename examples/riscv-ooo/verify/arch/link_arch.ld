/* riscv-arch-test programs for the KRV32 core: one flat image from address 0
   (the reset PC), loaded into the testbench's 4 MB RAM. */
OUTPUT_ARCH("riscv")
ENTRY(rvtest_entry_point)

SECTIONS
{
  . = 0x00000000;
  .text.init : { *(.text.init) }
  . = ALIGN(0x100);
  .text : { *(.text) }
  . = ALIGN(0x100);
  .tohost : { *(.tohost) }
  . = ALIGN(0x100);
  .data : { *(.data) }
  .data.string : { *(.data.string) }
  .bss : { *(.bss) }
  _end = .;
  ASSERT(_end <= 0x400000, "test image exceeds the testbench's 4 MB RAM")
}
