import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {test} from 'node:test';
import zlib from 'node:zlib';

import {
	PackageManager,
	compareDebianVersions,
	compareRpmVersions,
	extractArchiveToFs,
	parseAr,
	parseCpioNewc,
	parseDebianDepList,
	parsePackagesGz,
	parsePackagesText,
	parsePrimaryXml,
	parsePrimaryXmlGz,
	parseReleaseText,
	parseRepomdXml,
	parseTar,
	resolveDependencies,
	satisfiesConstraint,
	unpackDeb,
	unpackRpm,
} from './index.ts';

function sha256(bytes) {
	return crypto.createHash('sha256').update(bytes).digest('hex');
}

function writeAscii(buf, offset, str, maxLen) {
	const encoded = Buffer.from(str, 'utf8');
	encoded.copy(buf, offset, 0, Math.min(encoded.length, maxLen));
}

function writeOctal(buf, offset, value, length) {
	const str = value.toString(8).padStart(length - 1, '0') + '\0';
	writeAscii(buf, offset, str, length);
}

function buildTar(entries) {
	const chunks = [];
	for (const entry of entries) {
		const header = Buffer.alloc(512, 0);
		writeAscii(header, 0, entry.name, 100);
		writeOctal(header, 100, entry.mode ?? (entry.type === 'dir' ? 0o755 : 0o644), 8);
		writeOctal(header, 108, 0, 8);
		writeOctal(header, 116, 0, 8);
		const data = entry.data ? Buffer.from(entry.data) : Buffer.alloc(0);
		writeOctal(header, 124, entry.type === 'file' || !entry.type ? data.length : 0, 12);
		writeOctal(header, 136, 0, 12);
		header.fill(0x20, 148, 156);
		const typeFlag = entry.type === 'dir' ? '5' : entry.type === 'symlink' ? '2' : '0';
		header[156] = typeFlag.charCodeAt(0);
		if (entry.linkname) {
			writeAscii(header, 157, entry.linkname, 100);
		}
		writeAscii(header, 257, 'ustar\0', 6);
		writeAscii(header, 263, '00', 2);
		let checksum = 0;
		for (let i = 0; i < 512; i++) checksum += header[i];
		header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
		chunks.push(header);
		if (data.length > 0) {
			chunks.push(data);
			const pad = (512 - (data.length % 512)) % 512;
			if (pad > 0) chunks.push(Buffer.alloc(pad, 0));
		}
	}
	chunks.push(Buffer.alloc(1024, 0));
	return new Uint8Array(Buffer.concat(chunks));
}

function buildAr(members) {
	const chunks = [Buffer.from('!<arch>\n', 'ascii')];
	for (const m of members) {
		const data = Buffer.from(m.data);
		const header = Buffer.alloc(60, 0x20);
		writeAscii(header, 0, m.name, 16);
		writeAscii(header, 16, '0', 12);
		writeAscii(header, 28, '0', 6);
		writeAscii(header, 34, '0', 6);
		writeAscii(header, 40, '100644', 8);
		writeAscii(header, 48, String(data.length), 10);
		header[58] = 0x60;
		header[59] = 0x0a;
		chunks.push(header, data);
		if (data.length % 2 === 1) chunks.push(Buffer.from('\n', 'ascii'));
	}
	return new Uint8Array(Buffer.concat(chunks));
}

function buildDeb(files, controlText = 'Package: demo\nVersion: 1.0\nArchitecture: amd64\n') {
	const controlTar = buildTar([{name: './control', type: 'file', mode: 0o644, data: Buffer.from(controlText)}]);
	const dataTar = buildTar(files);
	const dataTarGz = zlib.gzipSync(dataTar);
	return buildAr([
		{name: 'debian-binary', data: Buffer.from('2.0\n')},
		{name: 'control.tar.gz', data: zlib.gzipSync(controlTar)},
		{name: 'data.tar.gz', data: dataTarGz},
	]);
}

function hex8(n) {
	return (n >>> 0).toString(16).padStart(8, '0');
}

function pad4(buf) {
	const rem = buf.length % 4;
	return rem === 0 ? buf : Buffer.concat([buf, Buffer.alloc(4 - rem, 0)]);
}

function buildCpioNewc(entries) {
	const all = [...entries, {name: 'TRAILER!!!', mode: 0, data: Buffer.alloc(0)}];
	const chunks = [];
	let ino = 1;
	for (const e of all) {
		const nameBuf = Buffer.from(`${e.name}\0`, 'utf8');
		const dataBuf = e.data ? Buffer.from(e.data) : Buffer.alloc(0);
		const mode = e.mode ?? (e.type === 'dir' ? 0o040755 : e.type === 'symlink' ? 0o120777 : 0o100644);
		const header = Buffer.from(
			'070701' +
			hex8(ino++) +
			hex8(mode) +
			hex8(0) +
			hex8(0) +
			hex8(1) +
			hex8(0) +
			hex8(dataBuf.length) +
			hex8(0) +
			hex8(0) +
			hex8(0) +
			hex8(0) +
			hex8(nameBuf.length) +
			hex8(0),
			'ascii',
		);
		chunks.push(pad4(Buffer.concat([header, nameBuf])));
		if (dataBuf.length > 0) {
			chunks.push(pad4(dataBuf));
		}
	}
	return new Uint8Array(Buffer.concat(chunks));
}

function buildRpmHeader(tagEntries, align8) {
	const storeParts = [];
	const indexBuf = Buffer.alloc(tagEntries.length * 16);
	let offset = 0;
	for (let i = 0; i < tagEntries.length; i++) {
		const {tag, type, value} = tagEntries[i];
		const buf = Buffer.from(`${value}\0`, 'utf8');
		indexBuf.writeUInt32BE(tag, i * 16);
		indexBuf.writeUInt32BE(type, i * 16 + 4);
		indexBuf.writeUInt32BE(offset, i * 16 + 8);
		indexBuf.writeUInt32BE(1, i * 16 + 12);
		storeParts.push(buf);
		offset += buf.length;
	}
	const store = Buffer.concat(storeParts);
	const intro = Buffer.alloc(16, 0);
	intro[0] = 0x8e;
	intro[1] = 0xad;
	intro[2] = 0xe8;
	intro[3] = 0x01;
	intro.writeUInt32BE(tagEntries.length, 8);
	intro.writeUInt32BE(store.length, 12);
	const raw = Buffer.concat([intro, indexBuf, store]);
	if (align8 && raw.length % 8 !== 0) {
		return Buffer.concat([raw, Buffer.alloc(8 - (raw.length % 8), 0)]);
	}
	return raw;
}

function buildRpm({name, version, release, arch, entries, compress = true}) {
	const lead = Buffer.alloc(96, 0);
	lead[0] = 0xed;
	lead[1] = 0xab;
	lead[2] = 0xee;
	lead[3] = 0xdb;
	lead[4] = 3;
	lead[5] = 0;
	writeAscii(lead, 10, `${name}-${version}-${release}.${arch}`, 66);

	const sigHeader = buildRpmHeader([], true);
	const mainHeader = buildRpmHeader([
		{tag: 1000, type: 6, value: name},
		{tag: 1001, type: 6, value: version},
		{tag: 1002, type: 6, value: release},
		{tag: 1022, type: 6, value: arch},
		{tag: 1125, type: 6, value: compress ? 'gzip' : 'none'},
	], false);
	const cpio = buildCpioNewc(entries);
	const payload = compress ? zlib.gzipSync(cpio) : cpio;
	return new Uint8Array(Buffer.concat([lead, sigHeader, mainHeader, payload]));
}

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/']);
	const symlinks = new Map();
	return {
		files,
		dirs,
		symlinks,
		mkdir(path) {
			dirs.add(path);
		},
		writeFile(path, data) {
			files.set(path, new Uint8Array(data));
		},
		symlink(target, path) {
			symlinks.set(path, target);
		},
		readFile(path) {
			return files.get(path);
		},
		unlink(path) {
			files.delete(path);
			symlinks.delete(path);
			dirs.delete(path);
		},
		exists(path) {
			return files.has(path) || dirs.has(path) || symlinks.has(path);
		},
	};
}

function makeMockFetch(routes) {
	return async url => {
		const body = routes[url];
		if (body === undefined) {
			return new Response('Not Found', {status: 404});
		}
		const bytes = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
		return new Response(bytes, {status: 200});
	};
}

test('Debian version compare and constraint checks follow Policy 5.6.12', () => {
	assert.equal(compareDebianVersions('1.0~rc1', '1.0'), -1);
	assert.equal(compareDebianVersions('1.0', '1.0.1'), -1);
	assert.equal(compareDebianVersions('1.2', '1.10'), -1);
	assert.equal(compareDebianVersions('1:0.1', '9.9'), 1);
	assert.equal(compareDebianVersions('1.0-1', '1.0-2'), -1);
	assert.equal(compareDebianVersions('1.0-01', '1.0-1'), 0);
	assert.equal(satisfiesConstraint('2.1.0-1', {op: '>=', version: '2.0'}, 'deb'), true);
	assert.equal(satisfiesConstraint('2.0~alpha1', {op: '<<', version: '2.0'}, 'deb'), true);
});

