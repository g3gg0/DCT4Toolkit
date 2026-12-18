@ Control run uses the assembled NOPs. The measured run replaces only the slot.
.text
.thumb
    ldr r7, input_r7
slot:
    nop
.if pair
    nop
.endif
hold: b hold
.org 12
input_r7: .word 0
image_end:
