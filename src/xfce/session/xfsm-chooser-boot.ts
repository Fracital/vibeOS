// xfsm_splash_screen_choose: boot-time GTK popup and response loop.
// The shared host routes modal messages outside the startup serial queue.
import type { WorkerContext, ProgramMessage, CloneValue } from '../../vgtk/shell';
import type { SessionHostExtension, SessionBootModal } from './session-launch-seam.ts';
import type { SavedSession } from './xfsm-session-store.ts';
import { XfsmChooser, type ChooserResult } from './xfsm-chooser.ts';

export async function chooseSession(host: Pick<SessionHostExtension,'openBootModal'>, ctx: WorkerContext, sessions: SavedSession[]): Promise<ChooserResult> {
	const {services} = ctx;
	const monitors = services.display.monitors();
	const monitor = monitors.find(m=>m.id===services.display.activeMonitor()) ?? monitors.find(m=>m.primary) ?? monitors[0];
	const scale = monitor?.scale ?? 1;
	const chooser = await XfsmChooser.create(sessions,services.thumbnails,services.icons,scale);
	let modal: SessionBootModal|undefined;
	let settle!: (result:ChooserResult)=>void;
	const result = new Promise<ChooserResult>(resolve=>{settle=resolve;});
	try {
		const [add,remove,logout] = await Promise.all([
			services.icons.lookup('list-add-symbolic',16,scale,{gicon:true}),
			services.icons.lookup('list-remove-symbolic',16,scale,{gicon:true}),
			services.icons.lookup('application-exit',16,scale,{gicon:true}),
		]);
		const render = () => ctx.send('chooser-model',{
			...chooser.model(),addIcon:add?.url,removeIcon:remove?.url,logoutIcon:logout?.url,
		} as unknown as CloneValue);
		const receive = (message:ProgramMessage) => {
			if(chooser.mode==='done') return;
			let response:ChooserResult|undefined;
			switch(message.type){
				case 'ready': render(); return;
				case 'chooser-new': chooser.newSession(); break;
				case 'chooser-name': if(typeof message.payload==='string')response=chooser.submitName(message.payload); break;
				case 'chooser-load': if(typeof message.payload==='string'){chooser.select(message.payload);response=chooser.start();} break;
				case 'chooser-delete': if(typeof message.payload==='string'){chooser.select(message.payload);chooser.deleteSession();} break;
				case 'chooser-cancel': response=chooser.cancel(); break;
				default: return;
			}
			if(response) settle(response); else render();
		};
		modal=await host.openBootModal({title:'Session Manager',modal:true,kind:'popup',resizable:false},{
			receive,
			cancel:()=>settle({kind:'logout'}),
		});
		return await result;
	} finally {
		try { await modal?.close(); } finally { chooser.dispose(); }
	}
}
