// fastfetch 2.71.0 src/modules/uptime/uptime.c.
import { type Module, ok, fail } from "../types";
import { ffDetectUptime } from '../../detection/uptime/uptime_linux';
import { ffDurationAppendNum } from '../../common/impl/duration';
import { ffTimeToFullStr,ffTimeToShortStr,ffTimeGetAge,ffTimeGetNow } from '../../common/impl/time';
import { failed } from '../../guest';
export const ffPrintUptime: Module = async ({guest,display},options) => {
 const r=await ffDetectUptime(guest); if(failed(r))return fail(r.error);
 const formatted=ffDurationAppendNum(Math.round(r.uptime/1000),display?.duration?.abbreviation,display?.duration?.spaceBeforeUnit!=='never');
 const result={uptime:r.uptime,bootTime:ffTimeToFullStr(r.bootTime,guest.timezoneOffset(r.bootTime))};
 if(!options.format)return ok(result,'Uptime',formatted);
 const age=ffTimeGetAge(r.bootTime,ffTimeGetNow(guest.now()),guest.timezoneOffset);
 return ok(result,'Uptime',formatted,{days:Math.floor(r.uptime/86400000),hours:Math.floor(r.uptime/3600000)%24,minutes:Math.floor(r.uptime/60000)%60,seconds:Math.floor(r.uptime/1000)%60,milliseconds:r.uptime%1000,'boot-time':ffTimeToShortStr(r.bootTime,guest.timezoneOffset(r.bootTime)),years:age.years,'days-of-year':age.daysOfYear,'years-fraction':age.yearsFraction.toFixed(2),formatted});
};
