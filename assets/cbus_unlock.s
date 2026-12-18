/* UPP 1120: load this handset's 14 FAID bytes from flash into scratch RAM
 * and call the existing Thumb ROM uploader. No flash writes.
 * ROM return value is diagnostic only; acceptance is checked by UEM reads.
 */
.text
.global start
.thumb
start:
    bx pc
    nop
.arm
    stmfd sp!, {r4-r8,lr}
    mrs r6, cpsr
    orr r0, r6, #0xc0
    msr cpsr_c, r0
    ldr r4, source
    ldr r5, buffer
    mov r2, #0
copy:
    ldrb r0, [r4, r2]
    strb r0, [r5, r2]
    add r2, r2, #1
    cmp r2, #14
    bne copy
    mov r0, r5
    ldrb r1, [r5, #13]
    mov r2, #11
    mov r3, #0
    ldr r4, uploader
    mov lr, pc
    bx r4
    ldr r5, result_addr
    str r0, [r5]
    msr cpsr_c, r6
    ldmfd sp!, {r4-r8,lr}
    mov r0, #1
    bx lr
source: .word 0x0100002c
buffer: .word 0x00030080
result_addr: .word result
uploader: .word 0x0084001f
.org 0x90
result: .space 4
image_end:
