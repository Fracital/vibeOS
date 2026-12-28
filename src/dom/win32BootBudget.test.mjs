import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import test from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z0-9]+$/i.test(specifier) && context.parentURL?.startsWith('file:')) {
			const candidate = path.resolve(path.dirname(new URL(context.parentURL).pathname), specifier + '.ts');
			if (fs.existsSync(candidate)) {
				return next(specifier + '.ts', context);
			}
		}
		return next(specifier, context);
	},
});

const { NtKernel } = await import('../nt/ntoskrnl.ts');
const {
	getInteractiveBootConfig,
	INTERACTIVE_BOOT_MAX_INSNS_PER_FRAME,
	INTERACTIVE_BOOT_MAX_WALL_MS,
	INTERACTIVE_SPLASH_MAX_WALL_MS,
	INTERACTIVE_STEADY_MAX_WALL_MS,
	LARGE_PE_IMAGE_BYTES,
	X86HleKernel,
} = await import('../nt/x86hle/runner.ts');

function createEmptyMemoryFs() {
	const dirs = new Set(['/']);
	return {
		async readFile() {
			throw new Error('ENOENT');
		},
		async writeFile() {},
		async readFileBytes() {
			throw new Error('ENOENT');
		},
		async writeFileBytes() {},
		async readdir() {
			return [];
		},
		async mkdir(p) {
			dirs.add(p);
		},
		async stat(p) {
			if (dirs.has(p)) return { isDirectory: true, size: 0, mtimeMs: 0 };
			throw new Error('ENOENT');
		},
		async exists(p) {
			return dirs.has(p);
		},
		async rm() {},
		async rename() {},
	};
}

test('getInteractiveBootConfig enables eager JIT and >=100ms pre-window boot budget for large PE32 bundles', () => {
	// RobloxStudioBeta.exe is 94,935,168 bytes; aot-first (hotThreshold=64) + 14ms cap starves boot.
	const studio = getInteractiveBootConfig(94_935_168);
	assert.equal(studio.jitTiering, 'eager');
	assert.ok(
		studio.bootMaxWallMs >= 100,
		`Expected bootMaxWallMs >= 100 so runner.ts effectiveMaxInsns startup boost activates, got ${studio.bootMaxWallMs}`,
	);
	assert.equal(studio.bootMaxWallMs, INTERACTIVE_BOOT_MAX_WALL_MS);
	assert.ok(
		studio.bootMaxInstructionsPerFrame >= 20_000_000,
		`Expected bootMaxInstructionsPerFrame >= 20_000_000, got ${studio.bootMaxInstructionsPerFrame}`,
	);
	assert.equal(studio.bootMaxInstructionsPerFrame, INTERACTIVE_BOOT_MAX_INSNS_PER_FRAME);
	assert.equal(studio.maxWallMs, INTERACTIVE_STEADY_MAX_WALL_MS);
	assert.equal(studio.maxWallMs, 14);

	// Small binaries keep aot-first and the 14ms interactive frame cap.
	const small = getInteractiveBootConfig(LARGE_PE_IMAGE_BYTES - 1);
	assert.equal(small.jitTiering, 'aot-first');
	assert.equal(small.bootMaxWallMs, 14);
	assert.equal(small.maxWallMs, 14);
});

test('openBundledWin32App wires getInteractiveBootConfig into kernel creation and stepLoop', () => {
	const runnerSrc = fs.readFileSync(new URL('./win32Runner.ts', import.meta.url), 'utf8');
	assert.match(runnerSrc, /const bootConfig = getInteractiveBootConfig\(exeBytes\.byteLength\);/);
	assert.match(runnerSrc, /jitTiering:\s*bootConfig\.jitTiering,/);
	assert.match(runnerSrc, /bootMaxInstructionsPerFrame:\s*bootConfig\.bootMaxInstructionsPerFrame,/);
	assert.match(runnerSrc, /bootMaxWallMs:\s*bootConfig\.bootMaxWallMs,/);
	assert.doesNotMatch(runnerSrc, /bootMaxInstructionsPerFrame:\s*250_000,/);
	assert.doesNotMatch(runnerSrc, /bootMaxWallMs:\s*8,/);
});

