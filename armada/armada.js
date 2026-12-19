'use strict';

// ARMada assembler adapted to run as either browser scripts or CommonJS.

(() =>
{
    const commonJS = typeof module !== 'undefined';
    const readFileSync = commonJS ? require('node:fs').readFileSync : null;
    const maxBufferLength = commonJS ? require('node:buffer').constants.MAX_LENGTH : 0x7fffffff;
    const {
        AssemblyError, requireOperand, number, immediate, count, tokens,
        thumbSize, encodeThumb, encodeArm,
    } = commonJS ? require('./encoding.js') : globalThis.armadaEncoding;
    const { formatSection } = commonJS ? require('./output.js') : globalThis.armadaOutput;
    const OPCODES = commonJS ? require('./opcodes.js') : globalThis.armadaOpcodes;

    const DATA_WIDTH = Object.freeze({ DB: 1, DW: 2, DD: 4 });
    const OUTPUT_MODE = Object.freeze({ '.HEX': 'hex', '.GSC': 'gsc', '.TRIX': 'trix', '.NRX': 'nrx' });
    const DEFAULTS = Object.freeze({ mode: 16, endian: 'be', origin: 0, format: 'normal' });

    function sourceLines(source)
    {
        const lines = [];
        const parts = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\*|\*\/|\/\/|;|[^"'/*;]+|./g;
        let depth = 0;
        let commentStart;
        for (const [index, raw] of source.split(/\r\n|\r|\n/).entries())
        {
            let line = '';
            for (const match of raw.matchAll(parts))
            {
                if (match[0] === '/*')
                {
                    if (depth++ === 0)
                    {
                        commentStart = index + 1;
                    }
                }
                else if (match[0] === '*/')
                {
                    if (depth === 0)
                    {
                        lines.push({ line: index + 1, error: 'Unexpected comment terminator' });
                    }
                    else
                    {
                        depth--;
                    }
                }
                else if (depth === 0)
                {
                    if ((match[0] === ';') || (match[0] === '//'))
                    {
                        break;
                    }
                    line += match[0];
                }
            }
            const text = line.trim();
            if ((text) && (!text.startsWith('#')))
            {
                lines.push({ line: index + 1, text });
            }
        }
        if (depth > 0)
        {
            lines.push({ line: commentStart, error: 'Unclosed comment' });
        }
        return lines;
    }

    function readStatements(source)
    {
        const sections = [];
        let section = [];
        for (const item of sourceLines(source))
        {
            if (item.error)
            {
                section.push(item);
                continue;
            }
            let text = item.text;
            const label = /^(@[^\s:]+|[A-Za-z_.$][\w.$]*):(?:\s*|$)/.exec(text);
            if (label)
            {
                section.push({ ...item, label: label[1].toUpperCase() });
                text = text.slice(label[0].length);
            }
            else if (text.startsWith('@'))
            {
                const implicit = /^(@\S+)\s*$/.exec(text);
                if (implicit)
                {
                    section.push({ ...item, label: implicit[1].toUpperCase() });
                }
                else
                {
                    section.push({ ...item, error: 'Invalid label' });
                }
                continue;
            }
            if (!text)
            {
                continue;
            }
            const [, opcode, operands = ''] = /^(\S+)(?:\s+([\s\S]*))?$/.exec(text);
            const statement = { ...item, opcode: opcode.toUpperCase(), operands };
            if (statement.opcode === '.END')
            {
                if (section.length)
                {
                    sections.push(section);
                }
                section = [];
            }
            else
            {
                section.push(statement);
            }
        }
        if (section.length)
        {
            sections.push(section);
        }
        return sections;
    }

    function readString(operands, unicode, endian)
    {
        const parsed = /^(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^'"\s,]+))([\s\S]*)$/.exec(operands);
        requireOperand(parsed, 'Expected a string', 'INVALID_STRING');
        const text = (parsed[1] ?? parsed[2] ?? parsed[3]).replace(/\\(["'])/g, '$1');
        const suffix = tokens(parsed[4]).map(immediate);
        const width = unicode ? 2 : 1;
        const bytes = new Uint8Array(text.length * width + suffix.length);
        const view = new DataView(bytes.buffer);
        for (let i = 0; i < text.length; i++)
        {
            if (unicode) view.setUint16(i * width, text.charCodeAt(i), endian === 'le');
            else bytes[i] = text.charCodeAt(i);
        }
        bytes.set(suffix, text.length * width);
        return bytes;
    }

    function readPatterns(text)
    {
        if (typeof text !== 'string')
        {
            throw new TypeError('patterns must be a string');
        }
        const entries = [];
        function bytes(token)
        {
            if ((!token) || (!/^(?:\\x[0-9a-f]{2})+$/i.test(token)))
            {
                return undefined;
            }
            return Uint8Array.from(token.slice(2).split(/\\x/i), byte => Number.parseInt(byte, 16));
        }
        for (const [index, line] of text.split(/\r\n|\r|\n/).entries())
        {
            const clean = line.trim();
            if ((!clean) || (clean.startsWith('#')))
            {
                continue;
            }
            const [name, pattern, mask, noBacktrack, extra] = clean.split(/\s+/);
            const value = bytes(pattern);
            const masked = bytes(mask);
            if (((((!value) || (!masked)) || (masked.length !== value.length)) || (!/^[01]$/.test(noBacktrack))) || (extra))
            {
                throw new AssemblyError('INVALID_PATTERN', 'Invalid pattern or mask on patterns line ' + (index + 1));
            }
            entries.push({ name: name.toUpperCase(), value, mask: masked, noBacktrack: noBacktrack === '1' });
        }
        return entries;
    }

    function locatePatterns(image, patterns)
    {
        const imports = new Map();
        for (const { name, value, mask, noBacktrack } of patterns)
        {
            let match = -1;
            for (let offset = 0; offset + value.length <= image.length; offset++)
            {
                let index = 0;
                while ((index < value.length) && (((image[offset + index] ^ value[index]) & mask[index]) === 0))
                {
                    index++;
                }
                if (index !== value.length)
                {
                    continue;
                }
                if (match >= 0)
                {
                    match = -1;
                    break;
                }
                match = offset;
            }
            if (match < 0)
            {
                continue;
            }
            if (!noBacktrack)
            {
                while ((match >= 0) && (image[match] !== 0xb5))
                {
                    match -= 2;
                }
                if (match < 0)
                {
                    continue;
                }
                let end = match + 2;
                while ((end + 1 < image.length) && (image[end] !== 0xbd))
                {
                    end += 2;
                }
                if (end + 1 >= image.length)
                {
                    continue;
                }
            }
            if (!imports.has(name))
            {
                imports.set(name, match);
            }
        }
        return imports;
    }

    function diagnostic(statement, error)
    {
        return { line: statement.line, code: error.code ?? 'INVALID_SOURCE', message: error.message };
    }

    function addWarning(section, statement, message, code)
    {
        section.warnings.push({ line: statement.line, code, message });
    }

    function setDirective(statement, state, section, options)
    {
        const { opcode, operands } = statement;
        const args = tokens(operands);
        if (Object.hasOwn(OUTPUT_MODE, opcode))
        {
            count(args, 0);
            section.format = OUTPUT_MODE[opcode];
            return 0;
        }
        switch (opcode)
            {
            case '.CODE':
            {
                count(args, 1);
                requireOperand((args[0] === '16') || (args[0] === '32'), "Use '.code 16' or '.code 32'", 'INVALID_MODE');
                state.mode = Number(args[0]);
                break;
            }
            case '.ALIGN':
            {
                count(args, 1);
                const boundary = immediate(args[0]);
                requireOperand((boundary >= 2) && (Number.isInteger(Math.log2(boundary))), 'Invalid alignment boundary', 'INVALID_ALIGNMENT');
                return (boundary - ((state.origin + state.offset) % boundary)) % boundary;
            }
            case '.ORG':
            {
                count(args, 1);
                state.origin = immediate(args[0]) >>> 0;
                section.origin = state.origin;
                section.exported = true;
                if (state.origin % 4)
                {
                    addWarning(section, statement, 'Origin is not aligned to a 32-bit boundary.', 'ORIGIN_ALIGNMENT');
                }
                break;
            }
            case '.ENS':
            {
                count(args, 1);
                if ((args[0] === 'LE') || (args[0] === 'LITTLE_ENDIAN'))
                {
                    state.endian = 'le';
                }
                else
                {
                    state.endian = 'be';
                    if ((args[0] !== 'BE') && (args[0] !== 'BIG_ENDIAN'))
                    {
                        addWarning(section, statement, 'Invalid endianness, defaulting to BIG_ENDIAN.', 'INVALID_ENDIAN');
                    }
                }
                section.endian = state.endian;
                break;
            }
            case '.SUB':
            {
            }
            case '.DES':
            {
                requireOperand(operands.length);
                section[opcode === '.SUB' ? 'name' : 'description'] = operands.toLowerCase();
                break;
            }
            case '.SIZE':
            {
                count(args, 1);
                section.maximumSize = immediate(args[0]) >>> 0;
                break;
            }
            case '.IMP':
            {
                count(args, 2);
                if (!section.imports.has(args[0]))
                {
                    section.imports.set(args[0], immediate(args[1]) >>> 0);
                }
                break;
            }
            case '.IDD':
            {
                count(args, 2);
                section.dataPatches.push({ name: args[0], offset: state.offset, absolute: immediate(args[1]) | 0 });
                break;
            }
            case '.INJ':
            {
                count(args, 1);
                section.injectionOffset = immediate(args[0]) >>> 0;
                section.injectionLine = statement.line;
                break;
            }
            case '.DMP':
            {
                count(args, 0);
                section.dumpImports = true;
                break;
            }
            case '.LOC':
            {
                count(args, 0);
                if (section.located)
                {
                    break;
                }
                section.located = true;
                for (const [name, address] of options.locate())
                {
                    if (!section.imports.has(name))
                    {
                        section.imports.set(name, address);
                    }
                }
                break;
            }
            case '.ASC':
            {
            }
            case '.UNI':
            {
                statement.data = readString(operands, opcode === '.UNI', state.endian);
                return statement.data.length;
            }
            default:
            {
                throw new AssemblyError('UNKNOWN_OPCODE', 'Unknown Opcode');
            }
        }
        return 0;
    }

    function layout(statements, options)
    {
        const { mode, endian, origin, format, maxBytes = maxBufferLength, fixedThumb = false } = options;
        const state = { mode, endian, origin, offset: 0 };
        const section = {
            name: 'func_new', description: 'new_function', format, endian, origin, size: 0,
            labels: new Map(), labelOffsets: new Map(), imports: new Map(), relocations: [], dataPatches: [],
            errors: [], warnings: [], injectionOffset: null, dumpImports: false, statements,
        };
        for (const statement of statements)
        {
            try
            {
                if (statement.error)
                {
                    throw new AssemblyError('INVALID_SOURCE', statement.error);
                }
                if (statement.label)
                {
                    requireOperand(!section.labels.has(statement.label), 'Label already exists ' + statement.label, 'DUPLICATE_LABEL');
                    section.labels.set(statement.label, (state.origin + state.offset) >>> 0);
                    section.labelOffsets.set(statement.label, state.offset);
                    continue;
                }
                Object.assign(statement, state);
                const { opcode, operands } = statement;
                if (opcode.startsWith('.'))
                {
                    statement.size = setDirective(statement, state, section, options);
                    requireOperand(!fixedThumb || (state.mode === 16 && state.endian === 'be' && state.origin === origin),
                        'Execute requires big-endian Thumb at the snippet address', 'INVALID_TARGET');
                }
                else
                {
                    const args = tokens(operands);
                    requireOperand(!fixedThumb || opcode !== 'BLX',
                        'BLX is unavailable on ARM7TDMI', 'INVALID_TARGET');
                    if (Object.hasOwn(DATA_WIDTH, opcode))
                    {
                        statement.size = args.length * DATA_WIDTH[opcode];
                    }
                    else
                    {
                        statement.size = state.mode === 32 ? 4 : thumbSize(opcode, args);
                    }
                }
                requireOperand(state.offset + statement.size <= maxBytes, 'Assembly exceeds ' + maxBytes + ' bytes', 'OUT_OF_RANGE');
                state.offset += statement.size;
            }
            catch (error)
            {
                if (!(error instanceof AssemblyError))
                {
                    throw error;
                }
                statement.failed = true;
                section.errors.push(diagnostic(statement, error));
            }
        }
        section.size = state.offset;
        return section;
    }

    function writeValue(view, offset, width, endian, value)
    {
        if (width === 1) view.setUint8(offset, value);
        else if (width === 2) view.setUint16(offset, value, endian === 'le');
        else view.setUint32(offset, value, endian === 'le');
    }

    function encode(section, globals)
    {
        // Allocate on emission so failed layout cannot leave a partial image.
        if (section.errors.length)
        {
            return new Uint8Array(0);
        }
        const bytes = new Uint8Array(section.size);
        const view = new DataView(bytes.buffer);
        const imported = name => section.imports.get(name) ?? globals.get(name);
        for (const statement of section.statements)
        {
            if ((statement.failed) || (!statement.size))
            {
                continue;
            }
            const { opcode, offset, size, mode, endian, origin, operands, data } = statement;
            const address = (origin + offset) >>> 0;
            const resolve = symbol =>
            {
                if (!symbol)
                {
                    return undefined;
                }
                if (symbol[0] === '$')
                {
                    return immediate(symbol.slice(1)) >>> 0;
                }
                if (symbol[0] === '_')
                {
                    return imported(symbol.slice(1)) ?? section.labels.get(symbol);
                }
                const name = symbol[0] === '@' ? symbol.slice(1) : symbol;
                return section.labels.get(symbol) ?? section.labels.get(name) ?? imported(name);
            }
            ;
            const warn = (message, code = 'LEGACY_OPERAND') => addWarning(section, statement, message, code);
            const context = {
                address, origin, resolve, warn,
                relocate(symbol, instruction)
                {
                    requireOperand((symbol?.startsWith('@')) && (symbol.length > 1), 'Unresolved symbol ' + symbol, 'UNRESOLVED_SYMBOL');
                    section.relocations.push({ name: symbol.slice(1), offset, mode, instruction });
                }
                ,
            };
            try
            {
                if (data)
                {
                    bytes.set(data, offset);
                }
                else if (Object.hasOwn(DATA_WIDTH, opcode))
                {
                    const width = DATA_WIDTH[opcode];
                    requireOperand(address % width === 0, 'Wrong code alignment', 'CODE_ALIGNMENT');
                    for (const [index, token] of tokens(operands).entries())
                    {
                        const value = number(token) ?? resolve(token);
                        requireOperand(value !== undefined, 'Unresolved symbol ' + token, 'UNRESOLVED_SYMBOL');
                        writeValue(view, offset + index * width, width, endian, value);
                    }
                    if (((opcode === 'DB') && (size > 1)) && (size % 2))
                    {
                        warn('Odd DB count may misalign following instructions.', 'DATA_ALIGNMENT');
                    }
                }
                else if (opcode !== '.ALIGN')
                {
                    const width = mode === 32 ? 4 : 2;
                    requireOperand(address % width === 0, 'Wrong code alignment', 'CODE_ALIGNMENT');
                    const words = mode === 32 ? [encodeArm(opcode, operands, context)] : encodeThumb(opcode, operands, context);
                    for (const [index, value] of words.entries())
                    {
                        writeValue(view, offset + index * width, width, endian, value);
                    }
                }
            }
            catch (error)
            {
                if (!(error instanceof AssemblyError))
                {
                    throw error;
                }
                section.errors.push(diagnostic(statement, error));
            }
        }
        if (section.errors.length)
        {
            return new Uint8Array(0);
        }
        if ((section.maximumSize) && (bytes.length > section.maximumSize))
        {
            section.warnings.push({
                line: 0, code: 'MAXIMUM_SIZE',
                message: 'Generated ' + bytes.length + ' bytes, exceeding the limit of ' + section.maximumSize + '.',
            });
        }
        return bytes;
    }

    function catalog()
    {
        return OPCODES.map(([mode, mnemonic, bytes, description]) => ({ mode, mnemonic, bytes, description }));
    }

    /** ARMada ARM/Thumb assembler with instance-local configuration. */
    class ARMada
    {
        #options;

        /**
        * @param {object} [options]
        * @param {16|32} [options.mode=16]
        * @param {'be'|'le'} [options.endian='be']
        * @param {number} [options.origin=0]
        * @param {'normal'|'hex'|'gsc'|'trix'|'nrx'} [options.format='normal']
        * @param {boolean} [options.listing] Retain parsed statements and byte offsets for editor feedback
        * @param {string} [options.patterns] Legacy patterns.txt contents for .LOC
        * @param {string} [options.patternsPath] Path to a pattern table
        */
        constructor(options = {})
        {
            this.#options = { ...DEFAULTS, ...options };
            this.lastResult = null;
        }

        /** Return fresh records for the original opcode and directive table. */
        static getOpcodes()
        {
            return catalog();
        }

        /** Assemble text. Supply a Uint8Array as image to enable .LOC and in-memory .INJ. */
        compile(source, options = {})
        {
            if (typeof source !== 'string')
            {
                throw new TypeError('source must be a string');
            }
            const config = { ...this.#options, ...options };
            const { mode, endian, format, origin, image, patterns, patternsPath } = config;
            if (![16, 32].includes(mode))
            {
                throw new RangeError('mode must be 16 or 32');
            }
            if (!['be', 'le'].includes(endian))
            {
                throw new RangeError('endian must be be or le');
            }
            if (!['normal', ...Object.values(OUTPUT_MODE)].includes(format))
            {
                throw new RangeError('Unknown output format');
            }
            if (((!Number.isInteger(origin)) || (origin < 0)) || (origin > 0xffffffff))
            {
                throw new RangeError('origin must be an unsigned 32-bit integer');
            }
            if ((image != null) && (!(image instanceof Uint8Array)))
            {
                throw new TypeError('image must be a Uint8Array');
            }

            let located;
            config.locate = () =>
            {
                if (located)
                {
                    return located;
                }
                requireOperand(image, '.LOC requires an input image', 'MISSING_IMAGE');
                requireOperand((patterns !== undefined) || (patternsPath !== undefined), '.LOC requires a pattern table', 'MISSING_PATTERNS');
                let text = patterns;
                if (text === undefined)
                {
                    try
                    {
                        text = readFileSync(patternsPath, 'utf8');
                    }
                    catch (error)
                    {
                        throw new AssemblyError('PATTERN_FILE', 'Could not read the pattern table: ' + error.message);
                    }
                }
                located = locatePatterns(image, readPatterns(text));
                return located;
            }
            ;

            const sections = readStatements(source).map(statements => layout(statements, config));
            const globals = new Map();
            for (const section of sections)
            {
                const name = section.name.toUpperCase();
                if (((section.exported) && (!section.errors.length)) && (!globals.has(name)))
                {
                    globals.set(name, section.origin);
                }
            }

            let highestPosition = 0;
            for (const section of sections)
            {
                const bytes = encode(section, globals);
                section.bytes = commonJS ? Buffer.from(bytes) : bytes;
                section.injected = false;
                if ((section.injectionOffset !== null) && (section.bytes.length))
                {
                    if (!image)
                    {
                        addWarning(section, { line: section.injectionLine }, 'Could not inject, since no file was opened', 'MISSING_IMAGE');
                    }
                    else if (section.injectionOffset + section.bytes.length > image.length)
                    {
                        addWarning(section, { line: section.injectionLine }, 'Could not inject, since code would be placed beyond end', 'INJECTION_RANGE');
                    }
                    else
                    {
                        image.set(section.bytes, section.injectionOffset);
                        section.injected = true;
                        highestPosition = Math.max(highestPosition, section.injectionOffset + section.bytes.length);
                    }
                }
                if (!config.listing)
                {
                    delete section.statements;
                }
                delete section.exported;
                delete section.located;
                delete section.injectionLine;
                section.output = formatSection(section);
            }
            const errors = sections.flatMap(section => section.errors);
            const warnings = sections.flatMap(section => section.warnings);
            const bytes = new Uint8Array(sections.reduce((sum, section) => sum + section.bytes.length, 0));
            let offset = 0;
            for (const section of sections)
            {
                bytes.set(section.bytes, offset);
                offset += section.bytes.length;
            }
            const result = {
                ok: !errors.length, status: sections.filter(section => section.errors.length).length,
                bytes: commonJS ? Buffer.from(bytes) : bytes,
                output: sections.map(section => section.output).join(''),
                sections, errors, warnings, highestPosition,
            };
            this.lastResult = result;
            return result;
        }

        getOpcodes()
        {
            return ARMada.getOpcodes();
        }

        getCode()
        {
            return this.lastResult?.sections ?? [];
        }

        getHighestPosition()
        {
            return this.lastResult?.highestPosition ?? 0;
        }
    }

    ARMada.ARMada = ARMada;
    if (typeof module !== 'undefined')
    {
        module.exports = ARMada;
    }
    else
    {
        globalThis.ARMada = ARMada;
    }
})();
