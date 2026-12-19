'use strict';

(() =>
{
    const CRLF = '\r\n';

    function hex(value, width = 2)
    {
        return value.toString(16).toUpperCase().padStart(width, '0');
    }

    function byteLines(bytes, width, escaped = false)
    {
        const result = [];
        for (let offset = 0; offset < bytes.length; offset += width)
        {
            const raw = Array.from(bytes.subarray(offset, offset + width), byte => hex(byte)).join('');
            result.push(escaped ? raw.replace(/../g, '\\x$&') : raw);
        }
        return result;
    }

    function patchFields(section, normal)
    {
        const { relocations: calls, dataPatches: data } = section;
        const lines = normal ? ['    ' + calls.length] : [];
        if ((!calls.length) && (!data.length))
        {
            return lines;
        }
        const list = (name, values, placeholder = '') =>
        {
            const content = values.length ? values.join(', ') : placeholder;
            return (normal ? '    ' : name + ': ') + '{ ' + content + ' }';
        }
        ;
        lines.push(list('BL-Positions', calls.map(call => '0x' + hex(call.offset)), '0'));
        lines.push(list('BL-Names', calls.map(call => '&' + call.name.toLowerCase()), 'NULL'));
        if (data.length)
        {
            lines.push(normal ? '    ' + data.length : 'DataPatches: ' + data.length);
            lines.push(list('DataPatch-Pos', data.map(patch => '0x' + hex(patch.offset))));
            lines.push(list('DataPatch-Names', data.map(patch => '&' + patch.name.toLowerCase())));
            lines.push(list('DataPatch absolute', data.map(patch => patch.absolute)));
        }
        return lines;
    }

    function renderCode(section)
    {
        const { name, description, bytes, format, relocations, dataPatches } = section;
        switch (format)
            {
            case 'hex':
            {
                const fields = patchFields(section, false);
                return ['', ...byteLines(bytes, 8), '', ...fields].join(CRLF) + CRLF;
            }
            case 'gsc':
            {
                const calls = relocations.map(call => 'BL = 0x' + hex(call.offset).toLowerCase() + ' -> ' + call.name);
                const data = dataPatches.map(patch => 'Data = 0x' + hex(patch.offset).toLowerCase() +
                    ' -> ' + patch.name + ' ' + (patch.absolute ? 'Y' : 'N') + ' N');
                const code = byteLines(bytes, 32768);
                code[0] = 'Code = ' + code[0];
                return ['', '[CODE]', 'Name = ' + name, ...code, ...calls, ...data, ''].join(CRLF);
            }
            case 'trix':
            {
                const calls = relocations.map(call => '    "!SYM_CALL", "' + call.name.toLowerCase() + '", "' + call.offset + '",');
                const data = dataPatches.map(patch => '    "!SYM_PTR", "' + patch.name.replace(/^@/, '') + '", "' + patch.offset + '",');
                const code = byteLines(bytes, bytes.length, true)[0];
                return ['', 'func ' + name + '[] =', '{', '    "name", "' + name + '", "",',
                '    ".text", "' + code + '", "' + bytes.length + '",', ...calls, ...data, '    NULL', '};', ''].join(CRLF);
            }
            case 'nrx':
            {
                const code = byteLines(bytes, 256).map((chunk, index) => (index ? 'code=code||x2c(' : 'code=x2c(') + chunk + ')');
                const calls = relocations.map(call => 'setbl ' + name + '+x2d(' + hex(call.offset) + ') ' + call.name.toLowerCase());
                const data = dataPatches.map(patch => 'setlong ' + name + '+x2d(' + hex(patch.offset) + ') ' + patch.name.replace(/^@/, '').toLowerCase());
                return ['', '/* ' + name + ' code */', ...code, 'create "code"; ' + name + '=rc', ...calls, ...data, ''].join(CRLF);
            }
            default:
            {
                const code = byteLines(bytes, 4, true).map(line => '    "' + line + '"').join(CRLF);
                const body = ['    "' + description + '"', code, '    ' + bytes.length, ...patchFields(section, true)];
                return ['', 'function ' + name + ' =', '{', body.join(',' + CRLF), '};', ''].join(CRLF);
            }
        }
    }

    function formatSection(section)
    {
        const lines = [''];
        if (section.dumpImports)
        {
            for (const [name, address] of section.imports)
            {
                lines.push('  0x' + hex(address, 8) + ' ' + name);
            }
            if (section.imports.size)
            {
                lines.push('');
            }
        }
        for (const { line, message } of [...section.warnings, ...section.errors])
        {
            lines.push('line ' + line + ': ' + message);
        }
        if (!section.bytes.length)
        {
            return lines.join(CRLF) + CRLF;
        }
        lines.push('Endianess: ' + (section.endian === 'le' ? 'LE - Little Endian' : 'BE - Big Endian'));
        return lines.join(CRLF) + CRLF + renderCode(section);
    }

    const output = { formatSection };
    if (typeof module !== 'undefined')
    {
        module.exports = output;
    }
    else
    {
        globalThis.armadaOutput = output;
    }
})();
