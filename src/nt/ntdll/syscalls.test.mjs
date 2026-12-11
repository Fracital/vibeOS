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
	NtdllSyscallTable,
	NtdllStatus,
	CURRENT_PROCESS_HANDLE,
	CURRENT_THREAD_HANDLE,
	FileInformationClass,
	FsInformationClass,
	MemoryInformationClass,
	MemoryAllocationType,
	PageProtection,
	KeyDisposition,
	KeyInformationClass,
	KeyValueInformationClass,
	EventType,
	TimerType,
	WaitType,
	ObjectInformationClass,
	SystemInformationClass,
	ProcessInformationClass,
	ThreadInformationClass,
	FsControlCode,
	normalizeNtSyscallName,
	listSupportedSyscalls,
} = await import('./syscalls.ts');

const { NtAccessMask, NtFileDisposition, RegValueType } = await import('../types.ts');
const { TokenInformationClass, PrivilegeAttributes } = await import('../lsass.ts');
const { CsrApiNumber, HardErrorResponseOption } = await import('../csrss.ts');
const { DuplicateHandleOptions } = await import('../objectManager.ts');

test('normalizeNtSyscallName and listSupportedSyscalls handle Zw* -> Nt* aliasing', () => {
	assert.equal(normalizeNtSyscallName('ZwCreateFile'), 'NtCreateFile');
	assert.equal(normalizeNtSyscallName('ZwAlpcSendWaitReceivePort'), 'NtAlpcSendWaitReceivePort');
	assert.equal(normalizeNtSyscallName('NtClose'), 'NtClose');
	assert.equal(normalizeNtSyscallName('CsrClientCallServer'), 'CsrClientCallServer');
	assert.equal(normalizeNtSyscallName('Zw'), 'Zw');

	const all = listSupportedSyscalls();
	assert.ok(all.length >= 90);
	assert.ok(all.includes('NtCreateFile'));
	assert.ok(all.includes('NtAlpcSendWaitReceivePort'));
	assert.ok(all.includes('CsrClientCallServer'));

	const table = new NtdllSyscallTable();
	for (const fn of all) {
		assert.equal(table.hasSyscall(fn), true, `expected ${fn} to be supported`);
		if (fn.startsWith('Nt')) {
			const zw = `Zw${fn.slice(2)}`;
			assert.equal(table.hasSyscall(zw), true, `expected ${zw} alias to be supported`);
			assert.equal(typeof table.getSyscall(zw), 'function');
		}
	}

	const unknown = table.dispatch('ZwNonExistentSyscall');
	assert.equal(unknown.status, NtdllStatus.STATUS_NOT_IMPLEMENTED);
});

