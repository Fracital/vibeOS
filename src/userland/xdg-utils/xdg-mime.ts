// xdg-utils 1.2.1 scripts/xdg-mime.in, ported line by line: queries and
// sets file types and their default applications, installs MIME packages.
// The awk programs are ported as functions of the same structure. Line
// numbers are those of the generated script, which dash's messages carry.
// Upstream: https://gitlab.freedesktop.org/xdg/xdg-utils (tag v1.2.1).
// Copyright 2009-2010 Fathi Boudra, 2009-2010 Rex Dieter, 2006 Kevin Krammer,
// 2006 Jeremy White; MIT license (COPYING).
//
// Not ported: pathname expansion of the unquoted words the script splits.
import {basename, bre, cut, dirname, ifsSplit, lines, Shell} from './common';
import {ScriptExit, type XdgSys} from './sys';
import {mimeManual, mimeUsage} from './text';

const encoder = new TextEncoder();

// awk -v VAR=VALUE: the value's backslash escapes are processed
function awkValue(value: string): string {
	return value.replace(/\\([\\"/abfnrtv]|[0-7]{1,3})/g, (_, e: string) => {
		const map: Record<string, string> = {'\\': '\\', '"': '"', '/': '/', a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v'};
		return map[e] ?? String.fromCharCode(parseInt(e, 8));
	});
}
// the records awk reads from a file: a last line without a newline is one too
const records = (content: string): string[] => content === '' ? [] : (content.endsWith('\n') ? content.slice(0, -1) : content).split('\n');

// the awk program of make_default_kde for KDE 4 and later: put APPLICATION
// first in MIMETYPE's [Added Associations] entry
function addedAssociations(content: string, application: string, mimetype: string): string {
	const prefix = mimetype + '=';
	let associations = false, found = false, blanks = 0, out = '';
	for (let line of records(content)) {
		let suppress = false;
		if (line.startsWith('[Added Associations]')) associations = true;
		else if (line.startsWith('[')) {
			if (associations && !found) { out += prefix + application + '\n'; found = true; }
			associations = false;
		} else if (line === '') { blanks++; suppress = true; }
		else if (associations && line.startsWith(prefix)) {
			// awk's split numbers the pieces from 1, the loop reads 0 to
			// count-1: the last piece is dropped and apps[0] is empty
			const apps = line.slice(prefix.length).split(';');
			let value = application + ';';
			for (let i = 0; i < apps.length; i++) {
				const app = i === 0 ? '' : apps[i - 1];
				if (app !== application && app !== '') value += app + ';';
			}
			line = prefix + value;
			found = true;
		}
		if (!suppress) {
			while (blanks > 0) { out += '\n'; blanks--; }
			out += line + '\n';
		}
	}
	if (!found) {
		if (!associations) out += '[Added Associations]\n';
		out += prefix + application + '\n';
	}
	while (blanks > 0) { out += '\n'; blanks--; }
	return out;
}

// the awk program of make_default_kde for KDE 3 (profilerc)
function profilerc(content: string, application: string, mimetype: string): string {
	const headerStart = '[' + mimetype + ' - ';
	let suppress = false, out = '';
	for (const line of records(content)) {
		if (line.startsWith(headerStart)) suppress = true;
		else if (line.startsWith('[')) suppress = false;
		if (!suppress) out += line + '\n';
	}
	return out + '\n[' + mimetype + ' - 1]\nApplication=' + application + '\nAllowAsDefault=true\nGenericServiceType=Application\nPreference=1\nServiceType=' + mimetype + '\n';
}

// the awk program of make_default_generic: APPLICATION as MIMETYPE's entry
// in [Default Applications]
function defaultApplications(content: string, mimetype: string, application: string): string {
	const prefix = mimetype + '=';
	let indefault = false, added = false, blanks = 0, found = false, out = '';
	for (let line of records(content)) {
		let suppress = false;
		if (line.startsWith('[Default Applications]')) { indefault = true; found = true; }
		else if (line.startsWith('[')) {
			if (!added && indefault) { out += prefix + application + '\n'; added = true; }
			indefault = false;
		} else if (line === '') { suppress = true; blanks++; }
		else if (indefault && !added && line.startsWith(prefix)) { line = prefix + application; added = true; }
		if (!suppress) {
			while (blanks > 0) { out += '\n'; blanks--; }
			out += line + '\n';
		}
	}
	if (!added) {
		if (!found) out += '\n[Default Applications]\n';
		out += prefix + application + '\n';
	}
	while (blanks > 0) { out += '\n'; blanks--; }
	return out;
}

// the awk program of check_mimeapps_list: MIMETYPE's entry in
// [Default Applications]
function defaultEntry(content: string, mimetype: string): string {
	const prefix = mimetype + '=';
	let indefault = false, found = false, out = '';
	for (const line of records(content)) {
		if (line.startsWith('[Default Applications]')) indefault = true;
		else if (line.startsWith('[')) indefault = false;
		else if (!found && indefault && line.startsWith(prefix)) { out += line.slice(prefix.length) + '\n'; found = true; }
	}
	return out;
}

// the comment stripping awk program of the KDE 3 mimelnk support
function stripComments(content: string): string {
	let out = '', suppress = false;
	for (let line of records(content)) {
		for (;;) {
			if (suppress) {
				const at = line.indexOf('-->');
				if (at < 0) break;
				line = line.slice(at + 3);
				suppress = false;
			} else {
				const at = line.indexOf('<!--');
				if (at >= 0) {
					// substr($0,0,RSTART) is the RSTART-1 characters before it
					if (at > 0) out += line.slice(0, at) + '\n';
					line = line.slice(at + 4);
					suppress = true;
				} else {
					if (line !== '' && line !== '0') out += line + '\n';
					break;
				}
			}
		}
	}
	return out;
}

// the MIME types of <mime-type> tags inside <mime-info>, RS="<"
function mimeTypes(xml: string): string[] {
	const out: string[] = [];
	let inside = false;
	for (const rec of xml.split('<')) {
		const start = rec.startsWith('mime-info');
		if (!inside && start) inside = true;
		if (inside) {
			if (rec.startsWith('mime-type')) {
				const m = /type="([^"]*)/.exec(rec) ?? /type='([^']*)/.exec(rec);
				if (m) out.push(m[1]);
			}
			if (rec.startsWith('/mime-info')) inside = false;
		}
	}
	return out;
}

// the KDE 3 .desktop of mimetype THE_TYPE from the package THE_SOURCE
function kdeMimelnk(xml: string, theType: string, theSource: string): {text: string; error: boolean} {
	let out = '', found = false, globPatterns = '', inside = false;
	for (const rec of xml.split('<')) {
		if (!inside && rec.startsWith('mime-info')) inside = true;
		if (!inside) continue;
		if (rec.startsWith('mime-type')) {
			const m = /type="([^"]*)/.exec(rec) ?? /type='([^']*)/.exec(rec);
			if (m && m[1] === theType) {
				found = true;
				out += '[Desktop Entry]\n# Installed by xdg-mime from ' + theSource + '\nType=MimeType\nMimeType=' + theType + '\nIcon=' + theType.replace('/', '-') + '\n';
			}
		} else if (found) {
			if (rec.startsWith('/mime-type')) {
				if (globPatterns) out += 'Patterns=' + globPatterns + '\n';
				return {text: out, error: false};
			}
			if (rec.startsWith('sub-class-of')) {
				const m = /type="([^"]*)/.exec(rec) ?? /type='([^']*)/.exec(rec);
				if (m) out += 'X-KDE-IsAlso=' + m[1] + '\n';
				else return {text: out + 'Error: \'type\' argument missing in <' + rec + '\n', error: true};
			}
			if (rec.startsWith('glob')) {
				const m = /pattern="([^"]*)/.exec(rec) ?? /pattern='([^']*)/.exec(rec);
				if (m) globPatterns += m[1] + ';';
				else return {text: out + 'Error: \'pattern\' argument missing in <' + rec + '\n', error: true};
			}
			if (rec.startsWith('comment')) {
				const m = /xml:lang="([^"]*)/.exec(rec) ?? /xml:lang='([^']*)/.exec(rec);
				const lang = m ? m[1] : '';
				const gt = rec.indexOf('>');
				if (gt >= 0) {
					const comment = rec.slice(gt + 1).replace('&lt;', '<').replace('&gt;', '>').replace('&amp;', '&');
					out += (lang ? 'Comment[' + lang + ']=' : 'Comment=') + comment + '\n';
				}
			}
		}
		if (rec.startsWith('/mime-info')) inside = false;
	}
	if (!found) return {text: out + 'Error: Mimetype \'' + theType + '\' not found\n', error: true};
	return {text: out, error: false};
}

class XdgMime extends Shell {
	mode = '';
	filename = '';
	mimetype = '';

