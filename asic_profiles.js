"use strict";

// Region length describes the debugger window, not necessarily the device size.
const asicProfiles = (() => {
  const block = (id, base, registers = [], label = id.toUpperCase(), length = 0x100) =>
    ({ id, label, base, length, kind: "MMIO", width: 2, registers });
  const classic = [
    block("dspmif", 0x0600b000),
    block("crypto", 0x0600c800, [], "CRYPTO / FSIG"),
    block("ctsi", 0x06010000),
  ];
  const classicProfile = { ramBase: 0, regions: classic };
  const tikuProfile = {
    ramBase: 0x0a000000,
    regions: [
      block("cbusc", 0x0c305300),
      block("dspmif", 0x0c305500),
      block("ctsi", 0x0c308000),
    ],
  };
  const upp1120 = {
    ramBase: 0,
    regions: [
      { id: "ram", label: "RAM · working window", kind: "RAM", base: 0, length: 0x4b700,
        registers: [{ offset: 0x34, name: "IRQ handler pointer", width: 4 }] },
      { id: "flash", label: "Flash · base window", kind: "Flash", base: 0x01000000, length: 0x10000 },
      block("dspmif", 0x0600b000, [{ offset: 0, name: "UPP ID" }]),
      classic[1],
      block("ctsi", 0x06010000, [
        { offset: 0, name: "Power-up reason / states" },
        { offset: 2, name: "System type" },
        { offset: 0x12, name: "Interrupt enable (timer)", fields: [
          { lsb: 7, width: 1, name: "Timer IRQ enable" },
        ] },
        { offset: 0x24, name: "IRQ state / control" },
        { offset: 0x28, name: "FIQ state / control" },
      ]),
      block("timer", 0x06010100, [
        { offset: 0x12, name: "Timer 2 prescaler counter" },
        { offset: 0x14, name: "Timer 2 prescaler" },
        { offset: 0x16, name: "Timer value", fields: [
          { lsb: 8, width: 8, name: "Counter value" },
        ] },
        { offset: 0x18, name: "Timer destination" },
      ], "CTSI · Timer", 0x20),
    ],
  };
  return new Map([
    [0x1120, upp1120], [0x2031, classicProfile], [0x3040, classicProfile],
    [0x1052, tikuProfile], [0x2051, tikuProfile],
  ]);
})();
