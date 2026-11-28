// xdg-utils 1.2.1 scripts/xdg-open.in, ported line by line: opens a file or
// URL in the user's preferred application. Under XFCE (the session sets
// XDG_CURRENT_DESKTOP=XFCE) open_xfce runs exo-open, the vibeOS host command
// of src/dom/nativeHost.ts, as upstream does. Line numbers are those of the
// generated script (scripts/Makefile.in), which dash's messages carry.
// Upstream: https://gitlab.freedesktop.org/xdg/xdg-utils (tag v1.2.1).
// Copyright 2009-2010 Fathi Boudra, 2009-2016 Rex Dieter, 2006 Kevin Krammer,
// 2006 Jeremy White; MIT license (COPYING).
//
// Not ported: pathname expansion of the unquoted words the script splits
// (the Exec arguments of a desktop file, $BROWSER entries), and open_flatpak's
// 3< "$file" (gdbus gets no file descriptor 3).
import {cut, dashEcho, ifsSplit, lines, Shell} from './common';
import {ScriptExit, type XdgSys} from './sys';
import {openManual, openUsage} from './text';

class XdgOpen extends Shell {
	// get_key FILE KEY: the values of KEY in the Desktop Entry group, as
	// echo "$line" | cut -d= -f 2- prints them
	async getKey(file: string, key: string): Promise<string> {
		const content = await this.readText(file);
		// read -r skips a last line that has no newline
		const all = content.split('\n');
		all.pop();
		let entry = false, out = '';
		for (const line of all) {
			if (line === '[Desktop Entry]') entry = true;
			else if (line.startsWith('[')) entry = false;
			else if (line.startsWith(key + '=') && entry) out += cut(dashEcho(line), '=', 2, true);
		}
		return out;
	}

	hasUrlScheme(value: string): boolean {
		return lines(dashEcho(value)).some(line => /^[A-Za-z][A-Za-z0-9+\\.-]*:/.test(line));
	}

	// true if the argument is a file:// URL or a path
	isFileUrlOrPath(value: string): boolean {
		return lines(dashEcho(value)).some(line => line.startsWith('file://')) || !this.hasUrlScheme(value);
	}

	async getHostname(): Promise<void> {
		if (this.v('HOSTNAME')) return;
		if (await this.commandV('hostname')) this.env.HOSTNAME = (await this.run$(674, ['hostname'])).value;
		else this.env.HOSTNAME = (await this.run$(676, ['uname', '-n'])).value;
	}

	// a file URL as a percent-decoded path; anything else as it is
	async fileUrlToPath(value: string): Promise<void> {
		let file = value;
		await this.getHostname();
		if (lines(dashEcho(file)).some(line => line.startsWith('file://'))) {
			const strip = (prefix: string) => { if (file.startsWith(prefix)) file = file.slice(prefix.length); };
			strip('file://localhost');
			strip('file://' + this.v('HOSTNAME'));
			strip('file://');
			if (!lines(dashEcho(file)).some(line => line.startsWith('/'))) { await this.echo(file); return; }
			if (file.includes('#')) file = file.slice(0, file.indexOf('#'));
			if (file.includes('?')) file = file.slice(0, file.indexOf('?'));
			const printf = await this.sys.access('/usr/bin/printf', 'x') ? '/usr/bin/printf' : 'printf';
			const format = lines(dashEcho(file)).map(line => line.replace(/%([a-f0-9A-F]{2})/g, '\\x$1')).join('\n');
			file = (await this.run$(701, [printf, format])).value;
		}
		await this.echo(file);
	}

	async done(status: number): Promise<never> {
		if (status === 0) return this.exitSuccess();
		return this.exitFailureOperationFailed();
	}
	// COMMAND --help 2>/dev/null 1>&2 and its relatives: does it run
	probe(argv: string[]): Promise<number> { return this.quiet(() => this.exec(0, argv)); }

	async openCygwin(url: string): Promise<never> { return this.done(await this.exec(708, ['cygstart', url])); }
	async openDarwin(url: string): Promise<never> { return this.done(await this.exec(719, ['open', url])); }

