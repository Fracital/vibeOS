// BusyBox 1.37.0, libbb/duration.c (GPL-2.0-or-later).
// Copyright (C) 2018 Denys Vlasenko. FLOAT_DURATION is disabled.
import { xatou_range_sfx, type SuffixMult } from './xatonum.ts';

const duration_suffixes: SuffixMult[] = [
	{suffix: 's', mult: 1}, {suffix: 'm', mult: 60},
	{suffix: 'h', mult: 3600}, {suffix: 'd', mult: 86400},
];

export function parse_duration_str(str: string): number {
	return xatou_range_sfx(str, 0, 0xffffffff, duration_suffixes);
}
