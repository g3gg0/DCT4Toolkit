@ Independent snippets copied to 0x3400. Keep terminal branches inside each image.
.text
.thumb

    .align 2
probe_NOP:
    nop
1:  b 1b
end_NOP:

    .align 2
probe_ADD:
    add r0,r0,r1
1:  b 1b
end_ADD:

    .align 2
probe_SUB:
    sub r0,r0,r1
1:  b 1b
end_SUB:

    .align 2
probe_MUL:
    mul r0,r1
1:  b 1b
end_MUL:

    .align 2
probe_AND:
    and r0,r1
1:  b 1b
end_AND:

    .align 2
probe_ORR:
    orr r0,r1
1:  b 1b
end_ORR:

    .align 2
probe_EOR:
    eor r0,r1
1:  b 1b
end_EOR:

    .align 2
probe_CMP:
    cmp r0,r1
1:  b 1b
end_CMP:

    .align 2
probe_LDR_immediate:
    ldr r0,[r2,#4]
1:  b 1b
end_LDR_immediate:

    .align 2
probe_LDR_indexed:
    ldr r0,[r2,r3]
1:  b 1b
end_LDR_indexed:

    .align 2
probe_STR_immediate:
    str r0,[r2,#4]
1:  b 1b
end_STR_immediate:

    .align 2
probe_STR_indexed:
    str r0,[r2,r3]
1:  b 1b
end_STR_indexed:

    .align 2
probe_PUSH:
    mov sp,r4
    push {r0,r1}
1:  b 1b
end_PUSH:

    .align 2
probe_POP:
    mov sp,r4
    pop {r0,r1}
1:  b 1b
end_POP:

    .align 2
probe_BL:
    bl 1f
1:  b 1b
end_BL:

    .align 2
probe_BX_PC:
    bx pc
    nop
    .arm
2:  b 2b
    .thumb
1:  b 1b
end_BX_PC:
