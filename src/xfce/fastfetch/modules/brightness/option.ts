// fastfetch 2.71.0 src/modules/brightness/option.h
import type { FFModuleArgs } from '../../common/option';
import type { FFPercentageModuleConfig } from '../../common/percent';

export interface FFBrightnessOptions { moduleArgs: FFModuleArgs; ddcciSleep: number; percent: FFPercentageModuleConfig; compact: boolean }
