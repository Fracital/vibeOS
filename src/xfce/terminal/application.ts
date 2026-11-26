// xfce4-terminal c99590fe terminal-app.c, terminal-screen.c and
// terminal-preferences.c: single-window launch and child configuration.
// SPDX-License-Identifier: GPL-2.0-or-later
import type {PlatformServices} from '../../vgtk/platform/index';
import {TerminalPreferences, type PreferenceName} from './preferences.ts';
import {parseOptions,parseWindowAttrs,Visibility,TitleMode} from './options.ts';
import {getChildCommand,getChildEnvironment,screenTitle} from './screen-command.ts';

export interface ScreenSettings {
	font:string; columns:number; rows:number; foreground:string; background:string; palette:string;
	boldIsBright:boolean; allowBold:boolean; cursorBlink:boolean; cursorShape:'block'|'ibeam'|'underline';
	scrollback:number; scrollOnOutput:boolean; scrollOnKey:boolean; widthScale:number; heightScale:number;
	menubar:boolean; toolbar:boolean; scrollbar:number; overlay:boolean; hold:boolean;
	title:string; maximized:boolean; fullscreen:boolean;
}
export interface TerminalLaunch {
	settings:ScreenSettings; executable:string; argv:string[]; cwd:string; env:Record<string,string>;
	titleFor:(vteTitle:string|null)=>string;
}
export function parseTerminalRc(text:string):Record<string,string>{
	const values:Record<string,string>={};let group='';
	for(const line of text.split(/\r?\n/)){
		const trimmed=line.trim();if(!trimmed||trimmed.startsWith('#')||trimmed.startsWith(';'))continue;
		const section=/^\[([^\]]+)\]$/.exec(trimmed);if(section){group=section[1];continue;}
		const i=line.indexOf('=');if(group==='Configuration'&&i>0)values[line.slice(0,i).trim()]=line.slice(i+1).trim();
	}
	return values;
}
export function parseGridGeometry(text:string):{columns:number;rows:number}{
	const m=/^=?(\d+)x(\d+)(?:[+-]\d+[+-]\d+)?$/.exec(text);
	if(!m||Number(m[1])<1||Number(m[2])<1)throw Error('Invalid terminal geometry: '+text);
	return {columns:Number(m[1]),rows:Number(m[2])};
}
export async function prepareTerminal(services:PlatformServices,argv:readonly string[],env:Readonly<Record<string,string>>):Promise<TerminalLaunch>{
	const options=parseOptions(argv),windows=parseWindowAttrs(argv);
	if(options.show_help||options.show_version||options.show_colors||options.show_preferences)throw Error('Terminal informational CLI/preferences not ported');
	const w=windows[0],tab=w.tabs[0];
	if(windows.length!==1||w.tabs.length!==1||w.drop_down||w.reuse_last_window)throw Error('Terminal multiwindow/tab/dropdown launch not yet ported');
	const prefs=new TerminalPreferences(services.xfconf.channel('xfce4-terminal'));
	try{
		const channels=await services.xfconf.listChannels?.();
		if(channels&&!channels.includes('xfce4-terminal')){
			// XfceRc legacy configuration migration runs only if channel absent.
			for(const file of [(env.XDG_CONFIG_HOME||env.HOME+'/.config')+'/xfce4/terminal/terminalrc',...(env.XDG_CONFIG_DIRS||'/etc/xdg').split(':').map(p=>p+'/xfce4/terminal/terminalrc')]){
				let bytes:Uint8Array;try{bytes=await services.fs.readFile(file);}catch{continue;}
				await prefs.migrate(parseTerminalRc(new TextDecoder().decode(bytes)),false);break;
			}
		}
		const p=await prefs.snapshot();
		const str=(k:PreferenceName)=>String(p[k]??'');
		const bool=(k:PreferenceName)=>Boolean(p[k]);
		const num=(k:PreferenceName)=>Number(p[k]);
		const visibility=(v:Visibility,fallback:boolean)=>v===Visibility.Default?fallback:v===Visibility.Show;
		let font=w.font||str('font-name');
		if(!w.font&&bool('font-use-system')){
			const system=await services.xfconf.channel('xsettings').getProperty<string>('/Gtk/MonospaceFontName');
			if(!system)throw Error('System monospace font preference unavailable');
			font=system;
		}
		const cwd=tab.directory||env.PWD||env.HOME||'/';
		// Read identity from the actual guest passwd record. The registered
		// process services are scoped to the caller by the host.
		const passwd=new TextDecoder().decode(await services.fs.readFile('/etc/passwd'));
		const account=passwd.split('\n').map(line=>line.split(':')).find(fields=>fields[0]===(env.USER||env.LOGNAME)||fields[5]===env.HOME);
		if(!account)throw Error('Guest terminal account unavailable');
		const uid=Number(account[2]),gid=Number(account[3]);
		const command=await getChildCommand(tab,{env,uid,euid:uid,gid,egid:gid,loginShell:account[6],executable:async path=>{
			try{const info=await services.fs.stat(path);return !info.directory&&(info.executable??Boolean((info.mode??0)&0o111));}catch{return false;}
		}},bool('command-login-shell'),bool('run-custom-command'),p['custom-command'] as string|null);
		const titleFor=(vteTitle:string|null)=>screenTitle(tab,0,cwd,vteTitle,str('title-initial'),num('title-mode') as TitleMode);
		return {
			executable:command.file,argv:command.argv,cwd,env:{...getChildEnvironment(env),TERM:'xterm-256color'},
			titleFor,settings:{font,...parseGridGeometry(w.geometry||str('misc-default-geometry')),
				foreground:tab.color_text||str('color-foreground'),background:tab.color_bg||str('color-background'),palette:str('color-palette'),
				boldIsBright:bool('color-bold-is-bright'),allowBold:bool('font-allow-bold'),cursorBlink:bool('misc-cursor-blinks'),
				cursorShape:(['block','ibeam','underline'] as const)[num('misc-cursor-shape')]??'block',
				scrollback:bool('scrolling-unlimited')?Number.MAX_SAFE_INTEGER:num('scrolling-lines'),
				scrollOnOutput:bool('scrolling-on-output'),scrollOnKey:bool('scrolling-on-keystroke'),
				widthScale:num('cell-width-scale'),heightScale:num('cell-height-scale'),
				menubar:visibility(w.menubar,bool('misc-menubar-default')),toolbar:visibility(w.toolbar,bool('misc-toolbar-default')),
				scrollbar:visibility(w.scrollbar,num('scrolling-bar')!==0)?num('scrolling-bar')||2:0,overlay:bool('overlay-scrolling'),
				// VTE m_window_title is an initially empty std::string;
				// vte_terminal_get_window_title returns its data(), not NULL.
				hold:tab.hold,title:titleFor(''),maximized:w.maximize,fullscreen:w.fullscreen},
		};
	}finally{prefs.dispose();}
}
