// fastfetch 2.71.0 src/modules/publicip/option.h
import type { FFstrbuf } from '../../common/FFstrbuf';
import type { FFModuleArgs } from '../../common/option';

export interface FFPublicIPOptions { moduleArgs: FFModuleArgs; url: FFstrbuf; timeout: number; ipv6: boolean }
