import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const {
	VibeDosDebugger,
	detectCpuMode,
	encodeModeFlags,
} = await import('./debugger.ts');
const { VibeDosMachine } = await import('./vibeDos.ts');

test('1. Zero-overhead disabled mode ignores all recording and breakpoints', () => {
	const dbg = new VibeDosDebugger({ enabled: false });
	let bpHit = false;
	dbg.addExecBreakpoint(0x7C00, () => { bpHit = true; });
	dbg.addPortBreakpoint(0x64, () => { bpHit = true; });
	dbg.addExceptionTrap(0x0E, () => { bpHit = true; });

	const hitExec = dbg.recordInstruction(
		1, 0x0000, 0x7C00, 0x7C00,
		1, 2, 3, 4, 5, 6, 7, 8,
		0x0202, 0x00000010, 0, 0,
		encodeModeFlags('RM', 0, 0x0202, false),
		[0x90], 1
	);
	const hitPort = dbg.recordPortRead(0x64, 0x00, 2);
	const hitExc = dbg.recordException(0x0E, 0x0002, 0xDEAD0000, 0x08, 0x1000, 3);
	dbg.recordModeTransition('RM', 'PM32', 4, 0x08, 0x1000, 0x11, 0);
	dbg.recordDiskIo('ata', 0x20, 0x80, 0, 1, 'read', 0, 5);

	assert.equal(hitExec, false);
	assert.equal(hitPort, false);
	assert.equal(hitExc, false);
	assert.equal(bpHit, false);
	assert.equal(dbg.traceCount, 0);
	assert.equal(dbg.traceTotal, 0);
	assert.equal(dbg.eventCount, 0);
	assert.equal(dbg.diskLogCount, 0);
	assert.equal(dbg.modeTransitionCount, 0);
	assert.equal(dbg.getTopPorts().length, 0);
});

test('2. Instruction trace ring buffer wrap-around preserves chronological order and fields', () => {
	const dbg = new VibeDosDebugger({ enabled: true, traceCapacity: 8 });

	for (let i = 0; i < 20; i++) {
		const modeFlags = encodeModeFlags('PM32', 0x11, 0x0202, true);
		dbg.recordInstruction(
			100 + i,
			0x0008,
			0x1000 + i * 4,
			0x1000 + i * 4,
			i,
			i + 1,
			i + 2,
			i + 3,
			0x7000 - i,
			0x7100,
			0x2000 + i,
			0x3000 + i,
			0x0246,
			0x00000011,
			0,
			0x10000,
			modeFlags,
			[0x89, 0xD8, i & 0xFF],
			3
		);
	}

	assert.equal(dbg.traceTotal, 20);
	assert.equal(dbg.traceCount, 8);

	const trace = dbg.getTrace();
	assert.equal(trace.length, 8);
	// Oldest retained entry is i = 12, newest is i = 19.
	for (let k = 0; k < 8; k++) {
		const expectedI = 12 + k;
		const entry = trace[k];
		assert.equal(entry.cycle, 100 + expectedI);
		assert.equal(entry.cs, 0x0008);
		assert.equal(entry.eip, 0x1000 + expectedI * 4);
		assert.equal(entry.eax, expectedI);
		assert.equal(entry.ecx, expectedI + 1);
		assert.equal(entry.edx, expectedI + 2);
		assert.equal(entry.ebx, expectedI + 3);
		assert.equal(entry.esp, 0x7000 - expectedI);
		assert.equal(entry.ebp, 0x7100);
		assert.equal(entry.esi, 0x2000 + expectedI);
		assert.equal(entry.edi, 0x3000 + expectedI);
		assert.equal(entry.eflags, 0x0246);
		assert.equal(entry.cr0, 0x00000011);
		assert.equal(entry.mode, 'PM32');
		assert.deepEqual(Array.from(entry.opcodeBytes), [0x89, 0xD8, expectedI & 0xFF]);
	}

	const tail3 = dbg.getTrace(3);
	assert.equal(tail3.length, 3);
	assert.equal(tail3[0].eax, 17);
	assert.equal(tail3[2].eax, 19);
});

test('3. Exception & interrupt log records hw_irq, sw_int, exception and wraps cleanly', () => {
	const dbg = new VibeDosDebugger({ enabled: true, eventCapacity: 4 });

	dbg.recordInterrupt(0x08, 'hw_irq', 0x0000, 0x7C10, 10);
	dbg.recordInterrupt(0x13, 'sw_int', 0x0000, 0x7C20, 20);
	dbg.recordException(0x0D, 0x0018, 0, 0x0008, 0x1000, 30);
	dbg.recordException(0x0E, 0x0002, 0xC0001234, 0x0008, 0x1004, 40);
	dbg.recordInterrupt(0x21, 'sw_int', 0x0100, 0x0200, 50);
	dbg.recordException(0x06, null, 0, 0x0008, 0x1008, 60);

	assert.equal(dbg.eventCount, 4);
	const events = dbg.getEvents();
	assert.equal(events.length, 4);
	assert.equal(events[0].vector, 0x0D);
	assert.equal(events[0].errorCode, 0x0018);
	assert.equal(events[0].type, 'exception');

	assert.equal(events[1].vector, 0x0E);
	assert.equal(events[1].cr2, 0xC0001234);
	assert.equal(events[1].errorCode, 0x0002);

	assert.equal(events[2].vector, 0x21);
	assert.equal(events[2].type, 'sw_int');
	assert.equal(events[2].errorCode, null);

	assert.equal(events[3].vector, 0x06);
	assert.equal(events[3].type, 'exception');
});

test('4. I/O port activity tracking and hot-port spin detector (>5000 consecutive polls)', () => {
	const spins = [];
	const dbg = new VibeDosDebugger({
		enabled: true,
		hotPortThreshold: 5000,
		onHotPortSpin: (ev) => spins.push(ev),
	});

	// Interleaved port access should NOT trigger hot-port spin.
	for (let i = 0; i < 3000; i++) {
		dbg.recordPortRead(0x64, 0x00, i * 2);
		dbg.recordPortWrite(0x80, i & 0xFF, i * 2 + 1);
	}
	assert.equal(spins.length, 0);

	// 5001 consecutive reads of port 0x1F7 (ATA status) MUST trigger spin detector.
	for (let i = 0; i < 5005; i++) {
		dbg.recordPortRead(0x1F7, 0x80, 10_000 + i);
	}
	assert.equal(spins.length, 1);
	assert.equal(spins[0].port, 0x1F7);
	assert.equal(spins[0].direction, 'read');
	assert.equal(spins[0].consecutiveCount, 5001);
	assert.equal(spins[0].lastValue, 0x80);

	const top = dbg.getTopPorts(3);
	assert.equal(top[0].port, 0x1F7);
	assert.equal(top[0].reads, 5005);
	assert.equal(top[1].port, 0x64);
	assert.equal(top[1].reads, 3000);
	assert.equal(top[2].port, 0x80);
	assert.equal(top[2].writes, 3000);
});

