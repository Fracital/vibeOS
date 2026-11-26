// Mousepad 0.7.0 e9b6bebf: opt-in native port. A per-launch process is
// used until the shared host supports GApplication multi-window instances.
import type {NativePortDescriptor} from '../../vgtk/platform/nativePorts';
import {startMousepad} from './mousepad.worker';
import {createView} from './mousepad.view';
export const port:NativePortDescriptor={
	id:'mousepad',replaces:['mousepad'],busNames:[],startup:'on-demand',instancePolicy:'per-launch',
	view:createView,start:startMousepad,
};
