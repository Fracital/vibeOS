import type { RegisterCommand } from '../registry';
import { main } from './realpath';

export function registerCommands(register: RegisterCommand): void {
	register('realpath', {async run(ctx) {
		const result = await main(ctx.argv, {
			cwd: ctx.cwd,
			stat: path => ctx.vfs.stat(path, ctx.caller),
			readlink: path => ctx.vfs.readlink(path, ctx.caller),
		}, ctx.env);
		await ctx.write(result.stdout);
		await ctx.error(result.stderr);
		return result.status;
	}}, {upstream: 'GNU coreutils 9.7 src/realpath.c', description: 'Print the resolved absolute file name'});
}