test('5. Mode transition log tracks RM -> PM16 -> PM32 -> Paged -> V86 -> LM64', () => {
	assert.equal(detectCpuMode(0x00000010, 0x0202, false, false), 'RM');
	assert.equal(detectCpuMode(0x00000011, 0x0202, false, false), 'PM16');
	assert.equal(detectCpuMode(0x00000011, 0x0202, true, false), 'PM32');
	assert.equal(detectCpuMode(0x80000011, 0x0202, true, false), 'Paged');
	assert.equal(detectCpuMode(0x80000011, 0x00020202, false, false), 'V86');
	assert.equal(detectCpuMode(0x80000011, 0x0202, true, true), 'LM64');

	const dbg = new VibeDosDebugger({ enabled: true });
	const seq = [
		{ mode: 'RM', cr0: 0x00000010, cr3: 0x00000000, cs: 0x0000, eip: 0x7C00 },
		{ mode: 'PM16', cr0: 0x00000011, cr3: 0x00000000, cs: 0x0008, eip: 0x0100 },
		{ mode: 'PM32', cr0: 0x00000011, cr3: 0x00000000, cs: 0x0008, eip: 0x100000 },
		{ mode: 'Paged', cr0: 0x80000011, cr3: 0x00010000, cs: 0x0008, eip: 0x80400000 },
		{ mode: 'V86', cr0: 0x80000011, cr3: 0x00010000, cs: 0xF000, eip: 0x0040 },
		{ mode: 'LM64', cr0: 0x80000011, cr3: 0x00020000, cs: 0x0010, eip: 0x00100000 },
	];

	for (let i = 0; i < seq.length; i++) {
		const s = seq[i];
		const flags = encodeModeFlags(s.mode, s.cr0, s.mode === 'V86' ? 0x20202 : 0x0202, s.mode === 'PM32' || s.mode === 'Paged' || s.mode === 'LM64');
		dbg.recordInstruction(
			(i + 1) * 100, s.cs, s.eip, s.eip,
			0, 0, 0, 0, 0, 0, 0, 0,
			0x0202, s.cr0, 0, s.cr3, flags
		);
	}

	const transitions = dbg.getModeTransitions();
	assert.equal(transitions.length, 5);
	assert.equal(`${transitions[0].fromMode}->${transitions[0].toMode}`, 'RM->PM16');
	assert.equal(`${transitions[1].fromMode}->${transitions[1].toMode}`, 'PM16->PM32');
	assert.equal(`${transitions[2].fromMode}->${transitions[2].toMode}`, 'PM32->Paged');
	assert.equal(transitions[2].cr3, 0x00010000);
	assert.equal(`${transitions[3].fromMode}->${transitions[3].toMode}`, 'Paged->V86');
	assert.equal(`${transitions[4].fromMode}->${transitions[4].toMode}`, 'V86->LM64');
	assert.equal(transitions[4].cr3, 0x00020000);
});

test('6. IDE / Disk sector log wraps at 256 entries and tracks totals', () => {
	const dbg = new VibeDosDebugger({ enabled: true });

	for (let i = 0; i < 300; i++) {
		if (i % 2 === 0) {
			dbg.recordDiskIo('int13', 0x42, 0x80, i * 8, 4, 'read', 0, i * 10);
		} else {
			dbg.recordDiskIo('ata', 0x30, 0x80, i * 8, 2, 'write', 0, i * 10);
		}
	}

	assert.equal(dbg.diskLogCount, 256);
	assert.equal(dbg.totalDiskOps, 300);
	assert.equal(dbg.totalSectorsRead, 150 * 4);
	assert.equal(dbg.totalSectorsWritten, 150 * 2);

	const log = dbg.getDiskLog();
	assert.equal(log.length, 256);
	assert.equal(log[0].lba, 44 * 8);
	assert.equal(log[0].source, 'int13');
	assert.equal(log[0].commandName, 'EXT_READ_LBA');
	assert.equal(log[255].lba, 299 * 8);
	assert.equal(log[255].source, 'ata');
	assert.equal(log[255].commandName, 'WRITE_SECTORS');
});

