// fastfetch 2.71.0 src/modules/poweradapter/poweradapter.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module, fail } from "../types";
// The guest has no power_supply sysfs devices. Physical adapters not ported.
export const ffPrintPowerAdapter: Module = () => fail('opendir("/sys/class/power_supply/") == nullptr');
