// Desktop Entry Exec tokenization and field expansion. Arguments never pass
// through a shell. Unsupported field codes are rejected, not evaluated.
import type { DesktopEntry } from './types';
export function desktopExec(entry:DesktopEntry,options:{files?:string[];uris?:string[];action?:string}={}):string[]{
	const command=options.action?entry.actions?.find(a=>a.id===options.action)?.exec:entry.exec;
	if(!command)throw Error('Missing desktop Exec for '+entry.id);
	const tokens:string[]=[];let token='',quoted=false,started=false;
	for(let i=0;i<command.length;i++){
		const c=command[i];
		if(c==='"'){quoted=!quoted;started=true;continue;}
		if(c==='\\'){
			const next=command[++i];if(next===undefined)throw Error('Trailing desktop Exec escape');
			token+=next;started=true;continue;
		}
		if(!quoted&&/\s/.test(c)){if(started){tokens.push(token);token='';started=false;}continue;}
		token+=c;started=true;
	}
	if(quoted)throw Error('Unterminated desktop Exec quote');
	if(started)tokens.push(token);
	const files=options.files??[],uris=options.uris??[];
	const argv:string[]=[];
	for(const token of tokens){
		if(token==='%F'||token==='%U'){argv.push(...(token==='%F'?files:uris));continue;}
		if(token==='%i'){if(entry.icon)argv.push('--icon',entry.icon);continue;}
		if(token==='%f'||token==='%u'){const value=(token==='%f'?files:uris)[0];if(value!==undefined)argv.push(value);continue;}
		let remove=false;
		const value=token.replace(/%./g,code=>{
			switch(code){case '%%':return '%';case '%c':return entry.name;case '%k':return entry.path;
			case '%d':case '%D':case '%n':case '%N':case '%v':case '%m':remove=true;return '';
			default:throw Error('Invalid embedded desktop Exec field '+code);}
		});
		if(!remove||value)argv.push(value);
	}
	if(!argv.length||!argv[0])throw Error('Empty desktop Exec');
	return argv;
}