test('X86HleKernel.stepLoop uses boot budget until a visible non-empty top-level window appears', async () => {
	const hle = new X86HleKernel({ kernel: new NtKernel(createEmptyMemoryFs()), jitTiering: 'eager' });
	const calls = [];
	let currentWindows = [
		// Hidden 0x0 Qt helper window must not end the boot phase.
		{ visible: false, parentHwnd: 0, width: 0, height: 0 },
	];
	hle.win32.getAllWindows = () => currentWindows;
	hle.getNextIdleDelayMs = () => -1;
	let loopHandle;
	await new Promise((resolve) => {
		hle.runFrame = async (maxInsns, maxWallMs) => {
			calls.push({ maxInsns, maxWallMs });
			if (calls.length === 1) {
				// Simulate splash window creation (600x300 visible top-level).
				currentWindows = [...currentWindows, { visible: true, parentHwnd: 0, width: 600, height: 300 }];
			} else if (calls.length === 2) {
				loopHandle?.stop();
				resolve();
			}
			return { steps: 1, instructions: calls.length, exited: false, exitCode: 0, halted: false, dirtyWindows: [] };
		};
		loopHandle = hle.stepLoop({
			maxInstructionsPerFrame: 8_000_000,
			maxWallMs: 14,
			bootMaxInstructionsPerFrame: 20_000_000,
			bootMaxWallMs: 250,
			frameIntervalMs: 16,
		});
	});
	hle.dispose();

	assert.equal(calls.length, 2);
	assert.deepEqual(calls[0], { maxInsns: 20_000_000, maxWallMs: 250 });
	assert.deepEqual(calls[1], { maxInsns: 8_000_000, maxWallMs: 14 });
});

test('X86HleKernel.stepLoop keeps boosted splash budget on large PE32 images until a main window opens', async () => {
	const hle = new X86HleKernel({ kernel: new NtKernel(createEmptyMemoryFs()), jitTiering: 'eager' });
	hle.loadedImage = { sizeOfImage: 95 * 1024 * 1024 };
	const calls = [];
	let currentWindows = [];
	hle.win32.getAllWindows = () => currentWindows;
	hle.getNextIdleDelayMs = () => -1;
	let loopHandle;
	await new Promise((resolve) => {
		hle.runFrame = async (maxInsns, maxWallMs) => {
			calls.push({ maxInsns, maxWallMs });
			if (calls.length === 1) {
				// Splash window (600x300) must stay in boosted splash phase on large images.
				currentWindows = [{ visible: true, parentHwnd: 0, width: 600, height: 300 }];
			} else if (calls.length === 2) {
				// Main IDE / Login window (> 640x360) transitions to steady 14ms rAF budget.
				currentWindows = [...currentWindows, { visible: true, parentHwnd: 0, width: 800, height: 600 }];
			} else if (calls.length === 3) {
				loopHandle?.stop();
				resolve();
			}
			return { steps: 1, instructions: calls.length, exited: false, exitCode: 0, halted: false, dirtyWindows: [] };
		};
		loopHandle = hle.stepLoop({
			maxInstructionsPerFrame: 8_000_000,
			maxWallMs: 14,
			bootMaxInstructionsPerFrame: 20_000_000,
			bootMaxWallMs: 250,
			frameIntervalMs: 16,
		});
	});
	hle.dispose();

	assert.equal(calls.length, 3);
	assert.deepEqual(calls[0], { maxInsns: 20_000_000, maxWallMs: INTERACTIVE_BOOT_MAX_WALL_MS });
	assert.deepEqual(calls[1], { maxInsns: 20_000_000, maxWallMs: INTERACTIVE_SPLASH_MAX_WALL_MS });
	assert.deepEqual(calls[2], { maxInsns: 8_000_000, maxWallMs: INTERACTIVE_STEADY_MAX_WALL_MS });
});
