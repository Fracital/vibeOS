// GNU coreutils 9.7 src/chown.c (GPL-3.0-or-later).
// Copyright (C) 1989-2025 Free Software Foundation, Inc.
// Written by David MacKenzie and Jim Meyering. Also implements chgrp.
import { ancillary, version, quote, reasons, type CommandResult } from './common';
import { chopt_init,chown_files,uid_to_name,gid_to_name,type ChownTreeIO,type Traversal } from './chown-core';
import { parse_user_spec_warn } from './userspec';
const q=(s:string)=>quote(s)===s?"'"+s+"'":quote(s);
function usage(program:'chown'|'chgrp',status:number,message=''):CommandResult{
	if(status)return {stdout:'',stderr:message+`Try '${program} --help' for more information.\n`,status};
	const own=program==='chown';
	return {status:0,stderr:'',stdout:`Usage: ${program} [OPTION]... ${own?'[OWNER][:[GROUP]]':'GROUP'} FILE...
  or:  ${program} [OPTION]... --reference=RFILE FILE...
${own?'Change the owner and/or group of each FILE to OWNER and/or GROUP.\nWith --reference, change the owner and group of each FILE to those of RFILE.':'Change the group of each FILE to GROUP.\nWith --reference, change the group of each FILE to that of RFILE.'}

  -c, --changes          like verbose but report only when a change is made
  -f, --silent, --quiet  suppress most error messages
  -v, --verbose          output a diagnostic for every file processed
      --dereference      affect the referent of each symbolic link (this is
                         the default), rather than the symbolic link itself
  -h, --no-dereference   affect symbolic links instead of any referenced file
                         (useful only on systems that can change the
                         ownership of a symlink)
      --from=CURRENT_OWNER:CURRENT_GROUP
                         change the ownership of each file only if
                         its current owner and/or group match those specified
                         here. Either may be omitted, in which case a match
                         is not required for the omitted attribute
      --no-preserve-root  do not treat '/' specially (the default)
      --preserve-root    fail to operate recursively on '/'
      --reference=RFILE  use RFILE's ownership rather than specifying values.
                         RFILE is always dereferenced if a symbolic link.
  -R, --recursive        operate on files and directories recursively

The following options modify how a hierarchy is traversed when the -R
option is also specified.  If more than one is specified, only the final
one takes effect. -P is the default.

  -H                     if a command line argument is a symbolic link
                         to a directory, traverse it
  -L                     traverse every symbolic link to a directory
                         encountered
  -P                     do not traverse any symbolic links

`+ancillary(program).replace('\n\nGNU coreutils',own?`

Owner is unchanged if missing.  Group is unchanged if missing, but changed
to login group if implied by a ':' following a symbolic OWNER.
OWNER and GROUP may be numeric as well as symbolic.

Examples:
  chown root /u        Change the owner of /u to "root".
  chown root:staff /u  Likewise, but also change its group to "staff".
  chown -hR root /u    Change the owner of /u and subfiles to "root".

GNU coreutils`:`

Examples:
  chgrp staff /u      Change the group of /u to "staff".
  chgrp -hR staff /u  Change the group of /u and subfiles to "staff".

GNU coreutils`)};
}
export async function main(program:'chown'|'chgrp',argv:readonly string[],io:ChownTreeIO,env:Record<string,string>={}):Promise<CommandResult>{
	let preserve_root=false,uid=-1,gid=-1,required_uid=-1,required_gid=-1,bit_flags:Traversal='P',dereference=-1,reference_file:string|undefined;
	const chopt=chopt_init(),out={program,stdout:'',stderr:''};
	const operands:string[]=[];
	const error=(s:string):CommandResult=>({stdout:'',stderr:out.stderr+`${program}: ${s}\n`,status:1});
	const bad=(s:string)=>usage(program,1,out.stderr+`${program}: ${s}\n`);
	const longopts:Record<string,string>={recursive:'R',changes:'c',dereference:'dereference',from:'from','no-dereference':'h','no-preserve-root':'no-preserve-root','preserve-root':'preserve-root',quiet:'f',silent:'f',reference:'reference',verbose:'v',help:'help',version:'version'};
	for(let i=0;i<argv.length;i++){
		const arg=argv[i];if(arg==='--'){operands.push(...argv.slice(i+1));break;}
		if(arg==='-'||!arg.startsWith('-')){operands.push(arg);if(env.POSIXLY_CORRECT!==undefined){operands.push(...argv.slice(i+1));break;}continue;}
		const options:[string,string|undefined][]=[];
		if(arg.startsWith('--')){
			const eq=arg.indexOf('='),name=arg.slice(2,eq<0?undefined:eq),matches=Object.keys(longopts).filter(k=>k.startsWith(name));
			const key=matches.includes(name)?name:matches.length===1?matches[0]:undefined;
			if(!key)return bad(matches.length?`option '${arg}' is ambiguous; possibilities: ${matches.map(k=>"'--"+k+"'").join(' ')}`:`unrecognized option '${arg}'`);
			const c=longopts[key],takesArg=c==='from'||c==='reference';
			if(!takesArg&&eq>=0)return bad(`option '--${key}' doesn't allow an argument`);
			const optarg=eq>=0?arg.slice(eq+1):takesArg?argv[++i]:undefined;
			if(takesArg&&optarg===undefined)return bad(`option '--${key}' requires an argument`);
			options.push([c,optarg]);
		}else for(const c of arg.slice(1)){if(!'HLPRcfhv'.includes(c))return bad(`invalid option -- '${c}'`);options.push([c,undefined]);}
		for(const [c,value] of options)switch(c){
			case 'H':case 'L':case 'P':bit_flags=c;break;
			case 'h':dereference=0;break;
			case 'dereference':dereference=1;break;
			case 'no-preserve-root':preserve_root=false;break;
			case 'preserve-root':preserve_root=true;break;
			case 'reference':reference_file=value;break;
			case 'from':{const parsed=await parse_user_spec_warn(value!,io,required_uid,required_gid);if(typeof parsed==='string')return error(`${parsed}: ${q(value!)}`);if(parsed.warning)out.stderr+=`${program}: ${parsed.warning}: ${q(value!)}\n`;required_uid=parsed.uid;required_gid=parsed.gid;break;}
			case 'R':chopt.recurse=true;break;
			case 'c':chopt.verbosity='changes';break;
			case 'f':chopt.force_silent=true;break;
			case 'v':chopt.verbosity='high';break;
			case 'help':return {...usage(program,0),stderr:out.stderr};
			case 'version':return {stdout:version(program,'David MacKenzie and Jim Meyering'),stderr:out.stderr,status:0};
		}
	}
	if(chopt.recurse){if(bit_flags==='P'){if(dereference===1)return error('-R --dereference requires either -H or -L');dereference=0;}}else bit_flags='P';
	chopt.affect_symlink_referent=dereference!==0;
	if(operands.length<(reference_file!==undefined?1:2))return bad(operands.length?`missing operand after ${q(operands[operands.length-1])}`:'missing operand');
	if(reference_file!==undefined){
		try{const ref_stats=await io.stat(reference_file);if(program==='chown'){uid=ref_stats.uid;chopt.user_name=await uid_to_name(uid,io);}gid=ref_stats.gid;chopt.group_name=await gid_to_name(gid,io);}
		catch(e){return error(`failed to get attributes of ${q(reference_file)}: ${reasons[(e as {code?:string})?.code??'']??String(e)}`);}
	}else{
		const spec=operands.shift()!;const parsed=await parse_user_spec_warn(program==='chgrp'?':'+spec:spec,io);
		if(typeof parsed==='string')return error(`${parsed}: ${q(spec)}`);
		if(parsed.warning)out.stderr+=`${program}: ${parsed.warning}: ${q(spec)}\n`;
		uid=parsed.uid;gid=parsed.gid;
		chopt.user_name=parsed.username?.replace(/^\+/,'');chopt.group_name=parsed.groupname?.replace(/^\+/,'');
		// Debian 9.7-3 reports group-only changes as group diagnostics.
	}
	if(chopt.recurse&&preserve_root){try{const st=await io.stat('/');chopt.root_dev_ino={dev:st.dev,ino:st.ino};}catch(e){return error(`failed to get attributes of '/': ${reasons[(e as {code?:string})?.code??'']??String(e)}`);}}
	const ok=await chown_files(operands,bit_flags,uid,gid,required_uid,required_gid,chopt,io,out);
	return {stdout:out.stdout,stderr:out.stderr,status:ok?0:1};
}
