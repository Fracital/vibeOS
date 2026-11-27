// Experimental native Thunar descriptor. Registry loads this only when
// native-thunar=1 (or native-all=1); no default enable or D-Bus name claims.
import type {NativePortDescriptor} from '../../vgtk/platform/nativePorts';
import {createThunarWindowWorker} from './thunar-window';
import {createThunarWindowView} from './thunar-window.view';
export const port:NativePortDescriptor={
	id:'thunar',replaces:['thunar'],busNames:[],startup:'on-demand',instancePolicy:'per-launch',
	view:createThunarWindowView,
	async start(host,context){
		const worker=await createThunarWindowWorker(context,host.setTitle?title=>host.setTitle!(title):undefined);
		const initial=context.argv.slice(1).find(arg=>!arg.startsWith('-'));
		try{await host.openView({title:'Thunar',width:640,height:480})}
		catch(error){worker.dispose?.();throw error}
		return {
			receive:message=>worker.receive(message.type==='window-init'&&initial?{...message,payload:initial}:message),
			dispose:()=>worker.dispose?.(),
		};
	},
};
