/* UPP 1120 CBUS read. Big-endian, Thumb shell entry + ARM body.
 * Params/results at 0x30100: CFG, CMD, status, raw data, final CMD,
 * clock-init flag, CONFIG and COMMAND immediately after issue (u32).
 */
.text
.global start
.thumb
start:
    bx pc
    nop
.arm
    stmfd sp!, {r4-r7}
    ldr r4, io
    ldr r5, params
    mrs r6, cpsr
    orr r0, r6, #0xc0
    msr cpsr_c, r0
    ldr r0, [r5, #20]
    cmp r0, #0
    beq wait_setup
    ldr r3, clock
    mov r0, #0x2c
    strh r0, [r3, #2]
    @ Preserve the board's existing timing divider.
    mov r0, #0x40
    strh r0, [r3]
    mov r0, #8
    strh r0, [r3, #2]
    mov r0, #0x24
    strh r0, [r3]
wait_setup:
    mov r1, #0x4000
    mov r7, #1
wait_idle:
    ldrh r2, [r4, #2]
    tst r2, #0x400
    bne send
    subs r1, r1, #1
    bne wait_idle
    b done
send:
    ldr r0, [r5]
    strh r0, [r4]
    ldr r0, [r5, #4]
    strh r0, [r4, #2]
    ldrh r0, [r4, #2]
    str r0, [r5, #28]
    ldrh r0, [r4]
    str r0, [r5, #24]
    mov r1, #0x200
settle:
    subs r1, r1, #1
    bne settle
    mov r1, #0x4000
    mov r7, #2
wait_transfer:
    ldrh r2, [r4, #2]
    tst r2, #0x400
    bne complete
    subs r1, r1, #1
    bne wait_transfer
    b done
complete:
    ldrh r0, [r4, #4]
    ldrh r1, [r4, #6]
    orr r0, r1, r0, lsl #16
    str r0, [r5, #12]
    mov r7, #0
done:
    str r7, [r5, #8]
    str r2, [r5, #16]
    msr cpsr_c, r6
    ldmfd sp!, {r4-r7}
    mov r0, #1
    bx lr
io: .word 0x06010420
params: .word 0x30100
clock: .word 0x06010034
