// xfce4-whiskermenu-plugin 2.10.1, panel-plugin/run-action.cpp.
// Copyright (C) 2013-2025 Graeme Gott <graeme@gottcode.org>. GPL-2.0-or-later.
// RunAction::search looks the program up in PATH, which is guest file I/O
// here: prepare () does that lookup before the synchronous search ().
import type {FileSystem} from '../../../../vgtk/platform/types.ts';
import {markupEscape,shellParseArgv} from '../launcher/launcher-exec.ts';
import {Element,type ElementContext} from './element.ts';
import {NO_MATCH,type Query} from './query.ts';
import {ViewAsIcons,type DisplaySettings} from './search-action.ts';
import {findProgramInPath} from './whisker-util.ts';

export class RunAction extends Element {
	private commandLine='';
	private checked:{raw:string;valid:boolean}|undefined;
	constructor(private readonly settings:DisplaySettings,private readonly rtl=false){
		super();
		this.setIcon('system-run');
	}
	getCommandLine():string{return this.commandLine;}
	override async run(ctx:ElementContext):Promise<void>{
		await this.spawn(ctx,this.commandLine,null,false,null);
	}
	// the "Check if in PATH" half of RunAction::search
	async prepare(fs:FileSystem,env:Readonly<Record<string,string|undefined>>,query:Query):Promise<void>{
		let valid=false;
		try{
			const argv=shellParseArgv(query.raw);
			valid=(await findProgramInPath(fs,env,argv[0]))!==null;
		}catch{/* g_shell_parse_argv failed */}
		this.checked={raw:query.raw,valid};
	}
	override search(query:Query):number{
		if(!this.checked||this.checked.raw!==query.raw||!this.checked.valid)return NO_MATCH;
		this.commandLine=query.raw;
		// set item text
		const direction=this.rtl?'‏':'‎';
		const displayName='Run '+this.commandLine;
		if(this.settings.launcherShowDescription&&this.settings.viewMode!==ViewAsIcons)this.setText(direction+'<b>'+markupEscape(displayName)+'</b>\n');
		else this.setText(direction+markupEscape(displayName));
		this.setTooltip(displayName);
		// sort after matches in names and before matches in executables
		return 0xfff;
	}
}
