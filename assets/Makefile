PYTHON ?= python
# Prefer the bundled ARM frontend in the Windows checkout.
ifeq ($(OS),Windows_NT)
ifeq ($(origin TOOLCHAIN),undefined)
ifneq ($(wildcard ../../../../nokia/TriX/tools/arm/cc1.exe),)
TOOLCHAIN :=
BUILD_FLAGS ?= --legacy-cc1
endif
endif
endif
TOOLCHAIN ?= arm-none-eabi-
BUILD_FLAGS ?=

.PHONY: all clean
all: build.py $(wildcard *.s timer_trace/*.c timer_trace/*.ld shared/base/*.c shared/include/*.h)
	$(PYTHON) build.py --toolchain="$(TOOLCHAIN)" $(BUILD_FLAGS)

clean:
	$(PYTHON) build.py --clean
