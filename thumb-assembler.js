"use strict";

// Preview and execution use the same target, validation and implicit return.
function thumbListing(source, origin)
{
    const assembler = new ARMada({ mode: 16, endian: "be", origin, fixedThumb: true, maxBytes: 1024, listing: true });
    const result = assembler.compile(source + "\nBX LR");
    const [section] = result.sections;
    const statements = result.sections.flatMap(part => part.statements);
    let error = "";
    if (!source.trim())
    {
        error = "Enter some ARMada Thumb assembly";
    }
    else if (!result.ok)
    {
        const { line, message } = result.errors[0];
        error = "Line " + line + " · " + message;
    }
    else if (result.sections.length !== 1)
    {
        error = "Execute expects one snippet without .END";
    }
    else if (section.relocations.length)
    {
        error = "Unresolved symbol @" + section.relocations[0].name;
    }
    else if ((section.dataPatches.length) || (section.injectionOffset !== null))
    {
        error = "Execute does not apply .IDD or .INJ patches";
    }
    return { statements, bytes: result.bytes, error, warnings: result.warnings };
}

function thumbAssembler(source, origin)
{
    const listing = thumbListing(source, origin);
    if (listing.error)
    {
        throw Error(listing.error);
    }
    return listing.bytes;
}
