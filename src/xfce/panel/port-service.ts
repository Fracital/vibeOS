// xfce4-panel e801d6e2, panel/main.c: the panel process. It owns
// org.xfce.Panel (g_bus_own_name), exports the PanelDBusService methods and
// runs the panel worker until Terminate. A second xfce4-panel with a client
// option is a kernel command (panel-cli.ts); a launch that reaches this
// running instance with one is answered in-process the same way.
import type {NativePortHost,NativePortContext} from '../../vgtk/platform/nativePorts.ts';
import type {ProgramMessage} from '../../vgtk/shell.ts';
import type {Variant} from '../../vgtk/platform/index.ts';
import {createWorker,type PanelWorker} from './panel.worker.ts';
import {PANEL_DBUS_NAME,PANEL_DBUS_PATH,PANEL_DBUS_INTERFACE,panelDBusMethods,panelDBusIntrospectionXml,PanelDBusService} from './panel-dbus-service.ts';
import {parsePanelEvent} from './panel-dbus-client.ts';
import {parsePanelOptions,isPanelClient} from './panel-cli.ts';
import {PanelSessionClient,PANEL_SM_PRIORITY,PANEL_SM_DESKTOP_FILE} from './panel-session-client.ts';
export {parsePanelEvent} from './panel-dbus-client.ts';
export {PanelSessionClient} from './panel-session-client.ts';

// panel/main.c signums[]
export const PANEL_SIGNALS = {
	SIGINT: 2,
	SIGQUIT: 3,
	SIGABRT: 6,
	SIGUSR1: 10,
	SIGTERM: 15,
} as const;

export const PANEL_CAUGHT_SIGNALS: readonly number[] = [
	PANEL_SIGNALS.SIGINT,
	PANEL_SIGNALS.SIGQUIT,
	PANEL_SIGNALS.SIGABRT,
	PANEL_SIGNALS.SIGUSR1,
	PANEL_SIGNALS.SIGTERM,
];

// panel_signal_handler (panel/main.c:112): SIGUSR1 restarts, other caught signals quit cleanly (exit 0)
export function panelSignalHandler(signal: number, onQuit: (restart: boolean) => void): boolean {
	if (signal === PANEL_SIGNALS.SIGUSR1) {
		onQuit(true);
		return true;
	}
	if (
		signal === PANEL_SIGNALS.SIGINT ||
		signal === PANEL_SIGNALS.SIGQUIT ||
		signal === PANEL_SIGNALS.SIGABRT ||
		signal === PANEL_SIGNALS.SIGTERM
	) {
		onQuit(false);
		return true;
	}
	return false;
}

