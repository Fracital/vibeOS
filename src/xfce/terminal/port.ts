// Default-off on-demand terminal port, discovered by nativePorts registry.
// One launch is one xfce4-terminal process; the process owns
// org.xfce.Terminal5 at run time (gdbus.ts) and its windows are keyed views.
// SPDX-License-Identifier: GPL-2.0-or-later
import type {NativePortDescriptor} from '../../vgtk/platform/nativePorts';
import {startTerminal,terminalCli} from './terminal.worker';
import {createTerminalView} from './terminal.view';
export const port:NativePortDescriptor={
	id:'terminal',replaces:['xfce4-terminal'],busNames:[],startup:'on-demand',instancePolicy:'per-launch',
	view:createTerminalView,cli:terminalCli,start:startTerminal,
};
