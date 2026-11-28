// xfce4-terminal 1.2.0 (bcc92696): the page entry of the port. Each WM
// window is one keyed view; window.view.ts builds its TerminalWindow and
// joins the page modules that would import it in a cycle here.
// SPDX-License-Identifier: GPL-2.0-or-later
import type {ViewContext,ViewProgram} from '../../vgtk/shell';
import {createTerminalWindowView,type TerminalWindowDeps} from './window.view.ts';
import {TerminalEncodingAction} from './encoding-action.view.ts';
import {terminalWindowDropdownNew} from './window-dropdown.view.ts';

const deps:TerminalWindowDeps={
	// terminal_encoding_action_new
	createEncodingAction:(name,label,defaultCharset)=>new TerminalEncodingAction(name,label,defaultCharset),
	// terminal_app_create_drop_down -> terminal_window_dropdown_new
	createDropdownWindow:terminalWindowDropdownNew,
};

export function createTerminalView(ctx:ViewContext):ViewProgram{return createTerminalWindowView(ctx,deps);}
