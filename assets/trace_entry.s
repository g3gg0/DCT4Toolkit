@ Restore flags, R0-R11, target (IP) and LR from the trace frame.
.text
.thumb
    bx pc
    nop
.arm
    ldr r7, flags
    msr cpsr_f, r7
    adr r7, registers
    ldmia r7, {r0-r12,lr}
    bx ip
flags: .word 0
registers: .space 56
image_end:
