// Worker-side launch and signal bridge for the three xfwm4 4.20 dialogs.
// No UI objects or direct WM writes cross this boundary.
import type { ProgramMessage, WorkerContext, WorkerProgram } from '../../vgtk/shell.ts';
import type { SettingMap, SettingValue } from './bindings.ts';
import { XfwmSettings } from './xfwm4-settings.ts';
import { TweaksSettings } from './tweaks-settings.ts';
import { WorkspaceSettings } from './workspace-settings.ts';
import { GuestFontService } from '../../vgtk/platform/choosers.ts';
import { Help } from './help.ts';

export const dialogs = {
	'xfwm4-settings': {title: 'Window Manager', help: 'preferences'},
	'xfwm4-tweaks-settings': {title: 'Window Manager Tweaks', help: 'wmtweaks'},
	'xfwm4-workspace-settings': {title: 'Workspaces', help: 'workspaces'},
} as const;
export type DialogName = keyof typeof dialogs;

export function dialogName(argv: readonly string[]): DialogName {
	const name = argv[0]?.split('/').pop();
	if (!name || !Object.hasOwn(dialogs, name)) throw Error('Unknown xfwm4 settings executable: ' + name);
	return name as DialogName;
}

export async function createWorker(context: WorkerContext, dialog: DialogName): Promise<WorkerProgram> {
	const {services} = context;
	const channel = services.xfconf.channel('xfwm4');
	const help = new Help(services.fs, services.launcher, services.env, dialogs[dialog].help);
	const publish = (values: SettingMap) => context.send('settings', values);
	let model: XfwmSettings | TweaksSettings | WorkspaceSettings;
	if (dialog === 'xfwm4-settings') {
		model = new XfwmSettings(channel, services.xfconf.channel('xfce4-keyboard-shortcuts'), services.fs, services.env,
			publish, themes => context.send('themes', themes.map(theme => ({...theme}))),
			rows => context.send('shortcuts', rows.map(row => ({...row}))));
		await model.constructed();
	} else if (dialog === 'xfwm4-tweaks-settings') {
		model = new TweaksSettings(channel, publish);
		await model.wmTweaksDialogConfigureWidgets();
	} else {
		model = new WorkspaceSettings(channel, publish);
		await model.workspaceDialogConfigureWidgets();
	}
	return {
		async receive(message: ProgramMessage) {
			switch (message.type) {
				case 'set': {
					const {key, value} = message.payload as {key: string; value: SettingValue};
					await model.set(key, value);
					break;
				}
				case 'rename': {
					if (!(model instanceof WorkspaceSettings)) throw Error('Not the workspace dialog');
					const {index, name} = message.payload as {index: number; name: string};
					await model.treeviewWsNamesCellEdited(index, name);
					break;
				}
				case 'font-list': {
					if (!(model instanceof XfwmSettings)) throw Error('Not the window manager dialog');
					const home=services.env.HOME;
					const fonts=services.fonts ?? new GuestFontService(services.fs,['/usr/share/fonts','/usr/local/share/fonts',...(home?[home+'/.fonts',(services.env.XDG_DATA_HOME??home+'/.local/share')+'/fonts']:[])]);
					context.send('fonts',(await fonts.list()).map(family=>({name:family.name,faces:family.faces.map(face=>({...face}))})));
					break;
				}
				case 'shortcut-clear':
					if (!(model instanceof XfwmSettings)) throw Error('Not the window manager dialog');
					await model.shortcutClearClicked(message.payload as string[]);
					break;
				case 'shortcut-reset-confirm': {
					if (!(model instanceof XfwmSettings)) throw Error('Not the window manager dialog');
					const icon=await services.icons.lookup('dialog-question',48,1);
					context.send('shortcut-reset-confirm',{icon:icon?.url??''});
					break;
				}
				case 'shortcut-reset':
					if (!(model instanceof XfwmSettings)) throw Error('Not the window manager dialog');
					await model.shortcutResetClicked(message.payload === true);
					break;
				case 'shortcut-validate': {
					if (!(model instanceof XfwmSettings)) throw Error('Not the window manager dialog');
					const {feature, shortcut} = message.payload as {feature: string; shortcut: string};
					const conflict = await model.validateShortcut(shortcut, feature);
					context.send('shortcut-validation', {feature, shortcut, conflict: conflict ? {...conflict} : null});
					break;
				}
				case 'shortcut-edit': {
					if (!(model instanceof XfwmSettings)) throw Error('Not the window manager dialog');
					const {feature, shortcut, replace} = message.payload as {feature: string; shortcut: string; replace: boolean};
					await model.shortcutRowActivated(feature, shortcut, replace);
					break;
				}
				case 'help':
					if(await help.autoOnline()){
						try{await help.open();}catch(error){context.send('help-error',String(error));}
					}else{
						const icon=await services.icons.lookup('dialog-question',48,1);
						context.send('help-confirm',{icon:icon?.url??''});
					}
					break;
				case 'help-auto':
					await help.autoToggled(message.payload===true);
					break;
				case 'help-response':
					try{await help.response(message.payload===true);}catch(error){context.send('help-error',String(error));}
					break;
				default: throw Error('Unknown settings message: ' + message.type);
			}
		},
		dispose: () => model.dispose(),
	};
}
