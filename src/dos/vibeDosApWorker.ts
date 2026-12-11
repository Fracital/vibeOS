// Dedicated SMP Application Processor (AP) Web Worker for vibeDOS.
// Each AP (vCPU 1..N-1) runs on its own OS thread sharing guest RAM via SharedArrayBuffer,
// sleeping with zero CPU usage via Atomics.wait until woken by BSP INIT-SIPI-SIPI or IPI.

import { LocalApic } from './apic';
import { Cpu16 } from './cpu16';
import { DosMemory } from './memory';

export const SMP_AP_MAILBOX_INTS = 16;

export const AP_SLOT_STATE = 0; // 0 = halted/sleeping, 1 = running, 2 = stopped
export const AP_SLOT_CMD = 1; // 0 = none, 1 = INIT, 2 = SIPI, 3 = FIXED IPI, 4 = STOP
export const AP_SLOT_VECTOR = 2; // SIPI startup page vector or fixed interrupt vector
export const AP_SLOT_SEQ = 3; // Monotonic command sequence woken by Atomics.notify
export const AP_SLOT_CYCLES_LO = 4;
export const AP_SLOT_CYCLES_HI = 5;

export const AP_CMD_NONE = 0;
export const AP_CMD_INIT = 1;
export const AP_CMD_SIPI = 2;
export const AP_CMD_FIXED = 3;
export const AP_CMD_STOP = 4;

// guest time runs at the HltIdleWarper rate of 100 MHz, so a LAPIC deadline in cycles maps to wall ms
const AP_CYCLES_PER_MS = 100_000;
const AP_MAX_TIMER_SLEEP_MS = 1000;

function apHaltIfSet(cpu: Cpu16): boolean {
	return cpu.isLongMode64() ? (cpu.x64.rflags & 0x200n) !== 0n : (cpu.eflags & 0x200) !== 0;
}

export interface ApWorkerInitMessage {
	type: 'init-ap';
	apicId: number;
	cpuCount: number;
	memoryBuffer: SharedArrayBuffer;
	mailboxBuffer: SharedArrayBuffer;
	mailboxOffsetInts: number;
}

export interface ApWorkerStopMessage {
	type: 'stop-ap';
}

export type ApWorkerInMessage = ApWorkerInitMessage | ApWorkerStopMessage;

export function createApCpuOnSharedRam(
	memoryBuffer: SharedArrayBuffer,
	apicId: number,
	cpuCount: number,
): { memory: DosMemory; apic: LocalApic; cpu: Cpu16 } {
	// the BSP is already running a guest (often one restored from a snapshot) in this RAM
	const memory = new DosMemory({ buffer: memoryBuffer, attachExisting: true });
	const apic = new LocalApic(apicId);
	apic.attachToMemory(memory);
	const cpu = new Cpu16(memory, { isAp: true });
	cpu.apicId = apicId;
	cpu.cpuCount = cpuCount;
	cpu.localApic = apic;
	cpu.halted = true;
	return { memory, apic, cpu };
}

export function applyApMailboxCommand(
	cpu: Cpu16,
	apic: LocalApic,
	mailbox: Int32Array,
	base: number,
	apicId: number,
	cpuCount: number,
): boolean {
	const cmd = Atomics.exchange(mailbox, base + AP_SLOT_CMD, AP_CMD_NONE);
	if (cmd === AP_CMD_NONE) return true;
	const vector = Atomics.load(mailbox, base + AP_SLOT_VECTOR) & 0xFF;

	if (cmd === AP_CMD_STOP) {
		cpu.halted = true;
		cpu.terminated = true;
		Atomics.store(mailbox, base + AP_SLOT_STATE, 2);
		return false;
	}

	if (cmd === AP_CMD_INIT) {
		cpu.reset();
		apic.reset();
		cpu.apicId = apicId;
		cpu.cpuCount = cpuCount;
		cpu.halted = true;
		Atomics.store(mailbox, base + AP_SLOT_STATE, 0);
		return true;
	}

	if (cmd === AP_CMD_SIPI) {
		cpu.reset();
		cpu.apicId = apicId;
		cpu.cpuCount = cpuCount;
		cpu.cs = ((vector & 0xFF) << 8) & 0xFFFF;
		cpu.ip = 0;
		cpu.halted = false;
		Atomics.store(mailbox, base + AP_SLOT_STATE, 1);
		return true;
	}

	if (cmd === AP_CMD_FIXED) {
		apic.raiseVector(vector, false);
		cpu.halted = false;
		Atomics.store(mailbox, base + AP_SLOT_STATE, 1);
		return true;
	}

	return true;
}

