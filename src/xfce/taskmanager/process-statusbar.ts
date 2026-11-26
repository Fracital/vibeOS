// xfce4-taskmanager 1.6.0, src/process-statusbar.c, src/main.c collect_data.
// Release SHA-256: 29bdc7840ab8b9025f6c0e456a83a31090d1c9fd9e26b359baa4a4010cfb0b90.
// GPL-2.0-or-later; see COPYING.
// Pure formatting and colors for the view-side GtkLabel widgets.

import { floatPercent, roundedFloat } from './float-format.ts';
import { formatSize, type SystemInfo } from './task-manager.ts';

export function statusbarLabels(info: SystemInfo, precision: boolean) {
	const memoryPercent = floatPercent(info.memoryUsed,info.memoryTotal);
	const swapPercent = floatPercent(info.swapUsed,info.swapTotal);
	const memoryInfo = `${roundedFloat(memoryPercent,false)}% (${formatSize(info.memoryUsed)} / ${formatSize(info.memoryTotal)})`;
	const swapInfo = `${roundedFloat(swapPercent,false)}% (${formatSize(info.swapUsed)} / ${formatSize(info.swapTotal)})`;
	return {
		cpu: `CPU: ${roundedFloat(info.cpu,precision)}%`,
		cpuTooltip: `CPU: ${roundedFloat(info.cpu,false)}%`,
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
