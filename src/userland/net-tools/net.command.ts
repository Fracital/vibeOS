import type { CommandContext, RegisterCommand } from '../registry';
import type { CommandResult } from '../coreutils/common';
import { activeVlan, getNetworkState, requestVlan } from '../../dom/networkState';
import { main as ifconfig } from './ifconfig';
import { main as ip } from './ip';
import { main as hostname } from './hostname';

async function report(ctx: CommandContext, r: CommandResult): Promise<number> {
	await ctx.write(r.stdout);
	await ctx.error(r.stderr);
	return r.status;
}

async function isatty(ctx: CommandContext): Promise<boolean> {
	try {
		return (await ctx.kernelCall('tty.isatty', { fd: 1 })) === true;
	} catch {
		return false;
	}
}

// nothing joins the vLAN until a socket needs the relay, so the first look at the interfaces asks
// the page's relay link to join (like DHCP bringing a link up), at most once every 30 s
let lastEnsure = 0;
async function snapshotWithVlan(): Promise<void> {
	const v = activeVlan(getNetworkState());
	if (v && v.state !== 'off' && v.state !== 'down') return;
	const now = Date.now();
	if (now - lastEnsure < 30_000) return;
	lastEnsure = now;
	await requestVlan('ensure', 1200);
}

export function registerCommands(register: RegisterCommand): void {
	register(
		'ifconfig',
		{
			async run(ctx) {
				await snapshotWithVlan();
				const tty = await isatty(ctx);
				return report(ctx, ifconfig(ctx.argv, { snapshot: getNetworkState, isatty: () => tty }, ctx.env));
			},
		},
		{ upstream: 'net-tools 2.10 ifconfig.c, lib/interface.c' },
	);
	register(
		'ip',
		{
			async run(ctx) {
				await snapshotWithVlan();
				const tty = await isatty(ctx);
				return report(ctx, ip(ctx.argv, { snapshot: getNetworkState, isatty: () => tty }, ctx.env));
			},
		},
		{ upstream: 'iproute2 6.1.0 ip/ip.c, ip/ipaddress.c, ip/iproute.c, ip/ipneigh.c' },
	);
	register(
		'hostname',
		{
			async run(ctx) {
				const readEtcHostname = async (): Promise<string | null> => {
					try {
						return await ctx.fs.readFile('/etc/hostname', ctx.caller);
					} catch {
						return null;
					}
				};
				if (ctx.argv.includes('-I') || ctx.argv.includes('--all-ip-addresses')) await snapshotWithVlan();
				return report(ctx, await hostname(ctx.argv, { snapshot: getNetworkState, readEtcHostname }));
			},
		},
		{ upstream: 'Debian hostname 3.23 hostname.c' },
	);
}
