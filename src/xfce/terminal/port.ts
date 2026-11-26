// Default-off on-demand terminal port, discovered by nativePorts registry.
// SPDX-License-Identifier: GPL-2.0-or-later
import type {NativePortDescriptor} from '../../vgtk/platform/nativePorts';
import {startTerminal} from './terminal.worker';
import {createTerminalView} from './terminal.view';
export const port:NativePortDescriptor={
	id:'terminal',replaces:['xfce4-terminal'],busNames:[],startup:'on-demand',instancePolicy:'per-launch',
	view:createTerminalView,start:startTerminal,
};
