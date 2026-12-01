// fastfetch 2.71.0 src/modules/sound/option.h
import type { FFModuleArgs } from '../../common/option';
import type { FFPercentageModuleConfig } from '../../common/percent';

export const FF_SOUND_TYPE_NONE = 0;
export const FF_SOUND_TYPE_MAIN = 1 << 0;
export const FF_SOUND_TYPE_ACTIVE = 1 << 1;
// soundType reports matched devices only; FF_SOUND_TYPE_NONE reports all
export interface FFSoundOptions { moduleArgs: FFModuleArgs; soundType: number; percent: FFPercentageModuleConfig }
