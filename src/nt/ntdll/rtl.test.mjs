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

const rtlMod = await import('./rtl.ts');
const { GuestMemory } = await import('../x86hle/memory.ts');

const {
	FlatMemoryView,
	NtdllRtlRuntime,
	NTSTATUS,
	WIN32_ERROR,
	RTL_PATH_TYPE,
	HEAP_ZERO_MEMORY,
	HEAP_REALLOC_IN_PLACE_ONLY,
	HASH_STRING_ALGORITHM_DEFAULT,
	HASH_STRING_ALGORITHM_X65599,
	HASH_STRING_ALGORITHM_INVALID,
	COMPRESSION_FORMAT_LZNT1,
	RTL_CONDITION_VARIABLE_LOCKMODE_SHARED,
	VER_MAJORVERSION,
	VER_MINORVERSION,
	VER_BUILDNUMBER,
	VER_SUITENAME,
	VER_PRODUCT_TYPE,
	VER_EQUAL,
	VER_GREATER_EQUAL,
	VER_LESS,
	VER_AND,
	VER_SUITE_SINGLEUSERTS,
	VER_NT_WORKSTATION,
	VerSetConditionMask,
	RtlNtStatusToDosError,
	rtlComputeCrc32,
	rtlUniformStep,
	decompressLznt1,
	compressLznt1,
	tryDispatchRtl,
} = rtlMod;

function allocWStr(rtl, text) {
	const buf = rtl.RtlAllocateHeap(rtl.defaultProcessHeap, HEAP_ZERO_MEMORY, (text.length + 1) * 2);
	rtl.mem.writeWString(buf, text);
	return buf;
}

function allocCStr(rtl, text) {
	const buf = rtl.RtlAllocateHeap(rtl.defaultProcessHeap, HEAP_ZERO_MEMORY, text.length + 1);
	for (let i = 0; i < text.length; i++) rtl.mem.writeU8(buf + i, text.charCodeAt(i) & 0xff);
	rtl.mem.writeU8(buf + text.length, 0);
	return buf;
}

function readUStr(rtl, ptr) {
	const len = rtl.mem.readU16(ptr);
	const maxLen = rtl.mem.readU16(ptr + 2);
	const buf = rtl.mem.readU32(ptr + 4);
	let text = '';
	for (let i = 0; i < (len >>> 1); i++) {
		text += String.fromCharCode(rtl.mem.readU16(buf + i * 2));
	}
	return { len, maxLen, buf, text };
}

test('NTSTATUS to Win32 DOS error table', () => {
	assert.equal(RtlNtStatusToDosError(NTSTATUS.STATUS_SUCCESS), WIN32_ERROR.ERROR_SUCCESS);
	assert.equal(RtlNtStatusToDosError(NTSTATUS.STATUS_OBJECT_NAME_NOT_FOUND), WIN32_ERROR.ERROR_FILE_NOT_FOUND);
	assert.equal(RtlNtStatusToDosError(NTSTATUS.STATUS_OBJECT_PATH_NOT_FOUND), WIN32_ERROR.ERROR_PATH_NOT_FOUND);
	assert.equal(RtlNtStatusToDosError(NTSTATUS.STATUS_ACCESS_DENIED), WIN32_ERROR.ERROR_ACCESS_DENIED);
	assert.equal(RtlNtStatusToDosError(NTSTATUS.STATUS_BUFFER_TOO_SMALL), WIN32_ERROR.ERROR_INSUFFICIENT_BUFFER);
	assert.equal(RtlNtStatusToDosError(NTSTATUS.STATUS_BUFFER_OVERFLOW), WIN32_ERROR.ERROR_MORE_DATA);
	assert.equal(RtlNtStatusToDosError(NTSTATUS.STATUS_NO_MORE_FILES), WIN32_ERROR.ERROR_NO_MORE_FILES);
	assert.equal(RtlNtStatusToDosError(NTSTATUS.STATUS_PENDING), WIN32_ERROR.ERROR_IO_PENDING);
	assert.equal(RtlNtStatusToDosError(NTSTATUS.STATUS_TIMEOUT), WIN32_ERROR.ERROR_TIMEOUT);
	assert.equal(RtlNtStatusToDosError(NTSTATUS.STATUS_INVALID_HANDLE), WIN32_ERROR.ERROR_INVALID_HANDLE);
	assert.equal(RtlNtStatusToDosError(NTSTATUS.STATUS_INVALID_PARAMETER), WIN32_ERROR.ERROR_INVALID_PARAMETER);
	assert.equal(RtlNtStatusToDosError(NTSTATUS.STATUS_NOT_IMPLEMENTED), WIN32_ERROR.ERROR_INVALID_FUNCTION);
	assert.equal(RtlNtStatusToDosError(NTSTATUS.STATUS_OBJECT_NAME_COLLISION), WIN32_ERROR.ERROR_ALREADY_EXISTS);
	assert.equal(RtlNtStatusToDosError(NTSTATUS.STATUS_SHARING_VIOLATION), WIN32_ERROR.ERROR_SHARING_VIOLATION);
	assert.equal(RtlNtStatusToDosError(NTSTATUS.STATUS_END_OF_FILE), WIN32_ERROR.ERROR_HANDLE_EOF);
	assert.equal(RtlNtStatusToDosError(NTSTATUS.STATUS_DLL_NOT_FOUND), WIN32_ERROR.ERROR_MOD_NOT_FOUND);
	assert.equal(RtlNtStatusToDosError(NTSTATUS.STATUS_ENTRYPOINT_NOT_FOUND), WIN32_ERROR.ERROR_PROC_NOT_FOUND);
	assert.equal(RtlNtStatusToDosError(NTSTATUS.STATUS_PRIVILEGE_NOT_HELD), WIN32_ERROR.ERROR_PRIVILEGE_NOT_HELD);
	// Facility Win32 passthrough
	assert.equal(RtlNtStatusToDosError(0x80070005), 5);
	// Unmapped status falls back to ERROR_MR_MID_NOT_FOUND (317)
	assert.equal(RtlNtStatusToDosError(0xc000fefe), WIN32_ERROR.ERROR_MR_MID_NOT_FOUND);

	const rtl = new NtdllRtlRuntime();
	assert.equal(rtl.RtlNtStatusToDosError(NTSTATUS.STATUS_ACCESS_DENIED), 5);
	assert.equal(rtl.getLastStatus(), NTSTATUS.STATUS_ACCESS_DENIED);
});

test('String library: Unicode, ANSI, case, compare, prefix, hash, integer conversions', () => {
	const rtl = new NtdllRtlRuntime();
	const h = rtl.defaultProcessHeap;

	const uStr1 = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 8);
	const rawW = allocWStr(rtl, 'Hello');
	assert.equal(rtl.RtlInitUnicodeStringEx(uStr1, rawW), NTSTATUS.STATUS_SUCCESS);
	assert.deepEqual(readUStr(rtl, uStr1), { len: 10, maxLen: 12, buf: rawW, text: 'Hello' });

	// ANSI <-> Unicode conversion
	const aStr = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 8);
	const rawA = allocCStr(rtl, 'World');
	rtl.RtlInitAnsiString(aStr, rawA);
	assert.equal(rtl.mem.readU16(aStr), 5);

	const uFromA = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 8);
	assert.equal(rtl.RtlAnsiStringToUnicodeString(uFromA, aStr, true), NTSTATUS.STATUS_SUCCESS);
	assert.equal(readUStr(rtl, uFromA).text, 'World');

	const aFromU = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 8);
	assert.equal(rtl.RtlUnicodeStringToAnsiString(aFromU, uFromA, true), NTSTATUS.STATUS_SUCCESS);
	assert.equal(rtl.mem.readCString(rtl.mem.readU32(aFromU + 4)), 'World');
	rtl.RtlFreeAnsiString(aFromU);
	assert.equal(rtl.mem.readU32(aFromU + 4), 0);

	// Copy + Append
	const dst = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 8);
	const dstBuf = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 64);
	rtl.mem.writeU16(dst + 0, 0);
	rtl.mem.writeU16(dst + 2, 64);
	rtl.mem.writeU32(dst + 4, dstBuf);
	rtl.RtlCopyUnicodeString(dst, uStr1);
	assert.equal(rtl.RtlAppendUnicodeToString(dst, allocWStr(rtl, ' ')), NTSTATUS.STATUS_SUCCESS);
	assert.equal(rtl.RtlAppendUnicodeStringToString(dst, uFromA), NTSTATUS.STATUS_SUCCESS);
	assert.equal(readUStr(rtl, dst).text, 'Hello World');

	// Compare / Equal / Prefix
	const lower = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 8);
	rtl.RtlInitUnicodeString(lower, allocWStr(rtl, 'hello world'));
	assert.notEqual(rtl.RtlCompareUnicodeString(dst, lower, false), 0);
	assert.equal(rtl.RtlCompareUnicodeString(dst, lower, true), 0);
	assert.equal(rtl.RtlEqualUnicodeString(dst, lower, false), false);
	assert.equal(rtl.RtlEqualUnicodeString(dst, lower, true), true);
	assert.equal(rtl.RtlPrefixUnicodeString(uStr1, lower, true), true);
	assert.equal(rtl.RtlPrefixUnicodeString(uStr1, lower, false), false);

	// Upcase / Downcase
	assert.equal(rtl.RtlUpcaseUnicodeChar('a'.charCodeAt(0)), 'A'.charCodeAt(0));
	assert.equal(rtl.RtlDowncaseUnicodeChar('Z'.charCodeAt(0)), 'z'.charCodeAt(0));
	const upStr = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 8);
	assert.equal(rtl.RtlUpcaseUnicodeString(upStr, dst, true), NTSTATUS.STATUS_SUCCESS);
	assert.equal(readUStr(rtl, upStr).text, 'HELLO WORLD');
	const downStr = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 8);
	assert.equal(rtl.RtlDowncaseUnicodeString(downStr, upStr, true), NTSTATUS.STATUS_SUCCESS);
	assert.equal(readUStr(rtl, downStr).text, 'hello world');

	// Hash (x65599)
	const hashOut1 = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 4);
	const hashOut2 = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 4);
	assert.equal(rtl.RtlHashUnicodeString(dst, true, HASH_STRING_ALGORITHM_DEFAULT, hashOut1), NTSTATUS.STATUS_SUCCESS);
	assert.equal(rtl.RtlHashUnicodeString(upStr, true, HASH_STRING_ALGORITHM_X65599, hashOut2), NTSTATUS.STATUS_SUCCESS);
	assert.equal(rtl.mem.readU32(hashOut1), rtl.mem.readU32(hashOut2));
	assert.equal(
		rtl.RtlHashUnicodeString(dst, true, HASH_STRING_ALGORITHM_INVALID, hashOut1),
		NTSTATUS.STATUS_INVALID_PARAMETER,
	);

	// Integer <-> UnicodeString
	const numBuf = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 64);
	const numStr = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 8);
	rtl.mem.writeU16(numStr + 0, 0);
	rtl.mem.writeU16(numStr + 2, 64);
	rtl.mem.writeU32(numStr + 4, numBuf);

	assert.equal(rtl.RtlIntegerToUnicodeString(0xdeadbeef, 16, numStr), NTSTATUS.STATUS_SUCCESS);
	assert.equal(readUStr(rtl, numStr).text, 'DEADBEEF');

	const parsedOut = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 4);
	assert.equal(rtl.RtlUnicodeStringToInteger(numStr, 16, parsedOut), NTSTATUS.STATUS_SUCCESS);
	assert.equal(rtl.mem.readU32(parsedOut), 0xdeadbeef);

	rtl.RtlInitUnicodeString(numStr, allocWStr(rtl, '  -42'));
	assert.equal(rtl.RtlUnicodeStringToInteger(numStr, 0, parsedOut), NTSTATUS.STATUS_SUCCESS);
	assert.equal(rtl.mem.readU32(parsedOut), (-42) >>> 0);

	rtl.RtlInitUnicodeString(numStr, allocWStr(rtl, '0x1234'));
	assert.equal(rtl.RtlUnicodeStringToInteger(numStr, 0, parsedOut), NTSTATUS.STATUS_SUCCESS);
	assert.equal(rtl.mem.readU32(parsedOut), 0x1234);

	rtl.RtlFreeUnicodeString(uFromA);
	rtl.RtlFreeUnicodeString(upStr);
	rtl.RtlFreeUnicodeString(downStr);
});

