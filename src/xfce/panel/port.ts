// xfce4-panel e801d6e2, native shell descriptor.
import type {NativePortDescriptor} from '../../vgtk/platform/nativePorts.ts';
import {start} from './port-service.ts';
import {createView} from './panel.view.ts';
export const port:NativePortDescriptor={
	id:'panel',replaces:['xfce4-panel'],busNames:['org.xfce.Panel'],startup:'boot',closePolicy:'keep-running',view:createView,start,
};
export default port;
