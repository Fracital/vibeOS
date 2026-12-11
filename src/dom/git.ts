// Browser Git CLI backed by isomorphic-git, Dusk OPFS and Nova over Wisp.
// It works entirely inside the virtual filesystem and uses real Git objects.
import type {BootReplResult} from '@nightnetwork/dusk';
import * as vfs from './fsPromises';
import {Buffer} from 'buffer';
import {assetUrl} from './types';
import {installGuestWispFactory} from './guestNetworkCounters';
import { resolveRelayUrl } from './relayEndpoints';

type Git = typeof import('isomorphic-git');
type GitFS = Parameters<Git['init']>[0]['fs'];
type GitHTTP = Parameters<Git['clone']>[0]['http'];
const gitFS = {promises: vfs.fsPromises} as unknown as GitFS;
const encoder = new TextEncoder();
type Writer = (chunk: Uint8Array) => Promise<void>;

let httpLoading: Promise<GitHTTP> | undefined;
const httpClient = (): Promise<GitHTTP> => {
	httpLoading ??= (async () => {
		const url = new URL(assetUrl('/dusk/nova/nova_wasm.js'), location.origin).href;
		const nova = await import(/* @vite-ignore */ url) as {
			default(): Promise<unknown>;
			setGuestWebSocketFactory?: (factory:typeof WebSocket)=>void;
			LibCurl: new () => {
				set_websocket(value: string): void;
				fetch(input: string, options: RequestInit): Promise<Response>;
			};
		};
		installGuestWispFactory(nova);
		await nova.default();
		const curl = new nova.LibCurl();
		curl.set_websocket(await resolveRelayUrl());
		return {
			async request({url: resource, method = 'GET', headers = {}, body, signal}) {
				let payload: Uint8Array | undefined;
				if(body){
					const pieces: Uint8Array[] = [];
					let total = 0;
					for await(const bytes of body){
						pieces.push(bytes);
						total += bytes.length;
					}
					payload = new Uint8Array(total);
					let offset = 0;
					for(const chunk of pieces){
						payload.set(chunk, offset);
						offset += chunk.length;
					}
				}
				const response = await curl.fetch(resource, {
					method,
					headers,
					body: payload as BodyInit | undefined,
					signal,
				});
				const data = new Uint8Array(await response.arrayBuffer());
				return {
					url: response.url || resource,
					method,
					statusCode: response.status,
					statusMessage: response.statusText,
					headers: Object.fromEntries(response.headers.entries()),
					body: (async function*(){yield data;})(),
				};
			},
		} as GitHTTP;
	})().catch(error => {
		httpLoading = undefined;
		throw error;
	});
	return httpLoading;
};

const exists = async (path: string): Promise<boolean> => {
	try {await vfs.access(path);return true;}catch {return false;}
};
const findRepo = async (cwd: string): Promise<string> => {
	let dir = vfs.resolvePath(cwd);
	for(;;){
		if(await exists(dir + '/.git/HEAD'))return dir;
		if(dir === '/')throw Error('fatal: not a git repository (or any parent directory): .git');
		dir = vfs.resolvePath('..',dir);
	}
};
const basename = (value: string): string => value.replace(/\/+$/,'').split('/').at(-1) || 'repository';
const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);

