// fastfetch 2.71.0 src/modules/dns/option.h
import type { FFModuleArgs } from '../../common/option';

export const FF_DNS_TYPE_IPV4_BIT = 1;
export const FF_DNS_TYPE_IPV6_BIT = 2;
export const FF_DNS_TYPE_BOTH = FF_DNS_TYPE_IPV4_BIT | FF_DNS_TYPE_IPV6_BIT;
export interface FFDNSOptions { moduleArgs: FFModuleArgs; showType: number }
