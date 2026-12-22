/*
 * link.ld — linker script for KRV32 applications.
 *
 * Applications are loaded by the bootloader as a flat binary at
 * 0x1000_0000 (main RAM: 4 KB on the NanoMuck ASIC) and entered at _start (crt0.S).
 * Stack top is 0x1000_F000 (set by crt0), so .text+.rodata+.data+.bss
 * must stay below that — enforced by the ASSERT at the end.
 *
 * The *_sdata/_edata/_sbss/_ebss/_sidata/__global_pointer$ symbol names
 * are consumed by sw/crt0.S — keep them in sync.
 */

OUTPUT_ARCH("riscv")
ENTRY(_start)

MEMORY
{
    /* NanoMuck ASIC: 4 KB of on-chip RAM (flip-flops), stack at its top. */
    RAM (rwx) : ORIGIN = 0x10000000, LENGTH = 4K
}

SECTIONS
{
    .text : ALIGN(4)
    {
        *(.text.start)          /* crt0 _start first: entry at 0x1000_0000 */
        *(.text)
        *(.text.*)
        . = ALIGN(4);
    } > RAM

    .rodata : ALIGN(4)
    {
        *(.srodata)
        *(.srodata.*)
        *(.rodata)
        *(.rodata.*)
        . = ALIGN(4);
    } > RAM

    .data : ALIGN(4)
    {
        . = ALIGN(4);
        PROVIDE(__global_pointer$ = . + 0x800);
        _sdata = .;
        *(.sdata)
        *(.sdata.*)
        *(.data)
        *(.data.*)
        . = ALIGN(4);
        _edata = .;
    } > RAM

    /* Flat RAM image: load address == virtual address, so crt0's copy is
     * a safe no-op; the symbol is still required by crt0.S. */
    _sidata = LOADADDR(.data);

    .bss : ALIGN(4)
    {
        . = ALIGN(4);
        _sbss = .;
        *(.sbss*)
        *(.bss)
        *(.bss.*)
        *(COMMON)
        . = ALIGN(4);
        _ebss = .;
    } > RAM

    . = ALIGN(4);
    _end = .;
    PROVIDE(end = .);

    /DISCARD/ :
    {
        *(.comment)
        *(.note*)
        *(.eh_frame*)
    }

    /* Keep code+data clear of the stack region (top 256 B of the 4 KB RAM). */
    ASSERT(_end <= 0x10000F00, "application too large: leaves less than 256 B of stack")
}
