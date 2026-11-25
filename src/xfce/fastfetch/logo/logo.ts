// fastfetch 2.71.0 src/logo/logo.c, left ASCII logo rendering.
// Other logo placements, images, terminal graphics and auto-detection
// outside the vibeOS logo have not been translated.
import { vibeos, colors } from './builtin';
import type { Line } from '../modules/types';
const RESET = '\x1b[m';
export function ffLogoPrint(lines: Line[], pipe: boolean, logo: string, padding = 4): string {
	const rows = logo.toLowerCase() === 'none' ? [] : vibeos;
	const width = rows.length ? Math.max(...rows.map(s=>s.replace(/\$[1-9]/g,'').length)) + padding : 0;
	let out=pipe?'':RESET+'\x1b[?7l';
	for(let i=0;i<Math.max(rows.length,lines.length);i++){
		const row=rows[i];
		const plain=row?.replace(/\$[1-9]/g,'')??'';
		if(row!==undefined)out+=pipe?plain:'\x1b[1m\x1b[37m'+row.replace(/\$([1-4])/g,(_,n)=>'\x1b['+colors[+n-1]+'m')+RESET;
		const line=lines[i];
		if(line){
			out+=' '.repeat(width-plain.length);
			if(line.key!==null)out+=pipe?line.key:RESET+'\x1b[1m\x1b[96m'+line.key+RESET;
			out+=line.text;
		}
		out+='\n';
	}
	return out+(pipe?'':(rows.length?RESET:'')+'\x1b[?7h');
}
