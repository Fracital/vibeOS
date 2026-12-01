// Write PENDING stubs (throwing) for files the translation agents own, only
// where no translation exists yet. Each names the C function it stands for.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
const [ffDir] = process.argv.slice(2);
const stubs = {
	'detection/terminalshell/terminalshell.ts': `import type { FF } from '../../common/ff';
import type { FFstrbuf } from '../../common/FFstrbuf';
export interface FFTerminalResult { processName: FFstrbuf; exe: FFstrbuf; exeName: string; exePath: FFstrbuf; prettyName: FFstrbuf; version: FFstrbuf; pid: number; ppid: number; tty: number }
export async function ffDetectTerminal(_ff: FF): Promise<FFTerminalResult> { throw Error('PENDING translation: ffDetectTerminal'); }
`,
	'detection/terminalsize/terminalsize.ts': `import type { FF } from '../../common/ff';
export interface FFTerminalSizeResult { rows: number; columns: number; width: number; height: number }
export async function ffDetectTerminalSize(_ff: FF, _quick: boolean): Promise<FFTerminalSizeResult | null> { throw Error('PENDING translation: ffDetectTerminalSize'); }
`,
	'detection/media/media.ts': `import type { FF } from '../../common/ff';
import type { FFstrbuf } from '../../common/FFstrbuf';
export interface FFMediaResult { error: FFstrbuf; playerId: FFstrbuf; player: FFstrbuf; song: FFstrbuf; artist: FFstrbuf; album: FFstrbuf; url: FFstrbuf; status: FFstrbuf; cover: FFstrbuf; removeCoverAfterUse: boolean }
export async function ffDetectMedia(_ff: FF, _saveCover: boolean): Promise<FFMediaResult> { throw Error('PENDING translation: ffDetectMedia'); }
`,
	'logo/spin/spin.ts': `import type { FF } from '../../common/ff';
export async function ffSpinLogoPrint(_ff: FF): Promise<void> { throw Error('PENDING translation: ffSpinLogoPrint'); }
export async function ffSpinTick(_ff: FF): Promise<boolean> { return false; }
`,
	'logo/image/image.ts': `import type { FF } from '../../common/ff';
import type { FFLogoType } from '../../common/instance';
export async function ffLogoPrintImageIfExists(_ff: FF, _type: FFLogoType, _printError: boolean): Promise<boolean> { throw Error('PENDING translation: ffLogoPrintImageIfExists'); }
`,
	'common/impl/genconfig.ts': `import type { FF } from '../ff';
import type { FFdata } from '../ffdata';
export async function ffGenConfigInteractive(_ff: FF, _data: FFdata): Promise<boolean> { throw Error('PENDING translation: ffGenConfigInteractive'); }
`,
};
for (const [p, body] of Object.entries(stubs)) {
	const f = ffDir + '/' + p;
	if (existsSync(f)) continue;
	mkdirSync(dirname(f), { recursive: true });
	writeFileSync(f, '// PENDING: stub until the translation lands (gen-stubs.mjs)\n' + body);
	console.log('stub', p);
}
