import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const {
	NtObjectManager,
	NtExecutiveStatus,
	NtObjectAttributes,
	DuplicateHandleOptions,
	MAX_SYMLINK_DEPTH,
	normalizeNtPath,
} = await import('./objectManager.ts');
const { AlpcBus, WELL_KNOWN_ALPC_PORTS } = await import('./alpc.ts');
const { NtStatus } = await import('./types.ts');

test('NtObjectManager pre-seeds standard NT namespace directories and resolves case-insensitively', () => {
	const ob = new NtObjectManager();

	const expectedDirs = [
		'\\',
		'\\Device',
		'\\Device\\HarddiskVolume1',
		'\\??',
		'\\BaseNamedObjects',
		'\\Sessions',
		'\\Sessions\\0\\BaseNamedObjects',
		'\\Sessions\\1\\BaseNamedObjects',
		'\\RPC Control',
		'\\Windows',
		'\\KnownDlls',
		'\\KernelObjects',
	];

	for (const dirPath of expectedDirs) {
		const res = ob.resolvePath(dirPath);
		assert.equal(res.status, NtStatus.STATUS_SUCCESS, `expected ${dirPath} to exist`);
		assert.equal(res.object?.type, 'Directory');

		const lowerRes = ob.resolvePath(dirPath.toLowerCase());
		assert.equal(lowerRes.status, NtStatus.STATUS_SUCCESS);
		assert.equal(lowerRes.object?.id, res.object?.id);
	}

	const rootEntries = ob.listDirectory('\\');
	assert.ok(rootEntries);
	const rootNames = rootEntries.map((e) => e.name);
	assert.ok(rootNames.includes('Device'));
	assert.ok(rootNames.includes('??'));
	assert.ok(rootNames.includes('BaseNamedObjects'));
	assert.ok(rootNames.includes('Sessions'));
	assert.ok(rootNames.includes('RPC Control'));
	assert.ok(rootNames.includes('Windows'));
	assert.ok(rootNames.includes('KnownDlls'));
	assert.ok(rootNames.includes('KernelObjects'));
	assert.ok(rootNames.includes('DosDevices'));
});

test('NtObjectManager resolves \\??\\C: and multi-hop symlinks up to depth 16', () => {
	const ob = new NtObjectManager();

	// Direct symlink target inspection with followFinalSymlink: false.
	const linkSelf = ob.resolvePath('\\??\\C:', { followFinalSymlink: false });
	assert.equal(linkSelf.status, NtStatus.STATUS_SUCCESS);
	assert.equal(linkSelf.object?.type, 'SymbolicLink');
	assert.equal(linkSelf.object?.body.target, '\\Device\\HarddiskVolume1');

	// Following \??\C: reaches \Device\HarddiskVolume1.
	const resolvedC = ob.resolvePath('\\??\\c:');
	assert.equal(resolvedC.status, NtStatus.STATUS_SUCCESS);
	assert.equal(resolvedC.resolvedPath, '\\Device\\HarddiskVolume1');
	assert.equal(resolvedC.symlinksFollowed, 1);

	// Multi-hop: \DosDevices\C: -> \??\C: -> \Device\HarddiskVolume1.
	const viaDosDevices = ob.resolvePath('\\DosDevices\\C:');
	assert.equal(viaDosDevices.status, NtStatus.STATUS_SUCCESS);
	assert.equal(viaDosDevices.resolvedPath, '\\Device\\HarddiskVolume1');
	assert.equal(viaDosDevices.symlinksFollowed, 2);

	// setDrive mirrors custom drive letter into \??\D:.
	ob.setDrive('D', '/mnt/data');
	const driveD = ob.resolvePath('\\??\\D:');
	assert.equal(driveD.status, NtStatus.STATUS_SUCCESS);
	assert.equal(driveD.resolvedPath, '\\Device\\Drive_D');

	// Symlink chain of length 16 succeeds.
	const targetObj = ob.createObject({
		type: 'Event',
		path: '\\BaseNamedObjects\\ChainTarget',
		body: { signaled: true },
		pid: 4,
	});
	assert.equal(targetObj.status, NtStatus.STATUS_SUCCESS);

	let prevTarget = '\\BaseNamedObjects\\ChainTarget';
	for (let i = 1; i <= MAX_SYMLINK_DEPTH; i++) {
		const linkPath = `\\BaseNamedObjects\\Link${i}`;
		const linkRes = ob.createSymbolicLink(linkPath, prevTarget, { pid: 4 });
		assert.equal(linkRes.status, NtStatus.STATUS_SUCCESS);
		prevTarget = linkPath;
	}

	const chainOk = ob.resolvePath(`\\BaseNamedObjects\\Link${MAX_SYMLINK_DEPTH}`);
	assert.equal(chainOk.status, NtStatus.STATUS_SUCCESS);
	assert.equal(chainOk.object?.id, targetObj.object?.id);
	assert.equal(chainOk.symlinksFollowed, MAX_SYMLINK_DEPTH);

	// Adding a 17th hop exceeds MAX_SYMLINK_DEPTH.
	const link17 = ob.createSymbolicLink('\\BaseNamedObjects\\Link17', prevTarget, { pid: 4 });
	assert.equal(link17.status, NtStatus.STATUS_SUCCESS);
	const tooDeep = ob.resolvePath('\\BaseNamedObjects\\Link17');
	assert.equal(tooDeep.status, NtExecutiveStatus.STATUS_TOO_MANY_LINKS);

	// Direct symlink cycle terminates cleanly with STATUS_TOO_MANY_LINKS.
	ob.createSymbolicLink('\\BaseNamedObjects\\LoopA', '\\BaseNamedObjects\\LoopB', { pid: 4 });
	ob.createSymbolicLink('\\BaseNamedObjects\\LoopB', '\\BaseNamedObjects\\LoopA', { pid: 4 });
	const loopRes = ob.resolvePath('\\BaseNamedObjects\\LoopA');
	assert.equal(loopRes.status, NtExecutiveStatus.STATUS_TOO_MANY_LINKS);
});

test('NtObjectManager supports all executive object types, refcounting, duplication, and cleanup', () => {
	const ob = new NtObjectManager();
	const allTypes = [
		'Directory',
		'SymbolicLink',
		'Event',
		'Mutant',
		'Semaphore',
		'Section',
		'Port',
		'Process',
		'Thread',
		'Token',
		'Job',
		'Desktop',
		'WindowStation',
	];

	for (const type of allTypes) {
		const created = ob.createObject({
			type,
			path: `\\BaseNamedObjects\\Test_${type}`,
			body: type === 'SymbolicLink' ? { target: '\\Device' } : { kind: type },
			pid: 10,
		});
		assert.equal(created.status, NtStatus.STATUS_SUCCESS, `failed creating ${type}`);
		assert.equal(created.object?.type, type);
	}

	// Collision without OBJ_OPENIF fails; with OBJ_OPENIF opens existing object.
	let deleted = false;
	const createdMutex = ob.createObject({
		type: 'Mutant',
		path: '\\Sessions\\1\\BaseNamedObjects\\AppSingleInstance',
		body: { ownerTid: 101 },
		pid: 100,
		accessMask: 0x001f0001,
		onDelete: () => {
			deleted = true;
		},
	});
	assert.equal(createdMutex.status, NtStatus.STATUS_SUCCESS);
	assert.equal(createdMutex.object?.handleCount, 1);
	assert.equal(createdMutex.object?.pointerCount, 1);

	const collision = ob.createObject({
		type: 'Mutant',
		path: '\\Sessions\\1\\BaseNamedObjects\\appsingleinstance',
		pid: 100,
	});
	assert.equal(collision.status, NtStatus.STATUS_OBJECT_NAME_COLLISION);

	const openIf = ob.createObject({
		type: 'Mutant',
		path: '\\Sessions\\1\\BaseNamedObjects\\AppSingleInstance',
		pid: 200,
		attributes: NtObjectAttributes.OBJ_OPENIF,
	});
	assert.equal(openIf.status, NtStatus.STATUS_SUCCESS);
	assert.equal(openIf.alreadyExisted, true);
	assert.equal(openIf.object?.id, createdMutex.object?.id);
	assert.equal(createdMutex.object?.handleCount, 2);

	// Duplicate handle from PID 100 into PID 300 with DUPLICATE_CLOSE_SOURCE.
	const dup = ob.duplicateHandle(100, createdMutex.handle, 300, {
		flags:
			DuplicateHandleOptions.DUPLICATE_CLOSE_SOURCE |
			DuplicateHandleOptions.DUPLICATE_SAME_ACCESS,
	});
	assert.equal(dup.status, NtStatus.STATUS_SUCCESS);
	assert.equal(createdMutex.object?.handleCount, 2);

	// Original handle in PID 100 is now closed; PID 300 handle is valid with same access.
	assert.equal(ob.queryObject(100, createdMutex.handle), undefined);
	const info300 = ob.queryObject(300, dup.handle);
	assert.ok(info300);
	assert.equal(info300.type, 'Mutant');
	assert.equal(info300.accessMask, 0x001f0001);
	assert.equal(info300.handleCount, 2);

	// Closing remaining handles deletes the non-permanent object from the namespace.
	assert.equal(ob.closeHandle(200, openIf.handle), NtStatus.STATUS_SUCCESS);
	assert.equal(deleted, false);
	assert.equal(ob.closeHandle(300, dup.handle), NtStatus.STATUS_SUCCESS);
	assert.equal(deleted, true);

	const afterDelete = ob.openObject('\\Sessions\\1\\BaseNamedObjects\\AppSingleInstance');
	assert.equal(afterDelete.status, NtStatus.STATUS_OBJECT_NAME_NOT_FOUND);
});

