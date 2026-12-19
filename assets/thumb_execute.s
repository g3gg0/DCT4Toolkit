    .text
    .thumb
    .thumb_func
entry:
    push {r4-r7, lr}
    mov r4, r8
    mov r5, r9
    mov r6, r10
    mov r7, r11
    push {r4-r7}
    ldr r7, =inputs
    ldmia r7!, {r0-r6}
    ldr r7, [r7]
    @ Five saved words, four high registers and one alignment word.
    .equ padding, 4
    .equ stack_bytes, (5 + 4) * 4 + padding
    sub sp, #padding
    bl snippet
    add sp, #padding

    mov r12, r7
    ldr r7, =outputs
    stmia r7!, {r0-r6}
    mov r0, r12
    str r0, [r7, #0]
    mov r0, #1
    str r0, [r7, #4]

    pop {r4-r7}
    mov r8, r4
    mov r9, r5
    mov r10, r6
    mov r11, r7
    pop {r4-r7}
    pop {r0}
    bx r0

    .ltorg
    .align 2
inputs:
    .space 32
outputs:
    .space 32
completed:
    .word 0
    .align 2
snippet:
image_end:
    @ Separate diagnostic snippet, loaded in place of user code on request.
    mov r0, sp
    bx lr
probe_end:
