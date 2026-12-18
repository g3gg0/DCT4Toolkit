

#include "hw_defines.h"
#include "base.h"
#include "lcd.h"

#define INT_COUNT			(*freeram)
#define STATE				(*state)
#define SAVED				(*saved)

/* current system/user mode registers */
#define R(x)				(registers[x])
#define CPSR				(R(0x10))

/* saved (for state restore) system/user mode registers */
#define S(x)				(R(0x11+x))
#define SPSR				(S(0x10))

/* backup (for displaying state) system/user mode registers */
#define B(x)				(storage[x])
#define BPSR				(B(0x10))

u32 CONTROL_MEMORY_BASE = 0x00002000;

u32 *freeram;
u32 *state;
u32 *saved;

u32 *registers;
u32 *storage;
u32 *config;

u32 cpy_area;
u32 buffer;

u32 irq_stack_addr;
u32 calib_value;
u32 spi_count;

#define H(a) (*(volatile unsigned short *)(a))
#define W(a) (*(volatile u32 *)(a))
#define CTSI 0x06010000
#define SPI  0x06010400
#define DMA  0x06100020
#define REQ  (CTSI + 0x10c)
#define DONE 0x0800

/* The same start sequence precedes calibration and capture. The first
 * CPU halfword clocks the dummy stream; DMA1 supplies subsequent bytes. */
void spi_start(void)
{
    H(CTSI+8) = DONE;
    H(DMA+4) = 0;
    H(DMA) = 2;
    H(REQ) = 0x8000;
    H(REQ) = 0;
    W(DMA+8) = SPI+0x1c;
    W(DMA+12) = buffer;
    H(DMA+4) = spi_count;
    H(DMA) = 0x0259;
    H(REQ) = 0x8000;
    H(REQ) = 0x8200;
    H(REQ) = 0x0200;
    H(CTSI+0xb8) = DONE;
    H(CTSI+0x28) = 1;
    H(CTSI+0x28) = 4;
    STATE = 1;
    H(CTSI+10) = DONE;
    H(SPI+0x1c) = 0;
}

/* the address to trace and the registers before startup */
u32 romcall_addr = 0x0080020F;
u32 romcall_r0   = 0;
u32 romcall_r1   = 0;
u32 romcall_r2   = 0;
u32 romcall_r3   = 0;
u32 romcall_r4   = 0;
u32 romcall_r5   = 0;
u32 romcall_r6   = 0;
u32 romcall_r7   = 0;

static __inline void
timer_int_restorestate ( )
{
	int i = 0;

	for ( i = 0; i<16; i++ )
		R(i) = S(i);

	CPSR = SPSR;
}

static __inline void
timer_int_savestate ( )
{
	int i = 0;

	for ( i = 0; i<16; i++ )
		S(i) = R(i);

	SPSR = CPSR;
}

static __inline void
timer_int_backup ( )
{
	int i = 0;

	for ( i = 0; i<16; i++ )
		B(i) = R(i);

	BPSR = CPSR;
}

void
timer_int_reg_mod ( )
{
	/* here check and modify the saved registers */
	int i = 0;

	if ( R(6) == 0xDEADBEEF )
	{
		/* the timer calibration routine requested signal */
		timer_int_backup ();
		calib_value = 65536 - R(5);

		R(5) = 1;
		return;
	}

	if ( R(6) == 0xDEADBABE )
	{
		/* requested to save the current state */
		R(6) = 0;
		timer_int_savestate ();
		SAVED = 1;
	}
	else if ( R(6) != 0xBABEFACE && SAVED == 1 )
	{
		/* trigger condition, restore CPU state */
		timer_int_backup ();

		/* copy buffer to saved area */
		/*
		memcpy_8 ( cpy_area, buffer, 0x29C );
		memcpy_8 ( cpy_area+0x400, 0x00005000, 0x29C );
		*/
		memcpy_16 ( cpy_area, buffer, 0x40 );
		memcpy_16 ( cpy_area+0x80, 0x0600C800, 0x40 );

		/* tell controller where the registers are */
		if ( R(6) == 0xC01DFACE )
			config[1] = 3; // set info "overrun"
		else
			config[1] = 2; // set info "captured"

		i = 5;

		config[i++] = storage;
		config[i++] = 17*4;

		config[i++] = cpy_area;
		config[i++] = 0x100;

		/*
		config[i++] = cpy_area;
		config[i++] = 0x29C;
		config[i++] = cpy_area+0x400;
		config[i++] = 0x10;
		*/

		config[i++] = 0;
		config[i++] = 0;

		timer_int_restorestate ();
		R(5) = 0;
	}
}

