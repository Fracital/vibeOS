// fastfetch 2.71.0 src/common/properties.h and src/common/impl/properties.c.
import type { FF } from '../ff';
import { FFstrbuf, ffStrbufAppendC, ffStrbufTrimRight } from '../FFstrbuf';
import { tolower } from '../libc';

export interface FFpropquery { start: string; buffer: FFstrbuf }

// ffParsePropLinePointer: [matched, rest of LINE after the value]
export function ffParsePropLinePointer(line: string, pos: number, start: string, buffer: FFstrbuf): [boolean, number] {
	const at = (i: number) => line[i] ?? '\0';
	if (at(pos) === '\0') return [false, pos];
	while (at(pos) === ' ' || at(pos) === '\t') ++pos;
	let s = 0;
	while (s < start.length) {
		if (start[s] === ' ' || start[s] === '\t') {
			while (start[s] === ' ' || start[s] === '\t') ++s;
			while (at(pos) === ' ' || at(pos) === '\t') ++pos;
			continue;
		}
		if (tolower(at(pos)) !== tolower(start[s]) || at(pos) === '\0') return [false, pos];
		++pos;
		++s;
	}
	let valueEnd = '\n';
	if (at(pos - 1) === '>') valueEnd = '<';
	while (at(pos) === ' ' || at(pos) === '\t') ++pos;
	if (at(pos) === '"' || at(pos) === "'") { valueEnd = at(pos); ++pos; }
	while (at(pos) !== valueEnd && at(pos) !== '\n' && at(pos) !== '\0') { ffStrbufAppendC(buffer, at(pos)); ++pos; }
	ffStrbufTrimRight(buffer, ' ');
	return [true, pos];
}
export const ffParsePropLine = (line: string, start: string, buffer: FFstrbuf): boolean => ffParsePropLinePointer(line, 0, start, buffer)[0];

export function ffParsePropLines(lines: string, start: string, buffer: FFstrbuf): boolean {
	let pos = 0;
	for (;;) {
		const [ok, p] = ffParsePropLinePointer(lines, pos, start, buffer);
		if (ok) return true;
		pos = p;
		while (pos < lines.length && lines[pos] !== '\0' && lines[pos] !== '\n') ++pos;
		if (pos >= lines.length || lines[pos] === '\0') return false;
		++pos;
	}
}

// getline over the file: lines keep their '\n'
function fileLines(text: string): string[] {
	const out: string[] = [];
	let i = 0;
	while (i < text.length) {
		const j = text.indexOf('\n', i);
		if (j < 0) { out.push(text.slice(i)); break; }
		out.push(text.slice(i, j + 1));
		i = j + 1;
	}
	return out;
}

export async function ffParsePropFileValues(ff: FF, filename: string, queries: readonly FFpropquery[]): Promise<boolean> {
	const text = await ff.guest.readFile(filename);
	if (text === null) return false;
	const unset = queries.map(q => q.buffer.length === 0);
	if (unset.some(Boolean)) {
		for (const line of fileLines(text)) {
			queries.forEach((q, i) => {
				if (!unset[i]) return;
				const current = q.buffer.chars;
				q.buffer.chars = '';
				// getline's line is a C string: a NUL ends it
				if (!ffParsePropLine(line.split('\0')[0], q.start, q.buffer)) q.buffer.chars = current;
			});
		}
	}
	return true;
}
export const ffParsePropFileValue = (ff: FF, filename: string, start: string, buffer: FFstrbuf): Promise<boolean> => ffParsePropFileValues(ff, filename, [{ start, buffer }]);
export async function ffParsePropFileHomeValues(ff: FF, relativeFile: string, queries: readonly FFpropquery[]): Promise<boolean> {
	return ffParsePropFileValues(ff, ff.instance.state.platform.homeDir.chars + '/' + relativeFile, queries);
}
export const ffParsePropFileHome = (ff: FF, relativeFile: string, start: string, buffer: FFstrbuf): Promise<boolean> => ffParsePropFileHomeValues(ff, relativeFile, [{ start, buffer }]);
export async function ffParsePropFileListValues(ff: FF, list: readonly FFstrbuf[], relativeFile: string, queries: readonly FFpropquery[]): Promise<boolean> {
	let foundAFile = false;
	for (const dirPrefix of list) {
		if (await ffParsePropFileValues(ff, dirPrefix.chars + relativeFile, queries)) foundAFile = true;
		if (queries.every(q => q.buffer.length > 0)) break;
	}
	return foundAFile;
}
export const ffParsePropFileList = (ff: FF, list: readonly FFstrbuf[], relativeFile: string, start: string, buffer: FFstrbuf): Promise<boolean> => ffParsePropFileListValues(ff, list, relativeFile, [{ start, buffer }]);
// the static inline wrappers of properties.h over the platform's config and data dirs
export const ffParsePropFileConfigValues = (ff: FF, relativeFile: string, queries: readonly FFpropquery[]): Promise<boolean> => ffParsePropFileListValues(ff, ff.instance.state.platform.configDirs, relativeFile, queries);
export const ffParsePropFileConfig = (ff: FF, relativeFile: string, start: string, buffer: FFstrbuf): Promise<boolean> => ffParsePropFileConfigValues(ff, relativeFile, [{ start, buffer }]);
export const ffParsePropFileDataValues = (ff: FF, relativeFile: string, queries: readonly FFpropquery[]): Promise<boolean> => ffParsePropFileListValues(ff, ff.instance.state.platform.dataDirs, relativeFile, queries);
export const ffParsePropFileData = (ff: FF, relativeFile: string, start: string, buffer: FFstrbuf): Promise<boolean> => ffParsePropFileDataValues(ff, relativeFile, [{ start, buffer }]);
