// fastfetch 2.71.0 src/modules/netio/option.h
import type { FFstrbuf } from '../../common/FFstrbuf';
import type { FFModuleArgs } from '../../common/option';

export interface FFNetIOOptions { moduleArgs: FFModuleArgs; namePrefix: FFstrbuf; waitTime: number; defaultRouteOnly: boolean; detectTotal: boolean }
