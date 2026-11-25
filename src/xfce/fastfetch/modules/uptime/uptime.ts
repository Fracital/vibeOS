// fastfetch 2.71.0 src/modules/uptime/uptime.c
// Default text and JSON paths; advanced module-specific options not yet complete.
import { type Module, ok, fail } from "../types";
import { ffDetectUptime } from '../../detection/uptime/uptime_linux';
import { ffDurationAppendNum } from '../../common/impl/duration';
import { ffTimeToFullStr } from '../../common/impl/time';
import { failed } from '../../guest';
export const ffPrintUptime: Module = async ({guest,display}) => {
 const r=await ffDetectUptime(guest); if(failed(r))return fail(r.error);
 return ok({uptime:r.uptime,bootTime:ffTimeToFullStr(r.bootTime,guest.timezoneOffset(r.bootTime))},'Uptime',ffDurationAppendNum(Math.round(r.uptime/1000),display?.duration?.abbreviation,display?.duration?.spaceBeforeUnit!=='never'));
};
