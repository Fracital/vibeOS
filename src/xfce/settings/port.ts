// The manager is the first settings port. Other dialogs remain guest programs.
// Pending port-vgtk's NativePortId 'settings' registry update. Do not register
// this descriptor until its toolkit and browser gates pass.
import type { NativePortDescriptor } from '../../vgtk/platform/nativePorts';
import { main } from './manager/main';
import { createView } from './manager/xfce-settings-manager-dialog.view';

export const port = {
	id: 'settings',
	replaces: ['xfce4-settings-manager'],
	busNames: [],
	startup: 'on-demand',
	view: createView,
	start: main,
} satisfies Omit<NativePortDescriptor, 'id'> & { id: 'settings' };

export default port;