	async updateKdeCache(): Promise<void> {
		await this.DEBUG(1, 'Running kbuildsycoca');
		const quiet = this.quietMode();
		if (await this.test(721, this.v('KDE_SESSION_VERSION') || '0', 'gt', '3'))
			await this.exec(722, ['kbuildsycoca' + this.v('KDE_SESSION_VERSION')], quiet);
		else await this.exec(724, ['kbuildsycoca'], quiet);
	}

	async updateMimeDatabase(base: string): Promise<void> {
		if (this.mode === 'user' && this.hasDisplay()) {
			await this.detectDE();
			if (this.DE === 'kde') await this.updateKdeCache();
		}
		for (const x of [...ifsSplit(this.v('PATH'), ':'), '/opt/gnome/bin']) {
			if (await this.sys.access(x + '/update-mime-database', 'x') && (await this.sys.stat(x + '/update-mime-database'))) {
				await this.DEBUG(1, 'Running ' + x + '/update-mime-database ' + base);
				await this.exec(742, [...ifsSplit(x + '/update-mime-database'), ...ifsSplit(base)], this.quietMode());
				return;
			}
		}
	}

	async done(status: number): Promise<never> {
		if (status === 0) return this.exitSuccess();
		return this.exitFailureOperationFailed();
	}
	probe(argv: string[]): Promise<number> { return this.quiet(() => this.exec(0, argv)); }
	// COMMAND 2>/dev/null | head -n 1: the first line, the status of head
	async firstLine(line: number, argv: string[]): Promise<number> {
		const out = (await this.run$(line, argv, {stderr: 'null'})).value;
		const first = lines(out + '\n')[0];
		if (first !== undefined && out !== '') await this.write(first + '\n');
		return 0;
	}

	async infoKde(file: string): Promise<never> {
		const version = this.v('KDE_SESSION_VERSION');
		if (version) {
			if (version === '4') { await this.DEBUG(1, 'Running kmimetypefinder "' + file + '"'); await this.firstLine(754, ['kmimetypefinder', file]); }
			else if (version === '5') { await this.DEBUG(1, 'Running kmimetypefinder5 "' + file + '"'); await this.firstLine(758, ['kmimetypefinder5', file]); }
			else if (version === '6') { await this.DEBUG(1, 'Running kmimetypefinder "' + file + '"'); await this.firstLine(762, ['kmimetypefinder', file]); }
		} else {
			await this.DEBUG(1, 'Running kfile "' + file + '"');
			const out = (await this.run$(767, ['kfile', file], {stderr: 'null'})).value;
			const first = out === '' ? '' : lines(out)[0] + '\n';
			await this.write(cut(cut(first, '(', 2, false), ')', 1, false));
		}
		return this.done(0);
	}

	// COMMAND 2> /dev/null | grep standard::content-type | cut -d' ' -f4
	async contentTypeOf(line: number, argv: string[]): Promise<void> {
		const out = (await this.run$(line, argv, {stderr: 'null'})).value;
		const matched = lines(out).filter(l => l.includes('standard::content-type')).map(l => l + '\n').join('');
		await this.write(cut(matched, ' ', 4, false));
	}

	async infoGnome(file: string): Promise<never> {
		if (await this.probe(['gio', 'help', 'info']) === 0) {
			await this.DEBUG(1, 'Running gio info "' + file + '"');
			await this.contentTypeOf(781, ['gio', 'info', file]);
		} else if (await this.probe(['gvfs-info', '--help']) === 0) {
			await this.DEBUG(1, 'Running gvfs-info "' + file + '"');
			await this.contentTypeOf(784, ['gvfs-info', file]);
		} else if (await this.probe(['gnomevfs-info', '--help']) === 0) {
			await this.DEBUG(1, 'Running gnomevfs-info "' + file + '"');
			const out = (await this.run$(787, ['gnomevfs-info', '--slow-mime', file], {stderr: 'null'})).value;
			const mime = lines(out).filter(l => l.startsWith('MIME')).map(l => l + '\n').join('');
			await this.write(lines(cut(mime, ':', 2, false)).map(l => l.replace(/^ /, '') + '\n').join(''));
		} else await this.exitFailureOperationImpossible('no method available for querying MIME type of \'' + this.filename + '\'');
		return this.done(0);
	}

	async infoLxqt(file: string): Promise<never> {
		if (await this.probe(['qtxdg-mat', 'mimetype', '--help']) !== 0)
			await this.exitFailureOperationImpossible('no method available for querying MIME type of \'' + this.filename + '\'');
		return this.done(await this.exec(802, ['qtxdg-mat', 'mimetype', file], {stderr: 'null'}));
	}

	async infoGeneric(file: string): Promise<never> {
		let status: number;
		if (await this.quiet(() => this.exec(0, ['mimetype', '--version'])) === 0) {
			await this.DEBUG(1, 'Running mimetype --brief --dereference "' + file + '"');
			status = await this.exec(818, ['mimetype', '--brief', '--dereference', file]);
		} else {
			await this.DEBUG(1, 'Running file --brief --dereference --mime-type "' + file + '"');
			status = await this.exec(821, ['/usr/bin/file', '--brief', '--dereference', '--mime-type', file], {stderr: 'null'});
		}
		return this.done(status);
	}

	// out > OUT.new && mv OUT.new OUT, where the redirection fails when
	// the directory is missing
	async replaceFile(line: number, path: string, content: string): Promise<void> {
		const dir = dirname(path + '.new');
		const st = await this.sys.stat(dir);
		if (!st || st.kind !== 'directory') {
			await this.writeErr(this.sys.argv0 + ': ' + line + ': cannot create ' + path + '.new: ' + (st ? 'Not a directory' : 'Directory nonexistent') + '\n');
			return;
		}
		const existing = await this.sys.stat(path + '.new');
		await this.sys.writeFile(path + '.new', encoder.encode(content));
		if (!existing) await this.sys.chmod(path + '.new', 0o666 & ~this.umask);
		await this.sys.rename(path + '.new', path);
	}
	// [ -f FILE ] || touch FILE
	async touch(path: string): Promise<boolean> {
		if (await this.isFile(path)) return true;
		const dir = await this.sys.stat(dirname(path));
		if (!dir || dir.kind !== 'directory') {
			await this.writeErr('touch: cannot touch \'' + path + '\': ' + (dir ? 'Not a directory' : 'No such file or directory') + '\n');
			return false;
		}
		if (!await this.sys.stat(path)) {
			await this.sys.writeFile(path, new Uint8Array());
			await this.sys.chmod(path, 0o666 & ~this.umask);
		}
		return true;
	}
	// awk PROGRAM FILE > FILE.new: awk cannot read a missing file
	async awkFile(path: string): Promise<string | null> {
		try { return new TextDecoder().decode(await this.sys.readFile(path)); }
		catch { return null; }
	}

	async makeDefaultKde(vendor: string, mimetype: string): Promise<void> {
		const version = this.v('KDE_SESSION_VERSION');
		let defaultDir: string, defaultFile: string;
		if (await this.test(854, version || '0', 'gt', '4')) {
			defaultDir = (await this.run$(855, ['qtpaths', '--writable-path', 'ConfigLocation'])).value;
			defaultFile = defaultDir + '/mimeapps.list';
		} else if (version === '4') {
			defaultDir = cut((await this.run$(858, ['kde4-config', '--path', 'xdgdata-apps'], {stderr: 'null'})).value + '\n', ':', 1, false).replace(/\n+$/, '');
			defaultFile = defaultDir + '/mimeapps.list';
		} else {
			const out = (await this.run$(861, ['kde-config', '--path', 'config'], {stderr: 'null'})).value;
			defaultDir = out === '' ? '' : cut(out + '\n', ':', 1, false).replace(/\n+$/, '');
			defaultFile = defaultDir + '/profilerc';
		}
		if (!defaultDir) { await this.DEBUG(2, 'make_default_kde: No kde runtime detected'); return; }
		await this.DEBUG(2, 'make_default_kde ' + vendor + ' ' + mimetype);
		await this.DEBUG(1, 'Updating ' + defaultFile);
		await this.mkdirP(defaultDir);
		await this.touch(defaultFile);
		if (await this.test(872, version || '0', 'gt', '3')) {
			await this.touch(defaultFile);
			const content = await this.awkFile(defaultFile);
			if (content !== null) await this.replaceFile(930, defaultFile, addedAssociations(content, awkValue(vendor), awkValue(mimetype)));
		} else {
			const content = await this.awkFile(defaultFile);
			if (content !== null) await this.replaceFile(956, defaultFile, profilerc(content, awkValue(vendor), awkValue(mimetype)));
		}
	}

	async makeDefaultLxqt(app: string, mimetype: string): Promise<never> {
		if (await this.probe(['qtxdg-mat', 'defapp', '--help']) !== 0)
			await this.exitFailureOperationImpossible('no method available for setting the default application for MIME type(s) of \'' + this.mimetype + '\'');
		return this.done(await this.exec(965, ['qtxdg-mat', 'defapp', '--set', app, mimetype], {stdout: 'null'}));
	}

