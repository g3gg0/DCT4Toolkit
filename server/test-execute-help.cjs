"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { site } = require("./site.cjs");

const pages = site();
const context = vm.createContext({});
for (const path of ["/armada/encoding.js", "/armada/output.js", "/armada/opcodes.js",
    "/armada/armada.js", "/thumb-assembler.js", "/execute-help.js"])
{
    vm.runInContext(pages.get(path).toString(), context, { filename: path });
}
const { thumbHelp, thumbListing } = vm.runInContext("({ thumbHelp, thumbListing })", context);
const stub = require("../assets/payloads.json").assembly.thumb_execute;
const origin = stub.loadAddress + stub.length;

test("each searchable Thumb signature assembles and selects its own help", () =>
{
    const forms = thumbHelp.search("");
    assert.ok(forms.length >= 93);
    assert.ok(thumbHelp.search("STACK").some(form => form.mnemonic === "POP"));
    assert.equal(thumbHelp.search("BLX").length, 0);
    for (const { syntax, hint } of forms)
    {
        const sample = syntax.replace(/Rlist,\.\.\.|Rlist/g, "R2")
            .replace(/\bRd\b/g, "R0").replace(/\bR[lsb]\b/g, "R1")
            .replace(/\bR[on]\b/g, "R2").replace(/\bRh\b/g, "R8")
            .replace(/\bval\b/g, "#4").replace(/boundary|bytes/g, "4")
            .replace("func addr", "func 1000");
        const listing = thumbListing(sample + "\n.ALIGN 4\n@mark:\n@routine:\nNOP", origin);
        assert.equal(listing.error, "", sample + " · " + listing.error);
        assert.equal(thumbHelp.lookup(listing.statements[0]).syntax, syntax, sample);
        assert.ok(hint.length, syntax);
    }
});

test("help follows ARMada line numbers, comments, aliases and address modes", () =>
{
    const source = [
        "/* MOV R2, #1", "   ADD R0, R1 */", "@loop: mov r1, #10 ; BX LR",
        "ldr r0, [r1]", "str r2, [r13, #4]", "bx lr", ".asc \"//;x\"", "@done:"
    ].join("\n");
    const listing = thumbListing(source, origin);
    assert.equal(listing.error, "");
    function at(line)
    {
        return thumbHelp.lookup(listing.statements.findLast(item => item.line === line));
    }
    assert.equal(at(1).syntax, at(2).syntax);
    assert.match(at(1).hint, /Quick guide/);
    assert.equal(at(3).syntax, "MOV Rd, val");
    assert.equal(at(4).syntax, "LDR Rd, Rb, val");
    assert.equal(at(5).syntax, "STR Rd, SP, val");
    assert.equal(at(6).syntax, "BX Rh");
    assert.match(at(7).syntax, /^\.ASC /);
    assert.equal(at(8).syntax, "@DONE:");
    const load = listing.statements.find(item => item.line === 4);
    assert.equal(load.offset, 2);
    assert.deepEqual(Array.from(listing.bytes.slice(load.offset, load.offset + load.size)), [0x68, 0x08]);
});

test("invalid or unfinished source retains help without a stale encoding", () =>
{
    const listing = thumbListing("MOV R1, #3\nSUB R2,", origin);
    assert.match(listing.error, /Line 2/);
    assert.equal(listing.bytes.length, 0);
    assert.equal(thumbHelp.lookup(listing.statements[0]).syntax, "MOV Rd, val");
    assert.match(thumbHelp.lookup(listing.statements[1]).hint, /SUB Rd, val/);
    assert.match(thumbListing("BLX R3", origin).error, /unavailable/);
});

test("payload preview places the wrapper, big-endian inputs and assembled Thumb bytes at their RAM offsets", () =>
{
    const { thumbImage, asmImage } = require("../phone-model.js");
    const registers = [0x87654321, 1, 2, 3, 4, 5, 6, 0x23456789];
    const code = Uint8Array.from(thumbListing("MOV R0, #7", origin).bytes);
    const image = thumbImage(code, registers);
    assert.deepEqual(Array.from(image.slice(origin - stub.loadAddress)), [0x20, 7, 0x47, 0x70]);
    const view = new DataView(image.buffer);
    for (const [index, value] of registers.entries())
    {
        assert.equal(view.getUint32(stub.offsets.inputs + 4 * index), value);
    }
    assert.equal(view.getUint32(stub.offsets.completed), 0);
    assert.deepEqual(image.slice(0, stub.offsets.inputs), asmImage(stub).slice(0, stub.offsets.inputs));
    assert.deepEqual(thumbImage(code, Array(8).fill(0)).slice(0, stub.length), asmImage(stub));
});

test("SP measurement uses a separate return-only probe at the same snippet address", () =>
{
    const { asmImage } = require("../phone-model.js");
    assert.equal(stub.stackBytes, 40);
    assert.equal(stub.stackProbe.loadAddress, origin);
    assert.deepEqual(asmImage(stub.stackProbe), Uint8Array.from(thumbListing("MOV R0, SP", origin).bytes));
});