test('RPM version compare supports epoch, ~, ^, and numeric runs', () => {
	assert.equal(compareRpmVersions('1.0~beta1-1', '1.0-1'), -1);
	assert.equal(compareRpmVersions('1.0-1', '1.0^20260101-1'), -1);
	assert.equal(compareRpmVersions('1.2-1', '1.10-1'), -1);
	assert.equal(compareRpmVersions('2:0.5-1', '1:99.0-1'), 1);
	assert.equal(compareRpmVersions('1.0-1', '1.0a-1'), -1);
	assert.equal(compareRpmVersions('1.0a-1', '1.01-1'), -1);
});

test('aptRepo parses RFC-822 Packages, Packages.gz, and PGP-wrapped Release', async () => {
	const packagesText = [
		'Package: libfoo1',
		'Version: 1.2.0-1',
		'Architecture: amd64',
		'Section: libs',
		'Priority: optional',
		'Installed-Size: 64',
		'Filename: pool/main/libf/libfoo1_1.2.0-1_amd64.deb',
		'Size: 1234',
		'SHA256: ' + 'a'.repeat(64),
		'Provides: libfoo-abi (= 1.2)',
		'Description: Foo shared library',
		' Provides core foo functionality.',
		' .',
		' Second paragraph.',
		'',
		'Package: foo-cli',
		'Version: 1.2.0-1',
		'Architecture: amd64',
		'Pre-Depends: libfoo1 (>= 1.2.0-1)',
		'Depends: libc6 (>= 2.31) | musl',
		'Conflicts: old-foo (<< 1.0)',
		'Filename: pool/main/f/foo-cli_1.2.0-1_amd64.deb',
		'Description: Foo command-line tool',
		'',
	].join('\n');

	const parsed = parsePackagesText(packagesText, 'debian-main');
	assert.equal(parsed.length, 2);
	assert.equal(parsed[0].name, 'libfoo1');
	assert.equal(parsed[0].installedSize, 65536);
	assert.equal(parsed[0].provides[0].name, 'libfoo-abi');
	assert.match(parsed[0].description, /Second paragraph/);
	assert.equal(parsed[1].preDepends[0][0].name, 'libfoo1');
	assert.equal(parsed[1].depends[0].length, 2);
	assert.equal(parsed[1].depends[0][1].name, 'musl');

	const gz = zlib.gzipSync(Buffer.from(packagesText, 'utf8'));
	const fromGz = await parsePackagesGz(new Uint8Array(gz), 'debian-main');
	assert.equal(fromGz.length, 2);

	const gzHash = sha256(gz);
	const releaseText = [
		'-----BEGIN PGP SIGNED MESSAGE-----',
		'Hash: SHA256',
		'',
		'Origin: Debian',
		'Suite: stable',
		'Codename: bookworm',
		'Architectures: amd64 arm64',
		'Components: main contrib',
		'SHA256:',
		` ${gzHash} ${gz.length} main/binary-amd64/Packages.gz`,
		'-----BEGIN PGP SIGNATURE-----',
		'dummy',
		'-----END PGP SIGNATURE-----',
	].join('\n');

	const release = parseReleaseText(releaseText);
	assert.equal(release.origin, 'Debian');
	assert.equal(release.suite, 'stable');
	assert.deepEqual(release.architectures, ['amd64', 'arm64']);
	assert.equal(release.sha256[0].hash, gzHash);
	assert.equal(release.sha256[0].size, gz.length);
	assert.equal(parseDebianDepList('a (>= 1.0), b | c (<< 2.0)').length, 2);
});

