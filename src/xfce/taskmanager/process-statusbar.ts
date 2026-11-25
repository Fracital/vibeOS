// xfce4-taskmanager 1.6.0, src/process-statusbar.c, src/main.c collect_data.
// Release SHA-256: 29bdc7840ab8b9025f6c0e456a83a31090d1c9fd9e26b359baa4a4010cfb0b90.
// GPL-2.0-or-later; see COPYING.
// Pure formatting and colors for the view-side GtkLabel widgets.

import { formatSize, type SystemInfo } from './task-manager.ts';

export function statusbarLabels(info: SystemInfo, precision: boolean) {
	const memoryPercent = info.memoryTotal !== 0 ? info.memoryUsed * 100 / info.memoryTotal : 0;
	const swapPercent = info.swapTotal !== 0 ? info.swapUsed * 100 / info.swapTotal : 0;
	const memoryInfo = `${memoryPercent.toFixed(0)}% (${formatSize(info.memoryUsed)} / ${formatSize(info.memoryTotal)})`;
	const swapInfo = `${swapPercent.toFixed(0)}% (${formatSize(info.swapUsed)} / ${formatSize(info.swapTotal)})`;
	return {
		cpu: `CPU: ${info.cpu.toFixed(precision ? 2 : 0)}%`,
		processes: `Processes: ${info.numProcesses}`,
		memory: `Memory: ${memoryInfo}`,
		swap: `Swap: ${swapInfo}`,
		showSwap: info.swapTotal > 0,
		memoryPercent,
		swapPercent,
	};
}

export const statusbarColors = {
	light: { cpu: '#ff6e00', memory: '#cb386c', swap: '#75324d' },
	dark: { cpu: '#0091ff', memory: '#34c793', swap: '#8acdb2' },
};
