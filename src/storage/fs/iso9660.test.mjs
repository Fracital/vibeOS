import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { Iso9660Filesystem, probeIso9660 } = await import('./iso9660.ts');
const { MemoryBlockDevice } = await import('./blockDevice.ts');
const { openFilesystem } = await import('./diskMountManager.ts');

let genisoimage = true;
try {
	execFileSync('genisoimage', ['-version'], { stdio: 'ignore' });
} catch {
	genisoimage = false;
}

// images made by genisoimage from one small tree: Rock Ridge (-R, which also relocates the
// directory 8 levels deep with CL and RE entries), Joliet (-J) and plain ISO 9660 names
const build = (flags) => {
	const dir = mkdtempSync(join(os.tmpdir(), 'iso-'));
	const tree = join(dir, 'tree');
	mkdirSync(join(tree, 'Boot/deep/a/b/c/d/e/f/g'), { recursive: true });
	writeFileSync(join(tree, 'Mixed Case Long Name.txt'), 'hello rock ridge\n');
	writeFileSync(join(tree, 'Boot/deep/a/b/c/d/e/f/g/leaf.txt'), 'x\n');
	execFileSync('genisoimage', ['-quiet', ...flags, '-V', 'TESTVOL', '-o', join(dir, 'out.iso'), tree], { stdio: 'ignore' });
	const bytes = new Uint8Array(readFileSync(join(dir, 'out.iso')));
	rmSync(dir, { recursive: true, force: true });
	return new MemoryBlockDevice(bytes);
};

test('Rock Ridge keeps case, long names and relocated deep directories', { skip: !genisoimage }, async () => {
	const dev = build(['-R', '-J']);
	assert.equal(await probeIso9660(dev), true);
	const fs = await Iso9660Filesystem.open(dev);
	assert.equal(fs.extension, 'rockridge');
	assert.equal(fs.label, 'TESTVOL');
	const root = await fs.readdir('/');
	assert.ok(root.includes('Mixed Case Long Name.txt'), root.join(','));
	assert.ok(root.includes('Boot'));
	// rr_moved stays visible, as in a Linux mount, but the entries moved into it are hidden
	if (root.includes('rr_moved')) assert.deepEqual(await fs.readdir('/rr_moved'), []);
	assert.equal(new TextDecoder().decode(await fs.readFile('/Mixed Case Long Name.txt')), 'hello rock ridge\n');
	assert.deepEqual(await fs.readdir('/Boot/deep/a/b/c/d/e/f/g'), ['leaf.txt']);
	const st = await fs.stat('/Mixed Case Long Name.txt');
	assert.equal(st.size, 17);
	assert.ok(st.mtimeMs > Date.UTC(2020, 0, 1));
	assert.equal(new TextDecoder().decode(await fs.readRange('/Mixed Case Long Name.txt', 6, 4)), 'rock');
});

test('Joliet names without Rock Ridge', { skip: !genisoimage }, async () => {
	const fs = await Iso9660Filesystem.open(build(['-J']));
	assert.equal(fs.extension, 'joliet');
	assert.ok((await fs.readdir('/')).includes('Mixed Case Long Name.txt'));
});

test('plain ISO 9660 names drop the version suffix, and detection finds the volume', { skip: !genisoimage }, async () => {
	const dev = build([]);
	const fs = await openFilesystem(dev);
	assert.equal(fs?.fsType, 'iso9660');
	const names = await fs.readdir('/');
	assert.ok(names.some((n) => /^MIXED_CA/.test(n) && !n.includes(';')), names.join(','));
});
