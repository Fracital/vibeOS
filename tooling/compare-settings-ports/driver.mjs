// The in-page driver. One self-contained async function, stringified by the
// main harness and evaluated in the loaded page (not the session iframe):
// it reaches the session through
// document.querySelector('iframe.vo-native-session-frame').contentWindow.vibeosSession
// and the window manager through window.vibeosGtkWm, exactly as
// src/dom/nativeSession.ts and src/vgtk/platform/sessionPage.ts expose them.
// It takes an op and a plain config and returns JSON-serializable data; all
// parsing, normalization and comparison happen back in Node.
//
// Because the function is sent to both Chromium (CDP Runtime.evaluate) and
// Firefox (BiDi script.evaluate), it references only its argument and page
// globals, keeps no module closure, and returns only cloneable values.

export async function driver(op, config) {
	const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
	const frame = document.querySelector('iframe.vo-native-session-frame');
	if (!frame || !frame.contentWindow || !frame.contentWindow.vibeosSession) throw new Error('No vibeOS session frame on the page');
	const s = frame.contentWindow.vibeosSession;
	await s.ready;
	const wm = () => window.vibeosGtkWm;
	const decode = (list) => new TextDecoder().decode(Uint8Array.from(list));
	const until = async (test, label, timeout) => {
		const end = Date.now() + (timeout ?? 30000);
		for (;;) {
			let value;
			try { value = await test(); } catch (error) { value = undefined; }
			if (value) return value;
			if (Date.now() > end) throw new Error('timeout waiting for ' + label);
			await sleep(50);
		}
	};
	// Spawn ARGV through the kernel exactly as
	// src/xfce/xfconf-query/tests/compare-real-session.mjs does: stdout and
	// stderr bytes are piped and decoded, kernel.exited gives the wait status
	// (high byte the exit code, low 7 bits the terminating signal).
	const run = (argv) => {
		const buffers = { 1: [], 2: [] };
		const { pid } = s.spawn(argv, { pipe(fd, bytes) { (buffers[fd] || (buffers[fd] = [])).push(...bytes); } });
		const exited = s.kernel.exited(pid).then((status) => ({
			code: (status >> 8) & 255,
			signal: status & 127,
			stdout: decode(buffers[1]),
			stderr: decode(buffers[2]),
		}));
		return { pid, exited };
	};
	const cat = async (path) => {
		const result = await run(['cat', path]).exited;
		return { path, status: result.code, signal: result.signal, content: result.code === 0 ? result.stdout : null };
	};
	const allWindows = () => (wm() ? wm().sessions() : []).flatMap((session) => session.windows.map((w) => ({
		windowId: w.windowId, appId: w.appId, program: w.program, pid: w.pid, title: w.title,
		x: w.x, y: w.y, width: w.width, height: w.height,
	})));
	const windowForPid = (pid) => allWindows().find((w) => w.pid === pid) || null;
	// The WM close action both window kinds share: the vibeOS frame's own
	// close control, not anything inside the program's content (a Broadway
	// canvas for wasm, vgtk DOM for the port). Clicking it sends the delete
	// event to the wasm toplevel and runs beforeClose on a port view.
	const closeWindow = (windowId) => {
		const element = document.querySelector('[data-window-id="' + windowId + '"]');
		if (!element) throw new Error('no WM frame element for ' + windowId);
		const button = element.querySelector('.vo-window-close');
		if (!button) throw new Error('no WM close control for ' + windowId);
		button.click();
		return true;
	};
	const eventsNow = () => (s.kernel && s.kernel.events) || [];
	const spawnsSince = (sinceT) => eventsNow()
		.filter((e) => e.kind === 'spawn' && (sinceT == null || e.t >= sinceT))
		.map((e) => ({ kind: e.kind, pid: e.pid, ppid: e.ppid, name: e.name, argv: e.argv }));
	const dumpChannels = async (channels) => {
		const out = {};
		for (const channel of channels) {
			const result = await s.xfconfQuery(['-c', channel, '-lv']);
			out[channel] = { code: result.code, stdout: result.stdout, stderr: result.stderr };
		}
		return out;
	};

	if (op === 'cli') {
		const cases = [];
		for (const item of config.cases) {
			const argv = [config.program, ...item.args];
			const { pid, exited } = run(argv);
			// A case may open the GUI (a positional argument does on every
			// program). Race the exit against a window for this pid; on a
			// window, close it through the WM so the process still exits and
			// its status is recorded. Both runs get the same treatment.
			const settled = await Promise.race([
				exited.then((result) => ({ exit: result })),
				until(() => windowForPid(pid), 'cli window ' + pid, 8000).then((w) => ({ window: w })).catch(() => ({ none: true })),
			]);
			let windowed = false;
			if (settled.window) {
				windowed = true;
				try { closeWindow(settled.window.windowId); } catch (error) { /* already gone */ }
			}
			const result = await exited;
			cases.push({ name: item.name, args: item.args, pid, windowed, code: result.code, signal: result.signal, stdout: result.stdout, stderr: result.stderr });
		}
		return { op, program: config.program, cases };
	}

	if (op === 'launch-close' || op === 'external') {
		const filesBefore = {};
		for (const file of config.files) filesBefore[file] = await cat(file);
		const channelsBefore = await dumpChannels(config.channels);
		const since = eventsNow().length ? eventsNow()[eventsNow().length - 1].t : 0;
		const { pid, exited } = run([config.program]);
		const window = await until(() => windowForPid(pid), 'launch window for ' + config.program, 30000);
		let externalApplied = null;
		if (op === 'external') {
			externalApplied = [];
			for (const change of config.external) {
				const result = await s.xfconfQuery(['-c', change.channel, '-p', change.path, ...change.set]).catch((error) => ({ code: -1, stderr: String(error) }));
				externalApplied.push({ channel: change.channel, path: change.path, set: change.set, code: result.code });
			}
			await sleep(500);
		}
		const closed = closeWindow(window.windowId);
		const exit = await exited;
		const channelsAfter = await dumpChannels(config.channels);
		const filesAfter = {};
		for (const file of config.files) filesAfter[file] = await cat(file);
		return {
			op, program: config.program,
			launchPid: pid,
			window: { windowId: window.windowId, appId: window.appId, program: window.program, title: window.title },
			closed,
			exit: { code: exit.code, signal: exit.signal },
			externalApplied,
			channelsBefore, channelsAfter,
			filesBefore, filesAfter,
			spawnEvents: spawnsSince(since),
		};
	}

	// Scenario 4 is split across evals because clicking the Window Manager
	// item needs a real pointer from Node for the wasm Broadway canvas (there
	// is no DOM target); the port's item is a vgtk DOM element whose rect we
	// return so Node clicks the same way for both.
	if (op === 'launch-manager') {
		const since = eventsNow().length ? eventsNow()[eventsNow().length - 1].t : 0;
		const { pid } = run([config.program]);
		const window = await until(() => windowForPid(pid), 'manager window', 30000);
		const element = document.querySelector('[data-window-id="' + window.windowId + '"]');
		const rect = element ? element.getBoundingClientRect() : null;
		return {
			op, managerPid: pid, windowId: window.windowId, title: window.title,
			since,
			windowRect: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null,
		};
	}

	// Scenario 5 (help) runs over several evals: the launched process's exit
	// is kept on the page between them.
	const state = window.__settingsCompare || (window.__settingsCompare = { exits: {} });
	if (op === 'launch-window') {
		const filesBefore = {};
		for (const file of config.files) filesBefore[file] = await cat(file);
		const since = eventsNow().length ? eventsNow()[eventsNow().length - 1].t : 0;
		const { pid, exited } = run([config.program]);
		state.exits[pid] = null;
		exited.then((result) => { state.exits[pid] = result; });
		const window = await until(() => windowForPid(pid), 'window for ' + config.program, 30000);
		// let the program finish mapping and focusing before input arrives
		await sleep(1500);
		const element = document.querySelector('[data-window-id="' + window.windowId + '"]');
		const rect = element ? element.getBoundingClientRect() : null;
		return { op, pid, windowId: window.windowId, title: window.title, since, filesBefore,
			windowRect: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null };
	}
	if (op === 'pid-windows') {
		// the windows the process has once at least config.count are mapped
		const list = await until(() => {
			const found = allWindows().filter((w) => w.pid === config.pid);
			return found.length >= config.count ? found : undefined;
		}, config.count + ' windows of ' + config.pid, config.timeout ?? 15000).catch(() => allWindows().filter((w) => w.pid === config.pid));
		return { op, windows: list.map((w) => ({ windowId: w.windowId, title: w.title, appId: w.appId, program: w.program })) };
	}
	if (op === 'finish') {
		// close every window the process still has, newest first, until it exits
		for (let i = 0; i < 6 && state.exits[config.pid] === null; i++) {
			const list = allWindows().filter((w) => w.pid === config.pid);
			if (!list.length) break;
			try { closeWindow(list[list.length - 1].windowId); } catch (error) { /* gone */ }
			await until(() => state.exits[config.pid] !== null || allWindows().filter((w) => w.pid === config.pid).length < list.length, 'window closed', 10000).catch(() => null);
		}
		const exit = await until(() => state.exits[config.pid], 'exit of ' + config.pid, 15000).catch(() => null);
		const filesAfter = {};
		for (const file of config.files) filesAfter[file] = await cat(file);
		return { op, exit: exit ? { code: exit.code, signal: exit.signal, stdout: exit.stdout, stderr: exit.stderr } : null, filesAfter, spawnEvents: spawnsSince(config.since) };
	}

	if (op === 'item-rect') {
		// The vgtk item for the port: a visible element whose trimmed text is
		// the label, inside the manager window. Null means the window has no
		// such DOM node (the wasm Broadway canvas), so Node falls back to
		// coords.json.
		const root = document.querySelector('[data-window-id="' + config.windowId + '"]');
		if (!root) return { op, rect: null };
		const label = config.itemLabel;
		let best = null;
		for (const node of root.querySelectorAll('*')) {
			if ((node.textContent || '').trim() !== label) continue;
			const rectangle = node.getBoundingClientRect();
			if (rectangle.width <= 0 || rectangle.height <= 0) continue;
			// Prefer the smallest matching element (the leaf label cell).
			const area = rectangle.width * rectangle.height;
			if (!best || area < best.area) best = { area, x: rectangle.x + rectangle.width / 2, y: rectangle.y + rectangle.height / 2 };
		}
		return { op, rect: best ? { x: best.x, y: best.y } : null };
	}

	if (op === 'child-result') {
		const matches = await until(() => {
			const list = spawnsSince(config.since).filter((e) => e.name === config.childProgram);
			return list.length ? list : undefined;
		}, 'child ' + config.childProgram + ' spawn', 20000).catch(() => []);
		const byParent = matches.find((e) => e.ppid === config.managerPid) || matches[0] || null;
		return {
			op,
			child: byParent ? { name: byParent.name, argv: byParent.argv, pid: byParent.pid, ppid: byParent.ppid } : null,
			parentIsManager: byParent ? byParent.ppid === config.managerPid : false,
		};
	}

	if (op === 'close-window') {
		let closed = false;
		try { closed = closeWindow(config.windowId); } catch (error) { closed = false; }
		return { op, closed };
	}

	throw new Error('Unknown driver op ' + op);
}
