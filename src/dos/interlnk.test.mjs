import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { VibeDosMachine } = await import('./vibeDos.ts');
const { MemoryDosFs } = await import('./dosKernel.ts');
const { Interlnk, DosKernelServer, HostTreeFs, nodeHostBackend, buildShortNames } = await import('./interlnk.ts');

test('long host names get stable BASE~N.EXT aliases and 8.3 names pass through', () => {
	const m = buildShortNames(['README.TXT', 'Long File Name.txt', 'Long File Notes.txt', 'a.b.c']);
	assert.equal(m.get('README.TXT'), 'README.TXT');
	assert.equal(m.get('LONGFI~1.TXT'), 'Long File Name.txt');
	assert.equal(m.get('LONGFI~2.TXT'), 'Long File Notes.txt');
	assert.equal(m.get('AB~1.C'), 'a.b.c');
});

test('INTERLNK maps another VM drive and a host tree to client letters in the drive table', () => {
	const client = new VibeDosMachine({ memoryMb: 16 });
	const server = new VibeDosMachine({ memoryMb: 16 });
	const sfs = new MemoryDosFs();
	sfs.writeFile('HELLO.TXT', new TextEncoder().encode('hi'));
	server.mountDrive('C', sfs);

	const link = new Interlnk(client.dos, { driveCount: 2 });
	assert.deepEqual(link.letters, ['D', 'E']);
	link.connect(new DosKernelServer(server.dos));
	assert.deepEqual(link.redirections(), [{ client: 'D', server: 'C' }]);
	const r = client.dos.resolveDosPath('D:\\HELLO.TXT');
	assert.equal(new TextDecoder().decode(r.fs.readFile(r.relPath)), 'hi');
	assert.match(link.statusText(), /D:\s+equals\s+C:/);

	assert.equal(client.dos.runHostProgram('C:\\DOS\\INTERLNK.EXE', 'D:'), 0);
	assert.equal(client.dos.drives.has(3), false);

	const root = fs.mkdtempSync(join(tmpdir(), 'interlnk-'));
	try {
		fs.writeFileSync(join(root, 'Long Name Here.txt'), 'host');
		fs.mkdirSync(join(root, 'sub'));
		const hostFs = new HostTreeFs(nodeHostBackend(fs, root));
		link.connect({ name: 'host', drives: () => [{ letter: 'C', fs: hostFs }] });
		const h = client.dos.resolveDosPath('D:\\LONGNA~1.TXT');
		assert.equal(new TextDecoder().decode(h.fs.readFile(h.relPath)), 'host');
		const w = client.dos.resolveDosPath('D:\\SUB\\NEW.TXT');
		assert.equal(w.fs.writeFile(w.relPath, new Uint8Array([65])), true);
		assert.equal(fs.readFileSync(join(root, 'sub', 'NEW.TXT'), 'utf8'), 'A');
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});
