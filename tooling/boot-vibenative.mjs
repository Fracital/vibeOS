#!/usr/bin/env -S node --experimental-transform-types
// Boots vibe-kernel (rust/crates/vibe-kernel, built by its build.sh) headless and saves the
// serial log and a PNG of the framebuffer.
//
// Targets:
//   qemu-mb     QEMU -kernel kernel.bin (Multiboot 1, SeaBIOS)
//   qemu-bios   QEMU booting disk.img through the BIOS loader
//   qemu-uefi   QEMU with OVMF booting esp/EFI/BOOT/BOOTX64.EFI
//   vibedos     vibeDOS (src/dos/vibeDos.ts) in this process, booting disk.img from its HLE BIOS
//
// Usage:
//   node --experimental-transform-types tooling/boot-vibenative.mjs --target qemu-mb
//     [--smp 4] [--mem 512] [--append "test=pf"] [--keys "hello vibe"] [--wait 8]
//     [--max-insns 4000000000] [--build ~/.cache/vibenative-build/kernel] [--out <prefix>]
//
// Outputs <out>.serial.log and <out>.png (default <build>/<target>). The run stops once the
// kernel logs "ready:" (or an exception or panic), after typing --keys if given.
// One VM at a time on devbox: the script refuses to start when anon+shmem in the cgroup is
// over 65 GiB or the root filesystem has under 20 GiB free.

import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { registerHooks } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { deflateSync, crc32 } from 'node:zlib';

const args = parseArgs(process.argv.slice(2));
const build = resolve(args.build ?? join(homedir(), '.cache/vibenative-build/kernel'));
const target = args.target ?? 'qemu-mb';
const out = resolve(args.out ?? join(build, target));
const smp = Number(args.smp ?? 4);
const memMb = Number(args.mem ?? 512);
const waitS = Number(args.wait ?? 15);
const keys = args.keys ?? '';
const done = /^ready:|\*\*\* (EXCEPTION|KERNEL PANIC)/m;

function parseArgs(argv) {
	const o = {};
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (!a.startsWith('--')) continue;
		const k = a.slice(2);
		const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
		o[k.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v;
	}
	return o;
}

function checkResources() {
	const stat = readFileSync('/sys/fs/cgroup/memory.stat', 'utf8');
	const get = (k) => Number((stat.match(new RegExp(`^${k} (\\d+)`, 'm')) ?? [0, 0])[1]);
	const used = (get('anon') + get('shmem')) / 2 ** 30;
	const fs = statfsSync('/');
	const free = (fs.bavail * fs.bsize) / 2 ** 30;
	console.log(`resources: anon+shmem ${used.toFixed(1)} GiB, / free ${free.toFixed(1)} GiB`);
	if (used > 65) throw new Error('anon+shmem over 65 GiB: not starting a VM');
	if (free < 20) throw new Error('under 20 GiB free on /: not starting a VM');
}

function writePng(path, width, height, rgba) {
	const raw = Buffer.alloc((width * 4 + 1) * height);
	for (let y = 0; y < height; y++) {
		raw[y * (width * 4 + 1)] = 0;
		Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
	}
	const chunk = (type, data) => {
		const len = Buffer.alloc(4);
		len.writeUInt32BE(data.length);
		const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
		const crc = Buffer.alloc(4);
		crc.writeUInt32BE(crc32(td) >>> 0);
		return Buffer.concat([len, td, crc]);
	};
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8;
	ihdr[9] = 6;
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(
		path,
		Buffer.concat([
			Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
			chunk('IHDR', ihdr),
			chunk('IDAT', deflateSync(raw)),
			chunk('IEND', Buffer.alloc(0)),
		]),
	);
}

function ppmToPng(ppmPath, pngPath) {
	const b = readFileSync(ppmPath);
	// P6 header: magic, width, height, maxval, each followed by whitespace
	const fields = [];
	let i = 0;
	while (fields.length < 4) {
		while (/\s/.test(String.fromCharCode(b[i]))) i++;
		let s = '';
		while (!/\s/.test(String.fromCharCode(b[i]))) s += String.fromCharCode(b[i++]);
		fields.push(s);
	}
	i++;
	const w = Number(fields[1]);
	const h = Number(fields[2]);
	const rgba = new Uint8Array(w * h * 4);
	for (let p = 0; p < w * h; p++) {
		rgba[p * 4] = b[i + p * 3];
		rgba[p * 4 + 1] = b[i + p * 3 + 1];
		rgba[p * 4 + 2] = b[i + p * 3 + 2];
		rgba[p * 4 + 3] = 255;
	}
	writePng(pngPath, w, h, rgba);
	return { w, h };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// QEMU sendkey names for the characters --keys can type
function qemuKey(c) {
	if (/[a-z0-9]/.test(c)) return c;
	if (/[A-Z]/.test(c)) return `shift-${c.toLowerCase()}`;
	const map = { ' ': 'spc', '\n': 'ret', '-': 'minus', '=': 'equal', ',': 'comma', '.': 'dot', '/': 'slash', ';': 'semicolon', '!': 'shift-1', '?': 'shift-slash' };
	return map[c] ?? null;
}

// scan code set 1 make codes for the same characters (vibeDOS takes raw scan codes)
const SET1 = (() => {
	const m = {};
	const rows = [
		['1234567890-=', 0x02],
		['qwertyuiop', 0x10],
		['asdfghjkl;', 0x1e],
		['zxcvbnm,./', 0x2c],
	];
	for (const [s, base] of rows) [...s].forEach((c, i) => (m[c] = base + i));
	m[' '] = 0x39;
	m['\n'] = 0x1c;
	return m;
})();

async function runQemu() {
	const serialPath = `${out}.serial.log`;
	const monPath = `${out}.mon.sock`;
	const ppmPath = `${out}.ppm`;
	rmSync(serialPath, { force: true });
	rmSync(monPath, { force: true });
	const qargs = ['-m', `${memMb}M`, '-smp', String(smp), '-display', 'none', '-vga', 'std', '-serial', `file:${serialPath}`, '-monitor', `unix:${monPath},server,nowait`, '-no-reboot'];
	if (target === 'qemu-mb') {
		qargs.push('-kernel', join(build, 'kernel.bin'));
		if (args.append) qargs.push('-append', args.append);
	} else if (target === 'qemu-bios') {
		qargs.push('-drive', `file=${join(build, 'disk.img')},format=raw,if=ide,snapshot=on`);
	} else if (target === 'qemu-uefi') {
		const vars = join(build, 'OVMF_VARS.fd');
		copyFileSync('/usr/share/OVMF/OVMF_VARS_4M.fd', vars);
		qargs.push(
			'-machine', 'q35',
			'-drive', 'if=pflash,format=raw,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.fd',
			'-drive', `if=pflash,format=raw,file=${vars}`,
			'-drive', `if=virtio,format=raw,readonly=on,file=fat:${join(build, 'esp')}`,
			'-net', 'none',
		);
	}
	console.log(`qemu-system-x86_64 ${qargs.join(' ')}`);
	const t0 = performance.now();
	const q = spawn('/usr/bin/qemu-system-x86_64', qargs, { stdio: ['ignore', 'inherit', 'inherit'] });
	let exited = false;
	q.on('exit', () => (exited = true));
	let serial = '';
	let readyAt = null;
	while (!exited && performance.now() - t0 < waitS * 1000) {
		await sleep(100);
		serial = existsSync(serialPath) ? readFileSync(serialPath, 'utf8') : '';
		if (done.test(serial)) {
			readyAt = performance.now() - t0;
			break;
		}
	}
	let mon = null;
	if (!exited) {
		mon = createConnection(monPath);
		await new Promise((r) => mon.once('connect', r));
		const cmd = async (c) => {
			mon.write(`${c}\n`);
			await sleep(60);
		};
		if (keys) {
			await sleep(300);
			for (const c of keys) {
				const k = qemuKey(c);
				if (k) await cmd(`sendkey ${k}`);
			}
			await sleep(500);
		} else {
			await sleep(300);
		}
		await cmd(`screendump ${ppmPath}`);
		await sleep(700);
		await cmd('quit');
	}
	await new Promise((r) => (exited ? r() : q.once('exit', r)));
	serial = existsSync(serialPath) ? readFileSync(serialPath, 'utf8') : '';
	if (existsSync(ppmPath)) {
		const { w, h } = ppmToPng(ppmPath, `${out}.png`);
		rmSync(ppmPath);
		console.log(`framebuffer ${w}x${h} -> ${out}.png`);
	}
	rmSync(monPath, { force: true });
	return { serial, readyMs: readyAt };
}

async function runVibeDos() {
	registerHooks({
		resolve(specifier, context, next) {
			if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) return next(specifier + '.ts', context);
			return next(specifier, context);
		},
	});
	const { VibeDosMachine } = await import('../src/dos/vibeDos.ts');
	const disk = new Uint8Array(readFileSync(join(build, 'disk.img')));
	const machine = new VibeDosMachine({ memoryMb: memMb, cpuCount: smp, hdaBytes: disk });

	// the kernel logs to COM1 and, when port 0xE9 reads back 0xE9, to the Bochs debug port.
	// COM1 in vibeDOS is the serial mouse, so the log is taken from port 0xE9 here.
	let serial = '';
	let com1Bytes = 0;
	machine.memory.registerIoPortRange(0xe9, 0xe9, {
		in8: () => 0xe9,
		out8: (_p, v) => {
			serial += String.fromCharCode(v);
		},
	});
	const mouse = machine.serialMouse;
	const mouseOut = mouse.out8.bind(mouse);
	mouse.out8 = (p, v) => {
		if (p === 0x3f8) com1Bytes++;
		mouseOut(p, v);
	};

	if (!machine.bootDiskImage(disk, 0x80)) throw new Error('vibeDOS refused disk.img (no 0x55AA)');
	const maxInsns = Number(args.maxInsns ?? 4_000_000_000);
	const t0 = performance.now();
	let total = 0;
	let readyAt = null;
	let haltFrames = 0;
	let lastLen = 0;
	while (total < maxInsns && !machine.cpu.terminated && performance.now() - t0 < waitS * 1000) {
		const r = machine.stepFrame(200_000);
		total += r.executed;
		if (serial.length !== lastLen) {
			process.stdout.write(serial.slice(lastLen).replace(/\r/g, ''));
			lastLen = serial.length;
		}
		if (done.test(serial)) {
			readyAt = performance.now() - t0;
			break;
		}
		haltFrames = r.executed === 0 ? haltFrames + 1 : 0;
		if (haltFrames > 2000) {
			console.log('\n[vibedos] CPU halted with nothing pending; stopping');
			break;
		}
	}
	// let the idle loop draw the prompt, then type
	const settle = (n) => {
		for (let i = 0; i < n; i++) total += machine.stepFrame(200_000).executed;
	};
	settle(50);
	for (const c of keys) {
		const sc = SET1[c.toLowerCase()];
		if (sc == null) continue;
		machine.injectHardwareScancode(sc);
		settle(5);
		machine.injectHardwareScancode(sc | 0x80);
		settle(5);
	}
	settle(50);
	if (serial.length !== lastLen) process.stdout.write(serial.slice(lastLen).replace(/\r/g, ''));
	const ms = performance.now() - t0;
	console.log(`\n[vibedos] ${(total / 1e6).toFixed(1)}M instructions in ${(ms / 1000).toFixed(1)} s, COM1 THR writes ${com1Bytes}, cpu mode cr0=${(machine.cpu.cr0 >>> 0).toString(16)}`);
	const frame = machine.renderFrame();
	writePng(`${out}.png`, frame.width, frame.height, frame.rgba);
	console.log(`framebuffer ${frame.width}x${frame.height} -> ${out}.png`);
	return { serial, readyMs: readyAt };
}

checkResources();
mkdirSync(dirname(out), { recursive: true });
const res = target === 'vibedos' ? await runVibeDos() : await runQemu();
writeFileSync(`${out}.serial.log`, res.serial);
if (target !== 'vibedos') process.stdout.write(res.serial.replace(/\r/g, ''));
console.log(`\nserial log -> ${out}.serial.log`);
console.log(res.readyMs != null ? `kernel reached "ready:" (or a fault) after ${(res.readyMs / 1000).toFixed(2)} s` : 'kernel did not report ready within the time limit');
process.exit(res.readyMs != null ? 0 : 1);