test('Path library: RtlDetermineDosPathNameType_U, RtlGetFullPathName_U, RtlDosPathNameToNtPathName_U', () => {
	const rtl = new NtdllRtlRuntime(undefined, { currentDirectory: 'C:\\Windows\\System32' });
	const h = rtl.defaultProcessHeap;

	assert.equal(rtl.RtlDetermineDosPathNameType_U(allocWStr(rtl, '\\\\server\\share\\a.txt')), RTL_PATH_TYPE.RtlPathTypeUncAbsolute);
	assert.equal(rtl.RtlDetermineDosPathNameType_U(allocWStr(rtl, 'C:\\Temp\\x')), RTL_PATH_TYPE.RtlPathTypeDriveAbsolute);
	assert.equal(rtl.RtlDetermineDosPathNameType_U(allocWStr(rtl, 'C:foo\\bar')), RTL_PATH_TYPE.RtlPathTypeDriveRelative);
	assert.equal(rtl.RtlDetermineDosPathNameType_U(allocWStr(rtl, '\\rooted\\file')), RTL_PATH_TYPE.RtlPathTypeRooted);
	assert.equal(rtl.RtlDetermineDosPathNameType_U(allocWStr(rtl, 'rel\\file.txt')), RTL_PATH_TYPE.RtlPathTypeRelative);
	assert.equal(rtl.RtlDetermineDosPathNameType_U(allocWStr(rtl, '\\\\.\\PhysicalDrive0')), RTL_PATH_TYPE.RtlPathTypeLocalDevice);
	assert.equal(rtl.RtlDetermineDosPathNameType_U(allocWStr(rtl, '\\\\.')), RTL_PATH_TYPE.RtlPathTypeRootLocalDevice);

	const outBuf = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 512);
	const filePartOut = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 4);
	const relSrc = allocWStr(rtl, '..\\notepad.exe');
	// Too small buffer returns required bytes including NUL
	const reqBytes = rtl.RtlGetFullPathName_U(relSrc, 8, outBuf, filePartOut);
	assert.equal(reqBytes, ('C:\\Windows\\notepad.exe'.length + 1) * 2);

	const writtenBytes = rtl.RtlGetFullPathName_U(relSrc, 512, outBuf, filePartOut);
	assert.equal(writtenBytes, 'C:\\Windows\\notepad.exe'.length * 2);
	assert.equal(rtl.mem.readWString(outBuf), 'C:\\Windows\\notepad.exe');
	assert.equal(rtl.mem.readWString(rtl.mem.readU32(filePartOut)), 'notepad.exe');

	// DOS -> NT path conversion
	const ntPath = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 8);
	assert.equal(rtl.RtlDosPathNameToNtPathName_U(relSrc, ntPath, filePartOut, 0), true);
	assert.equal(readUStr(rtl, ntPath).text, '\\??\\C:\\Windows\\notepad.exe');
	assert.equal(rtl.mem.readWString(rtl.mem.readU32(filePartOut)), 'notepad.exe');
	rtl.RtlFreeUnicodeString(ntPath);

	assert.equal(
		rtl.RtlDosPathNameToNtPathName_U(allocWStr(rtl, '\\\\filesrv\\public\\doc.txt'), ntPath, 0, 0),
		true,
	);
	assert.equal(readUStr(rtl, ntPath).text, '\\??\\UNC\\filesrv\\public\\doc.txt');
	rtl.RtlFreeUnicodeString(ntPath);

	assert.equal(
		rtl.RtlDosPathNameToNtPathName_U(allocWStr(rtl, '\\\\.\\pipe\\test'), ntPath, 0, 0),
		true,
	);
	assert.equal(readUStr(rtl, ntPath).text, '\\??\\pipe\\test');
	rtl.RtlFreeUnicodeString(ntPath);
});

test('Heap manager: create, alloc, size, realloc, validate, getProcessHeaps, free, destroy', () => {
	const rtl = new NtdllRtlRuntime();
	const customHeap = rtl.RtlCreateHeap(0, 0, 0, 0, 0, 0);
	assert.notEqual(customHeap, 0);
	assert.notEqual(customHeap, rtl.defaultProcessHeap);

	const p1 = rtl.RtlAllocateHeap(customHeap, HEAP_ZERO_MEMORY, 32);
	assert.notEqual(p1, 0);
	assert.equal(rtl.RtlSizeHeap(customHeap, 0, p1), 32);
	assert.equal(rtl.RtlValidateHeap(customHeap, 0, p1), true);
	assert.equal(rtl.RtlValidateHeap(customHeap, 0, 0xdead0000), false);
	assert.equal(rtl.RtlZeroHeap(customHeap, 0), true);

	for (let i = 0; i < 32; i++) assert.equal(rtl.mem.readU8(p1 + i), 0);
	rtl.mem.writeU32(p1, 0x11223344);

	// In-place grow fails when HEAP_REALLOC_IN_PLACE_ONLY is set
	assert.equal(rtl.RtlReAllocateHeap(customHeap, HEAP_REALLOC_IN_PLACE_ONLY, p1, 64), 0);
	// Normal grow succeeds and preserves data + zeroes new tail
	const p2 = rtl.RtlReAllocateHeap(customHeap, HEAP_ZERO_MEMORY, p1, 64);
	assert.notEqual(p2, 0);
	assert.equal(rtl.mem.readU32(p2), 0x11223344);
	assert.equal(rtl.mem.readU32(p2 + 60), 0);
	assert.equal(rtl.RtlSizeHeap(customHeap, 0, p2), 64);

	const heapsBuf = rtl.RtlAllocateHeap(rtl.defaultProcessHeap, HEAP_ZERO_MEMORY, 16);
	const count = rtl.RtlGetProcessHeaps(4, heapsBuf);
	assert.equal(count, 2);
	assert.equal(rtl.mem.readU32(heapsBuf), rtl.defaultProcessHeap);
	assert.equal(rtl.mem.readU32(heapsBuf + 4), customHeap);

	assert.equal(rtl.RtlFreeHeap(customHeap, 0, p2), true);
	assert.equal(rtl.RtlSizeHeap(customHeap, 0, p2), 0xffffffff);
	assert.equal(rtl.RtlDestroyHeap(rtl.defaultProcessHeap), rtl.defaultProcessHeap);
	assert.equal(rtl.RtlDestroyHeap(customHeap), 0);
	assert.equal(rtl.RtlValidateHeap(customHeap, 0, 0), false);
});

test('Synchronization: CriticalSection, SRWLock, ConditionVariable, RunOnce', () => {
	const rtl = new NtdllRtlRuntime();
	const h = rtl.defaultProcessHeap;

	// Critical Section
	const cs = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 24);
	assert.equal(rtl.RtlInitializeCriticalSectionAndSpinCount(cs, 4000), NTSTATUS.STATUS_SUCCESS);
	assert.equal(rtl.mem.readU32(cs + 4), 0xffffffff);
	assert.equal(rtl.mem.readU32(cs + 20), 4000);

	assert.equal(rtl.RtlEnterCriticalSection(cs), NTSTATUS.STATUS_SUCCESS);
	assert.equal(rtl.mem.readU32(cs + 8), 1);
	assert.equal(rtl.mem.readU32(cs + 12), 1);
	// Same thread can re-enter
	assert.equal(rtl.RtlTryEnterCriticalSection(cs), true);
	assert.equal(rtl.mem.readU32(cs + 8), 2);
	// Different thread cannot TryEnter
	rtl.setCurrentThreadId(2);
	assert.equal(rtl.RtlTryEnterCriticalSection(cs), false);
	rtl.setCurrentThreadId(1);

	assert.equal(rtl.RtlLeaveCriticalSection(cs), NTSTATUS.STATUS_SUCCESS);
	assert.equal(rtl.mem.readU32(cs + 8), 1);
	assert.equal(rtl.RtlLeaveCriticalSection(cs), NTSTATUS.STATUS_SUCCESS);
	assert.equal(rtl.mem.readU32(cs + 8), 0);
	assert.equal(rtl.mem.readU32(cs + 12), 0);
	assert.equal(rtl.RtlDeleteCriticalSection(cs), NTSTATUS.STATUS_SUCCESS);

	// SRW Lock
	const srw = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 4);
	rtl.RtlInitializeSRWLock(srw);
	assert.equal(rtl.RtlTryAcquireSRWLockExclusive(srw), true);
	assert.equal(rtl.RtlTryAcquireSRWLockExclusive(srw), false);
	assert.equal(rtl.RtlTryAcquireSRWLockShared(srw), false);
	rtl.RtlReleaseSRWLockExclusive(srw);

	assert.equal(rtl.RtlTryAcquireSRWLockShared(srw), true);
	assert.equal(rtl.RtlTryAcquireSRWLockShared(srw), true);
	assert.equal(rtl.RtlTryAcquireSRWLockExclusive(srw), false);
	rtl.RtlReleaseSRWLockShared(srw);
	assert.equal(rtl.RtlTryAcquireSRWLockExclusive(srw), false);
	rtl.RtlReleaseSRWLockShared(srw);
	assert.equal(rtl.RtlTryAcquireSRWLockExclusive(srw), true);
	rtl.RtlReleaseSRWLockExclusive(srw);

	// Condition Variable
	const cv = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 4);
	rtl.RtlInitializeConditionVariable(cv);
	rtl.RtlInitializeCriticalSection(cs);
	rtl.RtlEnterCriticalSection(cs);
	assert.equal(rtl.RtlSleepConditionVariableCS(cv, cs, 0), NTSTATUS.STATUS_TIMEOUT);
	rtl.RtlWakeConditionVariable(cv);
	assert.equal(rtl.RtlSleepConditionVariableCS(cv, cs, 0), NTSTATUS.STATUS_SUCCESS);
	rtl.RtlLeaveCriticalSection(cs);

	rtl.RtlAcquireSRWLockShared(srw);
	rtl.RtlWakeAllConditionVariable(cv);
	assert.equal(
		rtl.RtlSleepConditionVariableSRW(cv, srw, 0, RTL_CONDITION_VARIABLE_LOCKMODE_SHARED),
		NTSTATUS.STATUS_SUCCESS,
	);
	rtl.RtlReleaseSRWLockShared(srw);

	// RunOnce
	const ro = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 4);
	const ctxOut = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 4);
	rtl.RtlRunOnceInitialize(ro);
	let calls = 0;
	const initCb = (_ptr, param) => {
		calls++;
		return { ok: true, context: param + 1 };
	};
	assert.equal(rtl.RtlRunOnceExecuteOnce(ro, initCb, 0x100, ctxOut), NTSTATUS.STATUS_SUCCESS);
	assert.equal(calls, 1);
	assert.equal(rtl.mem.readU32(ctxOut), 0x101);
	assert.equal(rtl.RtlRunOnceExecuteOnce(ro, initCb, 0x200, ctxOut), NTSTATUS.STATUS_SUCCESS);
	assert.equal(calls, 1);
	assert.equal(rtl.mem.readU32(ctxOut), 0x101);
});

test('Version: RtlGetVersion, RtlGetNtVersionNumbers, RtlVerifyVersionInfo', () => {
	const rtl = new NtdllRtlRuntime();
	const h = rtl.defaultProcessHeap;

	const ver = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 284);
	rtl.mem.writeU32(ver, 284);
	assert.equal(rtl.RtlGetVersion(ver), NTSTATUS.STATUS_SUCCESS);
	assert.equal(rtl.mem.readU32(ver + 4), 10);
	assert.equal(rtl.mem.readU32(ver + 8), 0);
	assert.equal(rtl.mem.readU32(ver + 12), 19045);
	assert.equal(rtl.mem.readU16(ver + 280), VER_SUITE_SINGLEUSERTS);
	assert.equal(rtl.mem.readU8(ver + 282), VER_NT_WORKSTATION);

	const maj = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 4);
	const min = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 4);
	const bld = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 4);
	rtl.RtlGetNtVersionNumbers(maj, min, bld);
	assert.equal(rtl.mem.readU32(maj), 10);
	assert.equal(rtl.mem.readU32(min), 0);
	assert.equal(rtl.mem.readU32(bld), (0xf0000000 | 19045) >>> 0);

	// Verify >= Windows 10.0 build 19045
	const req = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 284);
	rtl.mem.writeU32(req, 284);
	rtl.mem.writeU32(req + 4, 10);
	rtl.mem.writeU32(req + 8, 0);
	rtl.mem.writeU32(req + 12, 19045);
	rtl.mem.writeU16(req + 280, VER_SUITE_SINGLEUSERTS);
	rtl.mem.writeU8(req + 282, VER_NT_WORKSTATION);

	let mask = 0n;
	mask = VerSetConditionMask(mask, VER_MAJORVERSION, VER_GREATER_EQUAL);
	mask = VerSetConditionMask(mask, VER_MINORVERSION, VER_GREATER_EQUAL);
	mask = VerSetConditionMask(mask, VER_BUILDNUMBER, VER_GREATER_EQUAL);
	mask = VerSetConditionMask(mask, VER_SUITENAME, VER_AND);
	mask = VerSetConditionMask(mask, VER_PRODUCT_TYPE, VER_EQUAL);
	assert.equal(
		rtl.RtlVerifyVersionInfo(
			req,
			VER_MAJORVERSION | VER_MINORVERSION | VER_BUILDNUMBER | VER_SUITENAME | VER_PRODUCT_TYPE,
			mask,
		),
		NTSTATUS.STATUS_SUCCESS,
	);

	// Require major < 10 -> STATUS_REVISION_MISMATCH
	const mismatchMask = VerSetConditionMask(0n, VER_MAJORVERSION, VER_LESS);
	assert.equal(
		rtl.RtlVerifyVersionInfo(req, VER_MAJORVERSION, mismatchMask),
		NTSTATUS.STATUS_REVISION_MISMATCH,
	);
});

test('Time: RtlTimeToTimeFields, RtlTimeFieldsToTime, Local/System, SecondsSince1970', () => {
	const rtl = new NtdllRtlRuntime(undefined, { timezoneBiasMinutes: 300 }); // UTC-5
	const h = rtl.defaultProcessHeap;

	const timeBuf = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 8);
	const localBuf = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 8);
	const backBuf = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 8);
	const tfBuf = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 16);
	const secOut = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 4);

	// 2024-02-29T12:34:56Z (leap day, Thursday = 4)
	const unixSecs = Math.floor(Date.UTC(2024, 1, 29, 12, 34, 56) / 1000);
	rtl.RtlSecondsSince1970ToTime(unixSecs, timeBuf);
	assert.equal(rtl.RtlTimeToSecondsSince1970(timeBuf, secOut), true);
	assert.equal(rtl.mem.readU32(secOut), unixSecs);

	rtl.RtlTimeToTimeFields(timeBuf, tfBuf);
	assert.equal(rtl.mem.readU16(tfBuf + 0), 2024);
	assert.equal(rtl.mem.readU16(tfBuf + 2), 2);
	assert.equal(rtl.mem.readU16(tfBuf + 4), 29);
	assert.equal(rtl.mem.readU16(tfBuf + 6), 12);
	assert.equal(rtl.mem.readU16(tfBuf + 8), 34);
	assert.equal(rtl.mem.readU16(tfBuf + 10), 56);
	assert.equal(rtl.mem.readU16(tfBuf + 14), 4);

	assert.equal(rtl.RtlTimeFieldsToTime(tfBuf, backBuf), true);
	assert.equal(rtl.mem.readU64(backBuf), rtl.mem.readU64(timeBuf));

	// Invalid non-leap date 2023-02-29 must fail
	rtl.mem.writeU16(tfBuf + 0, 2023);
	assert.equal(rtl.RtlTimeFieldsToTime(tfBuf, backBuf), false);

	// SystemTime <-> LocalTime round-trip
	assert.equal(rtl.RtlSystemTimeToLocalTime(timeBuf, localBuf), NTSTATUS.STATUS_SUCCESS);
	assert.equal(rtl.mem.readU64(timeBuf) - rtl.mem.readU64(localBuf), 300n * 60n * 10_000_000n);
	assert.equal(rtl.RtlLocalTimeToSystemTime(localBuf, backBuf), NTSTATUS.STATUS_SUCCESS);
	assert.equal(rtl.mem.readU64(backBuf), rtl.mem.readU64(timeBuf));
});

test('CRC32, PRNG, and real LZNT1 decompression', () => {
	const enc = new TextEncoder();
	// Standard IEEE 802.3 CRC-32 check value
	assert.equal(rtlComputeCrc32(0, enc.encode('123456789')), 0xcbf43926);

	const rtl = new NtdllRtlRuntime();
	const h = rtl.defaultProcessHeap;
	const dataPtr = allocCStr(rtl, '123456789');
	assert.equal(rtl.RtlComputeCrc32(0, dataPtr, 9), 0xcbf43926);
	// Incremental CRC
	const part1 = rtl.RtlComputeCrc32(0, dataPtr, 4);
	assert.equal(rtl.RtlComputeCrc32(part1, dataPtr + 4, 5), 0xcbf43926);

	// PRNG
	const seedPtr = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 4);
	rtl.mem.writeU32(seedPtr, 12345);
	const u1 = rtl.RtlUniform(seedPtr);
	assert.equal(u1, rtlUniformStep(12345));
	assert.equal(rtl.mem.readU32(seedPtr), u1);
	const r1 = rtl.RtlRandom(seedPtr);
	const r2 = rtl.RtlRandomEx(seedPtr);
	assert.notEqual(r1, r2);

	// Workspace size
	const ws1 = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 4);
	const ws2 = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 4);
	assert.equal(rtl.RtlGetCompressionWorkSpaceSize(COMPRESSION_FORMAT_LZNT1, ws1, ws2), NTSTATUS.STATUS_SUCCESS);
	assert.ok(rtl.mem.readU32(ws1) > 0);
	assert.equal(rtl.RtlGetCompressionWorkSpaceSize(0x00ff, ws1, ws2), NTSTATUS.STATUS_UNSUPPORTED_COMPRESSION);

	// Hand-crafted MS-XCA LZNT1 vector: "A" repeated 20 times via RLE backreference (offset=1, len=19)
	// Chunk body: flags=0x02 (bit0=literal, bit1=token), literal='A' (0x41), token: chunkOffset=1 -> lenBits=12,
	// disp=1 -> (disp-1)<<12 = 0, len=19 -> len-3 = 16 = 0x0010 -> token = 0x0010 (LE: 0x10, 0x00).
	// Body length = 4 -> header = 0xB000 | (4 - 1) = 0xB003 (LE: 0x03, 0xB0).
	const rleLznt1 = new Uint8Array([0x03, 0xb0, 0x02, 0x41, 0x10, 0x00]);
	const rleDec = decompressLznt1(rleLznt1, 64);
	assert.equal(rleDec.status, NTSTATUS.STATUS_SUCCESS);
	assert.equal(new TextDecoder().decode(rleDec.data), 'A'.repeat(20));

	// Multi-chunk round-trip via RtlDecompressBuffer
	const payload = enc.encode(
		'ReactOS/LibreNT LZNT1 test payload! '.repeat(200) + '0123456789ABCDEF'.repeat(150),
	);
	const compressed = compressLznt1(payload);
	assert.ok(compressed.length < payload.length);

	const compPtr = rtl.RtlAllocateHeap(h, 0, compressed.length);
	const outPtr = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, payload.length);
	const finalLenPtr = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 4);
	rtl.mem.writeBytes(compPtr, compressed);

	assert.equal(
		rtl.RtlDecompressBuffer(COMPRESSION_FORMAT_LZNT1, outPtr, payload.length, compPtr, compressed.length, finalLenPtr),
		NTSTATUS.STATUS_SUCCESS,
	);
	assert.equal(rtl.mem.readU32(finalLenPtr), payload.length);
	assert.deepEqual(rtl.mem.readBytes(outPtr, payload.length), payload);

	// Corrupted header signature -> STATUS_BAD_COMPRESSION_BUFFER
	const bad = decompressLznt1(new Uint8Array([0x01, 0xc0, 0x00, 0x00]), 64);
	assert.equal(bad.status, NTSTATUS.STATUS_BAD_COMPRESSION_BUFFER);
});

test('Bitmap: set, clear, test, range checks, find clear/set across word boundaries', () => {
	const rtl = new NtdllRtlRuntime();
	const h = rtl.defaultProcessHeap;

	const header = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 8);
	const buf = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 16); // 128 bits
	rtl.RtlInitializeBitMap(header, buf, 100);

	assert.equal(rtl.RtlNumberOfSetBits(header), 0);
	assert.equal(rtl.RtlAreBitsClear(header, 0, 100), true);

	rtl.RtlSetBits(header, 28, 10); // crosses 32-bit boundary (bits 28..37)
	assert.equal(rtl.RtlNumberOfSetBits(header), 10);
	assert.equal(rtl.RtlTestBit(header, 27), false);
	assert.equal(rtl.RtlTestBit(header, 28), true);
	assert.equal(rtl.RtlTestBit(header, 37), true);
	assert.equal(rtl.RtlTestBit(header, 38), false);
	assert.equal(rtl.RtlAreBitsSet(header, 28, 10), true);
	assert.equal(rtl.RtlAreBitsSet(header, 27, 11), false);
	assert.equal(rtl.RtlFindSetBits(header, 10, 0), 28);

	// Hint past the first clear region, then wrap around
	rtl.RtlSetBits(header, 0, 28);
	rtl.RtlSetBits(header, 38, 55); // bits 0..92 set; 93..99 clear (7 bits)
	assert.equal(rtl.RtlFindClearBits(header, 7, 50), 93);
	assert.equal(rtl.RtlFindClearBits(header, 8, 50), 0xffffffff);

	rtl.RtlClearBits(header, 10, 12); // bits 10..21 clear
	const found = rtl.RtlFindClearBitsAndSet(header, 10, 50); // wraps to 10
	assert.equal(found, 10);
	assert.equal(rtl.RtlAreBitsSet(header, 10, 10), true);
	assert.equal(rtl.RtlTestBit(header, 20), false);
});

