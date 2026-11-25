// fastfetch 2.71.0 src/modules/board/board.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module, fail } from "../types";
// DMI board fallback outside the vibeOS default is not yet translated.
export const ffPrintBoard: Module = () => fail('Failed to detect board');
