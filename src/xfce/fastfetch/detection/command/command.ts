// fastfetch 2.71.0 src/detection/command/command.h and command.c. The Guest
// spawns and reads in one call (ffProcessSpawnRead), so a prepared command is
// that call started in the prepare pass and awaited in the print pass: the
// child runs while the modules before it print, as with ffProcessSpawn there
// and ffProcessReadOutput here.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufTrimRightSpace } from '../../common/FFstrbuf';
import { ffProcessSpawnRead } from '../../common/impl/processing_linux';
import type { FFCommandOptions } from '../../modules/command/command';

interface FFCommandResultBundle { error: string | null; output: FFstrbuf; read: Promise<string | null> | null }

// static FFlist commandQueue: FIFO of the commands the prepare pass spawned
const commandQueue = (ff: FF): FFCommandResultBundle[] => ff.once('commandQueue', () => [] as FFCommandResultBundle[]);

function spawnProcess(ff: FF, options: FFCommandOptions, bundle: FFCommandResultBundle): string | null {
	if (options.text.length === 0) return 'No command text specified';
	const argv = options.param.length ? [options.shell.chars, options.param.chars, options.text.chars] : [options.shell.chars, options.text.chars];
	bundle.read = ffProcessSpawnRead(ff, argv, options.useOutput, bundle.output);
	return null;
}

export async function ffPrepareCommand(ff: FF, options: FFCommandOptions): Promise<boolean> {
	if (!options.parallel) return false;
	const bundle: FFCommandResultBundle = { error: null, output: new FFstrbuf(), read: null };
	commandQueue(ff).push(bundle);
	bundle.error = spawnProcess(ff, options, bundle);
	return true;
}

export async function ffDetectCommand(ff: FF, options: FFCommandOptions, result: FFstrbuf): Promise<string | null> {
	let bundle: FFCommandResultBundle = { error: null, output: new FFstrbuf(), read: null };
	if (!options.parallel) bundle.error = spawnProcess(ff, options, bundle);
	else {
		const shifted = commandQueue(ff).shift();
		if (!shifted) {
			return 'Module was not prepared, so it cannot run in parallel. Modules gated on ' +
				'`condition.succeeded` are never prepared, which is the expected cause; ' +
				'anything else is a bug in fastfetch, please report it';
		}
		bundle = shifted;
	}
	if (bundle.error) return bundle.error;
	bundle.error = await bundle.read!;
	ffStrbufAppend(result, bundle.output);
	if (bundle.error) return bundle.error;
	ffStrbufTrimRightSpace(result);
	return null;
}
