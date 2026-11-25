// The manager is the first settings port. Other dialogs remain guest programs.
// Do not wire this descriptor into the real host until its toolkit and
// browser gates pass. Each invocation owns an independent view.
import type { NativePortDescriptor } from '../../vgtk/platform/nativePorts';
import { main } from './manager/main';
import { createView } from './manager/xfce-settings-manager-dialog.view';

export const port = {
	id: 'settings',
	replaces: ['xfce4-settings-manager'],
	busNames: [],
	startup: 'on-demand',
	instancePolicy: 'per-launch',
	view: createView,
	start: main,
} satisfies NativePortDescriptor;

export default port;
