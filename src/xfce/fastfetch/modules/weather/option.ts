// fastfetch 2.71.0 src/modules/weather/option.h
import type { FFstrbuf } from '../../common/FFstrbuf';
import type { FFModuleArgs } from '../../common/option';

export interface FFWeatherOptions { moduleArgs: FFModuleArgs; location: FFstrbuf; outputFormat: FFstrbuf; timeout: number }
