import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { VibeDosMachine, VIBEOS_HOST_LAUNCH_PORT } = await import('./vibeDos.ts');
const { buildDosComLauncher, buildWin32ExeLauncher } = await import('./hostLaunchStub.ts');

test('16-bit DOS .COM launcher emits host-launch-app over I/O port 0x51A', () => {
	const launched = [];
	const m = new VibeDosMachine({
		memoryMb: 16,
		onHostLaunchApp: (appId) => launched.push(appId),
	});
	assert.equal(m.memory.in8(VIBEOS_HOST_LAUNCH_PORT), 0x56);

	const com = buildDosComLauncher('claude');
	assert.ok(com.length < 32, `expected tiny .COM, got ${com.length} bytes`);

	// Load .COM at 0x1000:0x0100 and run until INT 20h terminates it.
	const seg = 0x1000;
	const base = seg << 4;
	m.memory.ram.set(com, base + 0x100);
	m.cpu.cs = seg;
	m.cpu.ds = seg;
	m.cpu.es = seg;
	m.cpu.ss = seg;
	m.cpu.sp = 0xFFFE;
	m.cpu.ip = 0x0100;

	// Place an IRET / HLT handler for INT 20h at 0x0000:0x0500
	m.memory.ram[0x500] = 0xF4; // HLT
	m.memory.write16(0x20 * 4, 0x0500);
	m.memory.write16(0x20 * 4 + 2, 0x0000);

	for (let i = 0; i < 200 && !m.cpu.halted; i++) {
		m.cpu.step();
	}

	assert.deepEqual(launched, ['claude']);
	assert.deepEqual(m.takeHostLaunches(), ['claude']);
	assert.deepEqual(m.takeHostLaunches(), []);
});

test('ring-3-safe CPUID leaf 0x40000099 emits host-launch-app', () => {
	const launched = [];
	const m = new VibeDosMachine({
		memoryMb: 16,
		onHostLaunchApp: (appId) => launched.push(appId),
	});

	const exe = buildWin32ExeLauncher('vapp-audacity');
	assert.equal(exe.length, 1024);
	assert.equal(exe[0], 0x4d); // 'M'
	assert.equal(exe[1], 0x5a); // 'Z'
	assert.equal(exe[0x80], 0x50); // 'P'
	assert.equal(exe[0x81], 0x45); // 'E'

	// Stream "vapp-audacity\0" via CPUID 0x40000099
	for (const ch of 'vapp-audacity\0') {
		const res = m.cpu.onHostLaunchCpuid(ch.charCodeAt(0));
		assert.equal(res.eax, 0x56494245);
	}

	assert.deepEqual(launched, ['vapp-audacity']);
	assert.deepEqual(m.takeHostLaunches(), ['vapp-audacity']);
});
