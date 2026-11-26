const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { BlockRegistry } = require(process.env.BLOCK_REGISTRY_TEST_MODULE);
const { probePartitionTable, rescanPartitions } = require(process.env.BLOCK_PARTITION_TEST_MODULE);
const sfdisk = process.env.SFDISK ?? '/usr/sbin/sfdisk';

const image = (dir, type, script) => {
	const filename = path.join(dir, type + '.img');
	const fd = fs.openSync(filename, 'wx+');
	fs.ftruncateSync(fd, 32 * 1024 * 1024);
	fs.closeSync(fd);
	execFileSync(sfdisk, ['--no-reread', '--no-tell-kernel', filename], {input: script, env: {...process.env, LC_ALL:'C'}});
	const expected = JSON.parse(execFileSync(sfdisk, ['--json', filename], {encoding:'utf8'})).partitiontable;
	const bytes = fs.readFileSync(filename);
	const registry = new BlockRegistry();
	const info = registry.attachLoop({
		name: filename, size: bytes.length, readOnly: true,
		read: async (offset,length) => new Uint8Array(bytes.subarray(offset, offset + length)),
		write: async () => { throw new Error('read-only'); },
		flush: async () => {},
	});
	return {registry, info, expected, bytes};
};

const compare = (actual, expected) => {
	assert.equal(actual.type, expected.label);
	assert.equal(actual.id, expected.id.replace(/^0x/, '').toLowerCase());
	assert.equal(actual.partitions.length, expected.partitions.length);
	for (let i = 0; i < expected.partitions.length; i++) {
		const a = actual.partitions[i], e = expected.partitions[i];
		assert.equal(a.number, Number(e.node.match(/\d+$/)[0]));
		assert.equal(a.offset / expected.sectorsize, e.start);
		assert.equal(a.size / expected.sectorsize, e.size);
		assert.equal(a.type, e.type.toLowerCase());
		if (e.uuid) assert.equal(a.uuid, e.uuid.toLowerCase());
		if (e.name) assert.equal(a.name, e.name);
		if (e.bootable) assert.equal(a.flags, 128n);
	}
};

test('GPT primary and backup headers match native sfdisk; corrupt both reject', async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibeos-block-partitions-'));
	try {
		const { registry, info, expected, bytes } = image(dir, 'gpt',
			'label: gpt\nlabel-id: 01234567-89ab-cdef-0123-456789abcdef\nunit: sectors\n\nstart=2048,size=2048,type=linux,uuid=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee,name="Test data"\nstart=4096,size=4096,type=linux,uuid=11111111-2222-3333-4444-555555555555\n');
		const device = registry.get(info.path);
		compare(await rescanPartitions(registry, info.path), expected);
		assert.equal(registry.get('/dev/loop0p2').info.size, 4096 * 512);
		bytes[512 + 16] ^= 1;
		compare(await probePartitionTable(device), expected);
		bytes[bytes.length - 512 + 16] ^= 1;
		assert.equal((await probePartitionTable(device)).type, 'PMBR');
	} finally { fs.rmSync(dir, {recursive:true, force:true}); }
});

test('DOS primary and extended logical partitions match native sfdisk', async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibeos-block-partitions-'));
	try {
		const { registry, info, expected } = image(dir, 'dos',
			'label: dos\nlabel-id: 0x1234abcd\nunit: sectors\n\nstart=2048,size=2048,type=83,bootable\nstart=4096,size=20000,type=5\nstart=6144,size=2048,type=83\nstart=10240,size=4096,type=83\n');
		compare(await rescanPartitions(registry, info.path), expected);
		assert.equal(registry.get('/dev/loop0p2').info.size, 1024);
		assert.equal(registry.get('/dev/loop0p6').info.offset, 10240 * 512);
	} finally { fs.rmSync(dir, {recursive:true, force:true}); }
});
