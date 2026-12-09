// Experimental native Thunar descriptor. Registry loads this only when
// native-thunar=1 (or native-all=1). Thunar runs as a GtkApplication kernel
// process through cli: the primary owns org.xfce.Thunar,
// org.xfce.FileManager and org.freedesktop.FileManager1 on its own session
// bus connection, so the descriptor itself claims no bus names.
import type {NativePortDescriptor} from '../../vgtk/platform/nativePorts';
import {createThunarWindowWorker} from './thunar-window';
import {createThunarWindowView} from './thunar-window.view';
import {runThunar} from './thunar-application-host';
export const port:NativePortDescriptor={
	// the binary is thunar; Thunar is the link meson installs, and the name
	// the D-Bus service files and thunar.desktop run
	id:'thunar',replaces:['thunar','Thunar'],busNames:[],startup:'on-demand',instancePolicy:'per-launch',
	view:createThunarWindowView,
	cli:{names:['thunar','Thunar'],run:(io,services,view,process)=>runThunar(io,services,view,process)},
	// the per-launch controller path predates kernel CLI routing; GUI
	// launches of Thunar route to runThunar through cli
	async start(host,context){
		const worker=await createThunarWindowWorker(context,host.setTitle?title=>host.setTitle!(title):undefined,undefined,host.setIcon?icon=>host.setIcon!(icon):undefined);
		const initial=context.argv.slice(1).find(arg=>!arg.startsWith('-'));
		try{await host.openView({title:'Thunar',width:640,height:480,...(worker.clientDecorated?{clientDecorated:true}:{})})}
		catch(error){worker.dispose?.();throw error}
		return {
			receive:message=>worker.receive(message.type==='window-init'&&initial?{...message,payload:initial}:message),
			dispose:()=>worker.dispose?.(),
		};
	},
};
