/* UPP 1120, big endian. Bounded scratch-to-scratch DMA1 experiment.
 * One-shot FIQ handler, no user-provided address;
 * params+224: 0 RAM scan, 1 SPI TX, 2 RAM with SPI kick, 3 SPI without
 * kick, 4 CPU kick only. The wait loop
 * is an observation window, not the delay under test or a cycle counter. */
.text
.global start
.thumb
start:
    bx pc
    nop
.arm
    @ Five triples at params+24: CONTROL, COUNT, REMAINING (halfwords).
    .macro snapshot off
    add r2, r5, #\off
    ldrh r1, [r4]
    strh r1, [r2]
    ldrh r1, [r4, #4]
    strh r1, [r2, #2]
    ldrh r1, [r4, #6]
    strh r1, [r2, #4]
    .endm
    stmfd sp!, {r4-r11,lr}
    mrs r11, cpsr
    orr r0, r11, #0xc0
    msr cpsr_c, r0
    ldr r4, dma
    ldr r5, params
    ldr r8, request
    ldrh r6, [r4]
    tst r6, #1
    bne busy
    ldrh r7, [r8]
    bic r0, r7, #0x8000
    cmp r0, #0
    bne busy
    ldrh r0, [r4, #6]
    cmp r0, #0
    bne busy
    ldr r9, [r4, #8]
    ldr r10, [r4, #12]
    ldrh r3, [r4, #4]
    @ Only run on the idle shell: no other FIQ source enabled.
    ldr r2, ctsi
    ldrh r0, [r2, #8]
    ldrh r1, [r2, #12]
    and r0, r0, r1
    ldr r1, all_masked
    cmp r0, r1
    bne busy
    ldrh r0, [r2, #40]
    cmp r0, #2
    bne busy
    ldr r0, [r5, #224]
    cmp r0, #0
    beq install
    ldr r1, uif
    ldrh r0, [r2, #0x34]
    strh r0, [r5, #240]
    ldrh r0, [r1, #0x2c]
    strh r0, [r5, #242]
    ldrh r0, [r1, #0x2e]
    strh r0, [r5, #244]
    mov r0, #1
    strh r0, [r5, #250]
    mov r0, #3
    strh r0, [r2, #0x34]
    mov r0, #9
    strh r0, [r1, #0x2e]
    mov r0, #0x1000
    strh r0, [r1, #0x2c]
    ldrh r0, [r1, #0x2a]
    tst r0, #1
    beq busy
install:
    @ UPP 1120 shell: verified by bank-0 bit-1 positive control.
    mov r0, #0x3c
    ldr r1, [r0]
    str r1, [r5, #192]
    ldr r1, handler_address
    str r1, [r0]
    ldr r0, [r0]
    cmp r0, r1
    bne restore_vector
    @ Clear latched DMA1 status before unmasking the source.
    mov r0, #0x800
    strh r0, [r2, #0xb8]
    ldrh r0, [r2, #0xb8]
    strh r0, [r5, #54]
    mov r0, #1
    strh r0, [r2, #40]
    mov r0, #4
    strh r0, [r2, #40]
    mov r0, #0x800
    strh r0, [r2, #10]
    ldrh r0, [r2, #8]
    str r0, [r5, #196]
    ldrh r0, [r2, #40]
    str r0, [r5, #200]
    orr r0, r11, #0x80
    bic r0, r0, #0x40
    msr cpsr_c, r0
    mrs r0, cpsr
    str r0, [r5, #204]
    ldr r0, [r5]
    cmp r0, #0
    beq wait_setup
    mov r0, #0
    strh r0, [r4, #4]
    mov r0, #2
    strh r0, [r4]
    mov r0, #0x8000
    strh r0, [r8]
    mov r0, #0
    strh r0, [r8]
    snapshot 24
    add r0, r5, #64
    ldr r1, [r5, #224]
    tst r1, #1
    ldrne r0, spi_data
    str r0, [r4, #8]
    add r0, r5, #128
    str r0, [r4, #12]
    ldr r0, [r5, #4]
    strh r0, [r4, #4]
    snapshot 30
    ldr r0, [r5]
    strh r0, [r4]
    snapshot 36
    mov r0, #0x8000
    strh r0, [r8]
    ldr r0, [r5, #56]
    orr r0, r0, #0x8000
    strh r0, [r8]
    snapshot 42
    ldr r0, [r5, #56]
    strh r0, [r8]
    ldrh r1, [r8]
    str r1, [r5, #60]
    snapshot 48
wait_setup:
    ldrh r0, [r4, #6]
    str r0, [r5, #12]
    mov r1, #0x10000
    ldr r0, [r5, #224]
    cmp r0, #0
    beq ram_observe
    ldr r2, uif
    cmp r0, #3
    mov r0, #0
    strneh r0, [r2, #0x1c]
    ldrh r0, [r2, #0x2a]
    strh r0, [r5, #246]
observe:
    @ 32 register-only instructions per taken branch. The FIQ saves r1
    @ before using it. This measures progress, not an absolute PMU count.
    .rept 31
    sub r1, r1, #1
    .endr
    subs r1, r1, #1
    bne observe
    b finish
ram_observe:
    subs r1, r1, #1
    bne ram_observe
finish:
    orr r0, r11, #0xc0
    msr cpsr_c, r0
    ldr r2, ctsi
    @ Bank 0 status, not the enable readback at +0x0a.
    ldrh r0, [r2, #0xb8]
    str r0, [r5, #208]
    mov r0, #0x800
    strh r0, [r2, #8]
    strh r0, [r2, #0xb8]
    mov r0, #2
    strh r0, [r2, #40]
    ldr r0, [r5, #192]
    mov r1, #0x3c
    str r0, [r1]
    ldrh r0, [r4, #6]
    str r0, [r5, #16]
    ldrh r0, [r4]
    str r0, [r5, #20]
    ldr r0, [r5, #224]
    cmp r0, #0
    ldrne r1, uif
    ldrneh r0, [r1, #0x2a]
    strneh r0, [r5, #248]
    ldr r0, [r5]
    cmp r0, #0
    beq done
    mov r0, #2
    strh r0, [r4]
    ldrh r0, [r4]
    tst r0, #1
    bne stop_failed
    str r9, [r4, #8]
    str r10, [r4, #12]
    strh r3, [r4, #4]
    strh r7, [r8]
    strh r6, [r4]
    mov r0, #0x800
    strh r0, [r2, #0xb8]
    mov r0, #0
    b done
restore_vector:
    ldr r1, [r5, #192]
    mov r0, #0x3c
    str r1, [r0]
busy:
    mov r0, #1
    b done
stop_failed:
    mov r0, #2
done:
    str r0, [r5, #8]
    ldrh r0, [r5, #250]
    cmp r0, #0
    beq exit_probe
    ldr r1, uif
    ldrh r0, [r5, #242]
    strh r0, [r1, #0x2c]
    ldrh r0, [r5, #244]
    strh r0, [r1, #0x2e]
    ldr r1, ctsi
    ldrh r0, [r5, #240]
    and r0, r0, #3
    eor r0, r0, #3
    strh r0, [r1, #0x36]
exit_probe:
    msr cpsr_c, r11
    ldmfd sp!, {r4-r11,lr}
    mov r0, #1
    bx lr
    @ One-shot: r5 is shared between ARM modes, no FIQ stack required.
fiq_handler:
    str lr, [r5, #236]
    str r0, [r5, #228]
    str r1, [r5, #232]
    mrs r0, cpsr
    str r0, [r5, #212]
    ldr r1, ctsi
    ldrh r0, [r1, #0xb8]
    str r0, [r5, #216]
    ldrh r0, [r4, #6]
    str r0, [r5, #220]
    mov r0, #0x800
    strh r0, [r1, #8]
    mov r0, #4
    strh r0, [r1, #40]
    mrs r0, spsr
    orr r0, r0, #0x40
    msr spsr_c, r0
    ldr r1, [r5, #232]
    ldr r0, [r5, #228]
    subs pc, lr, #4
ctsi: .word 0x06010000
all_masked: .word 0xffff
dma: .word 0x06100020
params: .word 0x00030500
request: .word 0x0601010c
uif: .word 0x06010400
spi_data: .word 0x0601041c
handler_address: .word fiq_handler

image_end:
