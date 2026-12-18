@ Set NZCV in ARM mode, return to Thumb. Both outcomes hold until FIQ.
.text
.macro branch name, op
    .align 2
probe_\name:
    .thumb
    bx pc
    nop
    .arm
    msr cpsr_f, r5
    bx r6
    .thumb
branch_\name:
    \op 2f
1:  b 1b
2:  b 2b
end_\name:
.endm
branch eq, beq
branch gt, bgt
branch always, b
