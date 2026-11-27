// xfce4-taskmanager 1.6.0 process-tree-view.c: cb_send_signal,
// cb_set_priority, cb_copy_command_line, build_context_menu.
// GPL-2.0-or-later. Content and callbacks are taskmanager-owned; GTK owns
// menu/accelerator and message-dialog requisitions and painting.
import type {TaskRow,TaskSignal} from './task-manager.ts';

export const priorityItems = [
	{label:'Very low',nice:15},{label:'Low',nice:5},{label:'Normal',nice:0},
	{label:'High',nice:-5},{label:'Very high',nice:-15},
] as const;
export type MenuItem =
	| {label:string;kind:'signal';signal:TaskSignal}
	| {label:'Priority';kind:'priority';children:typeof priorityItems}
	| {label:'Copy command line';kind:'copy';accelerator:'Ctrl+C'};

export function contextMenuItems(stopped:boolean):MenuItem[]{
	return [
		{label:stopped?'Continue':'Stop',kind:'signal',signal:stopped?'continue':'stop'},
		{label:'Terminate',kind:'signal',signal:'terminate'},
		{label:'Kill',kind:'signal',signal:'kill'},
		{label:'Priority',kind:'priority',children:priorityItems},
		{label:'Copy command line',kind:'copy',accelerator:'Ctrl+C'},
	];
}

export const yesResponse=-8; // GTK_RESPONSE_YES
export function signalConfirmation(pid:number,signal:TaskSignal,promptTerminate:boolean){
	if(signal!=='kill'&&(signal!=='terminate'||!promptTerminate))return;
	return {title:signal==='kill'?'Kill task':'Terminate task',
		text:'Are you sure you want to send the '+signal+' signal to the PID '+pid+'?'};
}
export function signalIntentAllowed(signal:TaskSignal,promptTerminate:boolean,confirmed:unknown):boolean{
	return !signalConfirmation(0,signal,promptTerminate)||confirmed===true;
}
export function clearsSelection(signal:TaskSignal,fromMenu:boolean):boolean{
	// Upstream Terminate menu item alone has "treeview" data. Kill and
	// keyboard-created items do not. Preserve that upstream distinction.
	return fromMenu&&signal==='terminate';
}
export function operationFailure(kind:'signal'|'priority',pid:number){
	const action=kind==='signal'?'sending a signal':'setting a priority';
	return {title:kind==='signal'?'Error sending signal':'Error setting priority',
		text:'An error was encountered by '+action+' to the PID '+pid+". It is likely you don't have the required privileges."};
}
export function liveCommandLine(rows:ReadonlyMap<number,TaskRow>,id:number):string|undefined{
	const row=rows.get(id);return row&&row.cpuStr!=='-'?row.cmdline:undefined;
}
