// fastfetch 2.71.0 src/modules/diskio/option.h
import type { FFstrbuf } from '../../common/FFstrbuf';
import type { FFModuleArgs } from '../../common/option';

export interface FFDiskIOOptions { moduleArgs: FFModuleArgs; namePrefix: FFstrbuf; waitTime: number; detectTotal: boolean }
