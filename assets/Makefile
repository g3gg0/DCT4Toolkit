PYTHON ?= python
TOOLCHAIN ?= arm-none-eabi-
BUILD_FLAGS ?=

.PHONY: all clean
all:
	$(PYTHON) build.py --toolchain="$(TOOLCHAIN)" $(BUILD_FLAGS)

clean:
	$(PYTHON) build.py --clean