/* FIQ uses banked R8-R14. Save/restore the interrupted user bank via ^. */
extern char spi_vector[];
void arm_fiq_handler(void)
{
    asm volatile (
        ".align 2; .code 32; .global spi_vector; spi_vector:;"
        "ldr sp, .irq_stack; ldr sp, [sp];"
        "stmfd sp!, {r0-r1,lr};"
        "ldr r8, .controller; mov r9, #0x800;"
        "ldrh r10, [r8,#0xb8];"
        "strh r9, [r8,#8]; strh r9, [r8,#0xb8];"
        "mov r9,#4; strh r9,[r8,#0x28];"
        "tst r10,#0x800; beq back_to_arm;"
        "ldr r11,.channel; ldrh r12,[r11,#6];"
        "ldr r0,.config; ldr r0,[r0];"
        "str r12,[r0,#8]; str r10,[r0,#12];"
        "adr r0,.sample+1; bx r0; .code 16; .sample:;"
        "ldr     R0, .freeram;"
		"ldr     R0, [R0];"
		"ldr     R1, [R0, #4];"
		"cmp     R1, #1;"             // start sample condition
		"bne     .no_timer_int_occured;"

		/* if we should sample, set the sample trigger value to 2, so we do that just once */
		"mov     R1, #2;"             // already sampled condition
		"str     R1, [R0, #4];"
		"adr     R0, switch_to_arm;"
		"bx	     R0;"

		/* now in ARM mode, save all registers to our buffer */
		".align 4;"
		".code 32;"
		"switch_to_arm:;"

		/* save all registers to our buffer */
		"ldr     R1, .registers;"
		"ldr     R1, [R1];"
		"add     R0, R1, #0x08;"
		"stmia   R0, { R2-R14 }^;"   //             first save R2-R14 which are still unchanged
		"ldmfd   SP, { R2-R3, R4 };" // SP-0  now get the LR (old PC) into R4 and old R0/R1 into R2/R3
		"add     R0, R1, #0x00;"
		"stmia   R0, { R2-R3 };"     //       and save old R0/R1
		"add     R0, R1, #0x3C;"
		"stmia   R0, { R4 };"        //       hen save our LR (old PC)
		"mrs     R4, SPSR;"
		"add     R0, R1, #0x40;"
		"stmia   R0, { R4 };"        //          then save original CPSR

		"adr     R0, .do_modding_stuff+1;"
		"bx	     R0;"

		/* and then call our "modding" routine */
		".code 16;"
		".do_modding_stuff:;"
		"mov     R0, LR;"
		"push    { R0 };"
		"bl      timer_int_reg_mod;"
		"pop     { R0 };"
		"mov     LR, R0;"
		"adr     R0, switch_to_arm_2;"
		"bx	     R0;"

		/* after the "modding" routine was called, restore all (modded) userspace regs again */
		".code 32;"
		"switch_to_arm_2:;"

		/* after the "modding" routine was called, restore all (modded) userspace regs again */
		"ldr     R3, .registers;"
		"ldr     R3, [R3];"
		"add     R0, R3, #0x40;"
		"ldmia   R0, { R1 };"            //  restore original/modded CPSR
		"msr     SPSR, R1;"
		"ldmfd   SP!, { R0-R1, R2 };"    // SP-0   now get the original R0, R1 and LR (we will discard them)
		"add     R4, R3, #0x00;"         //             the start of our registers R0 and R1
		"ldmia   R4, { R0-R1 };"         //             get the new registers R0 and R1
		"add     R4, R3, #0x3C;"         //             the start of our register LR
		"ldmia   R4, { R2 };"            //             get the new LR
		"stmfd   SP!, { R0-R1, R2 };"    // SP-3   and immediately push them on stack again
		"add     R0, R3, #0x08;"         //            the start of our registers R2-R15
		"ldmia   R0, { R2-R14 }^;"       // get them

		"adr     R0, .no_timer_int_occured+1;"
		"bx	     R0;"

		/* and continue with normal execution flow */
		".code 16;"
		".no_timer_int_occured:;"
		"adr     R0, back_to_arm;"
		"bx	     R0;"

		".code 32;"
		"back_to_arm:;"

		"ldmfd   SP!, {R0-R1, LR};"      // get "original" R0 R1 and LR
		"subs    pc, lr, #4;"

		".align 4;"
		".config:;"
		"	.word config;"
		".freeram:;"
		"	.word freeram;"
		".registers:;"
		"	.word registers;"

		".irq_stack:;"
		"	.word irq_stack_addr;"
		".controller: .word 0x06010000;"
        ".channel: .word 0x06100020;"
        ".code 16;"
    );
}

