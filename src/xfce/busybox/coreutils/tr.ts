// BusyBox 1.37.0 coreutils/tr.c (GPL-2.0-or-later).
// FEATURE_TR_CLASSES and FEATURE_TR_EQUIV disabled, as in the shipped build.
// Like the C port, expand byte ranges and escapes; map, delete and squeeze
// against byte-indexed tables, not Unicode code points or host regexes.
import {read,errno} from '../runtime/libc.ts';
import {EINTR} from '../runtime/errno.ts';
import {getopt_long,go} from '../runtime/getopt.ts';
import {BUFSIZ} from '../runtime/stdio.ts';
import {bb_process_escape_sequence} from '../libbb/process_escape_sequence.ts';
import {bb_show_usage} from '../libbb/appletlib.ts';
import {bb_simple_error_msg_and_die} from '../libbb/verror_msg.ts';
import {bb_simple_perror_msg_and_die} from '../libbb/perror_msg.ts';
import {xwrite} from '../libbb/xfuncs_printf.ts';

function expand(arg:string):number[]{
	const result:number[]=[];
	let i=0;
	const at=(p:number)=>p<arg.length?arg.charCodeAt(p)&255:0;
	while(at(i)){
		let ac=at(i++);
		if(ac===92){
			const r=bb_process_escape_sequence(arg,i);
			ac=r.c;i=r.ptr;
		}
		if(at(i)===45&&at(i+1)){
			let last=at(i+1);i+=2;
			if(last===92){
				const r=bb_process_escape_sequence(arg,i);
				last=r.c;i=r.ptr;
			}
			for(let j=ac;j<=last;j++)result.push(j);
		}else result.push(ac);
	}
	return result;
}
function complement(a:number[]):number[]{
	const present=new Set(a);
	return Array.from({length:256},(_,i)=>i).filter(c=>!present.has(c));
}
export function tr_main(argc:number,argv:string[]):number{
	let opts=0;
	go.optind=0;go.opterr=1;
	for(;;){
		const c=getopt_long(argc,argv,'+Ccds',null);
		if(c===-1)break;
		const i='Ccds'.indexOf(String.fromCharCode(c));
		if(i<0)bb_show_usage();
		opts|=1<<i;
	}
	argv=argv.slice(go.optind);
	if(argv.length<1||argv.length>2)bb_show_usage();
	let str1=expand(argv[0]);
	if(opts&3)str1=complement(str1);
	let str2:number[]=[];
	const vector=Uint8Array.from({length:256},(_,i)=>i);
	if(argv.length===2){
		if(!argv[1])bb_simple_error_msg_and_die('STRING2 cannot be empty');
		str2=expand(argv[1]);
		let last=48;
		for(let i=0;i<str1.length;i++){
			if(i<str2.length)last=str2[i];
			vector[str1[i]]=last;
		}
	}
	const invec=new Uint8Array(256),outvec=new Uint8Array(256);
	for(const c of str1)invec[c]=1;
	for(const c of str2)outvec[c]=1;
	const input=new Uint8Array(Math.max(BUFSIZ,512)),output=new Uint8Array(input.length);
	let last=256;
	for(;;){
		let n=read(0,input);
		while(n<0&&errno()===EINTR)n=read(0,input);
		if(n<0)bb_simple_perror_msg_and_die('read error');
		if(!n)break;
		let j=0;
		for(let i=0;i<n;i++){
			const c=input[i];
			if((opts&4)&&invec[c])continue;
			const coded=vector[c];
			if((opts&8)&&last===coded&&(invec[c]||outvec[coded]))continue;
			output[j++]=last=coded;
		}
		if(j)xwrite(1,output,j);
	}
	return 0;
}
