import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

// Record the source revision at bundle time, never query a remote service.
export function buildCommits(cwd = fileURLToPath(new URL('../', import.meta.url))) {
	try {
		const log = execFileSync('git', ['log', '-5', '--format=%H%x00%an%x00%at%x00%s'], {
			cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
		});
		return log.trimEnd().split('\n').flatMap(line => {
			const [hash, author, timestamp, subject] = line.split('\0');
			const time = Number(timestamp);
			return /^[0-9a-f]{40}$/.test(hash) && Number.isFinite(time) && subject !== undefined
				? [{hash, author, time, subject}] : [];
		});
	} catch {
		return [];
	}
}
