// Registers /bin/cryptsetup backed by the kernel-level LiveEncryptedFs gocryptfs v2 vault.
import type { CommandContext, RegisterCommand } from './registry';
import { runCryptsetupCommand, type LiveEncryptedFs } from '../storage/gocryptfs/cryptsetupCli';

const encoder = new TextEncoder();

export function registerCommands(register: RegisterCommand): void {
	register(
		'cryptsetup',
		{
			async run(ctx: CommandContext): Promise<number> {
				const vault = (globalThis as unknown as { __vibeosEncryptionBridge?: LiveEncryptedFs }).__vibeosEncryptionBridge;
				if (!vault) {
					await ctx.error(encoder.encode('cryptsetup: kernel encryption subsystem is not initialized\n'));
					return 1;
				}
				const result = await runCryptsetupCommand(ctx.argv, { vault });
				if (result.stdout) await ctx.write(encoder.encode(result.stdout));
				if (result.stderr) await ctx.error(encoder.encode(result.stderr));
				return result.status;
			},
		},
		{
			upstream: 'cryptsetup 2.7 / gocryptfs v2 (vibeOS kernel encryption)',
			description: 'Manage LUKS / gocryptfs disk encryption',
		},
	);
}
