import type { ProcessManager } from '@nightnetwork/dusk';

type Handler = 'ignore' | 'default' | (() => void);
type Registration = { handler: Handler };
const managers = new WeakMap<ProcessManager, Map<number, Map<number, Registration>>>();

// SIGKILL and SIGSTOP are never catchable. An absent disposition is SIG_DFL.
export function registerProcessSignal(manager: ProcessManager, pid: number, signal: number, handler: Handler): () => void {
	if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isInteger(signal) || signal <= 0 || signal > 64 || signal === 9 || signal === 19)
		throw Error('EINVAL: signal disposition');
	let processes = managers.get(manager);
	if (!processes) managers.set(manager, (processes = new Map()));
	let signals = processes.get(pid);
	if (!signals) processes.set(pid, (signals = new Map()));
	const registration = { handler };
	signals.set(signal, registration);
	return () => {
		if (signals.get(signal) !== registration) return;
		signals.delete(signal);
		if (!signals.size && processes.get(pid) === signals) processes.delete(pid);
	};
}

export function dispatchProcessSignal(manager: ProcessManager, pid: number, signal: number): boolean {
	if (signal === 9 || signal === 19) return false;
	const handler = managers.get(manager)?.get(pid)?.get(signal)?.handler;
	if (!handler || handler === 'default') return false;
	if (typeof handler === 'function') handler();
	return true;
}

export function clearProcessSignals(manager: ProcessManager, pid: number): void {
	managers.get(manager)?.delete(pid);
}