	// add MIMETYPE=APP to $XDG_CONFIG_HOME/mimeapps.list
	async makeDefaultGeneric(app: string, mimetype: string): Promise<void> {
		const configHome = this.v('XDG_CONFIG_HOME') || this.v('HOME') + '/.config';
		const defaultFile = configHome + '/mimeapps.list';
		let outFile = defaultFile;
		if ((await this.sys.lstat(defaultFile))?.kind === 'symlink') outFile = await this.$(() => this.xdgRealpath(defaultFile));
		await this.DEBUG(2, 'make_default_generic ' + app + ' ' + mimetype);
		await this.DEBUG(1, 'Updating ' + outFile);
		await this.touch(outFile);
		const dir = await this.sys.stat(dirname(outFile + '.new'));
		if (!dir || dir.kind !== 'directory') { await this.replaceFile(1041, outFile, ''); return; }
		const content = await this.awkFile(outFile);
		if (content === null) {
			// the redirection created FILE.new before awk failed to open FILE
			await this.writeErr('awk: cannot open "' + outFile + '" (No such file or directory)\n');
			await this.sys.writeFile(outFile + '.new', new Uint8Array());
			return;
		}
		await this.replaceFile(1041, outFile, defaultApplications(content, awkValue(mimetype), awkValue(app)));
	}

	// the desktop files below DIR whose text has "MIME;"
	async searchDesktopFile(mime: string, dir: string): Promise<string[]> {
		const pattern = bre(mime + ';');
		const out: string[] = [];
		for (const file of await this.glob(dir + '/', '.desktop'))
			if ((await this.isFile(file)) && pattern.test(await this.readText(file))) out.push(file);
		for (const d of await this.globDirs(dir + '/')) out.push(...await this.searchDesktopFile(mime, d));
		return out;
	}

	async defappFallback(mime: string): Promise<void> {
		const userDir = this.v('XDG_DATA_HOME') || this.v('HOME') + '/.local/share';
		const systemDirs = this.v('XDG_DATA_DIRS') || '/usr/local/share/:/usr/share/';
		let preference = '-1', desktopFile = '';
		for (const d of [...ifsSplit(userDir, ':'), ...ifsSplit(systemDirs, ':')]) {
			const found = (await this.searchDesktopFile(mime, d + '/applications')).join('\n');
			for (const x of ifsSplit(found)) {
				const prefs = records(await this.readText(x)).filter(l => l.includes('InitialPreference=')).map(l => (l.split('=')[1] ?? '') + '\n').join('');
				const pref = '0' + prefs.replace(/\n+$/, '');
				await this.DEBUG(2, ' Checking ' + x);
				if (await this.test(1077, pref, 'gt', preference)) {
					await this.DEBUG(2, '   Select ' + x + ' [ ' + preference + ' => ' + pref + ' ]');
					preference = pref;
					desktopFile = x;
				}
			}
		}
		if (desktopFile) {
			await this.echo(basename(desktopFile));
			await this.exitSuccess();
		}
	}

	async checkMimeappsList(mimetype: string, dir: string): Promise<void> {
		for (const desktop of [...ifsSplit(this.v('XDG_CURRENT_DESKTOP'), ':'), '']) {
			const prefix = desktop ? (desktop + '-').toLowerCase() : '';
			const mimeappsList = dir + '/' + prefix + 'mimeapps.list';
			if (!await this.isFile(mimeappsList)) continue;
			await this.DEBUG(2, 'Checking ' + mimeappsList);
			const result = defaultEntry(await this.readText(mimeappsList), awkValue(mimetype)).replace(/\n+$/, '');
			if (!result) continue;
			// a ; separated list of desktop files: the first on the system
			for (const app of ifsSplit(result, ';')) {
				const exists = await this.$(() => this.desktopFileToBinary(app));
				if (exists) {
					await this.echo(app);
					await this.exitSuccess();
				}
			}
		}
	}

