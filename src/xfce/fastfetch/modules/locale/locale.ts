// fastfetch 2.71.0 src/modules/locale/locale.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module, ok, fail } from "../types";
import { ffDetectLocale } from '../../detection/locale/locale_linux';
import { failed } from '../../guest';
export const ffPrintLocale: Module = ({guest}) => {const r=ffDetectLocale(guest);return failed(r)?fail(r.error):ok(r.locale,'Locale',r.locale,{result:r.locale});};
