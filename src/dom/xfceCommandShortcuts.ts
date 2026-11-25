// libxfce4ui 4.21.9: xfce4-keyboard-shortcuts.xml, /commands/default.
// xfsettingsd's provider chooses /commands/custom only when override is true.
import {matchesXfwmAccelerator, parseXfwmAccelerator, type XfwmAccelerator} from './xfwmShortcuts';

export const defaultCommandShortcuts: Readonly<Record<string,string>> = Object.freeze({
	'<Alt>F1': 'xfce4-popup-applicationsmenu',
	'<Alt>F2': 'xfce4-appfinder --collapsed',
	'<Alt>F3': 'xfce4-appfinder',
	'<Primary><Alt>Delete': 'xfce4-session-logout',
	'<Super>l': 'xflock4',
	'<Primary><Alt>t': 'xfce-open --launch TerminalEmulator',
	XF86Display: 'xfce4-display-settings --minimal',
	'<Super>p': 'xfce4-display-settings --minimal',
	'<Primary>Escape': 'xfdesktop --menu',
	XF86WWW: 'xfce-open --launch WebBrowser',
	HomePage: 'xfce-open --launch WebBrowser',
	XF86Mail: 'xfce-open --launch MailReader',
	Print: 'xfce4-screenshooter',
	'<Alt>Print': 'xfce4-screenshooter -w',
	'<Shift>Print': 'xfce4-screenshooter -r',
	'<Super>e': 'thunar',
	'<Primary><Alt>f': 'thunar',
	'<Primary><Alt>Escape': 'xkill',
	'<Primary><Shift>Escape': 'xfce4-taskmanager',
	'<Super>r': 'xfce4-appfinder -c',
	'<Alt><Super>s': 'orca',
});

// g_shell_parse_argv-like splitting: quoting and escapes, no expansion or
// implicit shell execution. Shell commands explicitly invoking sh still work
// through the guest program launcher.
export const parseCommandArgv = (command: string): string[] | null => {
	const argv: string[] = [];
	let word = '', quote = '', started = false;
	for(let i=0;i<command.length;i++){
		const ch = command[i];
		if(ch === '\\' && quote !== "'"){
			const next = command[++i];
			if(next === undefined)return null;
			if(!quote || ['"', '\\', '$', '`', '\n'].includes(next))word += next === '\n' ? '' : next;
			else word += '\\' + next;
			started = true;
		}else if(quote){
			if(ch === quote)quote = '';
			else word += ch;
		}else if(ch === '"' || ch === "'"){quote=ch;started=true;}
		else if(/\s/.test(ch)){
			if(started)argv.push(word);
			word='';started=false;
		}else{word+=ch;started=true;}
	}
	if(quote)return null;
	if(started)argv.push(word);
	return argv.length ? argv : null;
};

type Binding = {accelerator: XfwmAccelerator; argv: string[]};
const compile = (map: Readonly<Record<string,string>>): Binding[] =>
	Object.entries(map).flatMap(([key,command])=>{
		const accelerator = parseXfwmAccelerator(key);
		const argv = parseCommandArgv(command);
		return accelerator && argv ? [{accelerator,argv}] : [];
	});
const storageKey = 'vibeos.xfce.commands.v1';
let active = defaultCommandShortcuts;
try{
	const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
	if(saved && typeof saved === 'object' && !Array.isArray(saved))
		active = Object.freeze(Object.fromEntries(Object.entries(saved).filter(([key,command])=>typeof command==='string' && !!parseXfwmAccelerator(key))));
}catch{}
let bindings = compile(active);
const defaults = compile(defaultCommandShortcuts);
export const commandShortcuts = (): Readonly<Record<string,string>> => active;
export const setCommandShortcuts = (map: Readonly<Record<string,string>>): void => {
	active = Object.freeze({...map});
	bindings = compile(active);
	try{localStorage.setItem(storageKey,JSON.stringify(active));}catch{}
};
export const commandShortcutFor = (event: KeyboardEvent): string[] | null =>
	bindings.find(binding=>matchesXfwmAccelerator(binding.accelerator,event))?.argv ?? null;
export const isDefaultCommandChord = (event: KeyboardEvent): boolean =>
	defaults.some(binding=>matchesXfwmAccelerator(binding.accelerator,event));