	async openKde(url: string): Promise<never> {
		let status = 0;
		const version = this.env.KDE_SESSION_VERSION;
		if (version) {
			if (version === '4') status = await this.exec(733, ['kde-open', url]);
			else if (version === '5') status = await this.exec(736, ['kde-open' + version, url]);
			else if (version === '6') status = await this.exec(739, ['kde-open', url]);
		} else {
			status = await this.exec(743, ['kfmclient', 'exec', url]);
			status = await this.kfmclientFixExitCode(status);
		}
		return this.done(status);
	}

	async openDeepin(url: string): Promise<never> {
		if (await this.quiet(() => this.exec(0, ['dde-open', '-version'])) === 0) return this.done(await this.exec(757, ['dde-open', url]));
		return this.openGeneric(url);
	}

	async openGnome3(url: string): Promise<never> {
		if (await this.probe(['gio', 'help', 'open']) === 0) return this.done(await this.exec(772, ['gio', 'open', url]));
		if (await this.probe(['gvfs-open', '--help']) === 0) return this.done(await this.exec(774, ['gvfs-open', url]));
		return this.openGeneric(url);
	}

	async openGnome(url: string): Promise<never> {
		if (await this.probe(['gio', 'help', 'open']) === 0) return this.done(await this.exec(789, ['gio', 'open', url]));
		if (await this.probe(['gvfs-open', '--help']) === 0) return this.done(await this.exec(791, ['gvfs-open', url]));
		if (await this.probe(['gnome-open', '--help']) === 0) return this.done(await this.exec(793, ['gnome-open', url]));
		return this.openGeneric(url);
	}

	async openMate(url: string): Promise<never> {
		if (await this.probe(['gio', 'help', 'open']) === 0) return this.done(await this.exec(808, ['gio', 'open', url]));
		if (await this.probe(['gvfs-open', '--help']) === 0) return this.done(await this.exec(810, ['gvfs-open', url]));
		if (await this.probe(['mate-open', '--help']) === 0) return this.done(await this.exec(812, ['mate-open', url]));
		return this.openGeneric(url);
	}

	async openXfce(url: string): Promise<never> {
		if (await this.probe(['exo-open', '--help']) === 0) return this.done(await this.exec(827, ['exo-open', url]));
		if (await this.probe(['gio', 'help', 'open']) === 0) return this.done(await this.exec(829, ['gio', 'open', url]));
		if (await this.probe(['gvfs-open', '--help']) === 0) return this.done(await this.exec(831, ['gvfs-open', url]));
		return this.openGeneric(url);
	}

	async openEnlightenment(url: string): Promise<never> {
		if (await this.probe(['enlightenment_open', '--help']) === 0) return this.done(await this.exec(846, ['enlightenment_open', url]));
		return this.openGeneric(url);
	}

	async openFlatpak(url: string): Promise<never> {
		let status: number;
		if (this.isFileUrlOrPath(url)) {
			const file = await this.$(() => this.fileUrlToPath(url));
			await this.checkInputFile(file);
			status = await this.exec(866, ['gdbus', 'call', '--session', '--dest', 'org.freedesktop.portal.Desktop', '--object-path', '/org/freedesktop/portal/desktop',
				'--method', 'org.freedesktop.portal.OpenURI.OpenFile', '--timeout', '5', '', '3', '{}']);
		} else {
			status = await this.exec(875, ['gdbus', 'call', '--session', '--dest', 'org.freedesktop.portal.Desktop', '--object-path', '/org/freedesktop/portal/desktop',
				'--method', 'org.freedesktop.portal.OpenURI.OpenURI', '--timeout', '5', '', url, '{}']);
		}
		return this.done(status);
	}

	// (application, directory, target file, target url): run the
	// application's desktop file found in DIR or below it, and exit
	async searchDesktopFile(app: string, dir: string, target: string, targetUri: string): Promise<void> {
		let file = '';
		const vendored = dir + '/' + app.replace('-', '/');
		if (await this.sys.access(dir + '/' + app, 'r')) file = dir + '/' + app;
		else if (await this.sys.access(vendored, 'r')) file = vendored;

		if (file && await this.sys.access(file, 'r')) {
			const command = this.firstWord(await this.getKey(file, 'Exec'));
			if (await this.commandV(command)) {
				const icon = (await this.getKey(file, 'Icon')).replace(/\n+$/, '');
				const localisedName = (await this.getKey(file, 'Name')).replace(/\n+$/, '');
				const words = ifsSplit(this.lastWord(await this.getKey(file, 'Exec')));
				const args: string[] = [];
				let replaced = false;
				for (const word of words) {
					if (word === '%c') { replaced = true; args.push(localisedName); }
					else if (word === '%f' || word === '%F') {
						// an application that takes files only cannot open a URL
						if (!target) return;
						replaced = true;
						args.push(target);
					} else if (word === '%u' || word === '%U') { replaced = true; args.push(targetUri || target); }
					else if (word === '%i') { replaced = true; args.push('--icon', icon); }
					else args.push(word);
				}
				if (!replaced) args.push(target || targetUri);
				await this.exec(963, ['env', command, ...args]);
				await this.exitSuccess();
			}
		}

		for (const d of await this.globDirs(dir + '/')) await this.searchDesktopFile(app, d, target, targetUri);
	}

	// (file or empty, mimetype, optional url)
	async openGenericXdgMime(file: string, filetype: string, url: string): Promise<void> {
		const app = (await this.run$(977, ['xdg-mime', 'query', 'default', filetype])).value;
		if (!app) return;
		const userDir = this.v('XDG_DATA_HOME') || this.v('HOME') + '/.local/share';
		const systemDirs = this.v('XDG_DATA_DIRS') || '/usr/local/share/:/usr/share/';
		const searchDirs = userDir + ':' + systemDirs;
		await this.DEBUG(3, searchDirs);
		for (const x of ifsSplit(searchDirs, ':')) await this.searchDesktopFile(app, x + '/applications/', file, url);
	}

	async openGenericXdgXSchemeHandler(url: string): Promise<void> {
		const scheme = lines(dashEcho(url)).map(line => /^([A-Za-z][A-Za-z0-9+\\.-]*):.*$/.exec(line)?.[1]).filter(s => s !== undefined).join('\n');
		if (scheme) await this.openGenericXdgMime('', 'x-scheme-handler/' + scheme, url);
	}

	async openEnvvar(url: string): Promise<void> {
		for (const browser of ifsSplit(this.v('BROWSER'), ':')) {
			if (!browser) continue;
			let status: number;
			if (lines(dashEcho(browser)).some(line => line.includes('%s'))) {
				// avoid argument injection (bugs.freedesktop.org 103807):
				// has_single_argument $1 && $(printf "$browser" "$1")
				if (ifsSplit(url).length !== 1) status = 1;
				else {
					const words = ifsSplit((await this.run$(1029, ['printf', browser, url])).value);
					status = words.length ? await this.exec(1029, words) : 0;
				}
			} else status = await this.exec(1031, [...ifsSplit(browser), url]);
			if (status === 0) await this.exitSuccess();
		}
	}

	async openWsl(url: string): Promise<never> {
		let status: number;
		if (this.isFileUrlOrPath(url)) {
			let winPath = await this.$(() => this.fileUrlToPath(url));
			const converted = await this.run$(1045, ['wslpath', '-aw', winPath]);
			winPath = converted.value;
			if (converted.status !== 0) await this.exitFailureOperationFailed();
			status = await this.exec(1047, ['explorer.exe', winPath]);
		} else status = await this.exec(1049, ['rundll32.exe', 'url.dll,FileProtocolHandler', url]);
		return this.done(status);
	}

	async openGeneric(url: string): Promise<never> {
		if (this.isFileUrlOrPath(url)) {
			const file = await this.$(() => this.fileUrlToPath(url));
			await this.checkInputFile(file);
			if (this.hasDisplay()) {
				const type = (await this.run$(1068, ['xdg-mime', 'query', 'filetype', file])).value;
				const filetype = lines(type).map(line => line.replace(/;.*/, '')).join('\n');
				// passing a path as a URL is fine too (desktop entry spec, %u)
				await this.openGenericXdgMime(file, filetype, url);
			}
			if (await this.commandV('run-mailcap')) {
				if (await this.exec(1075, ['run-mailcap', '--action=view', file]) === 0) await this.exitSuccess();
			}
			if (this.hasDisplay() && await this.probe(['mimeopen', '-v']) === 0) {
				if (await this.exec(1082, ['mimeopen', '-L', '-n', file]) === 0) await this.exitSuccess();
			}
		}
		if (this.hasDisplay()) await this.openGenericXdgXSchemeHandler(url);
		if (this.v('BROWSER')) await this.openEnvvar(url);
		// with no BROWSER, some well known browsers
		if (this.v('BROWSER') === '') {
			this.env.BROWSER = 'www-browser:links2:elinks:links:lynx:w3m';
			if (this.hasDisplay()) this.env.BROWSER = 'x-www-browser:firefox:iceweasel:seamonkey:mozilla:epiphany:konqueror:chromium:chromium-browser:google-chrome:' + this.env.BROWSER;
		}
		await this.openEnvvar(url);
		return this.exitFailureOperationImpossible('no method available for opening \'' + url + '\'');
	}

	async openLxde(url: string): Promise<never> {
		// pcmanfm only handles file:// URLs and paths
		if (await this.quiet(() => this.exec(0, ['pcmanfm', '--help'])) === 0 && this.isFileUrlOrPath(url)) {
			let file = await this.$(() => this.fileUrlToPath(url));
			if (!lines(dashEcho(file)).some(line => line.startsWith('/'))) file = this.sys.cwd + '/' + file;
			return this.done(await this.exec(1123, ['pcmanfm', file]));
		}
		return this.openGeneric(url);
	}

	async openLxqt(url: string): Promise<never> {
		if (await this.probe(['qtxdg-mat', 'open', '--help']) === 0) return this.done(await this.exec(1138, ['qtxdg-mat', 'open', url]));
		return this.exitFailureOperationImpossible('no method available for opening \'' + url + '\'');
	}

	async main(args: string[]): Promise<never> {
		await this.start(args);
		if (!args.length || args[0] === '') await this.exitFailureSyntax();

		let url = '';
		for (const parm of args) {
			if (parm.startsWith('-')) await this.exitFailureSyntax('unexpected option \'' + parm + '\'');
			if (url) await this.exitFailureSyntax('unexpected argument \'' + parm + '\'');
			url = parm;
		}
		if (!url) await this.exitFailureSyntax('file or URL argument missing');

		await this.detectDE();
		if (!this.DE) this.DE = 'generic';
		await this.DEBUG(2, 'Selected DE ' + this.DE);

		// sanitize BROWSER (avoid calling ourselves in particular)
		const browser = this.v('BROWSER');
		if (/:xdg-open$/s.test(browser) || /^xdg-open:/s.test(browser))
			this.env.BROWSER = lines(dashEcho(browser)).map(line => line.replace(/:xdg-open/g, '').replace(/xdg-open:/g, '')).join('\n');
		else if (browser === 'xdg-open') this.env.BROWSER = '';

		switch (this.DE) {
			case 'kde': return this.openKde(url);
			case 'deepin': return this.openDeepin(url);
			case 'gnome3': case 'cinnamon': return this.openGnome3(url);
			case 'gnome': return this.openGnome(url);
			case 'mate': return this.openMate(url);
			case 'xfce': return this.openXfce(url);
			case 'lxde': return this.openLxde(url);
			case 'lxqt': return this.openLxqt(url);
			case 'enlightenment': return this.openEnlightenment(url);
			case 'cygwin': return this.openCygwin(url);
			case 'darwin': return this.openDarwin(url);
			case 'flatpak': return this.openFlatpak(url);
			case 'wsl': return this.openWsl(url);
			case 'generic': return this.openGeneric(url);
		}
		return this.exitFailureOperationImpossible('no method available for opening \'' + url + '\'');
	}
}

export async function main(sys: XdgSys, args: string[]): Promise<number> {
	const script = new XdgOpen(sys, {name: 'xdg-open', usage: openUsage, manual: openManual, commonOffset: 0});
	try {
		await script.main(args);
	} catch (error) {
		if (error instanceof ScriptExit) return error.status;
		throw error;
	}
	return 0;
}
