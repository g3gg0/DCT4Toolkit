@ Rotate through R0-R6. Each immediate is the retired instruction count.
.text
.thumb
.set k, 1
.rept 27
    mov r0, #k
    mov r1, #(k+1)
    mov r2, #(k+2)
    mov r3, #(k+3)
    mov r4, #(k+4)
    mov r5, #(k+5)
    mov r6, #(k+6)
    .set k, k+7
.endr
    mov r0, #190
    mov r1, #191
    mov r2, #192
hold: b hold
image_end:
