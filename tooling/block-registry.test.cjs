const assert = require('node:assert/strict');
const { test } = require('node:test');
const { BlockRegistry } = require(process.env.BLOCK_REGISTRY_TEST_MODULE);

const image = (size = 8192, readOnly = false) => {
	const data = new Uint8Array(size);
	return {
		name: '/home/user/test.img',
		size,
		readOnly,
		read: async (offset, length) => data.slice(offset, offset + length),
		write: async (offset, bytes) => { data.set(bytes, offset); },
		flush: async () => {},
	};
};

test('loop offsets, bounded partition views, EOF, stale references', async () => {
	const registry = new BlockRegistry();
	const backing = image();
	const disk = registry.attachLoop(backing, { offset: 512, size: 4096 });
	assert.equal(disk.path, '/dev/loop0');
	assert.equal(registry.attachLoop(image()).minor, 1);
	registry.setPartitions(disk.path, [{number: 1, offset: 1024, size: 1024}]);
	const part = registry.get('/dev/loop0p1');
	await part.write(512, Uint8Array.of(1, 2, 3));
	assert.deepEqual(await backing.read(2048, 3), Uint8Array.of(1, 2, 3));
	assert.equal((await part.read(1023, 20)).length, 1);
	assert.equal((await part.read(1024, 20)).length, 0);
	await assert.rejects(part.write(1023, Uint8Array.of(1, 2)), {code: 'EINVAL'});
	assert.throws(() => registry.setPartitions(disk.path, [{number: 1, offset: 0, size: 1024}, {number: 2, offset: 512, size: 1024}]), {code: 'EINVAL'});
	assert.equal(registry.get(part.info.path), part);
	const fd = registry.acquire(part.info.path);
	await assert.rejects(registry.detachLoop(disk.path), {code: 'EBUSY'});
	fd.release();
	fd.release();
	await registry.detachLoop(disk.path);
	await assert.rejects(part.read(0, 1), {code: 'ENOENT'});
	assert.equal(registry.attachLoop(image()).path, disk.path);
});

test('read-only and mount lifecycle', async () => {
	const registry = new BlockRegistry();
	const disk = registry.attachLoop(image());
	let closed = 0;
	registry.registerDriver({
		type: 'test',
		mount: async (device, options) => {
			assert.equal(device.info.readOnly, true);
			assert.equal(options[0], 'ro');
			await assert.rejects(device.write(0, Uint8Array.of(1)), {code: 'EROFS'});
			return {close: async () => { closed++; }};
		},
	});
	await assert.rejects(registry.mount(disk.path, '/mnt', 'missing'), {code: 'ENOSYS'});
	await registry.mount(disk.path, '/mnt/a b', 'test', ['ro', 'nosuid']);
	assert.equal(registry.procMounts(), '/dev/loop0 /mnt/a\\040b test ro,nosuid 0 0\n');
	assert.equal(registry.sysBlock()['/sys/block/loop0/size'], '16\n');
	assert.equal(registry.procPartitions(), 'major minor  #blocks  name\n\n   7        0          8 loop0\n');
	await assert.rejects(registry.detachLoop(disk.path), {code: 'EBUSY'});
	await registry.unmount('/mnt/a b');
	assert.equal(closed, 1);
	await registry.detachLoop(disk.path);
	const ro = registry.attachLoop(image(8192, true));
	await assert.rejects(registry.get(ro.path).write(0, Uint8Array.of(1)), {code: 'EROFS'});
});

test('pending detach blocks new opens', async () => {
	const registry = new BlockRegistry();
	let complete;
	const pending = new Promise((resolve) => { complete = resolve; });
	const disk = registry.attachLoop({...image(), flush: () => pending});
	const detach = registry.detachLoop(disk.path);
	assert.throws(() => registry.acquire(disk.path), {code: 'EBUSY'});
	complete();
	await detach;
});
