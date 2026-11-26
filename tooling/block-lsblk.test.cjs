const assert = require('node:assert/strict');
const { test } = require('node:test');
const { execFileSync } = require('node:child_process');
const { BlockRegistry } = require(process.env.BLOCK_REGISTRY_TEST_MODULE);
const { runLsblk } = require(process.env.BLOCK_LSBLK_TEST_MODULE);

const native = (args) => execFileSync('lsblk', args, {encoding:'utf8', env:{...process.env, LC_ALL:'C'}});
const registryFromOracle = () => {
	// Read metadata only. No open of host /dev devices. The backing below is
	// intentionally unusable: only metadata should be consulted by these tests.
	const devices = JSON.parse(native(['-I','7','-b','-J','-o','NAME,SIZE,RO,LOG-SEC'])).blockdevices;
	const registry = new BlockRegistry();
	for (const dev of devices) registry.attachLoop({
		name:'oracle-fixture', size:dev.size, readOnly:dev.ro,
		read: async () => { throw new Error('unexpected raw read'); },
		write: async () => { throw new Error('unexpected raw write'); },
		flush: async () => {},
	}, {number:Number(dev.name.slice(4)), sectorSize:dev['log-sec']});
	return registry;
};

test('lsblk native metadata output bytes, multiple formats and sorting', async () => {
	const registry = registryFromOracle();
	const common = ['-I','7','-o','NAME,MAJ:MIN,RM,SIZE,RO,TYPE'];
	const cases = [common, [...common,'-b'], [...common,'-n'], [...common,'-r'], [...common,'-P'], [...common,'-J'], [...common,'-bJ'], [...common,'-p'], ['-I','7','-bJ','-o','NAME,SIZE,LOG-SEC'], ['-I','1','-J']];
	for (const argv of cases) {
		const actual = await runLsblk(registry,argv);
		assert.equal(actual.status,0,argv.join(' '));
		assert.equal(actual.stderr,'',argv.join(' '));
		assert.equal(actual.stdout,native(argv),argv.join(' '));
	}
});

test('lsblk partitions, mounted target and missing device status', async () => {
	const registry = new BlockRegistry();
	const info = registry.attachLoop({
		name:'image', size:4*1024*1024,readOnly:false,
		read:async (offset,length) => new Uint8Array(length),
		write:async () => {}, flush:async () => {},
	});
	registry.setPartitions(info.path,[{number:1,offset:1024*1024,size:1024*1024}]);
	registry.registerDriver({type:'test',mount:async () => ({close:async () => {}})});
	await registry.mount('/dev/loop0p1','/mnt/test image','test');
	const tree = await runLsblk(registry,['-J','-o','NAME,SIZE,TYPE,MOUNTPOINTS']);
	assert.deepEqual(JSON.parse(tree.stdout),{blockdevices:[{name:'loop0',size:'4M',type:'loop',mountpoints:[],children:[{name:'loop0p1',size:'1M',type:'part',mountpoints:['/mnt/test image']}]}]});
	assert.equal((await runLsblk(registry,['/dev/missing'])).status,32);
	assert.equal((await runLsblk(registry,['/dev/loop0','/dev/missing'])).status,64);
	assert.equal((await runLsblk(registry,['-o','NAME,NOPE'])).stderr,'lsblk: unknown column: NOPE\n');
});
