// fastfetch 2.71.0 src/modules/modules.c, registry of ported modules.
import type { Module } from "./types";
import { ffPrintUsers } from "./users/users";
import { ffPrintLoadavg } from "./loadavg/loadavg";
import { ffPrintBattery } from "./battery/battery";
import { ffPrintBoard } from "./board/board";
import { ffPrintBreak } from "./break/break";
import { ffPrintColors } from "./colors/colors";
import { ffPrintCPU } from "./cpu/cpu";
import { ffPrintCursor } from "./cursor/cursor";
import { ffPrintDE } from "./de/de";
import { ffPrintDisk } from "./disk/disk";
import { ffPrintDisplay } from "./display/display";
import { ffPrintFont } from "./font/font";
import { ffPrintGPU } from "./gpu/gpu";
import { ffPrintHost } from "./host/host";
import { ffPrintIcons } from "./icons/icons";
import { ffPrintKernel } from "./kernel/kernel";
import { ffPrintLocale } from "./locale/locale";
import { ffPrintLocalIp } from "./localip/localip";
import { ffPrintMemory } from "./memory/memory";
import { ffPrintOS } from "./os/os";
import { ffPrintPackages } from "./packages/packages";
import { ffPrintPowerAdapter } from "./poweradapter/poweradapter";
import { ffPrintSeparator } from "./separator/separator";
import { ffPrintShell } from "./shell/shell";
import { ffPrintSwap } from "./swap/swap";
import { ffPrintTerminal } from "./terminal/terminal";
import { ffPrintTerminalFont } from "./terminalfont/terminalfont";
import { ffPrintTheme } from "./theme/theme";
import { ffPrintTitle } from "./title/title";
import { ffPrintUptime } from "./uptime/uptime";
import { ffPrintWM } from "./wm/wm";
import { ffPrintWMTheme } from "./wmtheme/wmtheme";
export const modules: Record<string,Module> = {
	users: ffPrintUsers,
	loadavg: ffPrintLoadavg,
	battery: ffPrintBattery,
	board: ffPrintBoard,
	break: ffPrintBreak,
	colors: ffPrintColors,
	cpu: ffPrintCPU,
	cursor: ffPrintCursor,
	de: ffPrintDE,
	disk: ffPrintDisk,
	display: ffPrintDisplay,
	font: ffPrintFont,
	gpu: ffPrintGPU,
	host: ffPrintHost,
	icons: ffPrintIcons,
	kernel: ffPrintKernel,
	locale: ffPrintLocale,
	localip: ffPrintLocalIp,
	memory: ffPrintMemory,
	os: ffPrintOS,
	packages: ffPrintPackages,
	poweradapter: ffPrintPowerAdapter,
	separator: ffPrintSeparator,
	shell: ffPrintShell,
	swap: ffPrintSwap,
	terminal: ffPrintTerminal,
	terminalfont: ffPrintTerminalFont,
	theme: ffPrintTheme,
	title: ffPrintTitle,
	uptime: ffPrintUptime,
	wm: ffPrintWM,
	wmtheme: ffPrintWMTheme,
};