test('7. Breakpoints & watchpoints fire callbacks and support removal', () => {
	const dbg = new VibeDosDebugger({ enabled: true });
	const hits = [];

	const execBpId = dbg.addExecBreakpoint(0x00100020, (hit) => hits.push(`exec:${hit.linearAddr.toString(16)}`));
	const portBpId = dbg.addPortBreakpoint(0x3F8, (hit) => hits.push(`port:${hit.direction}:${hit.value}`), 'write');
	const excTrapId = dbg.addExceptionTrap(0x0E, (hit) => hits.push(`exc:${hit.event.vector}:${hit.event.cr2.toString(16)}`));

	// Non-matching accesses should not fire.
	assert.equal(dbg.checkExecBreakpoint(0x00100000, 0x08, 0x00100000, 1), false);
	assert.equal(dbg.recordPortRead(0x3F8, 0x41, 2), false);
	assert.equal(dbg.recordException(0x0D, 0, 0, 0x08, 0x1000, 3), false);
	assert.equal(hits.length, 0);

	// Matching accesses must fire.
	assert.equal(dbg.checkExecBreakpoint(0x00100020, 0x08, 0x00100020, 4), true);
	assert.equal(dbg.recordPortWrite(0x3F8, 0x42, 5), true);
	assert.equal(dbg.recordException(0x0E, 2, 0xCAFEBABE, 0x08, 0x1004, 6), true);

	assert.deepEqual(hits, ['exec:100020', 'port:write:66', 'exc:14:cafebabe']);
	assert.equal(dbg.breakpointHitCount, 3);

	// Removal stops further hits.
	assert.equal(dbg.removeExecBreakpoint(execBpId), true);
	assert.equal(dbg.removePortBreakpoint(portBpId), true);
	assert.equal(dbg.removeExceptionTrap(excTrapId), true);
	assert.equal(dbg.checkExecBreakpoint(0x00100020, 0x08, 0x00100020, 7), false);
	assert.equal(dbg.recordPortWrite(0x3F8, 0x43, 8), false);
	assert.equal(dbg.recordException(0x0E, 2, 0xCAFEBABE, 0x08, 0x1004, 9), false);
});

test('8. Automatic stall / spin-loop detector catches >500k insns in <64B range and resets on progress', () => {
	const stallReports = [];
	const dbg = new VibeDosDebugger({
		enabled: true,
		readCodeBytes: () => new Uint8Array([0xEC, 0xA8, 0x80, 0x75, 0xFB]),
		onStall: (r) => stallReports.push(r),
	});

	// Simulate disk progress every 100k insns: must NOT stall even at 600k insns in tight loop.
	for (let step = 0; step < 6; step++) {
		dbg.sampleBatchProgress({
			cycle: (step + 1) * 100_000,
			cs: 0x0008,
			eip: 0x804DB120 + (step % 4),
			linearPc: 0x804DB120 + (step % 4),
			eax: 0x80, ecx: 0, edx: 0x1F7, ebx: 0, esp: 0x80500000, ebp: 0, esi: 0, edi: 0,
			eflags: 0x0246, cr0: 0x80000011, cr2: 0x00000000, cr3: 0x00039000,
			mode: 'Paged', halted: false,
		}, 100_000);
		dbg.recordDiskIo('ata', 0x20, 0x80, step, 1, 'read', 0, (step + 1) * 100_000);
	}
	assert.equal(stallReports.length, 0);

	// Now spin with NO disk/video progress for 550k insns inside a 10-byte PC window.
	dbg.recordPortRead(0x1F7, 0x80, 700_000);
	dbg.recordException(0x0E, 0x0002, 0xFFDF0000, 0x0008, 0x804DB120, 700_001);
	for (let step = 0; step < 11; step++) {
		const pc = 0x804DB120 + (step % 5) * 2;
		dbg.sampleBatchProgress({
			cycle: 700_000 + (step + 1) * 50_000,
			cs: 0x0008,
			eip: pc,
			linearPc: pc,
			eax: 0x80, ecx: 0, edx: 0x1F7, ebx: 0, esp: 0x80500000, ebp: 0, esi: 0, edi: 0,
			eflags: 0x0246, cr0: 0x80000011, cr2: 0xFFDF0000, cr3: 0x00039000,
			mode: 'Paged', halted: false,
		}, 50_000);
	}

	assert.equal(stallReports.length, 1);
	const r = stallReports[0];
	assert.equal(r.cs, 0x0008);
	assert.equal(r.mode, 'Paged');
	assert.equal(r.cr0, 0x80000011);
	assert.equal(r.cr2, 0xFFDF0000);
	assert.equal(r.cr3, 0x00039000);
	assert.ok(r.insnCountInLoop >= 500_000);
	assert.ok(r.pcRangeMax - r.pcRangeMin < 64);
	assert.deepEqual(Array.from(r.codeBytes), [0xEC, 0xA8, 0x80, 0x75, 0xFB]);
	assert.equal(r.topPolledPorts[0].port, 0x1F7);
	assert.equal(r.recentExceptions[r.recentExceptions.length - 1].vector, 0x0E);
	assert.ok(r.recentDiskIo.length > 0);
});

