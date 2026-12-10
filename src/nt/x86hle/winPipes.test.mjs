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

const { GuestMemory } = await import('./memory.ts');
const { X86Cpu } = await import('./cpu.ts');
const {
	resolveWinDevicePath,
	Win32PipeManager,
	INVALID_HANDLE_VALUE,
	ERROR_SUCCESS,
	ERROR_FILE_NOT_FOUND,
	ERROR_BROKEN_PIPE,
	ERROR_INSUFFICIENT_BUFFER,
	ERROR_MORE_DATA,
	ERROR_PIPE_BUSY,
	ERROR_PIPE_CONNECTED,
	PIPE_ACCESS_DUPLEX,
	PIPE_TYPE_BYTE,
	PIPE_TYPE_MESSAGE,
	PIPE_READMODE_BYTE,
	PIPE_READMODE_MESSAGE,
	PIPE_WAIT,
	PIPE_SERVER_END,
	PIPE_CLIENT_END,
	MAILSLOT_NO_MESSAGE,
	FILE_TYPE_CHAR,
	FILE_TYPE_PIPE,
} = await import('./winPipes.ts');

const enc = new TextEncoder();
const dec = new TextDecoder();

function createHarness(options = {}) {
	const mem = new GuestMemory(16, 64);
	mem.initTebPeb(0x0040_0000);
	const cpu = new X86Cpu(mem);
	const pipes = new Win32PipeManager(options);

	const readArg = (c, index) => mem.readU32((c.esp + 4 + index * 4) >>> 0);
	const returnStdcall = (c, retVal, argCount) => {
		const retAddr = mem.readU32(c.esp);
		c.esp = (c.esp + 4 + argCount * 4) >>> 0;
		c.eax = retVal >>> 0;
		c.eip = retAddr;
	};

	const callStdcall = (fn, args = []) => {
		const savedEsp = cpu.esp;
		for (let i = args.length - 1; i >= 0; i--) {
			cpu.push32(args[i] >>> 0);
		}
		const fakeRet = 0x0040_1234;
		cpu.push32(fakeRet);
		const handled = pipes.dispatch(fn, cpu, mem, readArg, returnStdcall);
		assert.equal(handled, true, `expected ${fn} to be handled`);
		assert.equal(cpu.eip, fakeRet, `${fn} did not return to caller`);
		assert.equal(cpu.esp, savedEsp, `${fn} stack imbalance`);
		return cpu.eax;
	};

	return { mem, cpu, pipes, callStdcall };
}

test('resolveWinDevicePath classifies extended, device, pipe, mailslot, UNC, and NT paths', () => {
	assert.deepEqual(resolveWinDevicePath('\\\\?\\C:\\foo'), {
		kind: 'extended-file',
		normalizedPath: 'C:\\foo',
		rawPath: '\\\\?\\C:\\foo',
	});

	assert.deepEqual(resolveWinDevicePath('//?/C:/foo/bar'), {
		kind: 'extended-file',
		normalizedPath: 'C:\\foo\\bar',
		rawPath: '//?/C:/foo/bar',
	});

	assert.deepEqual(resolveWinDevicePath('\\??\\C:\\Windows'), {
		kind: 'extended-file',
		normalizedPath: 'C:\\Windows',
		rawPath: '\\??\\C:\\Windows',
	});

	assert.deepEqual(resolveWinDevicePath('\\\\.\\pipe\\vibeos'), {
		kind: 'pipe',
		name: 'vibeos',
		server: '.',
		rawPath: '\\\\.\\pipe\\vibeos',
	});

	assert.deepEqual(resolveWinDevicePath('//?/pipe/VibeOS'), {
		kind: 'pipe',
		name: 'vibeos',
		server: '.',
		rawPath: '//?/pipe/VibeOS',
	});

	assert.deepEqual(resolveWinDevicePath('//./pipe/sub/chan'), {
		kind: 'pipe',
		name: 'sub\\chan',
		server: '.',
		rawPath: '//./pipe/sub/chan',
	});

	assert.deepEqual(resolveWinDevicePath('\\\\.\\mailslot\\demo'), {
		kind: 'mailslot',
		name: 'demo',
		server: '.',
		rawPath: '\\\\.\\mailslot\\demo',
	});

	assert.deepEqual(resolveWinDevicePath('\\\\.\\NUL'), {
		kind: 'nul',
		rawPath: '\\\\.\\NUL',
	});
	assert.equal(resolveWinDevicePath('NUL').kind, 'nul');
	assert.equal(resolveWinDevicePath('\\\\?\\NUL').kind, 'nul');

	assert.equal(resolveWinDevicePath('\\\\.\\CONIN$').kind, 'conin');
	assert.equal(resolveWinDevicePath('\\\\.\\CONOUT$').kind, 'conout');
	assert.equal(resolveWinDevicePath('\\\\.\\CON').kind, 'con');
	assert.equal(resolveWinDevicePath('CON').kind, 'con');

	assert.deepEqual(resolveWinDevicePath('\\\\.\\PhysicalDrive0'), {
		kind: 'volume',
		target: 'PhysicalDrive0',
		rawPath: '\\\\.\\PhysicalDrive0',
	});

	assert.deepEqual(resolveWinDevicePath('\\\\.\\C:'), {
		kind: 'volume',
		target: 'C:',
		rawPath: '\\\\.\\C:',
	});

	assert.deepEqual(resolveWinDevicePath('\\\\?\\Volume{12345678-1234-1234-1234-1234567890ab}\\'), {
		kind: 'volume',
		target: 'Volume{12345678-1234-1234-1234-1234567890ab}',
		rawPath: '\\\\?\\Volume{12345678-1234-1234-1234-1234567890ab}\\',
	});

	assert.deepEqual(resolveWinDevicePath('\\\\?\\UNC\\host\\share\\a.txt'), {
		kind: 'unc',
		server: 'host',
		share: 'share',
		path: 'a.txt',
		normalizedPath: '\\\\host\\share\\a.txt',
		rawPath: '\\\\?\\UNC\\host\\share\\a.txt',
	});

	assert.deepEqual(resolveWinDevicePath('//?/UNC/host/share/a.txt'), {
		kind: 'unc',
		server: 'host',
		share: 'share',
		path: 'a.txt',
		normalizedPath: '\\\\host\\share\\a.txt',
		rawPath: '//?/UNC/host/share/a.txt',
	});

	assert.deepEqual(resolveWinDevicePath('\\\\server\\share\\dir\\file.bin'), {
		kind: 'unc',
		server: 'server',
		share: 'share',
		path: 'dir\\file.bin',
		normalizedPath: '\\\\server\\share\\dir\\file.bin',
		rawPath: '\\\\server\\share\\dir\\file.bin',
	});
});

test('Anonymous CreatePipe -> write -> PeekNamedPipe -> read -> EOF and ERROR_BROKEN_PIPE', () => {
	const { mem, pipes, callStdcall } = createHarness();

	const hReadPtr = mem.heapAlloc(4, true);
	const hWritePtr = mem.heapAlloc(4, true);
	assert.equal(callStdcall('CreatePipe', [hReadPtr, hWritePtr, 0, 128]), 1);

	const hRead = mem.readU32(hReadPtr);
	const hWrite = mem.readU32(hWritePtr);
	assert.equal(pipes.isPipeOrDeviceHandle(hRead), true);
	assert.equal(pipes.isPipeOrDeviceHandle(hWrite), true);
	assert.equal(pipes.getFileType(hRead), FILE_TYPE_PIPE);

	const msg = enc.encode('hello anonymous pipe!');
	const wr = pipes.writeHandle(hWrite, msg);
	assert.equal(wr.ok, true);
	assert.equal(wr.bytesWritten, msg.length);

	// Peek via HLE dispatch without consuming
	const peekBuf = mem.heapAlloc(64, true);
	const bytesReadPtr = mem.heapAlloc(4, true);
	const availPtr = mem.heapAlloc(4, true);
	const leftPtr = mem.heapAlloc(4, true);
	assert.equal(
		callStdcall('PeekNamedPipe', [hRead, peekBuf, 5, bytesReadPtr, availPtr, leftPtr]),
		1,
	);
	assert.equal(mem.readU32(bytesReadPtr), 5);
	assert.equal(mem.readU32(availPtr), msg.length);
	assert.equal(mem.readU32(leftPtr), 0);
	assert.equal(dec.decode(mem.readBytes(peekBuf, 5)), 'hello');

	// Full read consumes all bytes
	const rd = pipes.readHandle(hRead, 64);
	assert.equal(rd.ok, true);
	assert.equal(dec.decode(rd.data), 'hello anonymous pipe!');

	// Close write end -> read returns EOF (0 bytes)
	assert.equal(pipes.closeHandle(hWrite), true);
	const eof = pipes.readHandle(hRead, 64);
	assert.equal(eof.ok, true);
	assert.equal(eof.data.length, 0);
	assert.equal(eof.eof, true);
	assert.equal(pipes.closeHandle(hRead), true);

	// Second pipe: close read end -> write returns ERROR_BROKEN_PIPE
	const p2 = pipes.createPipe(64);
	assert.equal(pipes.closeHandle(p2.readHandle), true);
	const broken = pipes.writeHandle(p2.writeHandle, enc.encode('nope'));
	assert.equal(broken.ok, false);
	assert.equal(broken.error, ERROR_BROKEN_PIPE);
	assert.equal(pipes.closeHandle(p2.writeHandle), true);
});

test('Full duplex Named Pipe: byte mode, message mode, PeekNamedPipe, TransactNamedPipe, DisconnectNamedPipe', () => {
	const { mem, pipes, callStdcall } = createHarness();

	// 1. Byte-stream duplex named pipe
	const byteNamePtr = mem.allocStaticStringW('\\\\.\\pipe\\test');
	const hServer = callStdcall('CreateNamedPipeW', [
		byteNamePtr,
		PIPE_ACCESS_DUPLEX,
		PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
		2,
		4096,
		4096,
		1000,
		0,
	]);
	assert.notEqual(hServer, INVALID_HANDLE_VALUE);

	// WaitNamedPipeW via forward-slash extended prefix //?/pipe/test
	const waitNamePtr = mem.allocStaticStringW('//?/pipe/test');
	assert.equal(callStdcall('WaitNamedPipeW', [waitNamePtr, 1000]), 1);
	assert.equal(callStdcall('ConnectNamedPipe', [hServer, 0]), 1);

	const hClient = pipes.openNamedPipeClient('//?/pipe/test');
	assert.notEqual(hClient, INVALID_HANDLE_VALUE);

	// Client already connected -> ConnectNamedPipe returns 0 with ERROR_PIPE_CONNECTED
	assert.equal(callStdcall('ConnectNamedPipe', [hServer, 0]), 0);
	assert.equal(mem.getLastError(), ERROR_PIPE_CONNECTED);

	// Bidirectional exchange
	assert.equal(pipes.writeHandle(hClient, enc.encode('ping-from-client')).ok, true);
	assert.equal(pipes.writeHandle(hServer, enc.encode('pong-from-server')).ok, true);

	const serverRead = pipes.readHandle(hServer, 64);
	assert.equal(serverRead.ok, true);
	assert.equal(dec.decode(serverRead.data), 'ping-from-client');

	const clientRead = pipes.readHandle(hClient, 64);
	assert.equal(clientRead.ok, true);
	assert.equal(dec.decode(clientRead.data), 'pong-from-server');

	// GetNamedPipeInfo + GetNamedPipeHandleStateW
	const flagsPtr = mem.heapAlloc(4, true);
	const outBufPtr = mem.heapAlloc(4, true);
	const inBufPtr = mem.heapAlloc(4, true);
	const maxInstPtr = mem.heapAlloc(4, true);
	assert.equal(
		callStdcall('GetNamedPipeInfo', [hServer, flagsPtr, outBufPtr, inBufPtr, maxInstPtr]),
		1,
	);
	assert.equal(mem.readU32(flagsPtr), PIPE_SERVER_END | PIPE_TYPE_BYTE);
	assert.equal(mem.readU32(outBufPtr), 4096);
	assert.equal(mem.readU32(inBufPtr), 4096);
	assert.equal(mem.readU32(maxInstPtr), 2);

	assert.equal(callStdcall('GetNamedPipeInfo', [hClient, flagsPtr, 0, 0, 0]), 1);
	assert.equal(mem.readU32(flagsPtr), PIPE_CLIENT_END | PIPE_TYPE_BYTE);

	// DisconnectNamedPipe detaches client and allows reconnect
	assert.equal(callStdcall('DisconnectNamedPipe', [hServer]), 1);
	const afterDisc = pipes.writeHandle(hClient, enc.encode('stale'));
	assert.equal(afterDisc.ok, false);
	assert.equal(afterDisc.error, ERROR_BROKEN_PIPE);
	pipes.closeHandle(hClient);

	assert.equal(callStdcall('ConnectNamedPipe', [hServer, 0]), 1);
	const hClient2 = pipes.openNamedPipeClient('\\\\?\\pipe\\TEST');
	assert.notEqual(hClient2, INVALID_HANDLE_VALUE);
	pipes.closeHandle(hClient2);
	pipes.closeHandle(hServer);

	// 2. Message-mode named pipe: framing, ERROR_MORE_DATA, PeekNamedPipe, TransactNamedPipe, CallNamedPipeA
	const msgNamePtr = mem.allocStaticStringW('\\\\.\\pipe\\msgpipe');
	const hMsgServer = callStdcall('CreateNamedPipeW', [
		msgNamePtr,
		PIPE_ACCESS_DUPLEX,
		PIPE_TYPE_MESSAGE | PIPE_READMODE_MESSAGE | PIPE_WAIT,
		1,
		4096,
		4096,
		1000,
		0,
	]);
	assert.notEqual(hMsgServer, INVALID_HANDLE_VALUE);

	const hMsgClient = pipes.openNamedPipeClient('//?/pipe/msgpipe');
	assert.notEqual(hMsgClient, INVALID_HANDLE_VALUE);

	// Second client gets ERROR_PIPE_BUSY (maxInstances=1)
	assert.equal(pipes.openNamedPipeClient('//?/pipe/msgpipe'), INVALID_HANDLE_VALUE);
	assert.equal(pipes.lastError, ERROR_PIPE_BUSY);

	// Switch client to PIPE_READMODE_MESSAGE via SetNamedPipeHandleState
	const modePtr = mem.heapAlloc(4, true);
	mem.writeU32(modePtr, PIPE_READMODE_MESSAGE | PIPE_WAIT);
	assert.equal(callStdcall('SetNamedPipeHandleState', [hMsgClient, modePtr, 0, 0]), 1);

	const statePtr = mem.heapAlloc(4, true);
	const curInstPtr = mem.heapAlloc(4, true);
	const userBuf = mem.heapAlloc(64, true);
	assert.equal(
		callStdcall('GetNamedPipeHandleStateW', [hMsgClient, statePtr, curInstPtr, 0, 0, userBuf, 32]),
		1,
	);
	assert.equal(mem.readU32(statePtr), PIPE_READMODE_MESSAGE | PIPE_WAIT);
	assert.equal(mem.readU32(curInstPtr), 1);
	assert.equal(mem.readWString(userBuf), 'vibeOS');

	// Server writes two discrete messages
	pipes.writeHandle(hMsgServer, enc.encode('FIRST_MESSAGE'));
	pipes.writeHandle(hMsgServer, enc.encode('SECOND'));

	// Peek reports totalBytesAvail and bytesLeftThisMessage for first message only
	const peek = pipes.peekNamedPipe(hMsgClient, 5);
	assert.equal(peek.ok, true);
	assert.equal(dec.decode(peek.data), 'FIRST');
	assert.equal(peek.totalBytesAvail, 'FIRST_MESSAGE'.length + 'SECOND'.length);
	assert.equal(peek.bytesLeftThisMessage, 'FIRST_MESSAGE'.length);

	// Partial read of first message returns ERROR_MORE_DATA
	const part1 = pipes.readHandle(hMsgClient, 5);
	assert.equal(part1.ok, false);
	assert.equal(part1.moreData, true);
	assert.equal(part1.error, ERROR_MORE_DATA);
	assert.equal(dec.decode(part1.data), 'FIRST');

	const part2 = pipes.readHandle(hMsgClient, 32);
	assert.equal(part2.ok, true);
	assert.equal(dec.decode(part2.data), '_MESSAGE');

	const msg2 = pipes.readHandle(hMsgClient, 32);
	assert.equal(msg2.ok, true);
	assert.equal(dec.decode(msg2.data), 'SECOND');

	// TransactNamedPipe via HLE dispatch with request handler
	pipes.setPipeRequestHandler('\\\\.\\pipe\\msgpipe', (req) => {
		return enc.encode(`ECHO:${dec.decode(req)}`);
	});
	const inBuf = mem.allocStaticStringA('hello-rpc');
	const outBuf = mem.heapAlloc(64, true);
	const txReadPtr = mem.heapAlloc(4, true);
	assert.equal(
		callStdcall('TransactNamedPipe', [hMsgClient, inBuf, 9, outBuf, 64, txReadPtr, 0]),
		1,
	);
	assert.equal(dec.decode(mem.readBytes(outBuf, mem.readU32(txReadPtr))), 'ECHO:hello-rpc');

	// Disconnect + CallNamedPipeA opens, transacts, and closes cleanly
	assert.equal(callStdcall('DisconnectNamedPipe', [hMsgServer]), 1);
	assert.equal(callStdcall('ConnectNamedPipe', [hMsgServer, 0]), 1);
	const callNamePtr = mem.allocStaticStringA('\\\\.\\pipe\\msgpipe');
	const callIn = mem.allocStaticStringA('one-shot');
	assert.equal(
		callStdcall('CallNamedPipeA', [callNamePtr, callIn, 8, outBuf, 64, txReadPtr, 1000]),
		1,
	);
	assert.equal(dec.decode(mem.readBytes(outBuf, mem.readU32(txReadPtr))), 'ECHO:one-shot');
});

test('Mailslot CreateMailslotA -> client write -> GetMailslotInfo -> read and NUL/CON devices', () => {
	const consoleOut = [];
	const { mem, pipes, callStdcall } = createHarness({
		onConsoleRead: () => enc.encode('stdin-line\n'),
		onConsoleWrite: (data) => consoleOut.push(dec.decode(data)),
	});

	const slotNamePtr = mem.allocStaticStringA('\\\\.\\mailslot\\demo');
	const hSlot = callStdcall('CreateMailslotA', [slotNamePtr, 256, 5000, 0]);
	assert.notEqual(hSlot, INVALID_HANDLE_VALUE);

	const hClient = pipes.openMailslotClient('//?/mailslot/demo');
	assert.notEqual(hClient, INVALID_HANDLE_VALUE);

	assert.equal(pipes.writeHandle(hClient, enc.encode('datagram-1')).ok, true);
	assert.equal(pipes.writeHandle(hClient, enc.encode('datagram-two')).ok, true);

	const maxMsgPtr = mem.heapAlloc(4, true);
	const nextSizePtr = mem.heapAlloc(4, true);
	const countPtr = mem.heapAlloc(4, true);
	const timeoutPtr = mem.heapAlloc(4, true);
	assert.equal(
		callStdcall('GetMailslotInfo', [hSlot, maxMsgPtr, nextSizePtr, countPtr, timeoutPtr]),
		1,
	);
	assert.equal(mem.readU32(maxMsgPtr), 256);
	assert.equal(mem.readU32(nextSizePtr), 10);
	assert.equal(mem.readU32(countPtr), 2);
	assert.equal(mem.readU32(timeoutPtr), 5000);

	// SetMailslotInfo updates timeout
	assert.equal(callStdcall('SetMailslotInfo', [hSlot, 1234]), 1);
	assert.equal(callStdcall('GetMailslotInfo', [hSlot, 0, 0, 0, timeoutPtr]), 1);
	assert.equal(mem.readU32(timeoutPtr), 1234);

	// Buffer too small returns ERROR_INSUFFICIENT_BUFFER without dropping datagram
	const tooSmall = pipes.readHandle(hSlot, 4);
	assert.equal(tooSmall.ok, false);
	assert.equal(tooSmall.error, ERROR_INSUFFICIENT_BUFFER);

	const d1 = pipes.readHandle(hSlot, 64);
	assert.equal(d1.ok, true);
	assert.equal(dec.decode(d1.data), 'datagram-1');

	const d2 = pipes.readHandle(hSlot, 64);
	assert.equal(d2.ok, true);
	assert.equal(dec.decode(d2.data), 'datagram-two');

	assert.equal(callStdcall('GetMailslotInfo', [hSlot, 0, nextSizePtr, countPtr, 0]), 1);
	assert.equal(mem.readU32(nextSizePtr), MAILSLOT_NO_MESSAGE);
	assert.equal(mem.readU32(countPtr), 0);

	// NUL device: writes discard bytes, reads return 0 bytes EOF
	const hNul = pipes.openDevice('\\\\.\\NUL');
	assert.notEqual(hNul, null);
	assert.equal(pipes.getFileType(hNul), FILE_TYPE_CHAR);
	const nulWr = pipes.writeHandle(hNul, enc.encode('discard me'));
	assert.equal(nulWr.ok, true);
	assert.equal(nulWr.bytesWritten, 10);
	const nulRd = pipes.readHandle(hNul, 32);
	assert.equal(nulRd.ok, true);
	assert.equal(nulRd.data.length, 0);
	assert.equal(nulRd.eof, true);

	// CONOUT$ and CONIN$ devices
	const hConOut = pipes.openDevice('\\\\.\\CONOUT$');
	const hConIn = pipes.openDevice('\\\\.\\CONIN$');
	assert.equal(pipes.writeHandle(hConOut, enc.encode('hello console')).ok, true);
	assert.deepEqual(consoleOut, ['hello console']);
	const conRd = pipes.readHandle(hConIn, 32);
	assert.equal(conRd.ok, true);
	assert.equal(dec.decode(conRd.data), 'stdin-line\n');

	// Extended-length file paths return null from openDevice so CreateFile routes them to disk
	assert.equal(pipes.openDevice('\\\\?\\C:\\Windows\\notepad.exe'), null);
	assert.equal(pipes.openDevice('//?/C:/foo/bar.txt'), null);

	// Nonexistent pipe returns INVALID_HANDLE_VALUE + ERROR_FILE_NOT_FOUND
	assert.equal(pipes.openDevice('\\\\.\\pipe\\does_not_exist'), INVALID_HANDLE_VALUE);
	assert.equal(pipes.lastError, ERROR_FILE_NOT_FOUND);
	assert.equal(ERROR_SUCCESS, 0);
});