/* First completion saves a return point. The second captures the sample. */
void timing_step(unsigned int loops, unsigned int nops)
{
    register unsigned int loop_arg asm("r0") = loops;
    register unsigned int nop_arg asm("r1") = nops;
    asm volatile (
        "push {r0-r7,lr}; mov r5,%0; mov r4,%1;"
        "ldr r6,.savestate; bl spi_start;"
        "mov r7,#1; lsl r7,r7,#16;"
        "timing_step_savestate:;"
        "cmp r6,#0; beq saved_ok;"
        "sub r7,r7,#1; bne timing_step_savestate; b timing_step_quit;"
        "saved_ok: cmp r5,#0; beq timing_step_quit;"
        /* The first FIQ saved the caller's high registers. Do not leak the
         * compiler's delay counters into the target's entry state. */
        "mov r6,#0; mov r8,r6; mov r9,r6; mov r10,r6; mov r11,r6;"
        /* Preselect a Thumb entry point before kicking SPI. Every phase
         * takes the same branch; only the number of NOPs varies. */
        "ldr r7,.fine_target; lsl r4,r4,#1; sub r7,r7,r4;"
        "bl spi_start; mov r12,r6; bx r7;"
        "nop; nop; nop;"
        ".fine_done:;"
        "timing_step_loop:"
		"sub    r5, r5, #1;"
		"bne    timing_step_loop;"

		/* then call the ROM handler we want to debug */
		"ldr    r0, .romcall_r0;"
		"ldr    r0, [r0];"
		"ldr    r1, .romcall_r1;"
		"ldr    r1, [r1];"
		"ldr    r2, .romcall_r2;"
		"ldr    r2, [r2];"
		"ldr    r3, .romcall_r3;"
		"ldr    r3, [r3];"
		"ldr    r4, .romcall_r4;"
		"ldr    r4, [r4];"
		"ldr    r5, .romcall_r5;"
		"ldr    r5, [r5];"
		"ldr    r6, .romcall_r6;"
		"ldr    r6, [r6];"
		"ldr    r7, .romcall;"
		"ldr    r7, [r7];"

		"bl     bx_r7;"

		/* endless loop until the timer triggers */
		"ldr    r6, .overrun;"
		"timing_step_lock:"
		"b      timing_step_lock;"

		"timing_step_quit:;"
		/* clear saved state register */
		"ldr    r0, .state;"
		"ldr    r0, [r0];"
		"add    r0, r0, #0x04;"
		"mov    r1, #0x00;"
		"str    r1, [r0, #0];"

		"pop    { r0-r7, pc };"

	::"r" ( loop_arg ), "r" ( nop_arg ) );

}

