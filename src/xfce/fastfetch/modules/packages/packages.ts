// fastfetch 2.71.0 src/modules/packages/packages.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module } from "../types";
// The patched session has no supported package database.
export const ffPrintPackages: Module = () => ({result:{all:0},lines:[]});
