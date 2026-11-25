// Private integration candidate; not approved for main until exact parity.
import type { NativePortDescriptor } from '../../vgtk/platform';
import { createView } from './settings.view';
import { start } from './worker';
export const port:NativePortDescriptor={
	id:'xfdesktop-settings',replaces:['xfdesktop-settings'],busNames:[],
	startup:'on-demand',instancePolicy:'per-launch',view:createView,start,
};
export default port;
