// BusyBox 1.37.0, libbb/signals.c (GPL-2.0-or-later).
// Copyright (C) 2006 Rob Landley, (C) 2006 Denis Vlasenko.
// All of it ported in order.

import * as L from '../runtime/libc.ts';
import * as SIG from '../runtime/signal.ts';

export const sig = { bb_got_signal: 0 };

export function record_signo(signo: number): void {
	sig.bb_got_signal = signo;
}

export function sigaction_set(signum: number, act: SIG.Sigaction): number {
	return L.sigaction(signum, act, null);
}

export function sigprocmask_allsigs(how: number): number {
	return L.sigprocmask(how, SIG.sigfillset(), null);
}

export function sigprocmask2(how: number, set: { set: SIG.Sigset }): number {
	return L.sigprocmask(how, set.set, set);
}

export function bb_signals(sigs: number, f: SIG.Handler): void {
	let sig_no = 0;
	let bit = 1;
	while (sigs) {
		if (sigs & bit) {
			sigs -= bit;
			L.signal(sig_no, f);
		}
		sig_no++;
		bit = (bit << 1) >>> 0;
	}
}

export function bb_signals_norestart(sigs: number, f: SIG.Handler): void {
	let sig_no = 0;
	let bit = 1;
	const sa: SIG.Sigaction = { handler: f, flags: 0, mask: 0n };
	while (sigs) {
		if (sigs & bit) {
			sigs -= bit;
			sigaction_set(sig_no, sa);
		}
		sig_no++;
		bit = (bit << 1) >>> 0;
	}
}

export function sig_block(s: number): void {
	L.sigprocmask(SIG.SIG_BLOCK, SIG.sigaddset(0n, s), null);
}

export function sig_unblock(s: number): void {
	L.sigprocmask(SIG.SIG_UNBLOCK, SIG.sigaddset(0n, s), null);
}

export function wait_for_any_sig(): void {
	L.sigsuspend(0n);
}

export function kill_myself_with_sig(s: number): never {
	L.signal(s, SIG.SIG_DFL);
	sig_unblock(s);
	L.raise(s);
	return L._exit(s | 128);
}

export function signal_SA_RESTART_empty_mask(s: number, handler: SIG.Handler): void {
	sigaction_set(s, { handler, flags: SIG.SA_RESTART, mask: 0n });
}

export function signal_no_SA_RESTART_empty_mask(s: number, handler: SIG.Handler): void {
	sigaction_set(s, { handler, flags: 0, mask: 0n });
}
