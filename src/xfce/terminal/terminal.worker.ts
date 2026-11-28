// Worker entry of the xfce4-terminal 1.2.0 (bcc92696) port: main () in
// main.ts, the native CLI for --help, --version, --color-table and option
// errors beside it.
// SPDX-License-Identifier: GPL-2.0-or-later
import type {NativeCliDescriptor} from '../../vgtk/platform/cli';
export {startTerminal} from './main.ts';
import {terminalCliMatches,terminalCliRun} from './main.ts';

export const terminalCli:NativeCliDescriptor={names:['xfce4-terminal'],matches:terminalCliMatches,run:io=>terminalCliRun(io)};