test('9. formatReport() produces crisp copy-pasteable dump with all diagnostic sections', () => {
	const dbg = new VibeDosDebugger({
		enabled: true,
		stallInsnThreshold: 1000,
		readCodeBytes: () => new Uint8Array([0xF4, 0xEB, 0xFD]),
	});

	dbg.recordModeTransition('RM', 'PM32', 10, 0x0008, 0x00100000, 0x00000011, 0);
	dbg.recordDiskIo('int13', 0x02, 0x80, 0, 1, 'read', 0, 20);
	dbg.recordPortRead(0x64, 0x14, 30);
	dbg.recordException(0x0D, 0x0000, 0, 0x0008, 0x00100010, 40);
	dbg.recordInstruction(
		50, 0x0008, 0x00100010, 0x00100010,
		0x11223344, 0x55667788, 0x99AABBCC, 0xDDEEFF00,
		0x0007FFFC, 0x0007FF00, 0x00010000, 0x00020000,
		0x00000246, 0x00000011, 0, 0,
		encodeModeFlags('PM32', 0x11, 0x0246, true),
		[0xF4, 0xEB, 0xFD], 3
	);

	const report = dbg.formatReport({ title: 'Unit Test Dump' });
	assert.ok(report.includes('=== Unit Test Dump [ACTIVE] ==='));
	assert.ok(report.includes('EAX=11223344'));
	assert.ok(report.includes('CS:EIP=0008:00100010'));
	assert.ok(report.includes('Code:  [F4 EB FD]'));
	assert.ok(report.includes('-- Mode Transitions'));
	assert.ok(report.includes('RM -> PM32'));
	assert.ok(report.includes('-- Top I/O Ports'));
	assert.ok(report.includes('0x0064'));
	assert.ok(report.includes('-- Recent Exceptions & Interrupts'));
	assert.ok(report.includes('#GP'));
	assert.ok(report.includes('-- Recent Disk I/O'));
	assert.ok(report.includes('READ_CHS'));
	assert.ok(report.includes('-- Instruction Trace Tail'));
	// Enforce writing rule: no em dashes or en dashes in output.
	assert.equal(/[\u2013\u2014]/.test(report), false);
});

test('10. attachToMachine() instruments real VibeDosMachine without modifying core files', () => {
	const machine = new VibeDosMachine({ memoryMb: 4 });
	const dbg = new VibeDosDebugger({ enabled: true, traceCapacity: 32 });
	dbg.attachToMachine(machine, { tracePorts: true, traceInstructions: true });

	// Tiny real-mode program at 0000:0500:
	//   IN AL, 0x64   (E4 64)
	//   OUT 0x80, AL  (E6 80)
	//   NOP           (90)
	//   HLT           (F4)
	const code = [0xE4, 0x64, 0xE6, 0x80, 0x90, 0xF4];
	for (let i = 0; i < code.length; i++) {
		machine.memory.write8(0x0500 + i, code[i]);
	}
	machine.cpu.cs = 0x0000;
	machine.cpu.ip = 0x0500;
	machine.cpu.halted = false;

	const executed = machine.cpu.run(20);
	assert.ok(executed >= 4);
	assert.equal(machine.cpu.halted, true);
	assert.ok(dbg.traceCount >= 4);
	assert.equal(dbg.getPortStats(0x64)?.reads, 1);
	assert.equal(dbg.getPortStats(0x80)?.writes, 1);

	const report = dbg.formatReport();
	assert.ok(report.includes('0x0064'));
	assert.ok(report.includes('0x0080'));

	dbg.detachFromMachine();
});
