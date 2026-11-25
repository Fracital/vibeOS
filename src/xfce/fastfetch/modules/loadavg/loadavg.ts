// fastfetch 2.71.0 src/modules/loadavg/loadavg.c.
// Default compact and JSON paths; noncompact percentages not yet ported.
import { type Module, fail, ok } from '../types';
import { ffDetectLoadavg } from '../../detection/loadavg/loadavg_linux';
import { failed } from '../../guest';
export const ffPrintLoadavg: Module=async({guest},options)=>{
	const result=await ffDetectLoadavg(guest);
	if(failed(result))return fail(result.error);
	const digits=typeof options.ndigits==='number'?Math.max(0,Math.min(9,options.ndigits)):2;
	return ok(result.values,'Load Average',result.values.map(x=>x.toFixed(digits)).join(', '),{loadavg1:result.values[0],loadavg2:result.values[1],loadavg3:result.values[2]});
};
