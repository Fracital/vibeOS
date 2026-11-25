// fastfetch 2.71.0 src/modules/battery/battery.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module, fail } from "../types";
// The guest has no power_supply sysfs devices. Physical batteries not ported.
export const ffPrintBattery: Module = () => fail('opendir("/sys/class/power_supply/") == nullptr');