export const registerGitCommand = (pm: BootReplResult['processManager']): void => {
	pm.registerStreamingHostBinary('git', async context => {
		const controller = new AbortController();
		const out = (text: string): Promise<void> => context.stdout(encoder.encode(text));
		const err = (text: string): Promise<void> => context.stderr(encoder.encode(text));
		// isomorphic-git assumes the browser Buffer compatibility global exists.
		// Only install it when the first Git command actually starts.
		(globalThis as typeof globalThis & {Buffer?: typeof Buffer}).Buffer ??= Buffer;
		const git = await import('isomorphic-git');
		const progress = async (event: {phase: string; loaded: number; total?: number}): Promise<void> => {
			if(event.total)await out(event.phase + ': ' + event.loaded + '/' + event.total + '\r');
		};
		const onAuth = () => {
			const user = context.env.GIT_USERNAME || context.env.GIT_USER;
			const password = context.env.GIT_TOKEN || context.env.GIT_PASSWORD;
			return user || password ? {username: user || 'x-access-token', password} : undefined;
		};
		const run = async (): Promise<number> => {
			const args = [...context.args];
			const subcommand = args.shift();
			const cwd = vfs.resolvePath(context.cwd || '/home/user/workspace');
			if(!subcommand || subcommand === '--help' || subcommand === 'help'){
				await out('usage: git COMMAND [options]\nCommands: init, status, add, commit, log, branch, checkout, config, remote, rev-parse, ls-files, clone, fetch, pull, push\nUse git config user.name and git config user.email before committing.\n');
				return 0;
			}
			if(subcommand === '--version'){
				await out('git version 1.44.18 (vibeOS isomorphic-git)\n');
				return 0;
			}
			let dir = cwd;
			if(subcommand !== 'init' && subcommand !== 'clone')dir = await findRepo(cwd);
			switch(subcommand){
				case 'init': {
					const i = args.findIndex(item => item === '-b' || item === '--initial-branch');
					const branch = i >= 0 ? args[i + 1] : 'main';
					await git.init({fs: gitFS, dir: cwd, defaultBranch: branch || 'main'});
					await out('Initialized empty Git repository in ' + cwd + '/.git/\n');
					return 0;
				}
				case 'status': {
					const matrix = await git.statusMatrix({fs: gitFS, dir});
					const branch = await git.currentBranch({fs: gitFS, dir}) || 'HEAD';
					const short = args.includes('--short') || args.includes('-s') || args.includes('--porcelain');
					if(!short)await out('On branch ' + branch + '\n');
					let changes = 0;
					for(const [path, head, work, stage] of matrix){
						if(head === work && work === stage)continue;
						changes++;
						let marks = '  ';
						if(head === 0 && stage === 0)marks = '??';
						else {
							const staged = stage === head ? ' ' : head === 0 ? 'A' : stage === 0 ? 'D' : 'M';
							const unstaged = work === stage ? ' ' : work === 0 ? 'D' : 'M';
							marks = staged + unstaged;
						}
						await out(marks + ' ' + path + '\n');
					}
					if(!changes && !short)await out('nothing to commit, working tree clean\n');
					return 0;
				}
				case 'add': {
					if(!args.length)throw Error('nothing specified, nothing added');
					for(const filepath of args){
						if(filepath === '-A' || filepath === '--all')continue;
						await git.add({fs: gitFS, dir, filepath});
					}
					return 0;
				}
				case 'commit': {
					const messageIndex = args.findIndex(arg => arg === '-m' || arg === '--message');
					const message = messageIndex >= 0 ? args[messageIndex + 1] : '';
					if(!message)throw Error('git commit requires -m MESSAGE');
					const name = await git.getConfig({fs: gitFS, dir, path: 'user.name'}) || context.env.GIT_AUTHOR_NAME;
					const email = await git.getConfig({fs: gitFS, dir, path: 'user.email'}) || context.env.GIT_AUTHOR_EMAIL;
					if(!name || !email)throw Error('please configure git user.name and user.email first');
					const oid = await git.commit({fs: gitFS, dir, message, author: {name, email}});
					await out('[' + (await git.currentBranch({fs: gitFS, dir}) || 'HEAD') + ' ' + oid.slice(0, 7) + '] ' + message.split('\n')[0] + '\n');
					return 0;
				}
				case 'log': {
					const count = args.includes('-n') ? Number(args[args.indexOf('-n') + 1]) : 10;
					const entries = await git.log({fs: gitFS, dir, depth: Number.isFinite(count) ? Math.min(100, Math.max(1,count)) : 10});
					for(const entry of entries){
						if(args.includes('--oneline'))await out(entry.oid.slice(0, 7) + ' ' + entry.commit.message.split('\n')[0] + '\n');
						else await out('commit ' + entry.oid + '\nAuthor: ' + entry.commit.author.name + ' <' + entry.commit.author.email + '>\n\n    ' + entry.commit.message.trim().replace(/\n/g, '\n    ') + '\n\n');
					}
					return 0;
				}
				case 'config': {
					const key = args.filter(item => !item.startsWith('--'))[0];
					const value = args.filter(item => !item.startsWith('--'))[1];
					if(!key)throw Error('git config requires a key');
					if(value !== undefined){
						await git.setConfig({fs: gitFS, dir, path: key, value});
						return 0;
					}
					const current = await git.getConfig({fs: gitFS, dir, path: key});
					if(current === undefined)return 1;
					await out(String(current) + '\n');
					return 0;
				}
				case 'branch': {
					if(!args.length || args[0] === '-a'){
						const current = await git.currentBranch({fs: gitFS, dir});
						for(const branch of await git.listBranches({fs: gitFS, dir}))
							await out((branch === current ? '* ' : '  ') + branch + '\n');
					}else if(args[0] === '-d' || args[0] === '-D'){
						await git.deleteBranch({fs: gitFS, dir, ref: args[1]});
					}else{
						await git.branch({fs: gitFS, dir, ref: args[0]});
					}
					return 0;
				}
				case 'checkout': {
					const create = args[0] === '-b';
					const branch = create ? args[1] : args[0];
					if(!branch)throw Error('checkout requires a branch');
					if(create)await git.branch({fs: gitFS, dir, ref: branch});
					await git.checkout({fs: gitFS, dir, ref: branch});
					await out('Switched to branch ' + branch + '\n');
					return 0;
				}
				case 'rev-parse': {
					const ref = args[0] || 'HEAD';
					const oid = await git.resolveRef({fs: gitFS, dir, ref});
					await out(oid + '\n');
					return 0;
				}
				case 'ls-files': {
					for(const path of await git.listFiles({fs: gitFS, dir}))await out(path + '\n');
					return 0;
				}
				case 'remote': {
					if(args[0] === 'add'){
						if(!args[1] || !args[2])throw Error('usage: git remote add NAME URL');
						await git.addRemote({fs: gitFS, dir, remote: args[1], url: args[2]});
					}else if(!args.length || args[0] === '-v'){
						for(const remote of await git.listRemotes({fs: gitFS, dir}))
							await out(args[0] === '-v' ? remote.remote + '\t' + remote.url + ' (fetch)\n' : remote.remote + '\n');
					}else throw Error('unsupported remote subcommand');
					return 0;
				}
				case 'clone': {
					const url = args.find(item => /^https?:\/\//.test(item));
					if(!url)throw Error('clone requires an HTTPS repository URL');
					const target = args[args.indexOf(url) + 1] || basename(url).replace(/\.git$/,'');
					const destination = vfs.resolvePath(target, cwd);
					const http = await httpClient();
					await git.clone({fs: gitFS, http, dir: destination, url, onProgress: progress, onAuth});
					await out('\nCloned ' + url + ' into ' + destination + '\n');
					return 0;
				}
				case 'fetch':
				case 'pull':
				case 'push': {
					const http = await httpClient();
					const remote = args[0] || 'origin';
					if(subcommand === 'fetch')await git.fetch({fs: gitFS, http, dir, remote, onProgress: progress, onAuth});
					if(subcommand === 'pull'){
						const name = await git.getConfig({fs: gitFS, dir, path: 'user.name'}) || context.env.GIT_AUTHOR_NAME || 'vibeOS';
						const email = await git.getConfig({fs: gitFS, dir, path: 'user.email'}) || context.env.GIT_AUTHOR_EMAIL || 'noreply@vibeos.local';
						await git.pull({fs: gitFS, http, dir, remote, author: {name,email}, onProgress: progress, onAuth});
					}
					if(subcommand === 'push')await git.push({fs: gitFS, http, dir, remote, onProgress: progress, onAuth});
					await out('\n' + subcommand + ' completed.\n');
					return 0;
				}
				default:
					throw Error('git: unsupported command ' + subcommand + '. Available: git help');
			}
		};
		const exit = run().catch(async error => {
			if(!controller.signal.aborted)await err('git: ' + errorText(error) + '\n');
			return controller.signal.aborted ? 130 : 1;
		});
		return {exit, kill: () => controller.abort()};
	});
};
