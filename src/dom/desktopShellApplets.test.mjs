import assert from 'node:assert/strict';
import { test } from 'node:test';

const mixer = await import('./audioMixer.ts');
const notify = await import('./notificationCenter.ts');

test('audioMixer: volume clamping, mute toggle, unmute on raise, and GainNode sync', () => {
	mixer.setMuted(false);
	mixer.setVolume(100);
	assert.equal(mixer.getVolume(), 100);
	assert.equal(mixer.isMuted(), false);
	assert.equal(mixer.effectiveGain(), 1);

	mixer.setVolume(150);
	assert.equal(mixer.getVolume(), 100);
	mixer.setVolume(-20);
	assert.equal(mixer.getVolume(), 0);
	assert.equal(mixer.volumeIconFor(0, false), 'status/16/audio-volume-muted.png');
	assert.equal(mixer.volumeIconFor(20, false), 'status/16/audio-volume-low.png');
	assert.equal(mixer.volumeIconFor(50, false), 'status/16/audio-volume-medium.png');
	assert.equal(mixer.volumeIconFor(80, false), 'status/16/audio-volume-high.png');
	assert.equal(mixer.volumeIconFor(80, true), 'status/16/audio-volume-muted.png');

	const targets = [];
	const fakeCtx = { state: 'running', currentTime: 1.5 };
	const fakeGain = {
		gain: {
			value: 1,
			setTargetAtTime(v) {
				targets.push(v);
				this.value = v;
			},
		},
	};
	const detach = mixer.attachAudioGain(fakeCtx, fakeGain, 'Test Stream');
	assert.equal(mixer.activeAudioStreamCount(), 1);

	mixer.setVolume(60);
	assert.equal(mixer.effectiveGain(), 0.6);
	assert.equal(fakeGain.gain.value, 0.6);

	mixer.toggleMute();
	assert.equal(mixer.isMuted(), true);
	assert.equal(mixer.effectiveGain(), 0);
	assert.equal(fakeGain.gain.value, 0);

	// Raising volume while muted automatically unmutes, matching xfce4-pulseaudio-plugin.
	mixer.adjustVolume(10);
	assert.equal(mixer.isMuted(), false);
	assert.equal(mixer.getVolume(), 70);
	assert.equal(fakeGain.gain.value, 0.7);
	assert.ok(targets.length >= 3);

	detach();
	assert.equal(mixer.activeAudioStreamCount(), 0);
	mixer.setVolume(100);
	mixer.setMuted(false);
});

test('notificationCenter: history, unread count, DND toggle, and clear', () => {
	notify.clearNotifications();
	notify.setDoNotDisturb(false);
	assert.equal(notify.unreadNotificationCount(), 0);
	assert.equal(notify.isDoNotDisturb(), false);

	const first = notify.notifyDesktop({
		summary: 'Build finished',
		body: 'All checks passed',
		appName: 'Terminal',
	});
	const second = notify.notifyDesktop({
		summary: 'Relay connected',
		body: 'wss://wisp.baby/',
		appName: 'Network',
	});
	assert.equal(notify.getNotificationCenterState().items.length, 2);
	assert.equal(notify.unreadNotificationCount(), 2);
	assert.equal(notify.getNotificationCenterState().items[0].id, second.id);

	notify.markAllNotificationsRead();
	assert.equal(notify.unreadNotificationCount(), 0);

	notify.toggleDoNotDisturb();
	assert.equal(notify.isDoNotDisturb(), true);
	notify.notifyDesktop({ summary: 'Silent during DND' });
	assert.equal(notify.getNotificationCenterState().items.length, 3);
	assert.equal(notify.unreadNotificationCount(), 1);

	notify.removeNotification(first.id);
	assert.equal(notify.getNotificationCenterState().items.length, 2);

	notify.clearNotifications();
	notify.setDoNotDisturb(false);
	assert.equal(notify.getNotificationCenterState().items.length, 0);
	assert.equal(notify.unreadNotificationCount(), 0);
});
