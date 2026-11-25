// Native CLI adapter. The host's concurrent process seam is pending.
// argv includes argv[0], unlike main(), which accepts the option tail.
import { main } from './main.ts';
import type { QueryClient, QueryIO } from './main.ts';

export interface QueryContext {
	argv: readonly string[];
	services: { xfconf: QueryClient };
}

export const port = {
	id: 'xfconf-query',
	replaces: ['xfconf-query'],
	busNames: [],
	startup: 'on-demand',
	async run(context: QueryContext, io: QueryIO): Promise<number> {
		return main(context.argv.slice(1), context.services.xfconf, io);
	},
} as const;

export default port;