test('dnfRepo parses repomd.xml and primary.xml.gz with namespaces and entities', async () => {
	const primaryXml = `<?xml version="1.0" encoding="UTF-8"?>
<metadata xmlns="http://linux.duke.edu/metadata/common" xmlns:rpm="http://linux.duke.edu/metadata/rpm" packages="2">
  <package type="rpm">
    <name>libbar</name>
    <arch>x86_64</arch>
    <version epoch="0" ver="2.0.1" rel="1.fc40"/>
    <checksum type="sha256">${'b'.repeat(64)}</checksum>
    <summary>Bar &amp; Baz runtime</summary>
    <description>Core runtime library for bar.</description>
    <size package="2048" installed="4096"/>
    <location href="Packages/l/libbar-2.0.1-1.fc40.x86_64.rpm"/>
    <format>
      <rpm:group>System Environment/Libraries</rpm:group>
      <rpm:provides>
        <rpm:entry name="libbar.so.2()(64bit)" flags="EQ" epoch="0" ver="2.0.1" rel="1.fc40"/>
      </rpm:provides>
    </format>
  </package>
  <package type="rpm">
    <name>bar-tool</name>
    <arch>x86_64</arch>
    <version epoch="1" ver="2.0.1" rel="2.fc40"/>
    <summary>Bar CLI tool</summary>
    <location href="Packages/b/bar-tool-2.0.1-2.fc40.x86_64.rpm"/>
    <format>
      <rpm:requires>
        <rpm:entry name="libbar.so.2()(64bit)" flags="GE" epoch="0" ver="2.0" pre="1"/>
      </rpm:requires>
      <rpm:conflicts>
        <rpm:entry name="bar-legacy" flags="LT" ver="1.0"/>
      </rpm:conflicts>
    </format>
  </package>
</metadata>`;
	const primaryGz = zlib.gzipSync(Buffer.from(primaryXml, 'utf8'));
	const primaryHash = sha256(primaryGz);

	const repomdXml = `<?xml version="1.0" encoding="UTF-8"?>
<repomd xmlns="http://linux.duke.edu/metadata/repo">
  <revision>1700000000</revision>
  <data type="primary">
    <checksum type="sha256">${primaryHash}</checksum>
    <location href="repodata/primary.xml.gz"/>
    <size>${primaryGz.length}</size>
  </data>
</repomd>`;

	const repomd = parseRepomdXml(repomdXml);
	assert.equal(repomd.revision, '1700000000');
	assert.equal(repomd.data.primary.location, 'repodata/primary.xml.gz');
	assert.equal(repomd.data.primary.checksum, primaryHash);

	const direct = parsePrimaryXml(primaryXml, 'fedora');
	assert.equal(direct.length, 2);
	assert.equal(direct[0].summary, 'Bar & Baz runtime');
	assert.equal(direct[1].version, '1:2.0.1-2.fc40');
	assert.equal(direct[1].preDepends[0][0].name, 'libbar.so.2()(64bit)');
	assert.equal(direct[1].preDepends[0][0].constraint.op, '>=');

	const fromGz = await parsePrimaryXmlGz(new Uint8Array(primaryGz), 'fedora');
	assert.equal(fromGz.length, 2);
});

test('resolver handles Provides, Pre-Depends order, Conflicts, and cycles', () => {
	const available = [
		{
			name: 'corelib',
			version: '2.0-1',
			arch: 'amd64',
			format: 'deb',
			filename: 'corelib.deb',
			depends: [],
			preDepends: [],
			provides: [{name: 'virtual-core', constraint: {op: '=', version: '2.0'}}],
			conflicts: [],
			replaces: [],
			breaks: [],
		},
		{
			name: 'app',
			version: '1.0-1',
			arch: 'amd64',
			format: 'deb',
			filename: 'app.deb',
			depends: [],
			preDepends: [[{name: 'virtual-core', constraint: {op: '>=', version: '1.5'}}]],
			provides: [],
			conflicts: [],
			replaces: [],
			breaks: [],
		},
		{
			name: 'bad-a',
			version: '1.0',
			arch: 'amd64',
			format: 'deb',
			filename: 'bad-a.deb',
			depends: [],
			preDepends: [],
			provides: [],
			conflicts: [{name: 'bad-b'}],
			replaces: [],
			breaks: [],
		},
		{
			name: 'bad-b',
			version: '1.0',
			arch: 'amd64',
			format: 'deb',
			filename: 'bad-b.deb',
			depends: [],
			preDepends: [],
			provides: [],
			conflicts: [],
			replaces: [],
			breaks: [],
		},
		{
			name: 'cyc-a',
			version: '1.0',
			arch: 'amd64',
			format: 'deb',
			filename: 'cyc-a.deb',
			depends: [[{name: 'cyc-b'}]],
			preDepends: [],
			provides: [],
			conflicts: [],
			replaces: [],
			breaks: [],
		},
		{
			name: 'cyc-b',
			version: '1.0',
			arch: 'amd64',
			format: 'deb',
			filename: 'cyc-b.deb',
			depends: [[{name: 'cyc-a'}]],
			preDepends: [],
			provides: [],
			conflicts: [],
			replaces: [],
			breaks: [],
		},
	];

	const plan = resolveDependencies(['app'], available);
	assert.equal(plan.missing.length, 0);
	assert.equal(plan.conflicts.length, 0);
	assert.deepEqual(plan.installOrder.map(p => p.name), ['corelib', 'app']);

	const conflictPlan = resolveDependencies(['bad-a', 'bad-b'], available);
	assert.equal(conflictPlan.conflicts.length, 1);

	const cyclePlan = resolveDependencies(['cyc-a'], available);
	assert.equal(cyclePlan.cycles.length, 1);
	assert.deepEqual(cyclePlan.cycles[0], ['cyc-a', 'cyc-b', 'cyc-a']);
});

test('archive unpackers extract real .deb (ar+tar.gz) and .rpm (lead+headers+cpio newc)', async () => {
	const debBytes = buildDeb([
		{name: './usr/', type: 'dir', mode: 0o755},
		{name: './usr/bin/hello', type: 'file', mode: 0o755, data: Buffer.from('#!/bin/sh\necho hi\n')},
		{name: './usr/bin/hi', type: 'symlink', mode: 0o777, linkname: 'hello'},
	], 'Package: hello\nVersion: 1.0\nArchitecture: amd64\n');

	assert.equal(parseAr(debBytes).length, 3);
	const debUnpacked = await unpackDeb(debBytes);
	assert.equal(debUnpacked.format, 'deb');
	assert.match(debUnpacked.control, /Package: hello/);
	assert.equal(debUnpacked.entries.length, 3);

	const fs = createMemoryFs();
	const debPaths = await extractArchiveToFs(debUnpacked.entries, fs);
	assert.deepEqual(debPaths, ['/usr', '/usr/bin/hello', '/usr/bin/hi']);
	assert.equal(new TextDecoder().decode(fs.files.get('/usr/bin/hello')), '#!/bin/sh\necho hi\n');
	assert.equal(fs.symlinks.get('/usr/bin/hi'), 'hello');

	const rpmBytes = buildRpm({
		name: 'world',
		version: '2.0',
		release: '1.fc40',
		arch: 'x86_64',
		entries: [
			{name: './usr/share/world', type: 'dir'},
			{name: './usr/share/world/msg.txt', type: 'file', data: Buffer.from('hello rpm\n')},
			{name: './usr/bin/world-link', type: 'symlink', data: Buffer.from('/usr/share/world/msg.txt')},
		],
	});
	const rpmUnpacked = await unpackRpm(rpmBytes);
	assert.equal(rpmUnpacked.format, 'rpm');
	assert.equal(rpmUnpacked.headerTags.name, 'world');
	assert.equal(rpmUnpacked.headerTags.version, '2.0');

	const rpmPaths = await extractArchiveToFs(rpmUnpacked.entries, fs);
	assert.deepEqual(rpmPaths, ['/usr/share/world', '/usr/share/world/msg.txt', '/usr/bin/world-link']);
	assert.equal(new TextDecoder().decode(fs.files.get('/usr/share/world/msg.txt')), 'hello rpm\n');
	assert.equal(fs.symlinks.get('/usr/bin/world-link'), '/usr/share/world/msg.txt');

	// Verify raw tar and cpio helpers directly
	const rawTar = buildTar([{name: 'a.txt', type: 'file', data: Buffer.from('abc')}]);
	assert.equal(parseTar(rawTar)[0].size, 3);
	const rawCpio = buildCpioNewc([{name: 'b.txt', type: 'file', data: Buffer.from('xyz!')}]);
	assert.equal(parseCpioNewc(rawCpio)[0].size, 4);

	// Path traversal rejection
	await assert.rejects(
		() => extractArchiveToFs([{path: '../../etc/passwd', type: 'file', mode: 0o644, size: 1, data: new Uint8Array([1])}], fs),
		/traversal/,
	);
});

