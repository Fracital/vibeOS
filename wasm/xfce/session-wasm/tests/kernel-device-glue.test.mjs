import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../proc/vibeos-kfd.js', import.meta.url), 'utf8');

test('C process glue overlays live loop devices without replacing local character devices', () => {
	const dev = { path: '/dev' };
	const nullNode = { mode: 0o20666 };
	const ptsNode = { mode: 0o40755 };
	const loop = { ino: 29, mode: 0o60660, rdev: 0x700 };
	const local = new Map([['null', nullNode], ['pts', ptsNode]]);
	const mounted = [];
	let present = true;
	class ErrnoError extends Error {
		constructor(errno) {
			super(String(errno));
			this.errno = errno;
		}
	}
	const FS = {
		ErrnoError,
		getPath: node => node.path,
		lookupNode: (_, name) => local.get(name),
		readdir: () => ['.', '..', ...local.keys()],
		mkdirTree: () => {},
		mount: (_, __, path) => mounted.push(path),
		statfsNode: () => ({}),
		read: () => 0,
		write: () => 0,
	};
	let library;
	const context = { FS, addToLibrary: value => { library = value; } };
	runInNewContext(source, context);
	const vk = context.VKFILES = library.$VKFILES;
	vk.collectOwn = () => [];
	vk.ask = (op, args) => {
		assert.equal(args.dir ?? args.ino, 18);
		if(op === vk.OP.READDIR)return { entries: present ? [['loop0', loop], ['loop0p1', loop], ['null', nullNode]] : [] };
		assert.equal(op, vk.OP.LOOKUP);
		if(!present)throw new ErrnoError(44);
		return loop;
	};
	vk.bind = (parent, name, attr) => ({ parent, name, ...attr });
	vk.setup([['/tmp', 17], ['/dev', 18]], new SharedArrayBuffer(4), null, [], ['/dev', 18]);
	assert.deepEqual(mounted, ['/tmp']);
	assert.equal(FS.lookupNode(dev, 'null'), nullNode);
	assert.equal(FS.lookupNode(dev, 'pts'), ptsNode);
	assert.equal(FS.lookupNode(dev, 'loop0').rdev, 0x700);
	assert.equal(FS.lookupNode(dev, 'loop0p1').mode & 0o170000, 0o060000);
	assert.deepEqual(Array.from(FS.readdir('/dev')), ['.', '..', 'null', 'pts', 'loop0', 'loop0p1']);
	present = false;
	assert.throws(() => FS.lookupNode(dev, 'loop0'), { errno: 44 });
	assert.deepEqual(Array.from(FS.readdir('/dev')), ['.', '..', 'null', 'pts']);
});
