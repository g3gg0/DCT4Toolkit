"use strict";

function thumbAssembler(source, origin) {
  if (!source.trim()) throw Error("Enter some ARMada Thumb assembly");
  const assembler = new ARMada({ mode: 16, endian: "be", origin, fixedThumb: true, maxBytes: 1024 });
  const result = assembler.compile(source + "\nBX LR");
  if (!result.ok) {
    const { line, message } = result.errors[0];
    throw Error("Line " + line + " · " + message);
  }
  if (result.sections.length !== 1)
    throw Error("Execute expects one snippet without .END");
  const [section] = result.sections;
  if (section.relocations.length)
    throw Error("Unresolved symbol @" + section.relocations[0].name);
  if (section.dataPatches.length || section.injectionOffset !== null)
    throw Error("Execute does not apply .IDD or .INJ patches");
  return result.bytes;
}
