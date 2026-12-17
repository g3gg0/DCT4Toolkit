/* UPP 1120, big-endian ARMv4T. One read per invocation.
 * Host patches 'probe' with UDF or an identification/presence MRC.
 * Presence tests replace the store after 'probe' with STR r2,[ip,#4].
 * No coprocessor writes; the UNDEF slot is restored before returning.
 */
.text
.global start
.thumb
start:
    bx pc
    nop
.arm
    mrs r3, cpsr
    and r0, r3, #31
    cmp r0, #16
    beq unprivileged
    cmp r0, #27
    beq unprivileged
    orr r0, r3, #192
    msr cpsr_c, r0
    ldr ip, result_addr
    mov r0, #0x24
    ldr r1, [r0]
    adr r2, undef_handler
    str r2, [r0]
    mov r2, #1
    mov r0, #0
probe:
    .word 0xe7f000f0
    stmia ip, {r0,r2}
    mov r0, #0x24
    str r1, [r0]
    msr cpsr_c, r3
    mov r0, #1
    bx lr
undef_handler:
    mov r2, #2
    movs pc, lr
unprivileged:
    ldr ip, result_addr
    mov r0, #0
    mov r2, #3
    stmia ip, {r0,r2}
    mov r0, #1
    bx lr
result_addr:
    .word 0x30080
