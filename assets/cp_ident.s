/* UPP 1120, big-endian ARMv4T. One read per invocation.
 * The build substitutes the selected MRC and store at probe.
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
    .word result
result: .space 8
image_end:

@ Assemble all variants here so no ARM encodings are needed in the host.
main_id:
    mrc p15, 0, r0, c0, c0, 0
    stmia ip, {r0,r2}
cache_type:
    mrc p15, 0, r0, c0, c0, 1
    stmia ip, {r0,r2}
.irp n,0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15
presence_\n:
    mrc p\n, 0, r0, c0, c0, 0
    str r2, [ip,#4]
.endr