test('PackageManager runs end-to-end update, search, resolve, install, listInstalled, and remove for apt and dnf', async () => {
	const libDeb = buildDeb([{name: './usr/lib/libdemo.so', type: 'file', data: Buffer.from('LIBDEMO')}]);
	const appDeb = buildDeb([{name: './usr/bin/demo', type: 'file', mode: 0o755, data: Buffer.from('DEMO_BIN')}]);
	const packagesText = [
		'Package: libdemo',
		'Version: 1.0-1',
		'Architecture: amd64',
		'Filename: pool/main/libdemo_1.0-1_amd64.deb',
		`SHA256: ${sha256(libDeb)}`,
		'Description: Demo shared library',
		'',
		'Package: demo',
		'Version: 1.0-1',
		'Architecture: amd64',
		'Depends: libdemo (>= 1.0-1)',
		'Filename: pool/main/demo_1.0-1_amd64.deb',
		`SHA256: ${sha256(appDeb)}`,
		'Description: Demo application',
		'',
	].join('\n');
	const packagesGz = zlib.gzipSync(Buffer.from(packagesText, 'utf8'));
	const releaseText = [
		'Origin: TestDeb',
		'Suite: stable',
		'Architectures: amd64',
		'Components: main',
		'SHA256:',
		` ${sha256(packagesGz)} ${packagesGz.length} main/binary-amd64/Packages.gz`,
	].join('\n');

	const rpmPkg = buildRpm({
		name: 'fedhello',
		version: '3.1',
		release: '1.fc40',
		arch: 'x86_64',
		entries: [{name: './usr/bin/fedhello', type: 'file', data: Buffer.from('FEDHELLO')}],
	});
	const primaryXml = `<?xml version="1.0" encoding="UTF-8"?>
<metadata packages="1">
  <package type="rpm">
    <name>fedhello</name>
    <arch>x86_64</arch>
    <version epoch="0" ver="3.1" rel="1.fc40"/>
    <checksum type="sha256">${sha256(rpmPkg)}</checksum>
    <summary>Fedora hello binary</summary>
    <location href="Packages/fedhello-3.1-1.fc40.x86_64.rpm"/>
    <format/>
  </package>
</metadata>`;
	const primaryGz = zlib.gzipSync(Buffer.from(primaryXml, 'utf8'));
	const repomdXml = `<?xml version="1.0" encoding="UTF-8"?>
<repomd>
  <data type="primary">
    <checksum type="sha256">${sha256(primaryGz)}</checksum>
    <location href="repodata/primary.xml.gz"/>
  </data>
</repomd>`;

	const mockFetch = makeMockFetch({
		'https://apt.example/dists/stable/Release': releaseText,
		'https://apt.example/dists/stable/main/binary-amd64/Packages.gz': packagesGz,
		'https://apt.example/pool/main/libdemo_1.0-1_amd64.deb': libDeb,
		'https://apt.example/pool/main/demo_1.0-1_amd64.deb': appDeb,
		'https://dnf.example/repodata/repomd.xml': repomdXml,
		'https://dnf.example/repodata/primary.xml.gz': primaryGz,
		'https://dnf.example/Packages/fedhello-3.1-1.fc40.x86_64.rpm': rpmPkg,
	});

	const fs = createMemoryFs();
	const pm = new PackageManager({
		fs,
		fetch: mockFetch,
		repos: [
			{
				name: 'apt-test',
				format: 'deb',
				baseUrl: 'https://apt.example',
				suite: 'stable',
				component: 'main',
				arch: 'amd64',
			},
			{
				name: 'dnf-test',
				format: 'rpm',
				baseUrl: 'https://dnf.example',
			},
		],
	});

	const summary = await pm.update();
	assert.deepEqual(summary.reposUpdated, ['apt-test', 'dnf-test']);
	assert.equal(summary.packageCount, 3);
	assert.equal(pm.search('fedora')[0].name, 'fedhello');

	const res = await pm.install(['demo', 'fedhello']);
	assert.deepEqual(res.installed.map(p => p.name), ['libdemo', 'demo', 'fedhello']);
	assert.equal(new TextDecoder().decode(fs.files.get('/usr/lib/libdemo.so')), 'LIBDEMO');
	assert.equal(new TextDecoder().decode(fs.files.get('/usr/bin/demo')), 'DEMO_BIN');
	assert.equal(new TextDecoder().decode(fs.files.get('/usr/bin/fedhello')), 'FEDHELLO');

	const listed = await pm.listInstalled();
	assert.deepEqual(listed.map(p => p.name), ['demo', 'fedhello', 'libdemo']);

	// Reverse dependency protection prevents removing libdemo while demo is installed
	await assert.rejects(() => pm.remove(['libdemo']), /required by demo/);

	const rem = await pm.remove(['demo', 'libdemo', 'fedhello']);
	assert.deepEqual(rem.removed, ['demo', 'libdemo', 'fedhello']);
	assert.equal(rem.filesRemoved, 3);
	assert.equal(fs.files.has('/usr/bin/demo'), false);
	assert.equal((await pm.listInstalled()).length, 0);
});
