import assert from 'node:assert/strict';
import test from 'node:test';
import {
	DEFAULT_MAX_AHEAD_SEC,
	DEFAULT_TARGET_LEAD_SEC,
	VmAudioPlayer,
	clampScheduleTime,
	float32InterleavedToChannels,
	int16StereoToFloat32Channels,
	isSilentPcm,
} from './vmAudioPlayer.ts';

function createMockAudioContext(initialState = 'running') {
	const started = [];
	const stopped = [];
	const createdBuffers = [];
	let closed = false;
	let resumeCalls = 0;
	let rejectResume = false;
	const ctx = {
		currentTime: 1.0,
		state: initialState,
		destination: { kind: 'destination' },
		createBuffer(channels, length, sampleRate) {
			const data = Array.from({ length: channels }, () => new Float32Array(length));
			const buf = {
				channels,
				length,
				sampleRate,
				data,
				getChannelData(ch) {
					return data[ch];
				},
			};
			createdBuffers.push(buf);
			return buf;
		},
		createBufferSource() {
			const node = {
				buffer: null,
				onended: null,
				disconnected: false,
				connect() {},
				disconnect() {
					node.disconnected = true;
				},
				start(when = 0) {
					started.push({ when, buffer: node.buffer, node });
				},
				stop() {
					stopped.push(node);
				},
			};
			return node;
		},
		resume() {
			resumeCalls++;
			if (rejectResume) {
				return Promise.reject(new Error('NotAllowedError: user gesture required'));
			}
			ctx.state = 'running';
			return Promise.resolve();
		},
		close() {
			closed = true;
			ctx.state = 'closed';
			return Promise.resolve();
		},
	};
	return {
		ctx,
		started,
		stopped,
		createdBuffers,
		isClosed: () => closed,
		getResumeCalls: () => resumeCalls,
		setRejectResume: (value) => {
			rejectResume = value;
		},
	};
}

test('int16StereoToFloat32Channels splits interleaved stereo samples and normalizes range', () => {
	const pcm = new Int16Array([0, 0, -32768, 32767, 16383, -16384]);
	const { left, right } = int16StereoToFloat32Channels(pcm);
	assert.equal(left.length, 3);
	assert.equal(right.length, 3);
	assert.equal(left[0], 0);
	assert.equal(right[0], 0);
	assert.equal(left[1], -1);
	assert.equal(right[1], 1);
	assert.ok(Math.abs(left[2] - 16383 / 32767) < 1e-6);
	assert.equal(right[2], -0.5);
});

test('float32InterleavedToChannels splits stereo channels and clamps non-finite or out-of-range values', () => {
	const pcm = new Float32Array([0.25, -0.5, 2.5, -3.0, Number.NaN, Number.POSITIVE_INFINITY]);
	const { left, right } = float32InterleavedToChannels(pcm);
	assert.deepEqual(Array.from(left), [0.25, 1, 0]);
	assert.deepEqual(Array.from(right), [-0.5, -1, 0]);
});

test('isSilentPcm detects silence, non-zero audio, thresholds, and non-finite floats', () => {
	assert.equal(isSilentPcm(new Int16Array(0)), true);
	assert.equal(isSilentPcm(new Int16Array([0, 0, 0, 0])), true);
	assert.equal(isSilentPcm(new Int16Array([0, 1, 0, 0])), false);
	assert.equal(isSilentPcm(new Float32Array([0, -0, 0])), true);
	assert.equal(isSilentPcm(new Float32Array([0, Number.NaN, 0])), true);
	assert.equal(isSilentPcm(new Float32Array([0, 0.001, 0]), 0.01), true);
	assert.equal(isSilentPcm(new Float32Array([0, 0.02, 0]), 0.01), false);
});

test('clampScheduleTime snaps forward after underrun, preserves small lead, and drops past maxAhead', () => {
	assert.equal(clampScheduleTime(2.0, 0.0, DEFAULT_TARGET_LEAD_SEC, DEFAULT_MAX_AHEAD_SEC), 2.0 + DEFAULT_TARGET_LEAD_SEC);
	assert.equal(clampScheduleTime(2.0, 1.5, 0.06, 0.12), 2.06);
	assert.equal(clampScheduleTime(2.0, 2.05, 0.06, 0.12), 2.05);
	assert.equal(clampScheduleTime(2.0, 2.13, 0.06, 0.12), null);
	assert.equal(clampScheduleTime(2.0, Number.NaN, 0.06, 0.12), 2.06);
});

test('VmAudioPlayer drops chunks while muted and plays non-silent chunks once unmuted', () => {
	const mock = createMockAudioContext('running');
	let nowMs = 1000;
	const player = new VmAudioPlayer({
		sampleRate: 44100,
		targetLeadSec: 0.06,
		maxAheadSec: 0.12,
		createContext: () => mock.ctx,
		now: () => nowMs,
	});

	assert.equal(player.isMuted(), true);
	assert.equal(player.isPlaying(), false);

	const pcm = new Int16Array(882 * 2); // 20 ms at 44100 Hz
	pcm[0] = 12000;
	pcm[1] = -12000;

	assert.equal(player.enqueueInt16Stereo(pcm, 44100), false);
	assert.equal(mock.started.length, 0);
	assert.equal(player.isPlaying(), false);

	player.setMuted(false);
	assert.equal(player.isMuted(), false);
	assert.equal(player.enqueueInt16Stereo(pcm, 44100), true);
	assert.equal(mock.started.length, 1);
	assert.ok(Math.abs(mock.started[0].when - 1.06) < 1e-6);
	assert.equal(player.isPlaying(), true);

	// 100 ms later (past 60 ms lead + 20 ms duration = 80 ms) playback window has ended.
	nowMs += 100;
	assert.equal(player.isPlaying(), false);

	// Silent chunks do not schedule nodes.
	assert.equal(player.enqueueBuffer(new Float32Array(128).buffer, 44100, 'f32'), false);
	assert.equal(mock.started.length, 1);

	// Non-silent f32 buffer schedules immediately after snapping forward past currentTime.
	const f32 = new Float32Array(882 * 2);
	f32[0] = 0.5;
	f32[1] = -0.5;
	mock.ctx.currentTime = 1.1;
	assert.equal(player.enqueueBuffer(f32.buffer, 44100, 'f32'), true);
	assert.equal(mock.started.length, 2);
	assert.ok(Math.abs(mock.started[1].when - 1.16) < 1e-6);
	assert.equal(player.isPlaying(), true);

	// Muting clears queued active nodes immediately.
	player.setMuted(true);
	assert.equal(player.isPlaying(), false);
	assert.equal(mock.stopped.length, 2);

	player.dispose();
	assert.equal(mock.isClosed(), true);
});

test('VmAudioPlayer enforces bounded drift and handles suspended autoplay policy without throwing', () => {
	const mock = createMockAudioContext('suspended');
	mock.setRejectResume(true);
	let nowMs = 500;
	const player = new VmAudioPlayer({
		sampleRate: 44100,
		targetLeadSec: 0.05,
		maxAheadSec: 0.12,
		createContext: () => mock.ctx,
		now: () => nowMs,
	});

	const chunk = new Float32Array(2205 * 2); // 50 ms
	chunk[0] = 0.4;
	chunk[1] = 0.4;

	player.setMuted(false);
	assert.ok(mock.getResumeCalls() >= 1);
	assert.equal(player.enqueueFloat32Interleaved(chunk, 44100), false);
	assert.equal(mock.started.length, 0);

	// Simulate user gesture allowing resume.
	mock.setRejectResume(false);
	player.unlock();
	assert.equal(mock.ctx.state, 'running');

	// First chunk starts at 1.05, ends at 1.10 (lead 0.10 <= 0.12).
	assert.equal(player.enqueueFloat32Interleaved(chunk, 44100), true);
	// Second chunk starts at 1.10, ends at 1.15 (lead 0.15 > 0.12).
	assert.equal(player.enqueueFloat32Interleaved(chunk, 44100), true);
	// Third chunk exceeds maxAheadSec and is dropped to keep latency bounded.
	assert.equal(player.enqueueFloat32Interleaved(chunk, 44100), false);
	assert.equal(mock.started.length, 2);

	player.dispose();
	assert.equal(player.enqueueFloat32Interleaved(chunk, 44100), false);
	assert.equal(player.isPlaying(), false);
	assert.equal(mock.isClosed(), true);
});