test('NtObjectManager permanent objects persist after handle close until made temporary', () => {
	const ob = new NtObjectManager();
	let deleted = false;
	const created = ob.createObject({
		type: 'Section',
		path: '\\KnownDlls\\ntdll.dll',
		permanent: true,
		pid: 4,
		onDelete: () => {
			deleted = true;
		},
	});
	assert.equal(created.status, NtStatus.STATUS_SUCCESS);
	assert.equal(ob.closeHandle(4, created.handle), NtStatus.STATUS_SUCCESS);
	assert.equal(deleted, false);

	const reopened = ob.openObject('\\KnownDlls\\ntdll.dll', { expectedType: 'Section', pid: 4 });
	assert.equal(reopened.status, NtStatus.STATUS_SUCCESS);

	assert.equal(ob.makeTemporaryObject(4, reopened.handle), NtStatus.STATUS_SUCCESS);
	assert.equal(ob.closeHandle(4, reopened.handle), NtStatus.STATUS_SUCCESS);
	assert.equal(deleted, true);
});

test('AlpcBus dispatches sync and async request/reply across \\SmApiPort and \\Windows\\ApiPort', async () => {
	const ob = new NtObjectManager();
	const alpc = new AlpcBus(ob);

	const smLog = [];
	const smPort = alpc.createPort(
		WELL_KNOWN_ALPC_PORTS.SM_API_PORT,
		(msg, ctx) => {
			smLog.push({ msg, ctx });
			if (msg.opcode === 'SM_CREATE_FOREIGN_SESSION') {
				return {
					status: NtStatus.STATUS_SUCCESS,
					payload: { sessionId: 1, registeredPid: msg.clientPid },
				};
			}
			return {
				status: NtStatus.STATUS_NOT_IMPLEMENTED,
				payload: null,
			};
		},
		{ serverPid: 120 },
	);
	assert.equal(smPort.status, NtStatus.STATUS_SUCCESS);
	assert.equal(smPort.portName, '\\SmApiPort');

	const csrssPort = alpc.createPort(
		WELL_KNOWN_ALPC_PORTS.WINDOWS_API_PORT,
		async (msg) => {
			if (msg.opcode === 0x00010000) {
				await Promise.resolve();
				return {
					status: NtStatus.STATUS_SUCCESS,
					payload: {
						windowStation: 'WinSta0',
						desktop: 'Default',
						echoTid: msg.clientTid,
					},
				};
			}
			return { status: NtStatus.STATUS_INVALID_PARAMETER, payload: null };
		},
		{ serverPid: 320 },
	);
	assert.equal(csrssPort.status, NtStatus.STATUS_SUCCESS);
	assert.equal(csrssPort.portName, '\\Windows\\ApiPort');

	// Verify ports are visible in NtObjectManager directories.
	const winDir = ob.listDirectory('\\Windows');
	assert.ok(winDir?.some((entry) => entry.name === 'ApiPort' && entry.type === 'Port'));
	const rootDir = ob.listDirectory('\\');
	assert.ok(rootDir?.some((entry) => entry.name === 'SmApiPort' && entry.type === 'Port'));

	// Connect client process (PID 1024) to \SmApiPort and send synchronous request.
	const smConn = alpc.connectPort('\\SmApiPort', 1024, { clientTid: 1028 });
	assert.equal(smConn.status, NtStatus.STATUS_SUCCESS);
	assert.equal(smConn.serverPid, 120);

	const syncReply = alpc.requestWaitReplySync(
		smConn.portHandle,
		{
			opcode: 'SM_CREATE_FOREIGN_SESSION',
			payload: { subsystem: 'WIN32' },
		},
		1024,
	);
	assert.equal(syncReply.status, NtStatus.STATUS_SUCCESS);
	assert.equal(syncReply.serverPid, 120);
	assert.deepEqual(syncReply.payload, { sessionId: 1, registeredPid: 1024 });
	assert.equal(smLog.length, 1);
	assert.equal(smLog[0].msg.type, 'LPC_REQUEST');
	assert.equal(smLog[0].msg.clientPid, 1024);
	assert.equal(smLog[0].msg.clientTid, 1028);

	// Connect client process (PID 2048) to \Windows\ApiPort and send async request.
	const csrssConn = alpc.connectPort('\\windows\\apiport', 2048, { clientTid: 2052 });
	assert.equal(csrssConn.status, NtStatus.STATUS_SUCCESS);

	const asyncReply = await alpc.requestWaitReply(
		csrssConn.portHandle,
		{
			opcode: 0x00010000,
			payload: { processName: 'notepad.exe' },
		},
		2048,
	);
	assert.equal(asyncReply.status, NtStatus.STATUS_SUCCESS);
	assert.equal(asyncReply.serverPid, 320);
	assert.deepEqual(asyncReply.payload, {
		windowStation: 'WinSta0',
		desktop: 'Default',
		echoTid: 2052,
	});

	// One-way datagram via sendMessage.
	const datagram = alpc.sendMessage(
		smConn.portHandle,
		{ opcode: 'SM_NOTIFY_READY', payload: { ok: true } },
		1024,
	);
	assert.equal(datagram.status, NtStatus.STATUS_SUCCESS);
	assert.equal(alpc.getPortStats('\\SmApiPort')?.datagramsReceived, 1);

	// Disconnecting invalidates the client port handle.
	assert.equal(alpc.disconnectPort(smConn.portHandle, 1024), NtStatus.STATUS_SUCCESS);
	const afterDisconnect = await alpc.requestWaitReply(
		smConn.portHandle,
		{ opcode: 'SM_CREATE_FOREIGN_SESSION' },
		1024,
	);
	assert.equal(afterDisconnect.status, NtExecutiveStatus.STATUS_INVALID_PORT_HANDLE);
});

