    .thumb
    .text
    .global mmio_reader
    .thumb_func
mmio_reader:
    ldr r0, source
    ldr r1, destination
    ldr r2, end
loop:
    ldrh r3, [r0]
    strh r3, [r1]
    add r0, #2
    add r1, #2
    cmp r0, r2
    bne loop
    bx lr
    .align 2
source:
    .word 0
destination:
    .word 0
end:
    .word 0

image_end:
