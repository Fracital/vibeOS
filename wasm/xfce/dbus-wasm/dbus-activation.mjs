// D-Bus activation service files, following dbus-daemon bus/activation.c:
// Name and Exec from the [D-BUS Service] group. Exec is argv, not a shell.
export function splitExec(text) {
	const argv = [];
	let word = '', quote = '', started = false;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (quote === "'") {
			if (c === "'") quote = '';
			else word += c;
		} else if (c === '\\') {
			if (++i === text.length) throw Error('Incomplete Exec escape');
			const next = text[i];
			if (quote === '"' && !['"', '\\', '$', '\x60', '\n'].includes(next)) word += '\\';
			if (next !== '\n') word += next;
			started = true;
		} else if (quote) {
			if (c === quote) quote = '';
			else word += c;
		} else if (c === "'" || c === '"') {
			quote = c;
			started = true;
		} else if (/\s/.test(c)) {
			if (started) argv.push(word);
			word = '';
			started = false;
		} else {
			word += c;
			started = true;
		}
	}
	if (quote) throw Error('Unclosed Exec quote');
	if (started) argv.push(word);
	if (!argv.length || !argv[0]) throw Error('Empty Exec');
	return argv;
}

export function parseService(text) {
	let group = '', name = null, exec = null;
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line || line.startsWith('#') || line.startsWith(';')) continue;
		if (line.startsWith('[') && line.endsWith(']')) {
			group = line.slice(1, -1);
			continue;
		}
		if (group !== 'D-BUS Service') continue;
		const i = line.indexOf('=');
		if (i < 0) continue;
		const key = line.slice(0, i).trim(), value = line.slice(i + 1).trim();
		if (key === 'Name') name = value;
		if (key === 'Exec') exec = value;
	}
	if (!name || !/^[A-Za-z_-][A-Za-z0-9_-]*(?:\.[A-Za-z_-][A-Za-z0-9_-]*)+$/.test(name) || !exec) throw Error('Invalid D-Bus service file');
	return { name, argv: splitExec(exec) };
}

export function loadServices(paths, readFile, onError = console.warn) {
	const services = new Map();
	for (const path of paths) {
		if (!path.startsWith('/usr/share/dbus-1/services/') || !path.endsWith('.service')) continue;
		try {
			const { name, argv } = parseService(readFile(path));
			if (!services.has(name)) services.set(name, argv);
		} catch (error) { onError(path + ': ' + error.message); }
	}
	return services;
}

// Enabled descriptors are supplied by the session host, not inferred from
// query parameters: a requested but unavailable port must not hide a service.
// Notifyd keeps its activation entries until a tagged native peer owns them.
export function nativeActivationPolicy(services, metadata) {
	const available = new Map(services);
	const dropOnNativeOwner = new Set();
	for (const port of metadata) {
		for (const name of port.busNames) {
			if (port.id === 'notifyd') dropOnNativeOwner.add(name);
			else available.delete(name);
		}
	}
	return { services: available, dropOnNativeOwner };
}