test('Files and I/O: create, read, write, query/set info, directory enum, volume, fsctl, delete, named pipes', async () => {
	const table = new NtdllSyscallTable();
	await table.objectManager.bootstrapPrefix(table.fs);

	// Create and write a file using ZwCreateFile alias via dispatch.
	const created = await table.dispatch(
		'ZwCreateFile',
		'C:\\Temp\\hello.txt',
		NtAccessMask.GENERIC_READ | NtAccessMask.GENERIC_WRITE,
		NtFileDisposition.FILE_CREATE,
	);
	assert.equal(created.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(created.ioStatusBlock.information, 2);

	const writeRes = await table.NtWriteFile(created.handle, 'Hello LiberNT!');
	assert.equal(writeRes.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(writeRes.bytesWritten, 14);

	// Rewind via NtSetInformationFile(FilePositionInformation) and read back.
	const seekRes = await table.NtSetInformationFile(
		created.handle,
		FileInformationClass.FilePositionInformation,
		{ currentByteOffset: 0 },
	);
	assert.equal(seekRes.status, NtdllStatus.STATUS_SUCCESS);

	const readRes = await table.NtReadFile(created.handle, 5);
	assert.equal(readRes.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(new TextDecoder().decode(readRes.data), 'Hello');

	// Query file information classes.
	const basic = await table.NtQueryInformationFile(created.handle, FileInformationClass.FileBasicInformation);
	assert.equal(basic.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(typeof basic.info.creationTime, 'bigint');

	const std = await table.NtQueryInformationFile(created.handle, FileInformationClass.FileStandardInformation);
	assert.equal(std.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(std.info.endOfFile, 14);

	const nameInfo = await table.NtQueryInformationFile(created.handle, FileInformationClass.FileNameInformation);
	assert.equal(nameInfo.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(nameInfo.info.fileName, '\\Temp\\hello.txt');

	const posInfo = await table.NtQueryInformationFile(created.handle, FileInformationClass.FilePositionInformation);
	assert.equal(posInfo.info.currentByteOffset, 5);

	const internalInfo = await table.NtQueryInformationFile(created.handle, FileInformationClass.FileInternalInformation);
	assert.equal(typeof internalInfo.info.indexNumber, 'bigint');

	// Truncate with FileEndOfFileInformation.
	const trunc = await table.NtSetInformationFile(
		created.handle,
		FileInformationClass.FileEndOfFileInformation,
		{ endOfFile: 5 },
	);
	assert.equal(trunc.status, NtdllStatus.STATUS_SUCCESS);
	const stdAfter = await table.NtQueryInformationFile(created.handle, FileInformationClass.FileStandardInformation);
	assert.equal(stdAfter.info.endOfFile, 5);

	// Volume info, flush, device ioctl, fsctl.
	const vol = table.NtQueryVolumeInformationFile(created.handle, FsInformationClass.FileFsVolumeInformation);
	assert.equal(vol.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(vol.info.volumeLabel, 'VIBEOS');

	const volSize = table.NtQueryVolumeInformationFile(created.handle, FsInformationClass.FileFsSizeInformation);
	assert.equal(volSize.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(volSize.info.bytesPerSector, 512);

	const volAttr = table.NtQueryVolumeInformationFile(created.handle, FsInformationClass.FileFsAttributeInformation);
	assert.equal(volAttr.info.fileSystemName, 'NTFS');

	const flush = await table.NtFlushBuffersFile(created.handle);
	assert.equal(flush.status, NtdllStatus.STATUS_SUCCESS);

	const ioctl = table.NtDeviceIoControlFile(created.handle, 0x002d1400, new Uint8Array([1, 2, 3]));
	assert.equal(ioctl.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(ioctl.outputBuffer.length, 3);

	const sparse = table.NtFsControlFile(created.handle, FsControlCode.FSCTL_SET_SPARSE);
	assert.equal(sparse.status, NtdllStatus.STATUS_SUCCESS);

	assert.equal(await table.dispatch('ZwClose', created.handle), NtdllStatus.STATUS_SUCCESS);

	// Query attributes & full attributes by path.
	const attrs = await table.NtQueryAttributesFile('C:\\Temp\\hello.txt');
	assert.equal(attrs.status, NtdllStatus.STATUS_SUCCESS);
	const fullAttrs = await table.NtQueryFullAttributesFile('C:\\Temp\\hello.txt');
	assert.equal(fullAttrs.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(fullAttrs.info.endOfFile, 5);

	// Directory enumeration with wildcard.
	const second = await table.NtCreateFile('C:\\Temp\\notes.log', NtAccessMask.GENERIC_WRITE, NtFileDisposition.FILE_CREATE);
	await table.NtClose(second.handle);

	const dir = await table.NtOpenFile('C:\\Temp', NtAccessMask.GENERIC_READ, { isDirectory: true });
	assert.equal(dir.status, NtdllStatus.STATUS_SUCCESS);
	const q1 = await table.NtQueryDirectoryFile(dir.handle, { fileNamePattern: '*.txt', returnSingleEntry: true });
	assert.equal(q1.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(q1.entries.length, 1);
	assert.equal(q1.entries[0].fileName, 'hello.txt');
	const q2 = await table.NtQueryDirectoryFile(dir.handle, { returnSingleEntry: true });
	assert.equal(q2.status, NtdllStatus.STATUS_NO_MORE_FILES);
	await table.NtClose(dir.handle);

	// Delete-on-close via FileDispositionInformation.
	const openForDel = await table.NtOpenFile('C:\\Temp\\hello.txt', NtAccessMask.DELETE);
	await table.NtSetInformationFile(openForDel.handle, FileInformationClass.FileDispositionInformation, { deleteFile: true });
	await table.NtClose(openForDel.handle);
	assert.equal((await table.NtQueryAttributesFile('C:\\Temp\\hello.txt')).status, NtdllStatus.STATUS_OBJECT_NAME_NOT_FOUND);

	// Direct NtDeleteFile.
	assert.equal(await table.NtDeleteFile('C:\\Temp\\notes.log'), NtdllStatus.STATUS_SUCCESS);

	// Named pipes: NtCreateNamedPipeFile + NtOpenFile + read/write + FSCTL_PIPE_PEEK.
	const pipeSrv = table.NtCreateNamedPipeFile('\\\\.\\pipe\\test_ipc');
	assert.equal(pipeSrv.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(table.NtFsControlFile(pipeSrv.handle, FsControlCode.FSCTL_PIPE_LISTEN).status, NtdllStatus.STATUS_SUCCESS);

	const pipeCli = await table.NtOpenFile('\\??\\pipe\\test_ipc', NtAccessMask.GENERIC_READ | NtAccessMask.GENERIC_WRITE);
	assert.equal(pipeCli.status, NtdllStatus.STATUS_SUCCESS);

	await table.NtWriteFile(pipeCli.handle, 'ping-pipe');
	const peek = table.NtFsControlFile(pipeSrv.handle, FsControlCode.FSCTL_PIPE_PEEK);
	assert.equal(new TextDecoder().decode(peek.outputBuffer), 'ping-pipe');

	const pipeRead = await table.NtReadFile(pipeSrv.handle);
	assert.equal(pipeRead.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(new TextDecoder().decode(pipeRead.data), 'ping-pipe');

	await table.NtClose(pipeCli.handle);
	await table.NtClose(pipeSrv.handle);
});

test('Virtual Memory and Sections: allocate, protect, read/write, query, shared section views', async () => {
	const table = new NtdllSyscallTable();
	await table.objectManager.bootstrapPrefix(table.fs);

	const alloc = table.NtAllocateVirtualMemory(
		CURRENT_PROCESS_HANDLE,
		0,
		8192,
		MemoryAllocationType.MEM_COMMIT | MemoryAllocationType.MEM_RESERVE,
		PageProtection.PAGE_READWRITE,
	);
	assert.equal(alloc.status, NtdllStatus.STATUS_SUCCESS);
	assert.ok(alloc.baseAddress > 0);
	assert.equal(alloc.regionSize, 8192);

	const payload = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
	const wr = table.NtWriteVirtualMemory(CURRENT_PROCESS_HANDLE, alloc.baseAddress + 16, payload);
	assert.equal(wr.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(wr.bytesWritten, 4);

	const rd = table.NtReadVirtualMemory(CURRENT_PROCESS_HANDLE, alloc.baseAddress + 16, 4);
	assert.equal(rd.status, NtdllStatus.STATUS_SUCCESS);
	assert.deepEqual([...rd.data], [0xde, 0xad, 0xbe, 0xef]);

	const prot = table.NtProtectVirtualMemory(
		CURRENT_PROCESS_HANDLE,
		alloc.baseAddress,
		8192,
		PageProtection.PAGE_READONLY,
	);
	assert.equal(prot.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(prot.oldProtect, PageProtection.PAGE_READWRITE);

	// Writing to PAGE_READONLY should fail with STATUS_ACCESS_DENIED.
	assert.equal(
		table.NtWriteVirtualMemory(CURRENT_PROCESS_HANDLE, alloc.baseAddress, payload).status,
		NtdllStatus.STATUS_ACCESS_DENIED,
	);

	const qvm = table.NtQueryVirtualMemory(CURRENT_PROCESS_HANDLE, alloc.baseAddress);
	assert.equal(qvm.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(qvm.info.protect, PageProtection.PAGE_READONLY);

	const free = table.NtFreeVirtualMemory(CURRENT_PROCESS_HANDLE, alloc.baseAddress);
	assert.equal(free.status, NtdllStatus.STATUS_SUCCESS);

	// Shared named Section mapped into two views.
	const sec = await table.NtCreateSection(
		NtAccessMask.GENERIC_ALL,
		'\\BaseNamedObjects\\SharedMem1',
		4096,
	);
	assert.equal(sec.status, NtdllStatus.STATUS_SUCCESS);

	const sec2 = table.dispatch('ZwOpenSection', NtAccessMask.GENERIC_ALL, '\\BaseNamedObjects\\SharedMem1');
	assert.equal(sec2.status, NtdllStatus.STATUS_SUCCESS);

	const view1 = table.NtMapViewOfSection(sec.sectionHandle, CURRENT_PROCESS_HANDLE);
	const view2 = table.NtMapViewOfSection(sec2.sectionHandle, CURRENT_PROCESS_HANDLE);
	assert.equal(view1.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(view2.status, NtdllStatus.STATUS_SUCCESS);
	assert.notEqual(view1.baseAddress, view2.baseAddress);

	const msg = new TextEncoder().encode('SHARED_SECTION');
	table.NtWriteVirtualMemory(CURRENT_PROCESS_HANDLE, view1.baseAddress, msg);
	const readFromView2 = table.NtReadVirtualMemory(CURRENT_PROCESS_HANDLE, view2.baseAddress, msg.length);
	assert.equal(new TextDecoder().decode(readFromView2.data), 'SHARED_SECTION');

	const secName = table.NtQueryVirtualMemory(
		CURRENT_PROCESS_HANDLE,
		view1.baseAddress,
		MemoryInformationClass.MemorySectionName,
	);
	assert.equal(secName.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(secName.info.sectionFileName, '\\BaseNamedObjects\\SharedMem1');

	assert.equal(await table.NtUnmapViewOfSection(CURRENT_PROCESS_HANDLE, view1.baseAddress), NtdllStatus.STATUS_SUCCESS);
	assert.equal(await table.NtUnmapViewOfSection(CURRENT_PROCESS_HANDLE, view2.baseAddress), NtdllStatus.STATUS_SUCCESS);
	await table.NtClose(sec.sectionHandle);
	await table.NtClose(sec2.sectionHandle);
});

test('Registry: create, open, set/query/delete values, enumerate, flush, and notify change', async () => {
	const table = new NtdllSyscallTable();

	const created = table.NtCreateKey(NtAccessMask.KEY_ALL_ACCESS, '\\Registry\\Machine\\Software\\VibeTest');
	assert.equal(created.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(created.disposition, KeyDisposition.REG_CREATED_NEW_KEY);

	// Subkey via rootDirectory handle.
	const sub = table.NtCreateKey(NtAccessMask.KEY_ALL_ACCESS, {
		rootDirectory: created.keyHandle,
		objectName: 'ChildKey',
	});
	assert.equal(sub.status, NtdllStatus.STATUS_SUCCESS);

	// Watch for changes on parent key with watchTree=true.
	const ev = table.NtCreateEvent(NtAccessMask.GENERIC_ALL, undefined, EventType.NotificationEvent, false);
	const watchStatus = table.NtNotifyChangeKey(created.keyHandle, ev.eventHandle, 0x0f, true);
	assert.equal(watchStatus, NtdllStatus.STATUS_PENDING);

	// Setting a value on the child key signals the watcher event.
	assert.equal(
		table.NtSetValueKey(sub.keyHandle, 'Version', { type: RegValueType.REG_DWORD, data: 42 }),
		NtdllStatus.STATUS_SUCCESS,
	);
	assert.equal(table.NtQueryEvent(ev.eventHandle).info.eventState, 1);

	// Open via ZwOpenKeyEx and query value.
	const opened = table.dispatch('ZwOpenKeyEx', NtAccessMask.KEY_READ, 'HKLM\\Software\\VibeTest\\ChildKey', 0);
	assert.equal(opened.status, NtdllStatus.STATUS_SUCCESS);

	const qv = table.NtQueryValueKey(opened.keyHandle, 'Version', KeyValueInformationClass.KeyValuePartialInformation);
	assert.equal(qv.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(qv.info.data, 42);

	// Enumerate subkeys and values.
	const enumKey0 = table.NtEnumerateKey(created.keyHandle, 0, KeyInformationClass.KeyBasicInformation);
	assert.equal(enumKey0.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(enumKey0.info.name, 'ChildKey');
	assert.equal(table.NtEnumerateKey(created.keyHandle, 1).status, NtdllStatus.STATUS_NO_MORE_ENTRIES);

	const enumVal0 = table.NtEnumerateValueKey(opened.keyHandle, 0);
	assert.equal(enumVal0.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(enumVal0.info.name, 'Version');
	assert.equal(table.NtEnumerateValueKey(opened.keyHandle, 1).status, NtdllStatus.STATUS_NO_MORE_ENTRIES);

	const qk = table.NtQueryKey(created.keyHandle, KeyInformationClass.KeyFullInformation);
	assert.equal(qk.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(qk.info.subKeys, 1);

	assert.equal(await table.NtFlushKey(created.keyHandle), NtdllStatus.STATUS_SUCCESS);
	assert.equal(table.NtDeleteValueKey(sub.keyHandle, 'Version'), NtdllStatus.STATUS_SUCCESS);
	assert.equal(table.NtDeleteKey(sub.keyHandle), NtdllStatus.STATUS_SUCCESS);

	await table.NtClose(opened.keyHandle);
	await table.NtClose(sub.keyHandle);
	await table.NtClose(created.keyHandle);
	await table.NtClose(ev.eventHandle);
});

test('Sync primitives and Object Manager: events, mutants, semaphores, timers, waits, directories, symlinks', async () => {
	const table = new NtdllSyscallTable();

	// SynchronizationEvent auto-resets after a single wait.
	const ev = table.NtCreateEvent(
		NtAccessMask.GENERIC_ALL,
		'\\BaseNamedObjects\\SyncEv1',
		EventType.SynchronizationEvent,
		false,
	);
	assert.equal(ev.status, NtdllStatus.STATUS_SUCCESS);

	const evOpen = table.NtOpenEvent(NtAccessMask.GENERIC_ALL, '\\BaseNamedObjects\\SyncEv1');
	assert.equal(evOpen.status, NtdllStatus.STATUS_SUCCESS);

	assert.equal(await table.NtWaitForSingleObject(ev.eventHandle, false, 0), NtdllStatus.STATUS_TIMEOUT);
	assert.equal(table.NtSetEvent(evOpen.eventHandle).previousState, 0);
	assert.equal(await table.NtWaitForSingleObject(ev.eventHandle, false, 0), NtdllStatus.STATUS_WAIT_0);
	// Auto-reset consumed the signal.
	assert.equal(table.NtQueryEvent(ev.eventHandle).info.eventState, 0);
	assert.equal(table.NtPulseEvent(ev.eventHandle).status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(table.NtClearEvent(ev.eventHandle), NtdllStatus.STATUS_SUCCESS);

	// Mutant: initialOwner=true, recursive wait, then two releases.
	const mut = table.NtCreateMutant(NtAccessMask.GENERIC_ALL, '\\BaseNamedObjects\\Mut1', true);
	assert.equal(mut.status, NtdllStatus.STATUS_SUCCESS);
	const mutOpen = table.NtOpenMutant(NtAccessMask.GENERIC_ALL, '\\BaseNamedObjects\\Mut1');
	assert.equal(mutOpen.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(await table.NtWaitForSingleObject(mut.mutantHandle, false, 0), NtdllStatus.STATUS_WAIT_0);
	assert.equal(table.NtReleaseMutant(mut.mutantHandle).previousCount, 2);
	assert.equal(table.NtReleaseMutant(mut.mutantHandle).previousCount, 1);
	assert.equal(table.NtReleaseMutant(mut.mutantHandle).status, NtdllStatus.STATUS_MUTANT_NOT_OWNED);

	// Semaphore: count 1, max 2.
	const sem = table.NtCreateSemaphore(NtAccessMask.GENERIC_ALL, '\\BaseNamedObjects\\Sem1', 1, 2);
	assert.equal(sem.status, NtdllStatus.STATUS_SUCCESS);
	const semOpen = table.NtOpenSemaphore(NtAccessMask.GENERIC_ALL, '\\BaseNamedObjects\\Sem1');
	assert.equal(semOpen.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(table.NtReleaseSemaphore(sem.semaphoreHandle, 1).previousCount, 1);
	assert.equal(
		table.NtReleaseSemaphore(sem.semaphoreHandle, 1).status,
		NtdllStatus.STATUS_SEMAPHORE_LIMIT_EXCEEDED,
	);
	assert.equal(await table.NtWaitForSingleObject(sem.semaphoreHandle, false, 0), NtdllStatus.STATUS_WAIT_0);

	// Timer: set dueTime=0 (immediate) and wait, then cancel.
	const tmr = table.NtCreateTimer(NtAccessMask.GENERIC_ALL, undefined, TimerType.NotificationTimer);
	assert.equal(tmr.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(table.NtSetTimer(tmr.timerHandle, 0).status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(await table.NtWaitForSingleObject(tmr.timerHandle, false, 0), NtdllStatus.STATUS_WAIT_0);
	assert.equal(table.NtCancelTimer(tmr.timerHandle).currentState, true);

	// WaitForMultipleObjects (WaitAny & WaitAll) + SignalAndWait.
	const evA = table.NtCreateEvent(NtAccessMask.GENERIC_ALL, undefined, EventType.NotificationEvent, false);
	const evB = table.NtCreateEvent(NtAccessMask.GENERIC_ALL, undefined, EventType.NotificationEvent, true);
	const anyRes = await table.NtWaitForMultipleObjects([evA.eventHandle, evB.eventHandle], WaitType.WaitAny, false, 0);
	assert.equal(anyRes, NtdllStatus.STATUS_WAIT_0 + 1);

	const sigWait = await table.NtSignalAndWaitForSingleObject(evA.eventHandle, evA.eventHandle, false, 0);
	assert.equal(sigWait, NtdllStatus.STATUS_WAIT_0);
	const allRes = await table.NtWaitForMultipleObjects([evA.eventHandle, evB.eventHandle], WaitType.WaitAll, false, 0);
	assert.equal(allRes, NtdllStatus.STATUS_WAIT_0);

	// Delay & Yield.
	assert.equal(await table.NtDelayExecution(false, 1), NtdllStatus.STATUS_SUCCESS);
	assert.equal(table.NtYieldExecution(), NtdllStatus.STATUS_SUCCESS);

	// Object Manager: NtQueryObject, NtDuplicateObject, DirectoryObject, SymbolicLinkObject.
	const qName = table.NtQueryObject(ev.eventHandle, ObjectInformationClass.ObjectNameInformation);
	assert.equal(qName.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(qName.info.name, '\\BaseNamedObjects\\SyncEv1');

	const qType = table.NtQueryObject(tmr.timerHandle, ObjectInformationClass.ObjectTypeInformation);
	assert.equal(qType.info.typeName, 'Timer');

	const dup = table.NtDuplicateObject(
		CURRENT_PROCESS_HANDLE,
		ev.eventHandle,
		CURRENT_PROCESS_HANDLE,
		0,
		0,
		DuplicateHandleOptions.DUPLICATE_SAME_ACCESS,
	);
	assert.equal(dup.status, NtdllStatus.STATUS_SUCCESS);
	assert.notEqual(dup.targetHandle, ev.eventHandle);

	const dirObj = table.NtOpenDirectoryObject(NtAccessMask.GENERIC_READ, '\\??');
	assert.equal(dirObj.status, NtdllStatus.STATUS_SUCCESS);
	const dirEntries = table.NtQueryDirectoryObject(dirObj.directoryHandle);
	assert.equal(dirEntries.status, NtdllStatus.STATUS_SUCCESS);
	assert.ok(dirEntries.entries.some((e) => e.name === 'C:'));

	const linkObj = table.NtOpenSymbolicLinkObject(NtAccessMask.GENERIC_READ, '\\??\\C:');
	assert.equal(linkObj.status, NtdllStatus.STATUS_SUCCESS);
	const linkTarget = table.NtQuerySymbolicLinkObject(linkObj.linkHandle);
	assert.equal(linkTarget.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(linkTarget.linkTarget, '\\Device\\HarddiskVolume1');

	for (const h of [
		ev.eventHandle,
		evOpen.eventHandle,
		dup.targetHandle,
		mut.mutantHandle,
		mutOpen.mutantHandle,
		sem.semaphoreHandle,
		semOpen.semaphoreHandle,
		tmr.timerHandle,
		evA.eventHandle,
		evB.eventHandle,
		dirObj.directoryHandle,
		linkObj.linkHandle,
	]) {
		await table.NtClose(h);
	}
});

test('Process, Thread, Token, IOCP, Time, HardError, ALPC, and CSR integration', async () => {
	const table = new NtdllSyscallTable();

	// NtQuerySystemInformation across all 7 supported classes.
	for (const cls of [
		SystemInformationClass.SystemBasicInformation,
		SystemInformationClass.SystemProcessorInformation,
		SystemInformationClass.SystemPerformanceInformation,
		SystemInformationClass.SystemTimeOfDayInformation,
		SystemInformationClass.SystemProcessInformation,
		SystemInformationClass.SystemModuleInformation,
		SystemInformationClass.SystemHandleInformation,
	]) {
		const res = table.NtQuerySystemInformation(cls);
		assert.equal(res.status, NtdllStatus.STATUS_SUCCESS);
		assert.ok(res.info);
	}

	// Process info & NtOpenProcess.
	const pBasic = table.NtQueryInformationProcess(CURRENT_PROCESS_HANDLE, ProcessInformationClass.ProcessBasicInformation);
	assert.equal(pBasic.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(pBasic.info.uniqueProcessId, table.currentPid);

	assert.equal(
		table.NtSetInformationProcess(CURRENT_PROCESS_HANDLE, ProcessInformationClass.ProcessBasePriority, { basePriority: 10 }),
		NtdllStatus.STATUS_SUCCESS,
	);
	const openProc = table.NtOpenProcess(NtAccessMask.GENERIC_READ, { uniqueProcess: table.currentPid });
	assert.equal(openProc.status, NtdllStatus.STATUS_SUCCESS);
	await table.NtClose(openProc.processHandle);

	// Thread lifecycle: create suspended, suspend, resume, query/set info, terminate.
	const th = table.NtCreateThreadEx(NtAccessMask.GENERIC_ALL, CURRENT_PROCESS_HANDLE, 0x00402000, 0x1234, 1);
	assert.equal(th.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(table.NtSuspendThread(th.threadHandle).previousSuspendCount, 1);
	assert.equal(table.NtResumeThread(th.threadHandle).previousSuspendCount, 2);
	assert.equal(table.NtResumeThread(th.threadHandle).previousSuspendCount, 1);

	const thInfo = table.NtQueryInformationThread(th.threadHandle, ThreadInformationClass.ThreadQuerySetWin32StartAddress);
	assert.equal(thInfo.info.startAddress, 0x00402000);

	assert.equal(
		table.NtSetInformationThread(th.threadHandle, ThreadInformationClass.ThreadHideFromDebugger, {}),
		NtdllStatus.STATUS_SUCCESS,
	);
	assert.equal(table.NtTerminateThread(th.threadHandle, NtdllStatus.STATUS_SUCCESS), NtdllStatus.STATUS_SUCCESS);
	assert.equal(await table.NtWaitForSingleObject(th.threadHandle, false, 0), NtdllStatus.STATUS_WAIT_0);
	await table.NtClose(th.threadHandle);

	// Tokens via LocalSecurityAuthority.
	const pTok = table.NtOpenProcessToken(CURRENT_PROCESS_HANDLE, NtAccessMask.GENERIC_ALL);
	assert.equal(pTok.status, NtdllStatus.STATUS_SUCCESS);

	const tokUser = table.NtQueryInformationToken(pTok.tokenHandle, TokenInformationClass.TokenUser);
	assert.equal(tokUser.status, NtdllStatus.STATUS_SUCCESS);
	assert.ok(tokUser.info.user.sid.startsWith('S-1-5-21-'));

	const adj = table.NtAdjustPrivilegesToken(pTok.tokenHandle, false, [
		{ name: 'SeDebugPrivilege', enable: true },
	]);
	assert.equal(adj.status, NtdllStatus.STATUS_SUCCESS);
	const tokPrivs = table.NtQueryInformationToken(pTok.tokenHandle, TokenInformationClass.TokenPrivileges);
	const dbgPriv = tokPrivs.info.privileges.find((p) => p.name === 'SeDebugPrivilege');
	assert.ok((dbgPriv.attributes & PrivilegeAttributes.SE_PRIVILEGE_ENABLED) !== 0);

	// Thread token (openAsSelf fallback).
	const tTok = table.NtOpenThreadToken(CURRENT_THREAD_HANDLE, NtAccessMask.GENERIC_READ, true);
	assert.equal(tTok.status, NtdllStatus.STATUS_SUCCESS);
	await table.NtClose(tTok.tokenHandle);
	await table.NtClose(pTok.tokenHandle);

	// System time & performance counter.
	const st = table.NtQuerySystemTime();
	assert.equal(st.status, NtdllStatus.STATUS_SUCCESS);
	assert.ok(st.systemTime > 130_000_000_000_000_000n);
	const qpc = table.NtQueryPerformanceCounter();
	assert.equal(qpc.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(qpc.performanceFrequency, 10_000_000n);

	// I/O Completion Port.
	const iocp = table.NtCreateIoCompletion(NtAccessMask.GENERIC_ALL, undefined, 2);
	assert.equal(iocp.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(table.NtSetIoCompletion(iocp.ioCompletionHandle, 0x101, 0x202, NtdllStatus.STATUS_SUCCESS, 64), NtdllStatus.STATUS_SUCCESS);
	const removed = await table.NtRemoveIoCompletion(iocp.ioCompletionHandle, 0);
	assert.equal(removed.status, NtdllStatus.STATUS_SUCCESS);
	assert.equal(removed.keyContext, 0x101);
	assert.equal(removed.apcContext, 0x202);
	assert.equal(removed.ioStatusBlock.information, 64);
	assert.equal((await table.NtRemoveIoCompletion(iocp.ioCompletionHandle, 0)).status, NtdllStatus.STATUS_TIMEOUT);
	await table.NtClose(iocp.ioCompletionHandle);

	// NtRaiseHardError delegates to CsrssServer.
	const he = table.NtRaiseHardError(0xc0000135, ['missing.dll'], HardErrorResponseOption.OptionOk);
	assert.equal(he.status, NtdllStatus.STATUS_SUCCESS);
	assert.ok(he.message.includes('missing.dll'));
	assert.equal(table.csrss.getHardErrorQueue().length, 1);

	// ALPC ports backed by AlpcBus (both legacy NtCreatePort and modern NtAlpc* + Zw* alias).
	const srv = table.NtAlpcCreatePort('\\RPC Control\\TestAlpc', (msg) => ({
		status: NtdllStatus.STATUS_SUCCESS,
		payload: { echoed: msg.payload, op: msg.opcode },
	}));
	assert.equal(srv.status, NtdllStatus.STATUS_SUCCESS);

	const cli = table.dispatch('ZwAlpcConnectPort', '\\RPC Control\\TestAlpc');
	assert.equal(cli.status, NtdllStatus.STATUS_SUCCESS);

	const reply = await table.NtAlpcSendWaitReceivePort(cli.portHandle, {
		opcode: 'PING',
		payload: { value: 99 },
	});
	assert.equal(reply.status, NtdllStatus.STATUS_SUCCESS);
	assert.deepEqual(reply.payload, { echoed: { value: 99 }, op: 'PING' });
	assert.equal(table.NtAlpcDisconnectPort(cli.portHandle), NtdllStatus.STATUS_SUCCESS);

	// Legacy LPC wrappers.
	const lpcSrv = table.NtCreatePort('\\RPC Control\\TestLpc', (msg) => ({ ok: msg.opcode }));
	assert.equal(lpcSrv.status, NtdllStatus.STATUS_SUCCESS);
	const lpcCli = table.NtConnectPort('\\RPC Control\\TestLpc');
	assert.equal(lpcCli.status, NtdllStatus.STATUS_SUCCESS);
	const lpcReply = await table.NtRequestWaitReplyPort(lpcCli.portHandle, { opcode: 7 });
	assert.equal(lpcReply.status, NtdllStatus.STATUS_SUCCESS);
	assert.deepEqual(lpcReply.payload, { ok: 7 });
	assert.equal(table.NtAlpcDisconnectPort(lpcCli.portHandle), NtdllStatus.STATUS_SUCCESS);

	// CSR calls backed by CsrssServer.
	assert.equal(table.CsrGetProcessId(), table.csrss.pid);
	const csrTh = table.CsrNewThread();
	assert.equal(csrTh.status, NtdllStatus.STATUS_SUCCESS);

	const allocCon = table.CsrClientCallServer({
		apiNumber: CsrApiNumber.CSR_API_ALLOC_CONSOLE,
		payload: { title: 'Test Console' },
	});
	assert.equal(allocCon.status, NtdllStatus.STATUS_SUCCESS);
	assert.ok(allocCon.data.consoleId >= 1);

	const setShut = table.CsrClientCallServer({
		apiNumber: CsrApiNumber.CSR_API_SET_SHUTDOWN_PARAMETERS,
		payload: { level: 0x300, flags: 1 },
	});
	assert.equal(setShut.status, NtdllStatus.STATUS_SUCCESS);
	const getShut = table.CsrClientCallServer({
		apiNumber: CsrApiNumber.CSR_API_GET_SHUTDOWN_PARAMETERS,
	});
	assert.equal(getShut.data.level, 0x300);

	// NtTerminateProcess marks process terminated and unregisters from CSR.
	assert.equal(table.NtTerminateProcess(CURRENT_PROCESS_HANDLE, NtdllStatus.STATUS_SUCCESS), NtdllStatus.STATUS_SUCCESS);
	assert.equal(table.getProcessState().terminated, true);
	assert.equal(table.csrss.getProcess(table.currentPid), undefined);
});