	async defappGeneric(mime: string): Promise<never> {
		const configHome = this.v('XDG_CONFIG_HOME') || this.v('HOME') + '/.config';
		const configDirs = this.v('XDG_CONFIG_DIRS') || '/etc/xdg';
		const userDir = this.v('XDG_DATA_HOME') || this.v('HOME') + '/.local/share';
		const systemDirs = this.v('XDG_DATA_DIRS') || '/usr/local/share/:/usr/share/';

		for (const dir of [...ifsSplit(configHome, ':'), ...ifsSplit(configDirs, ':')]) await this.checkMimeappsList(mime, dir);
		for (const dir of [...ifsSplit(userDir, ':'), ...ifsSplit(systemDirs, ':')]) await this.checkMimeappsList(mime, dir + '/applications');

		const pattern = bre(mime + '=');
		for (const x of [...ifsSplit(userDir, ':'), ...ifsSplit(systemDirs, ':')]) {
			for (const prefix of [this.v('XDG_MENU_PREFIX'), '']) {
				await this.DEBUG(2, 'Checking ' + x + '/applications/' + prefix + 'defaults.list and ' + x + '/applications/' + prefix + 'mimeinfo.cache');
				// grep with two files prefixes each line with its file name
				let first: string | undefined;
				for (const file of [x + '/applications/' + prefix + 'defaults.list', x + '/applications/' + prefix + 'mimeinfo.cache']) {
					if (first !== undefined || !await this.isFile(file)) continue;
					first = records(await this.readText(file)).filter(l => pattern.test(l)).map(l => file + ':' + l)[0];
				}
				const traderResult = first === undefined ? '' : cut(cut(first + '\n', '=', 2, false), ';', 1, false).replace(/\n+$/, '');
				if (traderResult) {
					await this.echo(traderResult);
					await this.exitSuccess();
				}
			}
		}
		await this.defappFallback(mime);
		return this.exitSuccess();
	}

	async defappKde(mime: string): Promise<void> {
		let ktrader = '';
		const version = this.v('KDE_SESSION_VERSION');
		if (version) {
			if (version === '4') ktrader = (await this.commandV('ktraderclient')) ?? '';
			else if (version === '5') ktrader = (await this.commandV('ktraderclient' + version)) ?? '';
		} else ktrader = (await this.commandV('ktradertest')) ?? '';
		if (!ktrader) { await this.defappGeneric(mime); return; }
		await this.DEBUG(1, 'Running KDE trader query "' + mime + '" mimetype and "Application" servicetype');
		const out = (await this.run$(1210, [...ifsSplit(ktrader), '--mimetype', mime, '--servicetype', 'Application'], {stderr: 'null'})).value;
		const first = lines(out).filter(l => /^DesktopEntryPath : |\.desktop$/.test(l))[0];
		const result = first === undefined ? '' : first.replace(/^DesktopEntryPath : '(.*\.desktop)'$/, '$1');
		if (result) {
			await this.echo(basename(result));
			await this.exitSuccess();
		}
		await this.exitFailureOperationFailed();
	}

	async defappLxqt(mime: string): Promise<never> {
		if (await this.probe(['qtxdg-mat', 'defapp', '--help']) !== 0)
			await this.exitFailureOperationImpossible('no method available for querying the default application for MIME type of \'' + this.mimetype + '\'');
		return this.done(await this.exec(1226, ['qtxdg-mat', 'defapp', mime]));
	}

	async main(argv: string[]): Promise<never> {
		await this.start(argv);
		const args = [...argv];
		if (!args.length || args[0] === '') await this.exitFailureSyntax();

		let action = '';
		switch (args[0]) {
			case 'install': action = 'install'; break;
			case 'uninstall': action = 'uninstall'; break;
			case 'query': {
				args.shift();
				if (!args[0]) await this.exitFailureSyntax('query type argument missing');
				const query: string = args[0];
				if (query === 'filetype') {
					action = 'info';
					this.filename = args[1] ?? '';
					if (!this.filename) await this.exitFailureSyntax('FILE argument missing');
					if (this.filename.startsWith('-')) await this.exitFailureSyntax('unexpected option \'' + this.filename + '\'');
					await this.checkInputFile(this.filename);
					const file = this.filename;
					this.filename = await this.$(() => this.xdgRealpath(file));
				} else if (query === 'default') {
					action = 'defapp';
					this.mimetype = args[1] ?? '';
					if (!this.mimetype) await this.exitFailureSyntax('mimetype argument missing');
					if (this.mimetype.startsWith('-')) await this.exitFailureSyntax('unexpected option \'' + this.mimetype + '\'');
					if (!this.mimetype.includes('/')) await this.exitFailureSyntax('mimetype \'' + this.mimetype + '\' is not in the form \'minor/major\'');
				} else await this.exitFailureSyntax('unknown query type \'' + args[0] + '\'');
				break;
			}
			case 'default': {
				action = 'makedefault';
				args.shift();
				if (!args[0]) await this.exitFailureSyntax('application argument missing');
				if (args[0].startsWith('-')) await this.exitFailureSyntax('unexpected option \'' + args[0] + '\'');
				if (!args[0].endsWith('.desktop')) await this.exitFailureSyntax('malformed argument \'' + args[0] + '\', expected *.desktop');
				this.filename = args[0];
				break;
			}
			default: await this.exitFailureSyntax('unknown command \'' + args[0] + '\'');
		}
		args.shift();

		if (action === 'makedefault') {
			if (!args[0]) await this.exitFailureSyntax('mimetype argument missing');
			await this.detectDE();
			while (args.length) {
				if (args[0].startsWith('-')) await this.exitFailureSyntax('unexpected option \'' + args[0] + '\'');
				this.mimetype = args.shift()!;
				if (this.DE === 'lxqt') await this.makeDefaultLxqt(this.filename, this.mimetype);
				else {
					await this.makeDefaultKde(this.filename, this.mimetype);
					await this.makeDefaultGeneric(this.filename, this.mimetype);
				}
			}
			if (this.DE === 'kde') await this.updateKdeCache();
			await this.exitSuccess();
		}

		if (action === 'info') {
			await this.detectDE();
			if (!this.DE && await this.sys.access('/usr/bin/file', 'x')) this.DE = 'generic';
			if (this.DE === 'kde') await this.infoKde(this.filename);
			else if (this.DE.startsWith('gnome') || ['cinnamon', 'lxde', 'mate', 'xfce'].includes(this.DE)) await this.infoGnome(this.filename);
			else if (this.DE === 'lxqt') await this.infoLxqt(this.filename);
			else await this.infoGeneric(this.filename);
			await this.exitFailureOperationImpossible('no method available for querying MIME type of \'' + this.filename + '\'');
		}

		if (action === 'defapp') {
			await this.detectDE();
			if (this.DE === 'kde' && await this.test(1400, this.v('KDE_SESSION_VERSION'), 'lt', '6')) await this.defappKde(this.mimetype);
			if (this.DE === 'lxqt') await this.defappLxqt(this.mimetype);
			else await this.defappGeneric(this.mimetype);
			await this.exitFailureOperationImpossible('no method available for querying default application for \'' + this.mimetype + '\'');
		}

		return this.install(action, args);
	}

	async install(action: string, args: string[]): Promise<never> {
		let vendor = true;
		while (args.length) {
			const parm = args.shift()!;
			if (parm === '--mode') {
				if (!args[0]) await this.exitFailureSyntax('mode argument missing for --mode');
				if (args[0] === 'user') this.mode = 'user';
				else if (args[0] === 'system') this.mode = 'system';
				else await this.exitFailureSyntax('unknown mode \'' + args[0] + '\'');
				args.shift();
			} else if (parm === '--novendor') vendor = false;
			else if (parm.startsWith('-')) await this.exitFailureSyntax('unexpected option \'' + parm + '\'');
			else {
				if (this.filename) await this.exitFailureSyntax('unexpected argument \'' + parm + '\'');
				this.filename = parm;
				await this.checkInputFile(this.filename);
			}
		}
		if (!action) await this.exitFailureSyntax('command argument missing');

		const installMode = this.v('XDG_UTILS_INSTALL_MODE');
		if (installMode === 'system') this.mode = 'system';
		else if (installMode === 'user') this.mode = 'user';
		if (!this.mode) this.mode = await this.test(1474, String(this.sys.uid), 'eq', '0') ? 'system' : 'user';

		if (!this.filename) await this.exitFailureSyntax('mimetypes-file argument missing');
		if (vendor && action === 'install') await this.checkVendorPrefix(this.filename);

		let xdgBaseDir = '';
		const xdgDirName = 'mime/packages/';
		let xdgUserDir = this.v('XDG_DATA_HOME') || this.v('HOME') + '/.local/share';
		if (this.mode === 'user') xdgBaseDir = xdgUserDir + '/mime';
		xdgUserDir = xdgUserDir + '/' + xdgDirName;

		const systemDirs = this.v('XDG_DATA_DIRS') || '/usr/local/share/:/usr/share/';
		let xdgGlobalDir = '';
		for (const x of ifsSplit(systemDirs, ':')) {
			if (await this.sys.access(x + '/' + xdgDirName, 'w')) {
				if (this.mode === 'system') xdgBaseDir = x + '/mime';
				xdgGlobalDir = x + '/' + xdgDirName;
				break;
			}
		}
		if (!await this.sys.access(xdgGlobalDir, 'w')) xdgGlobalDir = '';
		await this.DEBUG(3, 'xdg_user_dir: ' + xdgUserDir);
		await this.DEBUG(3, 'xdg_global_dir: ' + xdgGlobalDir);

		// KDE 3 mimelnk directory
		let kdeUserDir = '', kdeGlobalDir = '';
		const kdeGlobalDirs = (await this.run$(0, ['kde' + this.v('KDE_SESSION_VERSION') + '-config', '--path', 'mime'], {stderr: 'null'})).value;
		await this.DEBUG(3, 'kde_global_dirs: ' + kdeGlobalDirs);
		let first = true;
		for (const x of ifsSplit(kdeGlobalDirs, ':')) {
			if (first) { first = false; kdeUserDir = x; }
			else if (await this.sys.access(x, 'w')) kdeGlobalDir = x;
		}
		await this.DEBUG(3, 'kde_user_dir: ' + kdeUserDir);
		await this.DEBUG(3, 'kde_global_dir: ' + kdeGlobalDir);

		const gnomeUserDir = this.v('HOME') + '/.gnome/apps';
		let gnomeGlobalDir = '/usr/share/gnome/apps';
		if (!await this.sys.access(gnomeGlobalDir, 'w')) gnomeGlobalDir = '';
		await this.DEBUG(3, 'gnome_user_dir: ' + gnomeUserDir);
		await this.DEBUG(3, 'gnome_global_dir: ' + gnomeGlobalDir);

		let xdgDir: string, kdeDir: string, myUmask: number;
		if (this.mode === 'user') {
			xdgDir = xdgUserDir; kdeDir = kdeUserDir; myUmask = 0o077;
		} else {
			xdgDir = xdgGlobalDir; kdeDir = kdeGlobalDir; myUmask = 0o022;
			if (!(xdgDir + kdeDir + gnomeGlobalDir)) await this.exitFailureOperationImpossible('No writable system mimetype directory found.');
		}

		const basefile = basename(this.filename);
		let mimetypes: string[] = [];
		if (kdeDir) {
			await this.DEBUG(2, 'KDE3 mimelnk directory found, extracting mimetypes from XML file');
			mimetypes = mimeTypes(stripComments(await this.readText(this.filename)));
		}

		await this.DEBUG(1, action + ' mimetype in ' + xdgDir);
		if (action === 'install') {
			const saved = this.umask;
			this.umask = myUmask;
			for (const x of ifsSplit(xdgDir)) {
				await this.mkdirP(x);
				// eval 'cp $filename $x/$basefile'$xdg_redirect_output
				const dest = x + '/' + basefile;
				const existed = await this.sys.stat(dest);
				const source = await this.sys.stat(this.filename);
				await this.exec(1621, ['cp', ...ifsSplit(this.filename), ...ifsSplit(dest)], this.quietMode());
				if (!existed && source && await this.sys.stat(dest)) await this.sys.chmod(dest, source.mode & 0o777 & ~this.umask);
			}
			for (const x of ifsSplit(mimetypes.join('\n'))) {
				await this.DEBUG(1, 'Installing ' + kdeDir + '/' + x + '.desktop (KDE 3.x support)');
				await this.mkdirP(dirname(kdeDir + '/' + x + '.desktop'));
				const result = kdeMimelnk(stripComments(await this.readText(this.filename)), x, basefile);
				await this.sys.writeFile(kdeDir + '/' + x + '.desktop', encoder.encode(result.text));
				if (result.error) {
					const all = result.text.split('\n');
					const at = all.findIndex(l => l.startsWith('Error:'));
					await this.writeErr(all.slice(at, at + 11).filter((l, i, a) => i < a.length - 1 || l !== '').map(l => l + '\n').join(''));
					await this.sys.unlink(kdeDir + '/' + x + '.desktop');
					throw new ScriptExit(1);
				}
			}
			this.umask = saved;
		} else if (action === 'uninstall') {
			for (const x of ifsSplit(xdgDir)) {
				try { await this.sys.unlink(x + '/' + basefile); } catch { /* rm -f */ }
			}
			for (const x of ifsSplit(mimetypes.join('\n'))) {
				const file = kdeDir + '/' + x + '.desktop';
				if (records(await this.readText(file)).some(l => l.startsWith('# Installed by xdg-mime'))) {
					await this.DEBUG(1, 'Removing ' + file + ' (KDE 3.x support)');
					try { await this.sys.unlink(file); } catch { /* rm -f */ }
				}
			}
		}

		await this.updateMimeDatabase(xdgBaseDir);
		return this.exitSuccess();
	}
}

export async function main(sys: XdgSys, args: string[]): Promise<number> {
	const script = new XdgMime(sys, {name: 'xdg-mime', usage: mimeUsage, manual: mimeManual, commonOffset: 104});
	try {
		await script.main(args);
	} catch (error) {
		if (error instanceof ScriptExit) return error.status;
		throw error;
	}
	return 0;
}
