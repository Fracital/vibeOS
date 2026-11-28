// Mousepad 0.7.0 e9b6bebf: native port. A mousepad exec is a kernel process
// running GtkApplication org.xfce.mousepad (src/vgtk/platform/gapplication.ts):
// the first owns the name and its windows, later ones hand their command
// line to it and exit with its status, as the wasm build does.
import type {NativePortDescriptor} from '../../vgtk/platform/nativePorts';
import {runMousepad,startMousepad} from './mousepad.worker';
import {createView} from './mousepad.view';

export const port:NativePortDescriptor={
	id:'mousepad',replaces:['mousepad'],busNames:[],startup:'on-demand',instancePolicy:'per-launch',
	view:createView,start:startMousepad,
	cli:{names:['mousepad'],run:runMousepad},
};
