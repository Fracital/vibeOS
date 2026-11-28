// xfce4-whiskermenu-plugin 2.10.1, panel-plugin/xfce4-popup-whiskermenu.cpp.
// Copyright (C) 2013-2025 Graeme Gott <graeme@gottcode.org>. GPL-2.0-or-later.
// The command a keyboard shortcut runs to open Whisker Menu. The wasm
// session runs the upstream program (build-xfce-panel-wasm.sh section 3c);
// this is its JS translation over an xfconf channel and the session bus.
import type {Bus,XfconfChannel} from '../../../../vgtk/platform/index.ts';

export interface PopupOutput {out(text:string):void;err(text:string):void}
const PACKAGE_NAME='xfce4-whiskermenu-plugin';
const VERSION_FULL='2.10.1';

// listInstances: every whiskermenu plugin id in each panel's plugin-ids
export async function listInstances(channel:Pick<XfconfChannel,'getProperty'>,output:PopupOutput):Promise<number>{
	const panels:string[]=[];
	const values=await channel.getProperty<unknown>('/panels');
	const size=Array.isArray(values)?values.length:typeof values==='number'?values:0;
	for(let i=0;i<size;++i){
		const id=Array.isArray(values)?values[i]:i;
		panels.push('/panels/panel-'+id+'/plugin-ids');
	}
	for(const panel of panels){
		const ids=await channel.getProperty<unknown>(panel);
		if(!Array.isArray(ids))continue;
		for(const id of ids){
			if(typeof id!=='number'||!Number.isInteger(id))continue;
			if(await channel.getProperty<unknown>('/plugins/plugin-'+id)==='whiskermenu')output.out(id+'\n');
		}
	}
	return 0;
}

// main: --pointer, --center, --list, --instance and --version
export async function popupWhiskermenuMain(argv:readonly string[],channel:Pick<XfconfChannel,'getProperty'>,bus:Pick<Bus,'call'>,output:PopupOutput):Promise<number>{
	let atPointer=false,atCenter=false,printVersion=false,list=false,instance=0;
	for(let i=1;i<argv.length;i++){
		const arg=argv[i],eq=arg.indexOf('='),key=arg.startsWith('--')&&eq>0?arg.slice(0,eq):arg;
		let inline=arg.startsWith('--')&&eq>0?arg.slice(eq+1):undefined;
		switch(key){
			case '-p':case '--pointer':atPointer=true;break;
			case '-c':case '--center':atCenter=true;break;
			case '-l':case '--list':list=true;break;
			case '-V':case '--version':printVersion=true;break;
			case '-i':case '--instance':{
				inline??=argv[++i];
				// G_OPTION_ARG_INT: strtol of the whole argument
				if(inline===undefined){output.err(PACKAGE_NAME+': Missing argument for '+key+'\n');return 1;}
				if(!/^\s*[+-]?\d+$/.test(inline)){output.err(PACKAGE_NAME+': Cannot parse integer value "'+inline+'" for '+key+'\n');return 1;}
				instance=Number(inline);
				break;
			}
			default:
				if(key.startsWith('-')){output.err(PACKAGE_NAME+': Unknown option '+arg+'\n');return 1;}
		}
	}
	if(printVersion){
		output.out(PACKAGE_NAME+' '+VERSION_FULL+'\nCopyright © 2013-2026 Graeme Gott\n');
		return 0;
	}
	if(list)return listInstances(channel,output);
	// tell panel to call remote-event on Whisker Menu
	const name=!instance?'whiskermenu':'whiskermenu-'+instance;
	try{
		await bus.call('org.xfce.Panel','/org/xfce/Panel','org.xfce.Panel','PluginEvent','ssv',
			[name,'popup',{signature:'i',value:(atPointer?1:0)+(atCenter?2:0)}]);
	}catch(error){
		output.err(PACKAGE_NAME+': '+String((error as Error)?.message??error)+'\n');
		return 1;
	}
	return 0;
}
