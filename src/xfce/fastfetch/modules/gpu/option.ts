// fastfetch 2.71.0 src/modules/gpu/option.h
import type { FFModuleArgs } from '../../common/option';
import type { FFPercentageModuleConfig } from '../../common/percent';
import type { FFColorRangeConfig } from './temps';

export enum FFGPUType { NONE = 0, UNKNOWN = 1, INTEGRATED = 2, DISCRETE = 3 }
export enum FFGPUDetectionMethod { AUTO = 0, PCI = 1, VULKAN = 2, OPENCL = 3, EGL_EXT = 4, OPENGL = 5 }

export interface FFGPUOptions {
	moduleArgs: FFModuleArgs;
	hideType: FFGPUType;
	detectionMethod: FFGPUDetectionMethod;
	temp: boolean;
	driverSpecific: boolean;
	tempConfig: FFColorRangeConfig;
	percent: FFPercentageModuleConfig;
}
