"use strict";

// Keep the editor tied to ARMada's instruction table and operand parser.
const thumbHelp = (() =>
{
    const { tokens, register, number } = armadaEncoding;
    const directives = new Set([".ALIGN", ".ASC", ".UNI", ".IMP", ".SIZE", "DB", "DW", "DD"]);
    const forms = [];
    for (const { mode, mnemonic, description } of ARMada.getOpcodes())
    {
        if ((mnemonic === "BLX") || ((mode !== 16) && (!directives.has(mnemonic))))
        {
            continue;
        }
        // The second paragraph of legacy branch help covers other output formats.
        const [signature, ...lines] = description.split(/\r?\n\r?\n/)[0].split(/\r?\n/);
        const syntax = mnemonic + signature.slice(mnemonic.length);
        const hint = lines.map(line => line.trim()).join(" ");
        forms.push({ mnemonic, syntax, hint, fields: tokens(syntax).slice(1) });
    }
    forms.sort((a, b) => a.mnemonic.localeCompare(b.mnemonic));

    function matches(field, value)
    {
        const reg = register(value);
        switch (field)
        {
            case "SP":
            case "PC":
            {
                return reg === register(field);
            }
            case "RH":
            {
                return reg >= 8;
            }
            case "VAL":
            {
                return number(value) !== undefined;
            }
            case "@MARK":
            {
                return (reg === undefined) && (number(value) === undefined);
            }
            default:
            {
                return reg < 8;
            }
        }
    }

    function lookup(statement)
    {
        if (statement?.label)
        {
            return { syntax: statement.label + ":", hint: "This label names the current address. Use it as a branch target or a reference to inline data." };
        }
        if (!statement?.opcode)
        {
            return { syntax: "ARMada · Thumb", hint: "Move the cursor to an instruction for its syntax and encoding. Open Quick guide for examples or Reference to search all forms." };
        }
        const { opcode, operands } = statement;
        const variants = forms.filter(form => form.mnemonic === opcode);
        if (!variants.length)
        {
            return { syntax: opcode, hint: "No Thumb help for this mnemonic. Check Reference for instructions and data directives supported by Execute." };
        }
        if (variants.length === 1)
        {
            return variants[0];
        }
        const args = tokens(operands);
        // A missing offset on a memory operand means zero.
        if ((/^(LDR|STR)/.test(opcode)) && (args.length === 2) && (register(args[1]) !== undefined))
        {
            args.push("0");
        }
        const match = variants.find(({ fields }) =>
            (fields.length === args.length) && fields.every((field, index) => matches(field, args[index])));
        return match ?? { syntax: opcode, hint: variants.map(form => form.syntax).join("   ·   ") };
    }

    function search(query)
    {
        const terms = query.toLowerCase().trim().split(/\s+/);
        return forms.filter(({ syntax, hint }) =>
        {
            const text = (syntax + " " + hint).toLowerCase();
            return terms.every(term => text.includes(term));
        });
    }

    return { lookup, search };
})();

function attachExecuteHelp(source, origin, onListing)
{
    const lines = el("executeLines");
    const build = el("executeBuild");
    const search = el("executeSearch");
    const results = el("executeForms");
    const guide = el("executeGuide");
    const reference = el("executeReference");
    let listing;
    let activeLine;

    function updateCursor()
    {
        const position = source.selectionDirection === "backward" ? source.selectionStart : source.selectionEnd;
        const prefix = source.value.slice(0, position);
        const line = prefix.split("\n").length;
        const column = position - prefix.lastIndexOf("\n");
        el("executePosition").textContent = "Ln " + line + " · Col " + column;
        if (line === activeLine)
        {
            return;
        }
        activeLine = line;
        source.parentElement.style.setProperty("--current-line", line - 1);

        // A label and an instruction can share a line. Prefer the instruction.
        const statement = listing.statements.findLast(item => item.line === line);
        onListing(listing, statement);
        const { syntax, hint } = thumbHelp.lookup(statement);
        el("executeSyntax").textContent = syntax;
        el("executeHint").textContent = hint;
        let encoding = "";
        if ((!listing.error) && (statement?.size))
        {
            const { offset, size } = statement;
            const bytes = listing.bytes.subarray(offset, offset + Math.min(size, 8));
            const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join(" ");
            const address = (origin + offset).toString(16).padStart(8, "0");
            encoding = "0x" + address.toUpperCase() + "  ·  " + hex.toUpperCase();
            if (size > bytes.length)
            {
                encoding += " … (" + size + " B)";
            }
        }
        el("executeBytes").textContent = encoding;
    }

    function updateSource()
    {
        listing = thumbListing(source.value, origin);
        const warning = listing.warnings[0];
        const hasDiagnostic = Boolean((listing.error) || (warning));
        build.className = hasDiagnostic ? "bad" : "good";
        build.textContent = listing.error || (warning ? warning.message : listing.bytes.length + " / 1024 B");
        const count = source.value.split("\n").length;
        lines.textContent = Array.from({ length: count }, (_, i) => i + 1).join("\n");
        lines.scrollTop = source.scrollTop;
        activeLine = null;
        updateCursor();
    }

    function showResults()
    {
        const matches = thumbHelp.search(search.value);
        el("executeCount").textContent = matches.length + (matches.length === 1 ? " form" : " forms");
        results.replaceChildren();
        for (const { syntax, hint } of matches)
        {
            const signature = document.createElement("code");
            const description = document.createElement("span");
            signature.textContent = syntax;
            description.textContent = hint;
            results.append(signature, description);
        }
        if (!matches.length)
        {
            results.textContent = "No matches. Try a mnemonic like LDR or a keyword like stack.";
        }
        results.scrollTop = 0;
    }

    function toggle(panel)
    {
        const open = panel.hidden;
        for (const item of [guide, reference])
        {
            item.hidden = (!open) || (item !== panel);
            el(item.id + "Button").setAttribute("aria-expanded", String(!item.hidden));
        }
        if (open)
        {
            if (panel === reference)
            {
                showResults();
                search.focus({ preventScroll: true });
                search.select();
            }
            panel.scrollIntoView({ block: "nearest" });
        }
    }

    el("executeGuideButton").onclick = () => toggle(guide);
    el("executeReferenceButton").onclick = () => toggle(reference);
    search.addEventListener("input", showResults);
    source.addEventListener("input", updateSource);
    function revealPreview()
    {
        if ((guide.hidden) && (reference.hidden))
        {
            const panel = el("executePayloadPanel");
            const fits = panel.getBoundingClientRect().bottom - source.getBoundingClientRect().top <= el("content").clientHeight;
            const target = fits ? panel : el("executeHint");
            target.scrollIntoView?.({ block: "nearest" });
        }
    }
    source.addEventListener("click", revealPreview);
    source.addEventListener("input", revealPreview);
    source.addEventListener("scroll", () =>
    {
        lines.scrollTop = source.scrollTop;
    });
    for (const event of ["selectionchange", "click", "keyup", "select", "focus"])
    {
        source.addEventListener(event, updateCursor);
    }
    updateSource();
}
