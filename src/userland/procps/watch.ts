// procps-ng 4.0.4 src/watch.c (LGPL-2.1-or-later).
// Copyright (C) 1999-2023 Mike Coleman, Albert Cahalan, Sami Kerola, Craig Small, Jim Warner.
// Based on Tony Rems (1991), with contributions by Francois Pinard, Morty Abzug and Jarrod Lowe.
// The upstream curses calls and pipe lifecycle require real guest providers.
// This module ports usage and main's option handling and loop scheduling.
import type { CommandResult } from '../coreutils/common';
export const WATCH_DIFF=1<<1, WATCH_CUMUL=1<<2, WATCH_EXEC=1<<3, WATCH_BEEP=1<<4, WATCH_COLOR=1<<5, WATCH_ERREXIT=1<<6, WATCH_CHGEXIT=1<<7, WATCH_EQUEXIT=1<<8, WATCH_NORERUN=1<<9;
export interface WatchOptions { flags:number; interval:number; max_cycles:number; show_title:number; precise_timekeeping:boolean; line_wrap:boolean; command:string; command_argv:string[] }
function usage(status=0,message=''):CommandResult{
	const help=`
Usage:
 watch [options] command

Options:
  -b, --beep             beep if command has a non-zero exit
  -c, --color            interpret ANSI color and style sequences
  -C, --no-color         do not interpret ANSI color and style sequences
  -d, --differences[=<permanent>]
                         highlight changes between updates
  -e, --errexit          exit if command has a non-zero exit
  -g, --chgexit          exit when output from command changes
  -q, --equexit <cycles>
                         exit when output from command does not change
  -n, --interval <secs>  seconds to wait between updates
  -p, --precise          attempt run command in precise intervals
  -r, --no-rerun         do not rerun program on window resize
  -t, --no-title         turn off header
  -w, --no-wrap          turn off line wrapping
  -x, --exec             pass command to exec instead of "sh -c"

 -h, --help     display this help and exit
 -v, --version  output version information and exit

For more details see watch(1).
`;
	return {status,stdout:status?'':help,stderr:status?message+help:''};
}
export interface WatchLoopIO {
	get_time_usec():number;
	// Curses screen is initialized and owned by the caller. The caller must
	// run the SIGINT/TERM/HUP cleanup and SIGWINCH size invalidation handlers.
	screen_size_changed():boolean;
	get_terminal_size():Promise<void>;
	resizeterm():Promise<void>;
	clear():Promise<void>;
	first_screen():void;
	output_header(command:string,interval:number):Promise<void>;
	run_command(command:string,argv:string[],options:WatchOptions):Promise<boolean>;
	refresh():Promise<void>;
	usleep(microseconds:number):Promise<void>;
	sleep(seconds:number):Promise<void>;
	endwin():Promise<void>;
	signal:AbortSignal;
}
const USECS_PER_SEC=1000000, UINT_MAX=4294967295;
const longopts:Record<string,string>={color:'c','no-color':'C',differences:'d',help:'h',interval:'n',beep:'b',errexit:'e',chgexit:'g',equexit:'q',exec:'x',precise:'p','no-rerun':'r','no-title':'t','no-wrap':'w',version:'v'};
function strtod_nol_or_err(arg:string,description:string):number|CommandResult{
	const n=arg.trimStart();
	if(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(n))return {status:1,stdout:'',stderr:`watch: ${description}: '${arg}': Invalid argument\n`};
	const value=Number(n);if(!Number.isFinite(value))return {status:1,stdout:'',stderr:`watch: ${description}: '${arg}': Numerical result out of range\n`};
	return value;
}
export function parse_main(argv:readonly string[],env:Record<string,string>={},colorDefault=false):WatchOptions|CommandResult{
	let flags=colorDefault?WATCH_COLOR:0,interval=2,max_cycles=1,show_title=2,precise_timekeeping=false,line_wrap=true;
	const interval_string=env.WATCH_INTERVAL;
	if(interval_string!==undefined){const result=strtod_nol_or_err(interval_string,'Could not parse interval from WATCH_INTERVAL');if(typeof result!=='number')return result;interval=result;}
	const error=(text:string)=>usage(1,'watch: '+text+'\n');
	let i=0;
	for(;i<argv.length;i++){
		const arg=argv[i];if(arg==='--'){i++;break;}
		if(!arg.startsWith('-')||arg==='-')break; // getopt +, no permutation
		let options:string[],optarg:string|undefined,longName:string|undefined;
		if(arg.startsWith('--')){
			const eq=arg.indexOf('=');const name=arg.slice(2,eq<0?undefined:eq);const matches=Object.keys(longopts).filter(k=>k.startsWith(name));
			if(!Object.hasOwn(longopts,name)&&!matches.length)return error("unrecognized option '"+arg+"'");
			if(!Object.hasOwn(longopts,name)&&matches.length>1)return error("option '"+arg+"' is ambiguous; possibilities: "+matches.map(k=>"'--"+k+"'").join(' '));
			longName=Object.hasOwn(longopts,name)?name:matches[0];options=[longopts[longName]];
			if(['n','q'].includes(options[0])){optarg=eq>=0?arg.slice(eq+1):argv[++i];if(optarg===undefined)return error("option '--"+longName+"' requires an argument");}
			else if(options[0]==='d')optarg=eq>=0?arg.slice(eq+1):undefined;
			else if(eq>=0)return error("option '--"+longName+"' doesn't allow an argument");
		}else options=[...arg.slice(1)];
		for(let j=0;j<options.length;j++){
			const c=options[j];if(!longName&&['d','q','n'].includes(c)){const tail=options.slice(j+1).join('');optarg=tail|| (c==='d'?undefined:argv[++i]);options.length=j+1;if(optarg===undefined&&c!=='d')return error("option requires an argument -- '"+c+"'");}
			switch(c){
			case 'b':flags|=WATCH_BEEP;break;case 'c':flags|=WATCH_COLOR;break;case 'C':flags&=~WATCH_COLOR;break;
			case 'd':flags|=WATCH_DIFF;if(optarg!==undefined)flags|=WATCH_CUMUL;break;
			case 'e':flags|=WATCH_ERREXIT;break;case 'g':flags|=WATCH_CHGEXIT;break;
			case 'q':{flags|=WATCH_EQUEXIT;const v=strtod_nol_or_err(optarg!,'failed to parse argument');if(typeof v!=='number')return v;max_cycles=Math.trunc(v)|0;break;}
			case 'r':flags|=WATCH_NORERUN;break;case 't':show_title=0;break;case 'w':line_wrap=false;break;case 'x':flags|=WATCH_EXEC;break;
			case 'n':{const v=strtod_nol_or_err(optarg!,'failed to parse argument');if(typeof v!=='number')return v;interval=v;break;}
			case 'p':precise_timekeeping=true;break;case 'h':return usage();case 'v':return {status:0,stdout:'watch from procps-ng 4.0.4\n',stderr:''};default:return error("invalid option -- '"+c+"'");
			}
		}
	}
	interval=Math.max(0.1,Math.min(UINT_MAX,interval));
	if(i>=argv.length)return usage(1);
	const command_argv=argv.slice(i),command=command_argv.join(' ');
	return {flags,interval,max_cycles,show_title,precise_timekeeping,line_wrap,command,command_argv};
}
// Main loop after initscr. run_command and curses adapters are not yet ported.
export async function main_loop(options:WatchOptions,io:WatchLoopIO):Promise<number>{
	const {flags,interval,max_cycles,show_title,precise_timekeeping,command,command_argv}=options;
	let cycle_count=0,last_run=0,next_loop=precise_timekeeping?io.get_time_usec():0;
	try{
		while(!io.signal.aborted){
			if(io.screen_size_changed()){await io.get_terminal_size();await io.resizeterm();await io.clear();io.first_screen();}
			if(show_title)await io.output_header(command,interval);
			if(!(flags&WATCH_NORERUN)||io.get_time_usec()-last_run>interval*USECS_PER_SEC){
				last_run=io.get_time_usec();const exit=await io.run_command(command,command_argv,options);
				if(flags&WATCH_EQUEXIT){if(cycle_count===max_cycles&&exit)break;else if(exit)cycle_count++;else cycle_count=0;}else if(exit)break;
			}else await io.refresh();
			if(precise_timekeeping){const cur_time=io.get_time_usec();next_loop+=USECS_PER_SEC*interval;if(cur_time<next_loop)await io.usleep(next_loop-cur_time);}
			else if(interval<UINT_MAX/USECS_PER_SEC)await io.usleep(interval*USECS_PER_SEC);else await io.sleep(interval);
		}
		return 0;
	}finally{await io.endwin();}
}
