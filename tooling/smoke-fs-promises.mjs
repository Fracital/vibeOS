import assert from 'node:assert/strict';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const port = Number(process.env.VIBEOS_CDP_PORT ?? 9357);
const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
	socket.addEventListener('open', resolve, { once: true });
	socket.addEventListener('error', reject, { once: true });
});
let sequence = 0;
const requests = new Map();
socket.addEventListener('message', ({ data }) => {
	const message = JSON.parse(data);
	const request = requests.get(message.id);
	if (!request) return;
	requests.delete(message.id);
	if (message.error) request.reject(Error(JSON.stringify(message.error)));
	else request.resolve(message.result);
});
const command = (method, params = {}) =>
	new Promise((resolve, reject) => {
		const id = ++sequence;
		const timer = setTimeout(() => {
			requests.delete(id);
			reject(Error(`Timed out waiting for ${method}`));
		}, 90000);
		requests.set(id, {
			resolve: (result) => {
				clearTimeout(timer);
				resolve(result);
			},
			reject: (error) => {
				clearTimeout(timer);
				reject(error);
			},
		});
		socket.send(JSON.stringify({ id, method, params }));
	});
const evaluate = async (expression) => {
	const response = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
	if (response.exceptionDetails)
		throw Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
	return response.result.value;
};

