ENTRY(main)
SECTIONS
{
    . = LOAD_ADDRESS;
    .text : { *(.text*) }
    .rodata : { *(.rodata*) }
    .data : {
        *(.data*)
        . = ALIGN(4);
        *(.bss*)
        *(COMMON)
        . = ALIGN(4);
        LONG(0)
    }
    . = ALIGN(4);
    image_end = .;
    /DISCARD/ : { *(.comment) *(.note*) *(.ARM.attributes) *(.ARM.exidx*) *(.ARM.extab*) }
}
