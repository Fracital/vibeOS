// xfce4-panel e801d6e2, native shell descriptor.
import type {NativePortDescriptor} from '../../vgtk/platform/nativePorts.ts';
import {start} from './port-service.ts';
import {createView} from './panel.view.ts';
import {panelCli} from './panel-cli.ts';
// xfce4-panel with a client option (--preferences, --save, --version, ...)
// is a kernel command with its own exit status; a plain launch is the panel
export const port:NativePortDescriptor={
	id:'panel',replaces:['xfce4-panel','xfce4-popup-applicationsmenu','xfce4-popup-whiskermenu'],busNames:['org.xfce.Panel'],startup:'boot',closePolicy:'keep-running',view:createView,start,cli:panelCli,
};
export default port;
