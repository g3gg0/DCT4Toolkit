"use strict";

// Region length describes the debugger window, not necessarily the device size.
const asicProfiles = (() => {
  const upp1120 = {
    ramBase: 0,
    regions: [
      {
        id: "ram",
        label: "RAM · working window",
        kind: "RAM",
        base: 0,
        length: 0x4b700,
        registers: [
          {
            offset: 0x34,
            name: "IRQ handler pointer",
            width: 4,
          },
        ],
      },
      {
        id: "flash",
        label: "Flash · base window",
        kind: "Flash",
        base: 0x01000000,
        length: 0x10000,
      },
      {
        id: "dspmif",
        label: "DSPMIF",
        kind: "MMIO",
        base: 0x0600b000,
        length: 0x100,
        width: 2,
        registers: [
          {
            offset: 0,
            name: "UPP ID",
          },
        ],
      },
      {
        id: "crypto",
        label: "CRYPTO / FSIG",
        kind: "MMIO",
        base: 0x0600c800,
        length: 0x100,
        width: 2,
        registers: [],
      },
      {
        id: "ctsi",
        label: "CTSI",
        kind: "MMIO",
        base: 0x06010000,
        length: 0x100,
        width: 2,
        registers: [
          {
            offset: 0,
            name: "Power-up reason / states",
          },
          {
            offset: 0x02,
            name: "System type",
          },
          {
            offset: 0x12,
            name: "Interrupt enable (timer)",
            fields: [
              {
                lsb: 7,
                width: 1,
                name: "Timer IRQ enable",
              },
            ],
          },
          {
            offset: 0x24,
            name: "IRQ state / control",
          },
          {
            offset: 0x28,
            name: "FIQ state / control",
          },
        ],
      },
      {
        id: "timer",
        label: "CTSI · Timer",
        kind: "MMIO",
        base: 0x06010100,
        length: 0x20,
        width: 2,
        registers: [
          {
            offset: 0x12,
            name: "Timer 2 prescaler counter",
          },
          {
            offset: 0x14,
            name: "Timer 2 prescaler",
          },
          {
            offset: 0x16,
            name: "Timer value",
            fields: [
              {
                lsb: 8,
                width: 8,
                name: "Counter value",
              },
            ],
          },
          {
            offset: 0x18,
            name: "Timer destination",
          },
        ],
      },
    ],
  };

  const classicProfile = {
    ramBase: 0,
    regions: [
      {
        id: "dspmif",
        label: "DSPMIF",
        kind: "MMIO",
        base: 0x0600b000,
        length: 0x100,
        width: 2,
        registers: [],
      },
      {
        id: "crypto",
        label: "CRYPTO / FSIG",
        kind: "MMIO",
        base: 0x0600c800,
        length: 0x100,
        width: 2,
        registers: [],
      },
      {
        id: "ctsi",
        label: "CTSI",
        kind: "MMIO",
        base: 0x06010000,
        length: 0x100,
        width: 2,
        registers: [],
      },
    ],
  };

  const tikuProfile = {
    ramBase: 0x0a000000,
    regions: [
      {
        id: "cbusc",
        label: "CBUSC",
        kind: "MMIO",
        base: 0x0c305300,
        length: 0x100,
        width: 2,
        registers: [],
      },
      {
        id: "dspmif",
        label: "DSPMIF",
        kind: "MMIO",
        base: 0x0c305500,
        length: 0x100,
        width: 2,
        registers: [],
      },
      {
        id: "ctsi",
        label: "CTSI",
        kind: "MMIO",
        base: 0x0c308000,
        length: 0x100,
        width: 2,
        registers: [],
      },
    ],
  };

  return new Map([
    [0x1120, upp1120],
    [0x2031, classicProfile],
    [0x3040, classicProfile],
    [0x1052, tikuProfile],
    [0x2051, tikuProfile],
  ]);
})();
