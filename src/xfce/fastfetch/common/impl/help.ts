// fastfetch 2.71.0 src/fastfetch.c printFullHelp, printSpecificCommandHelp,
// listModules. Module-specific format help still needs format arg metadata.
import { helpData,moduleInfo } from './helpData';
type HelpArg={type:string;optional?:boolean;default?:unknown;enum?:Record<string,string>};
type HelpFlag={short?:string;long:string;desc:string|string[];arg?:HelpArg;remark?:string|string[];pseudo?:boolean};
const entries=Object.entries(helpData) as unknown as [string,HelpFlag[]][];
const bold=(s:string,pipe:boolean)=>pipe?s:'\x1b[1m'+s+'\x1b[m';
const italic=(s:string,pipe:boolean)=>pipe?s:'\x1b[3m'+s+'\x1b[m';
const under=(s:string,pipe:boolean)=>pipe?s:'\x1b[1;4m'+s+'\x1b[m';
function flags(flag:HelpFlag,pipe:boolean){
	return (flag.short?bold('-'+flag.short,pipe)+', ':'')+bold('--'+flag.long,pipe)+(flag.arg?' '+italic('<'+(flag.arg.optional?'?':'')+flag.arg.type+'>',pipe):'');
}
export function printFullHelp(pipe:boolean):string {
	let out='Fastfetch is a neofetch-like tool for fetching system information and displaying them in a pretty way\n\n'+under('Usage:',pipe)+' '+bold('fastfetch',pipe)+' '+italic('<?options>',pipe)+'\n\n';
	for(const [group,list] of entries){
		out+=under(group+' options:',pipe)+'\n';
		for(const flag of list){
			out+=(flag.short?'  ':'      ')+flags(flag,pipe);
			const desc=typeof flag.desc==='string'?[flag.desc]:flag.desc;
			out+=pipe?': '+desc.join(' ')+'\n':desc.map(s=>'\x1b[46G'+s+'\n').join('');
		}
		out+='\n';
	}
	return out+'\nCommand flags are not case sensitive. E.g. `--print-logos` is equal to `--Print-Logos`\nIf a value starts with a ?, it is optional. An optional boolean value defaults to true if not specified.\nMore detailed help messages for each options can be printed with `-h <option_without_dash_prefix>`\nFor detailed information on logo options, module configuration, and formatting, visit:\n      https://github.com/fastfetch-cli/fastfetch/wiki/Configuration\n';
}
export function printSpecificCommandHelp(command:string,pipe:boolean,structure:string):string|undefined {
	for(const [,list] of entries)for(const flag of list){
		if(flag.pseudo||flag.long.toLowerCase()!==command.toLowerCase())continue;
		let out=(typeof flag.desc==='string'?flag.desc:flag.desc.join(' '))+'\n'+'Usage'.padStart(10)+': '+flags(flag,pipe)+'\n';
		const arg=flag.arg;
		if(arg&&'default' in arg)out+='Default'.padStart(10)+': '+(arg.type==='structure'?structure:typeof arg.default==='number'||typeof arg.default==='boolean'||typeof arg.default==='string'?String(arg.default):'Unknown')+'\n';
		if(arg?.enum){
			out+='Options'.padStart(10)+':\n';
			for(const [name,desc] of Object.entries(arg.enum))out+=name.padStart(12)+': '+desc+'\n';
		}
		if(flag.remark){
			const remarks=typeof flag.remark==='string'?[flag.remark]:flag.remark;
			for(let i=0;i<remarks.length;i++)out+=(i===0?'Remark'.padStart(10)+': ':'            ')+remarks[i]+'\n';
		}
		return out;
	}
}
export function listModules(pretty:boolean):string {
	return moduleInfo.map(([name,description],i)=>pretty?(i+1)+')'+(i<9?'  ':' ')+name.padEnd(14)+': '+description+'\n':name+':'+description+'\n').join('');
}
export function printHelpRaw():string {return JSON.stringify(helpData)+'\n';}
export function moduleOptionError(key:string,value?:string):string|undefined {
	const name=moduleInfo.find(([n])=>key.toLowerCase().startsWith('--'+n.toLowerCase()+'-'))?.[0].toLowerCase();
	if(!name)return undefined;
	const sub=key.slice(name.length+3);
	if(!sub||sub.startsWith('-'))return 'Error: unknown module key '+key+'\n';
	if(sub.includes('--'))return 'Error: invalid double `-` in module key '+key+'\n';
	const invalid=/[^a-z0-9-]/i.exec(sub);
	if(invalid)return "Error: invalid character `"+invalid[0]+"` in module key "+key+"\n";
	const jsonKey=sub.replace(/-([a-z0-9])/gi,(_,c)=>c.toUpperCase());
	return 'Error: Unsupported module option: '+key+'\n       Support of module options has been removed. Please add the flag to the JSON config instead.\n       Example (demonstration only): `{ "modules": [ { "type": "'+name+'", "'+jsonKey+'": '+(value?'"'+value+'"':'true')+' } ] }`\n       See <https://github.com/fastfetch-cli/fastfetch/wiki/Configuration> for more information.\n';
}
