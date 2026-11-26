// xfce4-screenshooter 1.11.1, src/main.c (GPL-2.0-or-later).
import { Action, Region, type ScreenshotData } from './screenshooter-global.ts';
import { screenshooterGetImageFormats, type WritableFormat } from './screenshooter-format.ts';
import { screenshooterReadRcFile, screenshooterWriteRcFile, type FileQueries, type RcEntries } from './screenshooter-utils.ts';

type Options = {
	version:boolean; window:boolean; region:boolean; fullscreen:boolean; mouse:boolean; noBorder:boolean;
	supportedFormats:boolean; clipboard:boolean; showInFolder:boolean; save:string|null; open:string|null; delay:number;
};
export interface MainServices {
	stdout(message:string):void;
	stderr(message:string):void;
	help():void;
	formats:readonly WritableFormat[];
	readRc():Promise<RcEntries>;
	writeRc(entries:RcEntries):Promise<void>;
	defaultUri:string;
	fileQueries:FileQueries;
	commandlineUri(path:string):string;
	isDirectory(path:string):Promise<boolean>;
	takeScreenshot(sd:ScreenshotData,immediate:boolean):Promise<void>;
	regionDialogShow(sd:ScreenshotData):Promise<void>;
}
const shortOptions: Record<string,string> = {c:'clipboard',d:'delay',f:'fullscreen',m:'mouse',o:'open',r:'region',s:'save',S:'show in folder',V:'version',w:'window'};
const flags: Record<string,keyof Options> = {clipboard:'clipboard',fullscreen:'fullscreen',mouse:'mouse','no-border':'noBorder',region:'region','show in folder':'showInFolder',version:'version',window:'window','supported-formats':'supportedFormats'};
export function parseOptions(argv:readonly string[]): Options | 'help' {
	const options:Options = {version:false,window:false,region:false,fullscreen:false,mouse:false,noBorder:false,supportedFormats:false,clipboard:false,showInFolder:false,save:null,open:null,delay:0};
	for (let i=0; i<argv.length; i++) {
		const arg=argv[i];
		if (arg==='--') break;
		if (arg==='--help'||arg==='-h'||arg==='-?'||arg==='--help-all'||arg==='--help-gtk') return 'help';
		if (!arg.startsWith('-')||arg==='-') continue;
		const parts=arg.startsWith('--') ? [arg.slice(2)] : [...arg.slice(1)].map(c=>shortOptions[c]??'-'+c);
		for (const part of parts) {
			const eq=part.indexOf('=');
			const name=eq<0?part:part.slice(0,eq);
			if (name==='delay'||name==='save'||name==='open') {
				const value=eq<0?argv[++i]:part.slice(eq+1);
				if (value===undefined) throw new Error('Missing argument for '+arg);
				if (name==='delay') {
					if (!/^[+-]?\d+$/.test(value)||Number(value)<-2147483648||Number(value)>2147483647) throw new Error('Cannot parse integer value '+value+' for '+arg);
					options.delay=Number(value);
				} else options[name]=value;
			} else {
				const flag=flags[name];
				if (!flag||eq>=0) throw new Error('Unknown option '+arg);
				Object.assign(options,{[flag]:true});
			}
		}
	}
	return options;
}
export function cbFinalize(_actionExecuted:boolean, quit:()=>void):void { quit(); }
export async function main(argv:readonly string[], services:MainServices):Promise<number> {
	let opts:Options|'help';
	try { opts=parseOptions(argv); } catch(error) {
		services.stdout('xfce4-screenshooter: '+(error as Error).message+'\nTry xfce4-screenshooter --help to see a full list of available command line options.\n');
		return 1;
	}
	if (opts==='help') {services.help(); return 0;}
	const {window,fullscreen,region,open,clipboard,delay,mouse,noBorder,version,supportedFormats}=opts;
	let {save,showInFolder}=opts;
	const conflict=(a:string,b:string)=>{services.stderr('Conflicting options: --'+a+' and --'+b+' cannot be used at the same time.\n');return 1;};
	if (window&&fullscreen) return conflict('window','fullscreen');
	if (window&&region) return conflict('window','region');
	if (fullscreen&&region) return conflict('fullscreen','region');
	if (open!==null&&save!==null) return conflict('open','save');
	const specified=fullscreen||window||region;
	if (!specified) {
		const ignore=(name:string)=>services.stderr('The --'+name+' option is only used when --fullscreen, --window or --region is given. It will be ignored.\n');
		if (open!==null) ignore('open');
		if (save!==null) {ignore('save');save=null;}
		if (clipboard) ignore('clipboard');
		if (delay) ignore('delay');
		if (mouse) ignore('mouse');
	}
	if (save===null&&showInFolder) {
		services.stderr('The -S option is only used when --save is given.It will be ignored.\n');
		showInFolder=false;
	}
	if (version) { services.stdout('xfce4-screenshooter 1.11.1\n'); return 0; }
	if (supportedFormats) {
		for (const format of screenshooterGetImageFormats(services.formats)) services.stdout('['+(format.supported?'x':' ')+'] '+format.name+' ('+format.extensions.join(', ')+')\n');
		return 0;
	}
	const sd:ScreenshotData={region:Region.Unspecified,showSaveDialog:0,showMouse:0,showBorder:0,delay:0,action:Action.None,actionSpecified:false,regionSpecified:false,timestamp:false,pathIsDir:true,showInFolder:false,screenshotDir:null,title:'',app:'',customActionName:'none',customActionCommand:'',appInfo:null,lastUser:'',lastExtension:'',screenshot:null,finalizeCallback:()=>{}};
	const rc=await services.readRc();
	await screenshooterReadRcFile(rc,sd,services.defaultUri,services.fileQueries);
	let quit!:()=>void;
	const finalized=new Promise<void>(resolve=>{quit=resolve;});
	sd.finalizeCallback=executed=>cbFinalize(executed,quit);
	if (specified) {
		sd.regionSpecified=true;
		sd.region=window?Region.ActiveWindow:fullscreen?Region.Fullscreen:Region.Select;
		sd.showMouse=mouse?1:0; sd.showBorder=noBorder?0:1; sd.delay=delay;
		if (open!==null) {sd.app=open;sd.action=Action.Open;sd.actionSpecified=true;}
		else if (save!==null) {sd.action=Action.Save;sd.actionSpecified=true;sd.showInFolder=showInFolder;}
		if (clipboard) {if (!sd.actionSpecified) sd.action=Action.None;sd.action|=Action.Clipboard;sd.actionSpecified=true;}
		if (!sd.app) sd.app='none';
		if (save!==null) {sd.actionSpecified=true;sd.screenshotDir=services.commandlineUri(save);sd.pathIsDir=await services.isDirectory(save);}
		await services.takeScreenshot(sd,true);
	} else await services.regionDialogShow(sd);
	await finalized;
	await services.writeRc(screenshooterWriteRcFile(rc,sd));
	return 0;
}
