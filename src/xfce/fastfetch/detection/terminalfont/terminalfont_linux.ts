// fastfetch 2.71.0 src/detection/terminalfont/terminalfont_linux.c.
// detectXFCETerminal. Other terminal implementations skipped.
import { property, type Detection, type Guest } from '../../guest';
import { ffFontInit, ffFontInitPango, type FFfont } from '../../common/impl/font';
import { ffDetectTerminal } from '../terminalshell/terminalshell_linux';
export interface TerminalFont {font:FFfont;fallback:FFfont}
async function detectXFCETerminal(guest: Guest): Promise<Detection<TerminalFont>> {
	const home=guest.identity.homeDir.replace(/\/$/,'');
	const dirs=[guest.env.XDG_CONFIG_HOME||home+'/.config',...(guest.env.XDG_CONFIG_DIRS||'/etc/xdg').split(':')];
	async function readConfig(path:string) {
		for(const dir of dirs){
			const data=await guest.readText(dir+'/'+path);
			if(data!==undefined)return data;
		}
		return undefined;
	}
	let path='xfce4/xfconf/xfce-perchannel-xml/xfce4-terminal.xml';
	let data=await readConfig(path);
	let useSysFont='',fontName='';
	if(data!==undefined) {
		const prop=(name:string,type:string)=>data?.match(new RegExp('<property name="'+name+'" type="'+type+'" value="([^"]*)"'))?.[1]??'';
		useSysFont=prop('font-use-system','bool');
		fontName=prop('font-name','string');
	} else {
		path='xfce4/terminal/terminalrc';
		data=await readConfig(path);
		useSysFont=property(data??'','FontUseSystem','=');
		fontName=property(data??'','FontName','=');
	}
	if(data!==undefined&&(!useSysFont||useSysFont.toLowerCase()==='false')){
		if(!fontName)return {error:"Couldn't find FontName in "+path};
	} else {
		const systemFontName=await guest.xfconf('xsettings','/Gtk/MonospaceFontName');
		if(typeof systemFontName!=='string'||!systemFontName)return {error:"Couldn't find xsettings::/Gtk/MonospaceFontName in XFConf"};
		fontName=systemFontName;
	}
	return {font:ffFontInitPango(fontName),fallback:ffFontInit()};
}
export async function ffDetectTerminalFont(guest: Guest): Promise<Detection<TerminalFont>> {
	const terminal=await ffDetectTerminal(guest);
	if(terminal.processName.toLowerCase()==='xfce4-terminal')return detectXFCETerminal(guest);
	return {error:'Unknown terminal: '+terminal.processName};
}