/* Match the SUB/BNE loop; a missing FIQ exhausts the bounded count. */
void timing_calib(void)
{
    asm volatile (
        "push {r0-r7,lr};"
        "mov r5,#1; lsl r5,r5,#16;"
        "ldr r6,.signalvalue; bl spi_start; nop;" /* match the R12 reset */
        /* load registers so we have this delay also calibrate */
		"ldr    r0, .romcall_r0;"
		"ldr    r0, [r0];"
		"ldr    r1, .romcall_r1;"
		"ldr    r1, [r1];"
		"ldr    r2, .romcall_r2;"
		"ldr    r2, [r2];"
		"ldr    r3, .romcall_r3;"
		"ldr    r3, [r3];"
		"ldr    r4, .romcall_r4;"
		"ldr    r4, [r4];"
		"ldr    r4, .romcall_r5;" /* changed to R4 since R5 is used! */
		"ldr    r4, [r4];"
		"ldr    r4, .romcall_r6;" /* changed to R4 since R6 is used! */
		"ldr    r4, [r4];"
		"ldr    r7, .romcall;"
		"ldr    r7, [r7];"

		"timing_calib_loop: sub r5,r5,#1; bne timing_calib_loop;"
        "pop {r0-r7,pc};"
        ".align 4;"
        ".fine_target: .word .fine_done+1;"
		".signalvalue:;"
		"	.word 0xDEADBEEF;"
		".savestate:;"
		"	.word 0xDEADBABE;"
		".overrun:;"
		"	.word 0xC01DFACE;"
		".state:;"
		"	.word state;"
		".romcall:;"
		"	.word romcall_addr;"
		".romcall_r0:;"
		"	.word romcall_r0;"
		".romcall_r1:;"
		"	.word romcall_r1;"
		".romcall_r2:;"
		"	.word romcall_r2;"
		".romcall_r3:;"
		"	.word romcall_r3;"
		".romcall_r4:;"
		"	.word romcall_r4;"
		".romcall_r5:;"
		"	.word romcall_r5;"
		".romcall_r6:;"
		"	.word romcall_r6;"
		".romcall_r7:;"
		"	.word romcall_r7;"

	 );

}

/* Change only the interrupt masks while executing a measurement. */
static unsigned masks(unsigned value)
{
    unsigned old;
    asm volatile (
        ".align 2; bx pc; nop; .code 32;"
        "mrs %0,cpsr; bic r2,%0,#0xc0; and r3,%1,#0xc0;"
        "orr r2,r2,r3; msr cpsr_c,r2;"
        "adr r2,1f+1; bx r2; .code 16; 1:;"
        : "=&r"(old) : "r"(value) : "r2","r3","memory");
    return old;
}

// this one must set up stack before it changes ARM mode
int
main ( )
{

	// use our own stack to make sure we have enough
	u32 old_stack = get_stack ();
	arm_mode_set ( 0x1F );
	set_stack ( OWN_STACK );

	code_main ( );

	// restore old stack pointer
	set_stack ( old_stack );

	return 1;
}

static void __attribute__((noinline))
trace_transfer(unsigned cmd, unsigned delay, unsigned units)
{
        unsigned loops = delay & 0xffff, nops = delay >> 16;
        unsigned old, vector, clock, mode, divider, ctrl, request, count, io, mem;
        config[1] = 0;
        spi_count = units;
        if (spi_count < 4 || spi_count > 256 || (cmd == 3 && (!loops || nops > 3))) return;
        old = masks(0xc0);
        ctrl = H(DMA);
        request = H(REQ);
        if ((ctrl & 1) || (request & 0x7fff) || H(CTSI+8) != 0xffff ||
            H(CTSI+12) != 0xffff || H(CTSI+0x28) != 2) {
            masks(old);
            return;
        }
        vector = W(0x3c);
        clock = H(CTSI+0x34);
        mode = H(SPI+0x2c);
        divider = H(SPI+0x2e);
        count = H(DMA+4);
        io = W(DMA+8);
        mem = W(DMA+12);
        W(0x3c) = (u32)spi_vector;
        H(CTSI+0x34) = 3;
        H(SPI+0x2e) = 9;
        H(SPI+0x2c) = 0x1000;
        SAVED = STATE = calib_value = 0;
        config[2] = config[3] = 0;
        config[4] = spi_count;
        memset_32((u32 *)buffer, 0, 0x29c/4);
        if ((H(SPI+0x2a) & 1) && W(0x3c) == (u32)spi_vector) {
            masks(0x80);
            if (cmd == 2) {
                timing_calib();
                config[1] = calib_value;
            } else timing_step(loops, nops);
            masks(0xc0);
        }
        H(CTSI+8) = DONE;
        H(CTSI+0x28) = 2;
        H(DMA) = 2;
        H(REQ) = 0x8000;
        H(REQ) = request;
        W(DMA+8) = io;
        W(DMA+12) = mem;
        H(DMA+4) = count;
        H(DMA) = ctrl;
        H(CTSI+0xb8) = DONE;
        W(0x3c) = vector;
        H(SPI+0x2c) = mode;
        H(SPI+0x2e) = divider;
        H(CTSI+0x36) = (~clock) & 3;
        masks(old);
}

