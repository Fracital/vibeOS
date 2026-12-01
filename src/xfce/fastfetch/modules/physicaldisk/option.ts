// fastfetch 2.71.0 src/modules/physicaldisk/option.h
import type { FFstrbuf } from '../../common/FFstrbuf';
import type { FFModuleArgs } from '../../common/option';
import type { FFColorRangeConfig } from '../gpu/temps';

export const FF_PHYSICALDISK_TYPE_NONE = 0;
// If none is set, it's unknown
export const FF_PHYSICALDISK_TYPE_HDD = 1 << 0;
export const FF_PHYSICALDISK_TYPE_SSD = 1 << 1;
export const FF_PHYSICALDISK_TYPE_VIRTUAL = 1 << 2;
export const FF_PHYSICALDISK_TYPE_FIXED = 1 << 3;
export const FF_PHYSICALDISK_TYPE_REMOVABLE = 1 << 4;
export const FF_PHYSICALDISK_TYPE_READWRITE = 1 << 5;
export const FF_PHYSICALDISK_TYPE_READONLY = 1 << 6;
export const FF_PHYSICALDISK_TYPE_UNUSED = 1 << 7;

export interface FFPhysicalDiskOptions { moduleArgs: FFModuleArgs; namePrefix: FFstrbuf; hideType: number; temp: boolean; tempConfig: FFColorRangeConfig }
