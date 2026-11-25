// fastfetch 2.71.0 src/modules/localip/localip.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module, fail } from "../types";
// The session libc has no getifaddrs implementation.
export const ffPrintLocalIp: Module = () => fail('getifaddrs(&ifAddrStruct) failed');