test('Network: RtlIpv4StringToAddressA/W, RtlIpv4AddressToStringA/W, RtlIpv6StringToAddressA/W', () => {
	const rtl = new NtdllRtlRuntime();
	const h = rtl.defaultProcessHeap;

	const addr4 = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 4);
	const termPtr = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 4);

	const v4StrA = allocCStr(rtl, '192.168.1.42:8080');
	assert.equal(rtl.RtlIpv4StringToAddressA(v4StrA, true, termPtr, addr4), NTSTATUS.STATUS_SUCCESS);
	assert.deepEqual(Array.from(rtl.mem.readBytes(addr4, 4)), [192, 168, 1, 42]);
	assert.equal(rtl.mem.readU32(termPtr), v4StrA + 12);

	// Non-strict allows hex/short forms, strict rejects them
	const v4Short = allocWStr(rtl, '127.1');
	assert.equal(rtl.RtlIpv4StringToAddressW(v4Short, true, termPtr, addr4), NTSTATUS.STATUS_INVALID_PARAMETER);
	assert.equal(rtl.RtlIpv4StringToAddressW(v4Short, false, termPtr, addr4), NTSTATUS.STATUS_SUCCESS);
	assert.deepEqual(Array.from(rtl.mem.readBytes(addr4, 4)), [127, 0, 0, 1]);

	// Format back to A and W
	const outA = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 32);
	const endA = rtl.RtlIpv4AddressToStringA(addr4, outA);
	assert.equal(rtl.mem.readCString(outA), '127.0.0.1');
	assert.equal(endA, outA + 9);

	const outW = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 64);
	const endW = rtl.RtlIpv4AddressToStringW(addr4, outW);
	assert.equal(rtl.mem.readWString(outW), '127.0.0.1');
	assert.equal(endW, outW + 18);

	// IPv6
	const addr6 = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 16);
	assert.equal(rtl.RtlIpv6StringToAddressA(allocCStr(rtl, '::1'), termPtr, addr6), NTSTATUS.STATUS_SUCCESS);
	assert.deepEqual(
		Array.from(rtl.mem.readBytes(addr6, 16)),
		[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1],
	);

	assert.equal(
		rtl.RtlIpv6StringToAddressW(allocWStr(rtl, '::ffff:192.0.2.128'), termPtr, addr6),
		NTSTATUS.STATUS_SUCCESS,
	);
	assert.deepEqual(
		Array.from(rtl.mem.readBytes(addr6, 16)),
		[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 192, 0, 2, 128],
	);

	assert.equal(
		rtl.RtlIpv6StringToAddressA(allocCStr(rtl, '2001::db8::1'), termPtr, addr6),
		NTSTATUS.STATUS_INVALID_PARAMETER,
	);
});

test('Exceptions, pointers, LastError, memory ops, tryDispatchRtl, and GuestMemory compatibility', () => {
	// Test directly over real GuestMemory to confirm structural compatibility
	const guestMem = new GuestMemory();
	const rtl = new NtdllRtlRuntime(guestMem, { tebAddr: 0x2000, processCookie: 0x13579bdf });
	const h = rtl.defaultProcessHeap;

	// VEH ordering
	const h1 = rtl.RtlAddVectoredExceptionHandler(0, 0x00401000);
	const h2 = rtl.RtlAddVectoredExceptionHandler(1, 0x00402000);
	assert.deepEqual(
		rtl.getVectoredExceptionHandlers().map((e) => e.handlerPtr),
		[0x00402000, 0x00401000],
	);
	assert.equal(rtl.RtlRemoveVectoredExceptionHandler(h2), 1);
	assert.equal(rtl.RtlRemoveVectoredExceptionHandler(h2), 0);
	assert.equal(rtl.RtlRemoveVectoredExceptionHandler(h1), 1);

	// Encode/DecodePointer
	const encPtr = rtl.RtlEncodePointer(0x0040abcd);
	assert.notEqual(encPtr, 0x0040abcd);
	assert.equal(rtl.RtlDecodePointer(encPtr), 0x0040abcd);

	// LastWin32Error mirrors to TEB+0x34
	rtl.RtlSetLastWin32Error(87);
	assert.equal(rtl.RtlGetLastWin32Error(), 87);
	assert.equal(guestMem.readU32(0x2034), 87);

	// Memory copy/move (overlapping), fill, zero, compare
	const buf = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 32);
	rtl.RtlFillMemory(buf, 8, 0xaa);
	rtl.RtlFillMemory(buf + 8, 8, 0xbb);
	assert.equal(rtl.RtlCompareMemory(buf, buf + 8, 8), 0);
	rtl.RtlMoveMemory(buf + 4, buf, 8); // overlapping forward shift
	assert.equal(rtl.RtlCompareMemory(buf, buf + 4, 8), 8);
	rtl.RtlZeroMemory(buf, 4);
	assert.equal(guestMem.readU32(buf), 0);

	// Stack backtrace via tryDispatchRtl
	const btBuf = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 16);
	const hashBuf = rtl.RtlAllocateHeap(h, HEAP_ZERO_MEMORY, 4);
	const res = tryDispatchRtl('RtlCaptureStackBackTrace', [1, 3, btBuf, hashBuf], {
		rtl,
		stackFrames: [0x1000, 0x2000, 0x3000, 0x4000],
	});
	assert.deepEqual(res, { handled: true, returnValue: 3, stackBytes: 16 });
	assert.equal(guestMem.readU32(btBuf), 0x2000);
	assert.equal(guestMem.readU32(btBuf + 4), 0x3000);
	assert.equal(guestMem.readU32(btBuf + 8), 0x4000);
	assert.equal(guestMem.readU32(hashBuf), 0x9000);

	// tryDispatchRtl unknown export returns null
	assert.equal(tryDispatchRtl('NotAnRtlExport', [], rtl), null);
	// tryDispatchRtl status mapping
	assert.deepEqual(
		tryDispatchRtl('RtlNtStatusToDosError', [NTSTATUS.STATUS_ACCESS_DENIED], rtl),
		{ handled: true, returnValue: 5, stackBytes: 4 },
	);
});