const isWorkerScope =
	typeof globalThis !== 'undefined' &&
	typeof (globalThis as { postMessage?: unknown }).postMessage === 'function' &&
	typeof (globalThis as { document?: unknown }).document === 'undefined';

if (isWorkerScope) {
	const scope = globalThis as unknown as {
		onmessage: ((ev: { data: ApWorkerInMessage }) => void) | null;
		close?: () => void;
	};

	let running = false;

	scope.onmessage = (ev: { data: ApWorkerInMessage }) => {
		const msg = ev.data;
		if (!msg || typeof msg !== 'object') return;
		if (msg.type === 'stop-ap') {
			running = false;
			scope.close?.();
			return;
		}
		if (msg.type !== 'init-ap' || running) return;
		running = true;

		const { apicId, cpuCount, memoryBuffer, mailboxBuffer, mailboxOffsetInts } = msg;
		const mailbox = new Int32Array(mailboxBuffer);
		const base = mailboxOffsetInts;
		const { apic, cpu } = createApCpuOnSharedRam(memoryBuffer, apicId, cpuCount);
		let lastSeq = Atomics.load(mailbox, base + AP_SLOT_SEQ);

		Atomics.store(mailbox, base + AP_SLOT_STATE, 0);

		const stepLoop = (): void => {
			while (running) {
				const seq = Atomics.load(mailbox, base + AP_SLOT_SEQ);
				if (seq !== lastSeq) {
					lastSeq = seq;
					if (!applyApMailboxCommand(cpu, apic, mailbox, base, apicId, cpuCount)) {
						running = false;
						break;
					}
				}

				if (cpu.halted || cpu.terminated) {
					Atomics.store(mailbox, base + AP_SLOT_STATE, cpu.terminated ? 2 : 0);
					const ifSet = !cpu.terminated && apHaltIfSet(cpu);
					if (ifSet && apic.hasPendingInterrupt()) {
						cpu.halted = false;
						continue;
					}

					// an idle AP (HLT with nothing pending, or wait-for-SIPI) used to wake every 16 ms
					// to poll; it now sleeps until the BSP's notify, or until its own LAPIC timer is due
					// when IF=1, since nothing else can end the HLT
					const deadline = ifSet ? apic.getNextTimerDeadlineCycles() : null;
					if (deadline === null) {
						Atomics.wait(mailbox, base + AP_SLOT_SEQ, lastSeq);
						continue;
					}
					const t0 = performance.now();
					const ms = Math.min(AP_MAX_TIMER_SLEEP_MS, Math.max(0, deadline / AP_CYCLES_PER_MS));
					if (ms >= 0.05) Atomics.wait(mailbox, base + AP_SLOT_SEQ, lastSeq, ms);
					const slept = Math.max(1, Math.round((performance.now() - t0) * AP_CYCLES_PER_MS));
					apic.tick(Math.min(slept, deadline));
					cpu.cycles += slept;
					if (apic.hasPendingInterrupt()) cpu.halted = false;
					continue;
				}

				const executed = cpu.run(20_000);
				apic.tick(executed > 0 ? executed : 100);
				Atomics.store(mailbox, base + AP_SLOT_CYCLES_LO, cpu.cycles | 0);
				Atomics.store(mailbox, base + AP_SLOT_CYCLES_HI, Math.floor(cpu.cycles / 0x100000000) | 0);
				if (cpu.halted) {
					Atomics.store(mailbox, base + AP_SLOT_STATE, 0);
				}
			}
			scope.close?.();
		};

		// Defer blocking Atomics.wait loop by one tick so initial worker handshake settles.
		setTimeout(stepLoop, 0);
	};
}
