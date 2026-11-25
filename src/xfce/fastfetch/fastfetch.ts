// fastfetch 2.71.0 src/fastfetch.c. Main dispatch and common CLI flags.
// Remaining: full option tables/help, all non-default modules, logo types,
// configuration generation and the complete conditional format grammar.
import type { Guest } from './guest';
import { modules } from './modules/modules';
import type { Context, Line, Options } from './modules/types';
import type { SizeOptions } from './common/impl/size';
import { printFullHelp,printSpecificCommandHelp,printHelpRaw,listModules,moduleOptionError } from './common/impl/help';
import { ffParseFormatString,ffParseColor } from './common/impl/format';
import { ffLogoPrint,resolveLogo,type LogoOptions,type DisplayOptions } from './logo/logo';
export const structure = 'Title:Separator:OS:Host:Kernel:Uptime:Packages:Shell:Display:DE:WM:WMTheme:Theme:Icons:Font:Cursor:Terminal:TerminalFont:CPU:GPU:Memory:Swap:Disk:LocalIp:Battery:PowerAdapter:Locale:Break:Colors';
const version='fastfetch 2.71.0 (Unknown)\n';
const displayNames:Record<string,string>={localip:'Local IP',poweradapter:'Power Adapter',loadavg:'Load Average',de:'Desktop Environment',wm:'Window Manager',wmtheme:'WM Theme',terminalfont:'Terminal Font'};
const names=new Map(structure.split(':').map(n=>[n.toLowerCase(),n]));
names.set("loadavg","Loadavg");names.set("users","Users");
export interface InvocationResult {stdout: string; stderr: string; code: number}
interface Config { logo?: string | LogoOptions; display?: DisplayOptions & {pipe?:boolean;separator?:string;showErrors?:boolean;size?:Omit<SizeOptions,'maxPrefix'> & {maxPrefix?:number|string}}; modules?: (string|Options)[] }
const success=(stdout:string):InvocationResult=>({stdout,stderr:'',code:0});
const error=(stderr:string,code=1):InvocationResult=>({stdout:'',stderr:'Error: '+stderr+'\n',code});
function jsonc(source:string) {
	// Remove comments without treating strings as comments. Trailing commas
	// outside strings are allowed by upstream yyjson.
	return JSON.parse(source.replace(/"(?:\\.|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,m=>m.startsWith('"')?m:'').replace(/"(?:\\.|[^"\\])*"|,\s*(?=[}\]])/g,m=>m.startsWith('"')?m:''));
}
export async function ffRun(argv: readonly string[], guest: Guest): Promise<InvocationResult> {
	const lo:LogoOptions={},d:DisplayOptions={},sz:SizeOptions={};
	let config:Config={},configPath:string|undefined,pipeOverride:boolean|undefined,logoOverride:string|undefined,json=false,selected:string|undefined,separatorOverride:string|undefined,showErrorsOverride:boolean|undefined,paddingOverride:number|undefined,disabled:string|undefined;
	for(let i=0;i<argv.length;i++){
		const arg=argv[i].toLowerCase();
		const value=()=>argv[++i];
		const bool=()=>/^(true|false)$/i.test(argv[i+1]??'')?value().toLowerCase()==='true':true;
		switch(arg){
			case '--version':case '-v':return success(version);
			case '--help-raw':return success(printHelpRaw());
			case '--list-modules':return success(listModules(argv[i+1]?.toLowerCase()!=='autocompletion'));
			case '-h':case '--help':{
				const pipe=!guest.isTTY||guest.env.NO_COLOR!==undefined;
				const command=argv[i+1]&&!argv[i+1].startsWith('-')?argv[i+1]:undefined;
				if(!command)return success(printFullHelp(pipe));
				const help=printSpecificCommandHelp(command,pipe,structure);
				return help===undefined?{stdout:'',stderr:"Error: No specific help for command '"+command+"' provided\n",code:0}:success(help);
			}
			case '--version-raw':return success('2.71.0\n');
			case '-j':case '--json':json=argv[i+1]?.toLowerCase()==='false'?(i++,false):argv[i+1]?.toLowerCase()==='true'?(i++,true):true;break;
			case '--print-structure':return success(structure+'\n');
			case '--list-structure':return error('unsupported list option: --list-structure',159);
			case '--pipe':pipeOverride=argv[i+1]==='false'?(i++,false):argv[i+1]==='true'?(i++,true):true;break;
			case '--logo':case '-l':logoOverride=value();break;
			case '--format':case '-f':json=value()==='json';break;
			case '--structure':case '-s':selected=value();break;
			case '--structure-disabled':disabled=value();break;
			case '--logo-type':lo.type=value();break;
            case '--file':case '--file-raw':case '--data':case '--data-raw':lo.type=arg.slice(2);logoOverride=value();break;
            case '--logo-position':lo.position=value();break;
            case '--logo-print-remaining':lo.printRemaining=bool();break;
            case '--logo-width':lo.width=Number(value());break;
            case '--logo-height':lo.height=Number(value());break;
            case '--logo-padding':{const n=Number(value());lo.padding={left:n,right:n,top:n,bottom:n};break;}
            case '--logo-padding-right':case '--logo-padding-left':case '--logo-padding-top':case '--logo-padding-bottom':lo.padding={...lo.padding,[arg.slice(15)]:Number(value())};break;
            case '--color':{const c=value();d.color={...d.color,keys:c,title:c};break;}
            case '--color-keys':case '--color-title':case '--color-output':case '--color-separator':d.color={...d.color,[arg.slice(8)]:value()};break;
            case '--bright-color':d.brightColor=bool();break;
            case '--disable-linewrap':d.disableLinewrap=bool();break;
            case '--hide-cursor':d.hideCursor=bool();break;
            case '--key-type':d.key={...d.key,type:value()};break;
            case '--key-width':d.key={...d.key,width:Number(value())};break;
            case '--key-padding-left':d.key={...d.key,paddingLeft:Number(value())};break;
            case '--size-binary-prefix':sz.binaryPrefix=value() as SizeOptions['binaryPrefix'];break;
            case '--size-ndigits':sz.ndigits=Number(value());break;
            case '--size-max-prefix':sz.maxPrefix=['B','KB','MB','GB','TB','PB','EB','ZB','YB'].indexOf(value().toUpperCase().replace('IB','B'));break;
            case '--size-space-before-unit':sz.spaceBeforeUnit=value();break;
            case '--duration-abbreviation':d.duration={...d.duration,abbreviation:bool()};break;
            case '--duration-space-before-unit':d.duration={...d.duration,spaceBeforeUnit:value()};break;
            case '--percent-type':d.percent={...d.percent,type:Number(value())};break;
            case '--percent-ndigits':d.percent={...d.percent,ndigits:Number(value())};break;
            case '--percent-width':d.percent={...d.percent,width:Number(value())};break;
            case '--percent-space-before-unit':d.percent={...d.percent,spaceBeforeUnit:value()};break;
            case '--bar-width':d.bar={...d.bar,width:Number(value())};break;
			case '--config':case '-c':configPath=value();break;
			case '--separator':separatorOverride=value();break;
			case '--show-errors':showErrorsOverride=argv[i+1]==='false'?(i++,false):true;break;
			default:{
                if(/^--logo-color-[1-9]$/.test(arg)){lo.color={...lo.color,[arg.slice(-1)]:value()};break;}
				const stderr=moduleOptionError(argv[i],argv[i+1]?.startsWith('-')?undefined:argv[i+1]);
				if(stderr)return {stdout:'',stderr,code:221};
				return error((arg.startsWith('--list-')?'unsupported list option: ':arg.startsWith('--print-')?'unsupported print option: ':'unknown option: ')+argv[i],arg.startsWith('--list-')||arg.startsWith('--print-')?159:144);
			}
		}
	}
	if(configPath!=='none'){
		const home=guest.env.XDG_CONFIG_HOME||guest.identity.homeDir.replace(/\/$/,'')+'/.config';
		let source=await guest.readText(configPath??home+'/fastfetch/config.jsonc');
		if(source===undefined && configPath && !configPath.includes('/'))source=await guest.readText('/usr/share/fastfetch/presets/'+configPath.replace(/\.jsonc$/,'')+'.jsonc');
		if(source!==undefined){try{config=jsonc(source);}catch(e){return error('invalid config: '+String(e));}}
		else if(configPath)return error('failed to read config: '+configPath);
	}
	const pipe=pipeOverride??config.display?.pipe??(!guest.isTTY||guest.env.NO_COLOR!==undefined);
	const size={...config.display?.size} as SizeOptions;
	const prefix=config.display?.size?.maxPrefix;
	if(typeof prefix==='string')size.maxPrefix=['B','KB','MB','GB','TB','PB','EB','ZB','YB'].indexOf(prefix.toUpperCase().replace('IB','B'));
	Object.assign(size,sz);
    const display:DisplayOptions={...config.display,...d,color:{...config.display?.color,...d.color},key:{...config.display?.key,...d.key},duration:{...config.display?.duration,...d.duration},percent:{...config.display?.percent,...d.percent},bar:{...config.display?.bar,...d.bar}};
    for(const k of ['keys','title','output','separator'] as const)if(display.color?.[k]!==undefined)display.color[k]=ffParseColor(display.color[k]!);
    const baseLogo:LogoOptions=typeof config.logo==='string'?{source:config.logo}:config.logo??{};
    const logoOptions:LogoOptions={...baseLogo,...lo,padding:{...baseLogo.padding,...lo.padding},color:{...baseLogo.color,...lo.color}};
    if(logoOverride!==undefined)logoOptions.source=logoOverride;
    const logo=await resolveLogo(guest,logoOptions);
    const ctx:Context={guest,uname:await guest.uname(),pipe,size,percent:true,display,titleColor:display.color?.title??logo.colorTitle??logo.colors[0],separator:separatorOverride??config.display?.separator??': ',showErrors:showErrorsOverride??config.display?.showErrors??false};
	const list=selected?selected.split(':'):config.modules??structure.split(':');
	const lines:Line[]=[],results:Record<string,unknown>[]=[];
	let previousSucceeded=false;
	for(const spec of list){
		const options:Options=typeof spec==='string'?{type:spec}:spec;
		const key=options.type.toLowerCase(),type=names.get(key)??options.type;
		if(disabled?.toLowerCase().split(':').includes(key))continue;
		if(options.condition?.succeeded!==undefined&&options.condition.succeeded!==previousSucceeded)continue;
		const module=modules[key];
		if(!module)return error('unsupported module: '+options.type,159);
		const r=await module(ctx,options);
		previousSucceeded=r.error===undefined;
		results.push(r.error!==undefined?{type,error:r.error}:{type,result:r.result});
		const textError=r.textError??r.error;
		if(textError&&r.lines.length===0&&ctx.showErrors)r.lines.push({key:options.key??displayNames[key]??type,text:pipe?textError:'\x1b[1;31m'+textError+'\x1b[m'});
		for(const line of r.lines){
			if(line.key!==null){
				line.key=options.key===undefined?line.key:options.key===' '?' ':ffParseFormatString(options.key,line.keyArgs??{index:0,icon:'','module-name':line.key},{pipe,env:guest.env,constants:display.constants});
				line.text=(options.format?ffParseFormatString(options.format,line.args??r.args??{},{pipe,env:guest.env,constants:display.constants}):line.text);
				line.separator=ctx.separator;
                if(typeof options.keyColor==='string')line.keyColor=ffParseColor(options.keyColor);
                if(typeof options.outputColor==='string')line.outputColor=ffParseColor(options.outputColor);
                if(typeof options.keyWidth==='number')line.keyWidth=options.keyWidth;
			}
            else if(line.kind==='title'&&options.format)line.text=(pipe||display.color?.output?'':'\x1b[m')+ffParseFormatString(options.format,r.args??{},{pipe,env:guest.env,constants:display.constants});
			lines.push(line);
		}
	}
	if(json)return success(JSON.stringify(results,null,2).replace(/("refreshRate": )0(?=[,\n])/g,(match,prefix)=>prefix+'0.0')+'\n');
	return success(ffLogoPrint(lines,pipe,logo,logoOptions,display));
}
