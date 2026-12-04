// xfce4-session f6e8535b, xfsm-logout-dialog.c.
// Copyright (c) 2003-2004 Benedikt Meurer, 2011 Nick Schermer.
// Worker side: shutdown capability checks, xfconf and icon resolution.
// PackageKit offline updates and hybrid sleep are not available in vibeOS.
import type { WorkerContext, WorkerProgram } from '../../vgtk/shell';
import type { SessionAction } from '../../vgtk/platform/types';

export type LogoutAction = Exclude<SessionAction, 'lock'>;
export type LogoutButton = { action: LogoutAction; label: string; enabled: boolean; src?: string };
export type LogoutModel = { title: string; focus: string; rows: LogoutButton[][]; accessibility?:boolean; errorIcon?:string };
const primary = [
	['logout', '_Log Out', 'xfsm-logout', 'system-log-out'],
	['restart', '_Restart', 'xfsm-reboot', 'system-reboot'],
	['shutdown', 'Shut _Down', 'xfsm-shutdown', 'system-shutdown'],
] as const;
const optional = [
	['suspend', 'Sus_pend', 'xfsm-suspend', 'system-suspend', 'ShowSuspend'],
	['hibernate', '_Hibernate', 'xfsm-hibernate', 'system-hibernate', 'ShowHibernate'],
	['switch-user', 'Switch _User', 'xfsm-switch-user', 'system-users', 'ShowSwitchUser'],
] as const;

export async function logoutModel(services: WorkerContext['services']): Promise<LogoutModel> {
	const channel = services.xfconf.channel('xfce4-session');
	const capabilities = await services.session.capabilities();
	const focus = await channel.getProperty('/shutdown/DefaultAction', 'logout') ?? 'logout';
	const button = async (action: LogoutAction, label: string, icon: string, fallback: string): Promise<LogoutButton> => {
		const result = await services.icons.lookup(icon, 48, 1, { gicon: true }) ?? await services.icons.lookup(fallback, 48, 1, { gicon: true }) ??
			(action === 'switch-user' ? await services.icons.lookup('system-users-symbolic', 48, 1, { gicon: true }) : undefined);
		return { action, label, enabled: capabilities[action], src: result?.url };
	};
	const rows = [await Promise.all(primary.map(([action, label, icon, fallback]) => button(action, label, icon, fallback)))];
	const second: LogoutButton[] = [];
	for (const [action, label, icon, fallback, key] of optional) {
		if (await channel.getProperty('/shutdown/' + key, true) && capabilities[action])
			second.push(await button(action, label, icon, fallback));
	}
	if (second.length) rows.push(second);
	const login = services.env.USER || services.env.LOGNAME || 'user';
	let realName = '';
	try {
		const passwd = new TextDecoder().decode(await services.fs.readFile('/etc/passwd'));
		const gecos = passwd.split('\n').map(line => line.split(':')).find(fields => fields[0] === login)?.[4];
		realName = (gecos ?? '').split(',')[0].replaceAll('&', login[0].toUpperCase() + login.slice(1));
	} catch { /* g_get_real_name() falls back to the login name. */ }
	const username = realName && realName !== 'Unknown' ? realName : login;
	return { title: 'Log out ' + username, focus, rows,errorIcon:(await services.icons.lookup('dialog-error',48))?.url };
}

export function createWorker(context: WorkerContext, lifecycle?:{
	respond(action?:LogoutAction):Promise<void>;
	accessibility():boolean;
}): WorkerProgram & {reset():void} {
	const { services } = context;
	let model: LogoutModel | undefined;
	let busy = false;
	let disposed = false;
	let generation=0;
	return {
		async receive(message) {
			if (disposed) return;
			if (message.type === 'ready') {
				const current=++generation;
				const next=await logoutModel(services);
				if(disposed||current!==generation)return;
				model={...next,accessibility:lifecycle?.accessibility()??false};
				context.send('model', model);
			} else if (!busy&&model&&(message.type==='cancel'||message.type==='choose')) {
				const action=message.type==='choose'?model.rows.flat().find(button=>button.action===message.payload&&button.enabled)?.action:undefined;
				if(message.type==='choose'&&!action)return;
				busy=true;model=undefined;generation++;
				// The persistent host releases its keyboard grab before hiding
				// the view. The standalone widget adapter has no host grab.
				if(!lifecycle)context.send('close');
				try{
					if(lifecycle)await lifecycle.respond(action);
					else if(action)await services.session.invoke(action);
				}catch(error){
					if(!disposed)context.send('error',error instanceof Error?error.message:String(error));
				}finally{busy=false;}
			}
		},
		reset(){model=undefined;generation++;},
		dispose() { disposed=true;model=undefined;generation++; },
	};
}