test('AlpcBus supports port symlinks, connection refusal, and server port teardown', async () => {
	const ob = new NtObjectManager();
	const alpc = new AlpcBus(ob);

	let disconnectedClients = 0;
	const created = alpc.createPort(
		WELL_KNOWN_ALPC_PORTS.LSA_AUTH_PORT,
		(msg) => ({ status: NtStatus.STATUS_SUCCESS, payload: { authed: msg.clientPid } }),
		{
			serverPid: 400,
			acceptConnection: (req) => req.clientPid !== 666,
			onDisconnect: () => {
				disconnectedClients += 1;
			},
		},
	);
	assert.equal(created.status, NtStatus.STATUS_SUCCESS);

	// Create a symlink in \RPC Control pointing to \LsaAuthenticationPort.
	const sym = ob.createSymbolicLink(
		'\\RPC Control\\LsaAlias',
		WELL_KNOWN_ALPC_PORTS.LSA_AUTH_PORT,
		{ pid: 4 },
	);
	assert.equal(sym.status, NtStatus.STATUS_SUCCESS);

	// Refused connection returns STATUS_PORT_CONNECTION_REFUSED.
	const refused = alpc.connectPort('\\RPC Control\\LsaAlias', 666);
	assert.equal(refused.status, NtExecutiveStatus.STATUS_PORT_CONNECTION_REFUSED);

	// Allowed connection through symlink succeeds.
	const allowed = alpc.connectPort('\\RPC Control\\LsaAlias', 500);
	assert.equal(allowed.status, NtStatus.STATUS_SUCCESS);
	assert.equal(allowed.portName, '\\LsaAuthenticationPort');

	const reply = await alpc.requestWaitReply(allowed.portHandle, { opcode: 'LSA_LOGON' }, 500);
	assert.equal(reply.status, NtStatus.STATUS_SUCCESS);
	assert.deepEqual(reply.payload, { authed: 500 });

	// Closing server port disconnects active clients and removes port from namespace.
	assert.equal(
		alpc.closeServerPort(WELL_KNOWN_ALPC_PORTS.LSA_AUTH_PORT, 400),
		NtStatus.STATUS_SUCCESS,
	);
	assert.equal(disconnectedClients, 1);

	const postClose = await alpc.requestWaitReply(allowed.portHandle, { opcode: 'LSA_LOGON' }, 500);
	assert.equal(postClose.status, NtExecutiveStatus.STATUS_PORT_DISCONNECTED);
	assert.equal(alpc.listPorts().length, 0);
});

test('NtObjectManager preserves legacy drive translation and handle table compatibility', () => {
	const ob = new NtObjectManager('/home/user/.wine');
	assert.equal(
		ob.windowsToPosix('\\??\\C:\\Windows\\System32\\ntdll.dll'),
		'/home/user/.wine/drive_c/Windows/System32/ntdll.dll',
	);
	assert.equal(
		ob.posixToWindows('/home/user/.wine/drive_c/Windows/System32/ntdll.dll'),
		'C:\\Windows\\System32\\ntdll.dll',
	);
	assert.equal(normalizeNtPath('/Sessions//0/../1/BaseNamedObjects/'), '\\Sessions\\1\\BaseNamedObjects');

	const h = ob.handles.allocate('File', { path: '/tmp/a' }, 1);
	assert.equal(ob.handles.get(h, 'File')?.object.path, '/tmp/a');
	assert.equal(ob.handles.close(h), NtStatus.STATUS_SUCCESS);
	assert.equal(ob.handles.get(h), undefined);
});