try {
	await command('Page.enable');
	await command('Runtime.enable');
	await command('Page.navigate', { url: origin });
	for (let attempt = 0; attempt < 100; attempt++) {
		if ((await evaluate('document.querySelector("#vibeos-root")?.dataset.booted')) === 'true') break;
		await new Promise((resolve) => setTimeout(resolve, 150));
	}
	assert.equal(await evaluate('crossOriginIsolated'), true);
	const result = await evaluate(`(async () => {
		const fs = await import('/src/dom/fsPromises.ts');
		const dir = '/home/user/workspace/vibeos-fs-promises-smoke';
		await fs.rm(dir, {force: true, recursive: true});
		try {
			await fs.mkdir(dir + '/nested', {recursive: true});
			const signal = new AbortController();
			const watcher = fs.watch(dir, {recursive: true, signal: signal.signal});
			const watching = watcher.next();
			await fs.writeFile(dir + '/nested/sample.txt', 'abcdef');
			const event = await Promise.race([watching, new Promise((_, reject) => setTimeout(() => reject(Error('watch timed out')), 3000))]);
			signal.abort();
			const handle = await fs.open(dir + '/nested/sample.txt', 'r+');
			const first = new Uint8Array(2);
			const second = new Uint8Array(2);
			const vectored = await handle.readv([first, second], 1);
			await handle.writev([new TextEncoder().encode('X'), new TextEncoder().encode('Y')], 2);
			await handle.appendFile('Z');
			await handle.datasync();
			await handle.close();
			await fs.truncate(dir + '/nested/sample.txt', 5);
			const streamHandle = await fs.open(dir + '/nested/sample.txt');
			const streamReader = streamHandle.readableWebStream().getReader();
			let streamText = '';
			for(;;){const {value, done} = await streamReader.read();if(done)break;streamText += new TextDecoder().decode(value);}
			await streamHandle.close();
			const opened = await fs.opendir(dir + '/nested');
			const directory = [];
			for await(const entry of opened)directory.push(entry.name);
			const glob = [];
			for await(const file of fs.glob('**/*.txt', {cwd: dir}))glob.push(file);
			const recursiveList = await fs.readdir(dir, {recursive:true});
			const recursiveDirents = await fs.readdir(dir, {recursive:true, withFileTypes:true});
			await fs.cp(dir+'/nested', dir+'/copy', {recursive:true});
			const copied = await fs.readFile(dir+'/copy/sample.txt','utf8');
			const aborted = [];
			const cancelled = new AbortController();
			cancelled.abort();
			for(const [name,run] of [
				['read',()=>fs.readFile(dir+'/nested/sample.txt',{signal:cancelled.signal})],
				['write',()=>fs.writeFile(dir+'/aborted.txt','bad',{signal:cancelled.signal})],
				['append',()=>fs.appendFile(dir+'/nested/sample.txt','bad',{signal:cancelled.signal})],
				['unknownEncoding',()=>fs.readFile(dir+'/nested/sample.txt','not-a-codec')],
				['unsupportedFlag',()=>fs.writeFile(dir+'/bad.txt','bad',{flag:'r+'})],
				['invalidMode',()=>fs.writeFile(dir+'/bad.txt','bad',{mode:0o70000})],
			]){
				try{await run();aborted.push(name+':accepted');}
				catch(error){aborted.push(name+':'+(error?.name||'Error')+':'+String(error));}
			}
			const unexpectedWrite = await fs.readdir(dir);
			await fs.writeFile(dir+'/exclusive.txt','one',{flag:'wx'});
			await fs.appendFile(dir+'/exclusive2.txt','two',{flag:'ax'});
			let exclusive = '';
			try{await fs.appendFile(dir+'/exclusive2.txt','forbidden',{flag:'ax'});}
			catch(error){exclusive=String(error);}
			await fs.cp(dir+'/nested', dir+'/filtered', {
				recursive:true,
				filter:async (source) => !source.endsWith('sample.txt'),
			});
			const filteredEntries = await fs.readdir(dir+'/filtered');
			await fs.writeFile(dir+'/copy/sample.txt', 'modified');
			await fs.cp(dir+'/nested/sample.txt', dir+'/copy/sample.txt',{force:false});
			const unchanged = await fs.readFile(dir+'/copy/sample.txt','utf8');
			const conflicts = [];
			for(const [name,action] of [
				['self',()=>fs.cp(dir+'/nested', dir+'/nested', {recursive:true})],
				['child',()=>fs.cp(dir+'/nested', dir+'/nested/child', {recursive:true})],
				['errorOnExist',()=>fs.cp(dir+'/nested/sample.txt', dir+'/copy/sample.txt', {force:false,errorOnExist:true})],
				['preserveTimestamps',()=>fs.cp(dir+'/nested', dir+'/no-timestamps', {recursive:true,preserveTimestamps:true})],
			]){
				try{await action();conflicts.push(name+':accepted');}
				catch(error){conflicts.push(name+':'+String(error));}
			}
			await fs.cp(dir+'/nested/sample.txt', dir+'/copy/sample.txt',{force:true});
			const overwritten = await fs.readFile(dir+'/copy/sample.txt','utf8');
			const rejected = [];
			for(const name of ['chmod','chown','link','statfs','utimes']){
				try{
					if(name === 'chmod')await fs.chmod(dir + '/nested/sample.txt', 0o777);
					if(name === 'chown')await fs.chown(dir, 1, 1);
					if(name === 'link')await fs.link(dir + '/nested/sample.txt', dir + '/hardlink');
					if(name === 'statfs')await fs.statfs(dir);
					if(name === 'utimes')await fs.utimes(dir, new Date(1700000000000), new Date(1700000000000));
					rejected.push(name + ':ok');
				}catch(error){rejected.push(name + ':' + String(error));}
			}
			const metadata = {
				mode: (await fs.stat(dir + '/nested/sample.txt')).mode,
				uid: (await fs.stat(dir)).uid,
				mtime: (await fs.stat(dir)).mtimeMs,
			};
			await fs.chown(dir, 1000, 1000);
			return {event, vector: [Array.from(first), Array.from(second), vectored.bytesRead], streamText, directory, glob,
				recursiveList,recursiveDirents:recursiveDirents.map(e=>({name:e.name,parentPath:e.parentPath,isDirectory:e.isDirectory()})),
				copied,filteredEntries,unchanged,overwritten,conflicts,rejected,metadata,
				aborted,unexpectedWrite,exclusive};
		}finally{await fs.rm(dir, {force: true, recursive: true});}
	})()`);
	assert.equal(result.event.done, false);
	assert.equal(result.event.value.filename, 'nested/sample.txt');
	assert.deepEqual(result.vector, [[98, 99], [100, 101], 4]);
	assert.equal(result.streamText, 'abXYe');
	assert.deepEqual(result.directory, ['sample.txt']);
	assert.deepEqual(result.glob, ['nested/sample.txt']);
	assert.deepEqual(result.recursiveList, ['nested', 'nested/sample.txt']);
	assert.deepEqual(
		result.recursiveDirents.map((entry) => entry.name),
		['nested', 'sample.txt']
	);
	assert.equal(result.recursiveDirents[1].parentPath.endsWith('/nested'), true);
	assert.equal(result.copied, 'abXYe');
	assert.deepEqual(result.filteredEntries, []);
	assert.equal(result.unchanged, 'modified');
	assert.equal(result.overwritten, 'abXYe');
	assert.equal(result.conflicts.length, 4);
	assert.match(result.conflicts[0], /self:.*EINVAL/);
	assert.match(result.conflicts[1], /child:.*EINVAL/);
	assert.match(result.conflicts[2], /errorOnExist:.*EEXIST/);
	assert.match(result.conflicts[3], /preserveTimestamps:.*ENOSYS/);
	assert.equal(result.aborted.length, 6);
	for (const item of result.aborted.slice(0, 3)) assert.match(item, /AbortError/);
	assert.match(result.aborted[3], /ERR_UNKNOWN_ENCODING/);
	assert.match(result.aborted[4], /ENOSYS/);
	assert.match(result.aborted[5], /RangeError: Invalid file mode/);
	assert.ok(!result.unexpectedWrite.includes('aborted.txt'));
	assert.ok(!result.unexpectedWrite.includes('bad.txt'));
	assert.match(result.exclusive, /EEXIST/);
	assert.equal(result.rejected.length, 5);
	assert.deepEqual(
		result.rejected.filter((item) => !item.startsWith('link:')),
		['chmod:ok', 'chown:ok', 'statfs:ok', 'utimes:ok']
	);
	assert.match(
		result.rejected.find((item) => item.startsWith('link:')),
		/ENOSYS/
	);
	assert.equal(result.metadata.mode, 0o100777, 'chmod did not persist the mode');
	assert.equal(result.metadata.uid, 1, 'chown did not persist the owner');
	assert.equal(result.metadata.mtime, 1700000000000, 'utimes did not persist the directory time');
	console.log('PASS OPFS fs.promises:', JSON.stringify(result));
} finally {
	socket.close();
	await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`).catch(() => {});
}