/* Command 4: eight vectors at most. Host supplies the expected full entry
 * state once per vector. Results contain status and the raw FIQ snapshot. */
#define BATCH_MAX 8
#define BATCH_BASE (RAM_BASE + 0x5000)
struct profile_result {
    u32 status;
    u32 after[17];
};
struct profile_batch {
    u32 length, entry_delay, exit_delay, units, baseline_pc, completed;
    u32 input[BATCH_MAX][17];
    struct profile_result result[BATCH_MAX];
};

int code_main(void)
{
    unsigned cmd, i, j, length;
    volatile struct profile_batch *batch = (volatile struct profile_batch *)BATCH_BASE;
    volatile u32 *stub = (volatile u32 *)(RAM_BASE + 0x3200);
    volatile u32 *snapshot;
    volatile struct profile_result *result;

    freeram = RAM_BASE + 0x0004B5A0;
    state = RAM_BASE + 0x0004B5A4;
    saved = RAM_BASE + 0x0004B5A8;
    registers = RAM_BASE + 0x0004B5B0;
    storage = RAM_BASE + 0x0004B6B0;
    config = CONTROL_MEMORY_BASE;
    cpy_area = CONTROL_MEMORY_BASE + 0x00001000;
    buffer = CONTROL_MEMORY_BASE + 0x00001800;
    irq_stack_addr = IRQ_STACK;
    snapshot = storage;
    cmd = config[0];
    config[1] = 0;
    if (!ASIC2_DEVICE) return 0;
    if (cmd == 1) config[1] = 1;
    else if (cmd == 2 || cmd == 3) trace_transfer(cmd, config[4], config[3] ? config[3] : 16);
    else if (cmd == 4) {
        length = batch->length;
        batch->completed = 0;
        if (!length || length > BATCH_MAX || romcall_addr != RAM_BASE + 0x3201)
            return 0;
        for (i = 0; i < length; ++i) {
            result = &batch->result[i];
            result->status = 2;
            for (j = 0; j < 8; ++j) stub[7+j] = batch->input[i][j];
            stub[6] = batch->input[i][16];
            trace_transfer(3, batch->entry_delay, batch->units);
            if (config[1] != 2 || config[2] != batch->units ||
                !(config[3] & DONE) || config[4] != batch->units) break;
            for (j = 0; j < 17; ++j)
                if ((j == 15 ? snapshot[j]-4 : snapshot[j]) != batch->input[i][j]) break;
            if (j != 17) { result->status = 3; break; }

            trace_transfer(3, batch->exit_delay, batch->units);
            if (config[1] != 2 || config[2] != batch->units ||
                !(config[3] & DONE) || config[4] != batch->units) break;
            for (j = 0; j < 17; ++j) result->after[j] = snapshot[j];
            if (snapshot[15]-4 == batch->input[i][15]) result->status = 0;
            else if (snapshot[15]-4 == batch->baseline_pc) result->status = 1;
            else {
                trace_transfer(3, batch->exit_delay, batch->units);
                if (config[1] != 2 || config[2] != batch->units ||
                    !(config[3] & DONE) || config[4] != batch->units) break;
                for (j = 0; j < 17; ++j) if (snapshot[j] != result->after[j]) break;
                result->status = j == 17;
            }
            batch->completed = i+1;
        }
        config[1] = 4;
    }
    return 0;
}
