// Capture unmodified fastfetch.wasm stdout/stderr via the kernel's pty/pipe.
// No output normalization: store byte arrays, including terminal controls.
const cases = [
	{ id: 'default-pipe', args: [], tty: false },
	{ id: 'default-tty', args: [], tty: true },
	{ id: 'logo-none', args: ['--logo', 'none'], tty: true },
	{ id: 'pipe-flag', args: ['--pipe'], tty: true },
	{ id: 'json', args: ['--format', 'json'], tty: false },
	{ id: 'config', args: ['-c', '/usr/share/fastfetch/presets/neofetch.jsonc'], tty: false },
	{ id: 'version', args: ['--version'], tty: false },
	{ id: 'structure', args: ['--list-structure'], tty: false },
	{ id: 'no-color', args: [], tty: true, env: { NO_COLOR: '1' } },
];
const results = [];
try {
	const session = await window.vibeosSession.ready;
	for (const entry of cases) {
		const stdout = [], stderr = [];
		const options = entry.tty
			? { tty: { rows: 24, cols: 80, onData: bytes => stdout.push(...bytes) } }
			: { pipe: (fd, bytes) => (fd === 2 ? stderr : stdout).push(...bytes) };
		const { pid } = session.spawn(['fastfetch', ...entry.args], { ...options, env: { TERM: 'xterm-256color', ...entry.env } });
		const status = await session.kernel.exited(pid);
		await new Promise(resolve => setTimeout(resolve, 50));
		results.push({ ...entry, pid, status, stdout, stderr });
	}
	await fetch('/oracle-result', { method: 'POST', body: JSON.stringify({ results }) });
} catch (error) {
	await fetch('/oracle-result', { method: 'POST', body: JSON.stringify({ error: String(error), results, log: window.vibeosSession?.lines }) });
}
