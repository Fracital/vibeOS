// fastfetch 2.71.0 src/modules/top/option.h
import type { FFModuleArgs } from '../../common/option';
import type { FFPercentageModuleConfig } from '../../common/percent';

export const FF_TOP_TYPE_CPU = 1 << 0;
export const FF_TOP_TYPE_MEMORY = 1 << 1;
export const FF_TOP_TYPE_DISK_READ = 1 << 2;
export const FF_TOP_TYPE_DISK_WRITE = 1 << 3;
export const FF_TOP_TYPE_START_TIME = 1 << 4;
export const FF_TOP_TYPE_THREADS = 1 << 5;
export const FF_TOP_TYPE_DISK = FF_TOP_TYPE_DISK_READ | FF_TOP_TYPE_DISK_WRITE;

export interface FFTopOptions {
	moduleArgs: FFModuleArgs;
	sort: number;
	showTypes: number; // bitfields
	nProcesses: number;
	waitTime: number;
	percent: FFPercentageModuleConfig;
	compact: boolean;
}
