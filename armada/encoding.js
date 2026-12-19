'use strict';

(() =>
{
    const CONDITIONS = 'EQ NE CS CC MI PL VS VC HI LS GE LT GT LE AL'.split(' ');
    const THUMB_ALU = 'AND EOR LSL LSR ASR ADC SBC ROR TST NEG CMP CMN ORR MUL BIC MVN'.split(' ');
    const ARM_ALU = 'AND EOR SUB RSB ADD ADC SBC RSC TST TEQ CMP CMN ORR MOV BIC MVN'.split(' ');
    const SHIFTS = ['LSL', 'LSR', 'ASR', 'ROR'];
    const THUMB_REG_OFFSET = {
        STR: 0x5000, STRH: 0x5200, STRB: 0x5400, LDSB: 0x5600,
        LDR: 0x5800, LDRH: 0x5a00, LDRB: 0x5c00, LDSH: 0x5e00,
    };
    const THUMB_IMM_OFFSET = {
        STR: [0x6000, 4], LDR: [0x6800, 4], STRB: [0x7000, 1],
        LDRB: [0x7800, 1], STRH: [0x8000, 2], LDRH: [0x8800, 2],
    };
    const THUMB_IMMEDIATE = { MOV: 0x2000, CMP: 0x2800, ADD: 0x3000, SUB: 0x3800 };
    const THUMB_HIGH = { ADD: 0x4400, CMP: 0x4500, MOV: 0x4600 };
    const ARM_EXTRA = {
        BX: /^$/, B: /^$/, BL: /^$/,
        MRS: /^$/, MSR: /^$/, MUL: /^S?$/, MLA: /^S?$/,
        UMULL: /^S?$/, UMLAL: /^S?$/, SMULL: /^S?$/, SMLAL: /^S?$/,
        LDR: /^(B?T?|H|SB|SH|D)$/, STR: /^(B?T?|H|D)$/,
        LDM: /^(IA|IB|DA|DB|FA|FD|EA|ED)?$/, STM: /^(IA|IB|DA|DB|FA|FD|EA|ED)?$/,
        SWP: /^B?$/, SWI: /^$/, CDP: /^$/,
    };
    function armAluSuffix(name, index)
    {
        if ((index >= 8) && (index <= 11))
        {
            return [name, /^$/];
        }
        return [name, /^S?$/];
    }

    const ARM_SUFFIXES = Object.entries({
        ...Object.fromEntries(ARM_ALU.map(armAluSuffix)),
        ...ARM_EXTRA,
    });
    const BLOCK_MODE = {
        LDM: { IA: 1, IB: 3, DA: 0, DB: 2, FD: 1, ED: 3, FA: 0, EA: 2 },
        STM: { IA: 1, IB: 3, DA: 0, DB: 2, EA: 1, FA: 3, ED: 0, FD: 2 },
    };

    class AssemblyError extends Error
    {
        constructor(code, message)
        {
            super(message);
            this.code = code;
        }
    }

    function requireOperand(test, message = 'Wrong Parameter Type', code = 'INVALID_OPERAND')
    {
        if (!test)
        {
            throw new AssemblyError(code, message);
        }
    }

    function number(text)
    {
        if (typeof text !== 'string')
        {
            return undefined;
        }
        const match = /^([+-]?)([#.]?)([+-]?)(0x[\da-f]+|[\da-f]+)$/i.exec(text);
        if (!match)
        {
            return undefined;
        }
        const [, sign, marker, innerSign, digits] = match;
        if ((innerSign) && ((!marker) || (sign)))
        {
            return undefined;
        }
        let radix = 16;
        if ((marker) && (!/^0x/i.test(digits)))
        {
            if (!/^\d+$/.test(digits))
            {
                return undefined;
            }
            radix = /^0[0-7]+$/.test(digits) ? 8 : 10;
        }
        const negative = (sign === '-') || (innerSign === '-');
        const value = Number.parseInt(digits, radix) * (negative ? -1 : 1);
        if ((value >= -0x80000000) && (value <= 0xffffffff))
        {
            return value;
        }
        return undefined;
    }

    function immediate(text)
    {
        const value = number(text);
        requireOperand(value !== undefined, 'Invalid number ' + (text ?? ''), 'INVALID_VALUE');
        return value;
    }

    function register(text)
    {
        const token = text?.toUpperCase();
        if (token === 'SP')
        {
            return 13;
        }
        if (token === 'LR')
        {
            return 14;
        }
        if (token === 'PC')
        {
            return 15;
        }
        if (/^R(?:[0-9]|1[0-5])$/.test(token))
        {
            return Number(token.slice(1));
        }
        if (/^H[0-7]$/.test(token))
        {
            return 8 + Number(token[1]);
        }
        return undefined;
    }

    function reg(text, max = 15)
    {
        const value = register(text);
        requireOperand((value !== undefined) && (value <= max), 'Invalid register ' + (text ?? ''), 'INVALID_REGISTER');
        return value;
    }

    function bounded(value, max, min = 0)
    {
        requireOperand((value >= min) && (value <= max), 'Invalid Parameter (too high/low)', 'OUT_OF_RANGE');
        return value;
    }

    function scaled(value, scale, max, min = 0)
    {
        requireOperand(value % scale === 0, 'Invalid Parameter (target alignment does not fit)', 'TARGET_ALIGNMENT');
        return bounded(value / scale, max, min);
    }

    function count(args, min, max = min)
    {
        requireOperand((args.length >= min) && (args.length <= max));
    }

    function registerList(args, max, stack = false)
    {
        count(args, 1, 16);
        let mask = 0;
        for (const token of args)
        {
            const [first, last, extra] = token.split('-');
            requireOperand(extra === undefined);
            const start = reg(first, max);
            const end = last === undefined ? start : reg(last, max);
            requireOperand(start <= end);
            for (let index = start; index <= end; index++)
            {
                if (stack)
                {
                    requireOperand((index <= 7) || (index >= 14), 'Invalid stack register ' + token, 'INVALID_REGISTER');
                }
                let bit = index;
                if ((stack) && (index >= 14))
                {
                    bit = 8;
                }
                mask |= 1 << bit;
            }
        }
        return mask;
    }

    function tokens(text)
    {
        return text.toUpperCase().split(/[\s,[\]{}]+/).filter(Boolean);
    }

    function thumbSize(name, args)
    {
        if ((name === 'BL') || ((name === 'BLX') && (register(args[0]) === undefined)))
        {
            return 4;
        }
        return 2;
    }

    function encodeThumb(name, operandText, context)
    {
        const args = tokens(operandText);
        const [a, b, c] = args;
        const first = register(a);
        const second = register(b);
        const third = register(c);
        const { address, origin, resolve, relocate, warn } = context;
        const scaleOffset = (value, scale, max) =>
        {
            requireOperand((origin + value) % scale === 0, 'Invalid Parameter (target alignment does not fit)', 'TARGET_ALIGNMENT');
            return bounded(Math.floor(value / scale), max);
        }
        ;

        if (name === 'NOP')
        {
            count(args, 0);
            return [0x46c0];
        }
        if (name === 'SWI')
        {
            count(args, 1);
            return [0xdf00 | bounded(immediate(a), 255)];
        }
        if (((name === 'BX') || (name === 'BLX')) || (name === 'BL'))
        {
            count(args, 1);
            if ((name === 'BX') || ((name === 'BLX') && (first !== undefined)))
            {
                return [(name === 'BX' ? 0x4700 : 0x4780) | (reg(a) << 3)];
            }
            const target = resolve(a);
            if (target === undefined)
            {
                relocate(a, name);
            }
            const exchange = name === 'BLX';
            const pc = exchange ? (address + 4) & ~3 : address + 4;
            const delta = target === undefined ? 0 : (target - pc) | 0;
            scaled(delta, exchange ? 4 : 2, exchange ? 0xfffff : 0x1fffff, exchange ? -0x100000 : -0x200000);
            return [0xf000 | ((delta >> 12) & 0x7ff), (exchange ? 0xe800 : 0xf800) | ((delta >> 1) & 0x7ff)];
        }
        const condition = name.startsWith('B') ? CONDITIONS.indexOf(name.slice(1)) : -1;
        if ((name === 'B') || ((condition >= 0) && (condition < 14)))
        {
            count(args, 1);
            const target = resolve(a);
            requireOperand(target !== undefined, 'Unresolved symbol ' + a, 'UNRESOLVED_SYMBOL');
            const delta = (target - (address + 4)) | 0;
            return name === 'B'
                ? [0xe000 | (scaled(delta, 2, 1023, -1024) & 0x7ff)]
                : [0xd000 | (condition << 8) | (scaled(delta, 2, 127, -128) & 0xff)];
        }
        if ((name === 'PUSH') || (name === 'POP'))
        {
            const pop = name === 'POP';
            const wrong = pop ? 14 : 15;
            if (args.some(token => register(token) === wrong))
            {
                warn(pop ? 'Using POP with LR. Use PC instead.' : 'Using PUSH with PC. Use LR instead.');
            }
            return [(pop ? 0xbc00 : 0xb400) | registerList(args, 15, true)];
        }
        if ((name === 'STMIA') || (name === 'LDMIA'))
        {
            return [(name === 'STMIA' ? 0xc000 : 0xc800) |
                (reg(a?.replace(/!$/, ''), 7) << 8) | registerList(args.slice(1), 7)];
        }
        if (((name === 'ADR') || ((((name === 'MOV') && (args.length === 2)) && (second === undefined)) && (number(b) === undefined))) || (((name === 'LDR') && (args.length === 2)) && (second === undefined)))
        {
            count(args, 2);
            const target = resolve(b);
            requireOperand(target !== undefined, 'Unresolved symbol ' + b, 'UNRESOLVED_SYMBOL');
            requireOperand(target % 4 === 0, 'Wrong data alignment', 'TARGET_ALIGNMENT');
            const pc = Math.floor((address + 4) / 4) * 4;
            return [(name === 'LDR' ? 0x4800 : 0xa000) | (reg(a, 7) << 8) | scaled((target - pc) | 0, 4, 255)];
        }
        if (Object.hasOwn(THUMB_REG_OFFSET, name))
        {
            count(args, 2, 3);
            const rd = reg(a, 7);
            if (((name === 'LDR') || (name === 'STR')) && (second === 13))
            {
                return [(name === 'LDR' ? 0x9800 : 0x9000) | (rd << 8) | scaleOffset(c === undefined ? 0 : immediate(c), 4, 255)];
            }
            const rn = reg(b, 7);
            if (third !== undefined)
            {
                return [THUMB_REG_OFFSET[name] | (reg(c, 7) << 6) | (rn << 3) | rd];
            }
            requireOperand(Object.hasOwn(THUMB_IMM_OFFSET, name));
            const [opcode, scale] = THUMB_IMM_OFFSET[name];
            return [opcode | (scaled(c === undefined ? 0 : immediate(c), scale, 31) << 6) | (rn << 3) | rd];
        }
        if (((((name === 'ADD') || (name === 'SUB')) && (first === 13)) && (args.length === 2)) && (second === undefined))
        {
            return [(name === 'ADD' ? 0xb000 : 0xb080) | scaleOffset(immediate(b), 4, 127)];
        }
        if (((name === 'ADD') && ((second === 13) || (second === 15))) && (args.length === 3))
        {
            return [(second === 13 ? 0xa800 : 0xa000) | (reg(a, 7) << 8) | scaleOffset(immediate(c), 4, 255)];
        }
        if (((name === 'ADD') || (name === 'SUB')) && (args.length === 3))
        {
            const operation = name === 'SUB' ? 0x200 : 0;
            const field = third === undefined ? 0x400 | (bounded(immediate(c), 7) << 6) : reg(c, 7) << 6;
            return [0x1800 | operation | field | (reg(b, 7) << 3) | reg(a, 7)];
        }
        if (((Object.hasOwn(THUMB_IMMEDIATE, name)) && (args.length === 2)) && (second === undefined))
        {
            return [THUMB_IMMEDIATE[name] | (reg(a, 7) << 8) | bounded(immediate(b), 255)];
        }
        if (((Object.hasOwn(THUMB_HIGH, name)) && (args.length === 2)) && (((name !== 'CMP') || (first >= 8)) || (second >= 8)))
        {
            const rd = reg(a);
            const rs = reg(b);
            if (((name === 'MOV') && (rd < 8)) && (rs < 8))
            {
                return [0x1c00 | (rs << 3) | rd];
            }
            return [THUMB_HIGH[name] | ((rd & 8) << 4) | (rs << 3) | (rd & 7)];
        }
        const shift = SHIFTS.indexOf(name);
        if (((shift >= 0) && (shift < 3)) && (args.length === 3))
        {
            return [(shift << 11) | (bounded(immediate(c), 31) << 6) | (reg(b, 7) << 3) | reg(a, 7)];
        }
        const alu = THUMB_ALU.indexOf(name);
        if (alu >= 0)
        {
            count(args, 2);
            return [0x4000 | (alu << 6) | (reg(b, 7) << 3) | reg(a, 7)];
        }
        throw new AssemblyError('UNKNOWN_OPCODE', 'Unknown Opcode');
    }

    function armMnemonic(mnemonic)
    {
        for (const [name, acceptedSuffix] of ARM_SUFFIXES)
        {
            if (!mnemonic.startsWith(name))
            {
                continue;
            }
            let suffix = mnemonic.slice(name.length);
            const condition = CONDITIONS.indexOf(suffix.slice(0, 2));
            if (condition >= 0)
            {
                suffix = suffix.slice(2);
            }
            if (acceptedSuffix.test(suffix))
            {
                return { name, suffix, condition: condition < 0 ? 14 : condition };
            }
        }
        throw new AssemblyError('UNKNOWN_OPCODE', 'Unknown Opcode');
    }

    function shiftCode(args, registerAllowed)
    {
        if (args.length === 0)
        {
            return 0;
        }
        count(args, 2);
        const type = SHIFTS.indexOf(args[0]);
        requireOperand(type >= 0);
        const rs = register(args[1]);
        if (rs !== undefined)
        {
            requireOperand(registerAllowed);
            return (rs << 8) | (type << 5) | 0x10;
        }
        return (bounded(immediate(args[1]), 31) << 7) | (type << 5);
    }

    function armOperand(args)
    {
        const rm = register(args[0]);
        if (rm !== undefined)
        {
            return { immediateBit: 0, bits: rm | shiftCode(args.slice(1), true) };
        }
        count(args, 1);
        let value = immediate(args[0]) >>> 0;
        for (let rotation = 0; rotation < 16; rotation++)
        {
            if (value <= 255)
            {
                return { immediateBit: 1, bits: (rotation << 8) | value };
            }
            value = ((value << 2) | (value >>> 30)) >>> 0;
        }
        throw new AssemblyError('OUT_OF_RANGE', 'Immediate cannot be encoded as an ARM rotated byte');
    }

    function armAddress(text, context, extra)
    {
        const address = /^\[\s*([^,\]]+?)\s*(?:,\s*([^\]]+))?\]\s*(?:(!)|,\s*(.+))?$/.exec(text);
        if (!address)
        {
            const target = context.resolve(text);
            requireOperand(target !== undefined, 'Unresolved address ' + text, 'UNRESOLVED_SYMBOL');
            const delta = (target - (context.address + 8)) | 0;
            return { base: 15, pre: true, up: delta >= 0, writeback: false, rm: false, offset: bounded(Math.abs(delta), extra ? 255 : 4095) };
        }
        const [, base, inside, writeback, after] = address;
        requireOperand(!((inside) && (after)));
        const parts = tokens(inside ?? after ?? '0');
        const first = parts[0];
        requireOperand(first !== undefined);
        const offsetText = first.replace(/^[+-]/, '');
        const rm = register(offsetText);
        const value = rm ?? immediate(offsetText);
        const negative = (first.startsWith('-')) || (value < 0);
        if ((extra) || (rm === undefined))
        {
            count(parts, 1);
        }
        const offset = rm === undefined
            ? bounded(Math.abs(value), extra ? 255 : 4095)
            : rm | shiftCode(parts.slice(1), false);
        return { base: reg(base), pre: !after, up: !negative, writeback: Boolean(writeback), rm: rm !== undefined, offset };
    }

    function armTransfer(name, suffix, operandText, context)
    {
        const split = /^([^,\s]+)(?:\s*,\s*|\s+)(.+)$/.exec(operandText.toUpperCase());
        requireOperand(split);
        const rd = reg(split[1]);
        const extra = ['H', 'SB', 'SH', 'D'].includes(suffix);
        const { base, pre, up, writeback, rm, offset } = armAddress(split[2], context, extra);
        const load = name === 'LDR';
        const fields = (pre << 24) | (up << 23) | (writeback << 21) | (base << 16) | (rd << 12);
        if (extra)
        {
            const type = suffix === 'D' ? (load ? 0x40 : 0x60) : { H: 0x20, SB: 0x40, SH: 0x60 }[suffix];
            const loadBit = (load) && (suffix !== 'D');
            return fields | (loadBit << 20) |
                ((!rm) << 22) | 0x90 | type | ((offset & 0xf0) << 4) | (offset & 15);
        }
        return 0x04000000 | fields | (rm << 25) | (load << 20) |
            (suffix.includes('B') << 22) | (suffix.includes('T') << 21) | offset;
    }

    function encodeArm(mnemonic, operandText, context)
    {
        const { name, suffix, condition } = armMnemonic(mnemonic);
        const args = tokens(operandText);
        const [a, b, c, d, e, f] = args;
        const alu = ARM_ALU.indexOf(name);
        const word = condition << 28;
        if (alu >= 0)
        {
            const test = (alu >= 8) && (alu <= 11);
            const move = (name === 'MOV') || (name === 'MVN');
            const singleRegister = (test) || (move);
            const operand = armOperand(args.slice(singleRegister ? 1 : 2));
            const rd = test ? 0 : reg(a);
            const rn = move ? 0 : reg(test ? a : b);
            return word | (operand.immediateBit << 25) | (alu << 21) |
                (((test) || (suffix === 'S')) << 20) | (rn << 16) | (rd << 12) | operand.bits;
        }
        switch (name)
            {
            case 'B':
            {
            }
            case 'BL':
            {
                count(args, 1);
                const target = context.resolve(a);
                if (target === undefined)
                {
                    context.relocate(a, name);
                }
                const delta = target === undefined ? 0 : (target - (context.address + 8)) | 0;
                return word | (name === 'BL' ? 0x0b000000 : 0x0a000000) |
                    (scaled(delta, 4, 0x7fffff, -0x800000) & 0xffffff);
            }
            case 'BX':
            {
                count(args, 1);
                return word | 0x012fff10 | reg(a);
            }
            case 'LDR':
            {
            }
            case 'STR':
            {
                return word | armTransfer(name, suffix, operandText, context);
            }
            case 'LDM':
            {
            }
            case 'STM':
            {
                const match = /^([^,{}\s!]+)\s*(!)?\s*[,\s]\s*(!)?\s*(.+?)(\^)?\s*$/.exec(operandText.toUpperCase());
                requireOperand(match);
                const pu = suffix ? BLOCK_MODE[name][suffix] : 0;
                const writeback = Boolean((match[2]) || (match[3]));
                return word | 0x08000000 | (pu << 23) | (Boolean(match[5]) << 22) |
                    (writeback << 21) | ((name === 'LDM') << 20) | (reg(match[1]) << 16) | registerList(tokens(match[4]), 15);
            }
            case 'MRS':
            {
                count(args, 2);
                requireOperand((b === 'CPSR') || (b === 'SPSR'));
                return word | 0x010f0000 | ((b === 'SPSR') << 22) | (reg(a) << 12);
            }
            case 'MSR':
            {
                count(args, 2);
                requireOperand(/^[CS]PSR(?:_FLG|_F)?$/.test(a));
                const flagOnly = a.includes('_');
                const operand = armOperand([b]);
                requireOperand((flagOnly) || (!operand.immediateBit));
                return word | 0x0128f000 | ((a[0] === 'S') << 22) | ((!flagOnly) << 16) |
                    (operand.immediateBit << 25) | operand.bits;
            }
            case 'MUL':
            {
            }
            case 'MLA':
            {
                const accumulate = name === 'MLA';
                count(args, accumulate ? 4 : 3);
                return word | 0x90 | ((suffix === 'S') << 20) | (accumulate << 21) |
                    (reg(a) << 16) | ((accumulate ? reg(d) : 0) << 12) | (reg(c) << 8) | reg(b);
            }
            case 'UMULL':
            {
            }
            case 'UMLAL':
            {
            }
            case 'SMULL':
            {
            }
            case 'SMLAL':
            {
                count(args, 4);
                return word | 0x00800090 | ((name[0] === 'S') << 22) | ((name.endsWith('AL')) << 21) |
                    ((suffix === 'S') << 20) | (reg(b) << 16) | (reg(a) << 12) | (reg(d) << 8) | reg(c);
            }
            case 'SWP':
            {
                count(args, 3);
                return word | 0x01000090 | ((suffix === 'B') << 22) | (reg(c) << 16) | (reg(a) << 12) | reg(b);
            }
            case 'SWI':
            {
                count(args, 1);
                return word | 0x0f000000 | (immediate(a) & 0xffffff);
            }
            case 'CDP':
            {
                count(args, 5, 6);
                requireOperand((/^P(?:[0-9]|1[0-5])$/.test(a)) &&
                ([c, d, e].every(value => /^C(?:[0-9]|1[0-5])$/.test(value))));
                return word | 0x0e000000 | (bounded(immediate(b), 15) << 20) | (Number(d.slice(1)) << 16) |
                    (Number(c.slice(1)) << 12) | (Number(a.slice(1)) << 8) |
                    ((f === undefined ? 0 : bounded(immediate(f), 7)) << 5) | Number(e.slice(1));
            }
            default:
            {
                throw new AssemblyError('UNKNOWN_OPCODE', 'Unknown Opcode');
            }
        }
    }

    const encoding = {
        AssemblyError, requireOperand, number, immediate, count, tokens, register,
        thumbSize, encodeThumb, encodeArm,
    };
    if (typeof module !== 'undefined')
    {
        module.exports = encoding;
    }
    else
    {
        globalThis.armadaEncoding = encoding;
    }
})();