export const methods=panelDBusMethods;
export async function start(host:NativePortHost,context:NativePortContext){
	let worker:PanelWorker|undefined;
	let smClient:PanelSessionClient|undefined;
	let unsubSignal:(()=>void)|undefined;
	let active=true,owned=false,unexport:(()=>void)|undefined;
	let serial:Promise<unknown>=Promise.resolve();
	const run=<T>(fn:()=>Promise<T>):Promise<T>=>{
		const next=serial.catch(()=>{}).then(fn);serial=next;return next;
	};
	// panel_dbus_name_acquired: panel_application_get and _load
	const ensureWorker=async()=>{
		if(worker)return worker;
		PanelDBusService.resetRestart();
		const created=await createWorker(context,host.setPreferDark?.bind(host));
		worker=created;
		created.sessionClient=()=>smClient?.isConnected()?smClient:null;
		// panel_dbus_service_exit_panel from inside the panel (logout, last
		// panel removed, plugin load failure Quit): after the current call
		created.onQuit=restart=>{void run(async()=>{if(worker===created)await terminate(restart);}).catch(error=>console.error('Native panel exit',error));};
		await host.openView({kind:'dock',preferDark:created.darkMode});
		await created.receive({type:'ready'});
		return created;
	};
	// gtk_main returned: panel_application_destroy_dialogs and the finalize
	// of the application run in the worker's dispose
	const stopWorker=async()=>{await worker?.dispose();worker=undefined;await host.closeView();};
	const release=async()=>{unexport?.();unexport=undefined;if(owned)await context.services.bus.releaseName(PANEL_DBUS_NAME);owned=false;};
	const stopSmClient=()=>{smClient?.dispose();smClient=undefined;};
	const terminate=async(restart:boolean,exitProcess=false)=>{
		await stopWorker();
		// g_spawn_command_line_async (argv[0]) of a restart: a new panel
		if(restart)await ensureWorker();
		else{
			stopSmClient();
			await release();
			if(exitProcess)await context.process?.exit(0);
		}
	};
	// Install POSIX signal catch dispositions (panel_signal_handler)
	const installSignals=async()=>{
		const proc=context.process;
		if(!proc||unsubSignal)return;
		unsubSignal=proc.onSignal(sig=>{
			panelSignalHandler(sig,restart=>{
				void run(async()=>{
					if(!active)return;
					await PanelDBusService.exitPanel(restart,{quit:()=>{}});
					await terminate(restart,!restart);
				}).catch(error=>console.error('Native panel signal exit',error));
			});
		});
		for(const sig of PANEL_CAUGHT_SIGNALS){
			try{await proc.setSignalDisposition(sig,'catch');}
			catch{ /* kernel without catch disposition falls back gracefully */ }
		}
	};
	// Connect XfceSessionClient (panel_sm_client_replaced, panel_sm_client_quit)
	const initSmClient=async(smClientId:string|null,smClientDisable:boolean)=>{
		if(smClient||smClientDisable)return;
		const client=new PanelSessionClient({
			bus:context.services.bus,
			env:context.env??context.services.env??{},
			clientId:smClientId,
			disabled:smClientDisable,
			onReplaced:()=>{
				void run(async()=>{
					if(!active)return;
					await terminate(false,true);
				}).catch(error=>console.error('Native panel sm replaced',error));
			},
			onQuit:()=>{
				void run(async()=>{
					if(!active)return;
					await terminate(false,true);
				}).catch(error=>console.error('Native panel sm quit',error));
			},
		});
		client.setRestartStyle('immediately');
		client.setPriority(PANEL_SM_PRIORITY);
		client.setDesktopFile(PANEL_SM_DESKTOP_FILE);
		smClient=client;
		await client.connect();
	};
	const show=async(kind:'preferences'|'items',id:number)=>{(await ensureWorker()).showDialog(kind,id);};
	const remote=async(plugin:string,name:string,variant:Variant)=>(await ensureWorker()).remoteEvent(plugin,name,variant);
	// the XfcePanelExportedService handlers of panel_dbus_service_init
	const handlers={
		DisplayPreferencesDialog:(args:unknown[])=>{
			if(worker){worker.showDialog('preferences',Number(args[0]));return Promise.resolve([]);}
			return run(async()=>{await show('preferences',Number(args[0]));return [];});
		},
		DisplayItemsDialog:(args:unknown[])=>{
			if(worker){worker.showDialog('items',Number(args[0]));return Promise.resolve([]);}
			return run(async()=>{await show('items',Number(args[0]));return [];});
		},
		Save:()=>run(async()=>{await worker?.save();return [];}),
		AddNewItem:(args:unknown[])=>run(async()=>{await (await ensureWorker()).addNewItem(String(args[0]),Array.isArray(args[1])?args[1].map(String):[]);return [];}),
		PluginEvent:(args:unknown[])=>run(async()=>{const variant=(args[2]??{signature:'y',value:0}) as Variant;return [await remote(String(args[0]),String(args[1]),variant)];}),
		Terminate:(args:unknown[])=>run(async()=>{await PanelDBusService.exitPanel(args[0]===true,{quit:()=>{}});await terminate(args[0]===true);return [];}),
	};
	const own=async()=>{
		if(owned)return;
		unexport=context.services.bus.exportObject(PANEL_DBUS_PATH,PANEL_DBUS_INTERFACE,handlers,{methods,introspectionXml:panelDBusIntrospectionXml});
		try{await context.services.bus.requestName(PANEL_DBUS_NAME);owned=true;}
		catch(error){unexport();unexport=undefined;throw error;}
	};
	const launch=(argv:readonly string[])=>run(async()=>{
		const options=parsePanelOptions(argv);
		await installSignals();
		await initSmClient(options.smClientId,options.smClientDisable);
		await own();await ensureWorker();
		if(!isPanelClient(options))return;
		// main () of a client, answered by this instance's own handlers
		if(options.preferences>=0)await show('preferences',options.preferences);
		else if(options.addItems>=0)await show('items',options.addItems);
		else if(options.save)await worker?.save();
		else if(options.add!==null)await worker?.addNewItem(options.add,options.arguments);
		else if(options.restart||options.quit)await terminate(options.restart);
		else if(options.pluginEvent!==null){const [plugin,name,variant]=parsePanelEvent(options.pluginEvent);await remote(plugin,name,variant);}
	});
	try{await launch(context.argv);}catch(error){unsubSignal?.();unsubSignal=undefined;stopSmClient();await stopWorker();await release();throw error;}
	return {
		receive(message:ProgramMessage){
			// gtk_dialog_run keeps the main loop running: a dialog's answer must
			// not wait behind the call that opened it
			if(message.type.startsWith('core-dialog'))return worker?.receive(message);
			return run(async()=>{if(active)await worker?.receive(message);});
		},
		launch,
		async dispose(){active=false;unsubSignal?.();unsubSignal=undefined;await serial.catch(()=>{});stopSmClient();await stopWorker();await release();},
	};
}
