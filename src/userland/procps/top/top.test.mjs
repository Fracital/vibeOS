import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse_args, fmtmk, mkfloat, mlen, msch, scat, scale_mem, scale_num, scale_pcnt, scale_tics } from './top.ts';
import { initialize_nls, Head_nlstab, Desc_nlstab, Norm_nlstab, Uniq_nlstab } from './top_nls.ts';

const fresh = () => ({
	batch: false, loops: -1, secure: false, width_mode: 0, thread_mode: false,
	delay_time: 3, summ_mscale: 1, task_mscale: 0, cpu_sum: true, cpu_node: false,
	states: true, cmdline: false, idle: true, maxtasks: 0, sort_normal: true,
	sortindx: 18, forest: false, ctimes: false, monpids: [], usrseltyp: '',
	usrselflg: true, usrseluid: null
});

test('C locale tables are complete', () => {
	initialize_nls(undefined, true);
	assert.deepEqual([Head_nlstab, Desc_nlstab, Norm_nlstab, Uniq_nlstab].map(t => Object.keys(t).length), [78, 78, 122, 12]);
});

const cases = [
	['-V'], ['--version'], ['-h'], ['--help'], ['--h'], ['-O'], ['--list-fields'],
	['-b', '-h'], ['-bV'], ['-bO'], ['--nope'], ['-Z'], ['-n'], ['--del'],
	['--help=blah'], ['--h=blah'], ['--s'], ['-w', '2'], ['-w513'],
	['-w', '80', '-V'], ['-w', '-V'], ['--width=', '-V'],
	['-b', 'x'], ['foo', '-b', '-V'], ['foo', '-b'],
	['-s', '-d', '1'], ['-d', '-1'], ['-d', 'nan'], ['-d', '1,2', '-V'],
	['-d=0.1', '-V'], ['-d', '0x1p-2', '-V'], ['-n', '010', '-V'],
	['-n', '08', '-V'], ['-bn', 'foo'], ['-n', '0'], ['-n', '1.5'],
	['-n', '2147483647'], ['-o', 'pid', '-V'], ['-o=PID', '-V'], ['-o', '+%CPU', '-V'],
	['-o', '-%MEM', '-V'], ['-p', '12x', '-V'], ['-p', '1,,2'], ['-p', '1,2-3'],
	['-p', '1,2,', '-V'], ['-p', '0', '-V'], ['-p', '1', '-u', '0'],
	['-p', Array.from({length: 21}, (_, i) => i + 1).join(',')],
	['-u', '0', '-V'], ['-U', 'root', '-V'], ['-u', 'vibeos-no-such-user-123'],
	['-u', '0', '-U', '0'], ['-E', 'E', '-V'], ['-e', 'e'], ['-e', 'xx'],
	['-E', 'k', '-e', 'p', '-V'], ['-1HciS', '-V'],
];

test('devbox oracle is 4.0.4; recorded CLI argv, stdout, stderr and status match exactly', async t => {
	const home = mkdtempSync(join(tmpdir(), 'vibeos-top-test-'));
	try {
		const env = { ...process.env, LC_ALL: 'C', HOME: home, XDG_CONFIG_HOME: home, TERM: 'xterm' };
		assert.equal(spawnSync('/usr/bin/top', ['-V'], {env}).stdout.toString(), 'top from procps-ng 4.0.4\n');
		for(const argv of cases) {
			await t.test(JSON.stringify(argv), () => {
				const ref = spawnSync('/usr/bin/top', argv, {env, argv0: 'top', timeout: 3000});
				assert.ifError(ref.error);
				const candidate = parse_args(['top', ...argv], fresh(), 123, name => name === 'root' ? 0 : null);
				assert.ok(candidate);
				assert.equal(candidate.status, ref.status);
				assert.deepEqual(Buffer.from(candidate.stdout), ref.stdout);
				assert.deepEqual(Buffer.from(candidate.stderr), ref.stderr);
			});
		}
	} finally {
		rmSync(home, {recursive: true, force: true});
	}
});

test('parse_args mutates the window state for continuing invocations', () => {
	const options = fresh();
	assert.equal(parse_args(['top', '-bHciS1', '-n2', '-w100', '-E', 'g', '-e', 'm', '-o', '-%MEM', '-p', '0,2,2', '-d', '0.2'], options, 123, () => null), null);
	assert.equal(options.batch, true);
	assert.equal(options.thread_mode, true);
	assert.equal(options.cmdline, true);
	assert.equal(options.idle, false);
	assert.equal(options.ctimes, true);
	assert.equal(options.cpu_sum, false);
	assert.equal(options.loops, 2);
	assert.equal(options.width_mode, 100);
	assert.equal(options.summ_mscale, 2);
	assert.equal(options.task_mscale, 1);
	assert.equal(options.sort_normal, false);
	assert.equal(options.sortindx, 21);
	assert.deepEqual(options.monpids, [123, 2]);
	assert.equal(options.delay_time, Math.fround(0.2));
});

test('integer field array and C strings', () => {
	assert.equal(mlen([9, 3, 0, 9]), 2);
	assert.equal(msch([9, 3, 0, 9], 3, 4), 1);
	assert.equal(msch([9, 3, 0, 9], 3, 1), null);
	const dst = Uint8Array.of(65, 0, 0, 0, 0);
	assert.equal(scat(dst, 0, Uint8Array.of(66, 67, 0)), 3);
	assert.deepEqual(dst, Uint8Array.of(65, 66, 67, 0, 0));
});

test('formatting helpers preserve printf width and float rounding', () => {
	assert.equal(fmtmk('%#5.1f|%*d|%-*.*s|%%|%08lx', 0.25, 4, 12, 4, 2, 'abc', 12), '  0.2|  12|ab  |%|0000000c');
	assert.equal(mkfloat('0x1p-2', false), 0.25);
	assert.equal(mkfloat('010', true), 8);
	assert.equal(mkfloat('08', true), null);
	const rc = {zero_suppress:false, tics_scaled:0, autox:new Set()};
	assert.equal(scale_mem(1, 1024, 6, true, rc), '  1.0m ');
	assert.equal(scale_num(1024, 3, true, rc), ' 1k ');
	assert.equal(scale_pcnt(99.95, 5, true, false, rc), ' 99.9 ');
	assert.equal(scale_tics(6101n, 9, true, 0, 100n, rc), '  1:01.01 ');
});

test('all upstream field descriptors are in NLS order', async () => {
	const { Fieldstab, EU_MAXPFLGS } = await import('./top.ts');
	initialize_nls();
	assert.equal(Fieldstab.length, 86);
	assert.deepEqual(Fieldstab.slice(0, EU_MAXPFLGS).map(f => f.field), Object.keys(Head_nlstab));
});

test('absolute argv0 is retained only in getopt diagnostics', () => {
	for(const argv of [['--invalid'], ['-Z'], ['-w', '2']]) {
		const ref = spawnSync('/usr/bin/top', argv, {env: {...process.env, LC_ALL:'C'}, timeout:3000});
		const candidate = parse_args(['/usr/bin/top', ...argv], fresh(), 123, () => null);
		assert.deepEqual(Buffer.from(candidate.stderr), ref.stderr);
	}
});

test('current toprc bytes match native W in a private PTY', async () => {
	const { default_rc, configs_file, write_rcfile } = await import('./top.ts');
	const script = String.raw`
import os,pty,subprocess,fcntl,termios,struct,select,time,tempfile,pathlib,sys
with tempfile.TemporaryDirectory(prefix='vibeos-top-oracle-') as h:
 m,s=pty.openpty()
 fcntl.ioctl(s,termios.TIOCSWINSZ,struct.pack('HHHH',24,80,0,0))
 env=dict(os.environ,HOME=h,XDG_CONFIG_HOME=h,TERM='xterm',LC_ALL='C')
 p=subprocess.Popen(['/usr/bin/top','-d',sys.argv[1]],stdin=s,stdout=s,stderr=s,env=env,start_new_session=True)
 os.close(s)
 def wait_for(marker):
  data=b''
  until=time.monotonic()+5
  while time.monotonic()<until:
   if select.select([m],[],[],.1)[0]:
    data+=os.read(m,65536)
    if marker in data: return
  raise RuntimeError('PTY marker missing: '+repr(marker))
 try:
  wait_for(b'COMMAND')
  if sys.argv[2]:
   os.write(m,sys.argv[2].encode())
   time.sleep(.2)
  os.write(m,b'W')
  wait_for(b'Wrote configuration')
  os.write(m,b'q')
  p.wait(timeout=3)
  sys.stdout.buffer.write(next(pathlib.Path(h).rglob('toprc')).read_bytes())
 finally:
  if p.poll() is None: p.kill();p.wait()
  os.close(m)
`;
	for(const [delay, keys] of [['3',''], ['1.234',''], ['3','c'], ['3','S']]) {
		const ref = spawnSync('python3', ['-c', script, delay, keys], {timeout:18000});
		assert.ifError(ref.error);
		assert.equal(ref.status, 0, ref.stderr.toString());
		const rc = default_rc();
		rc.delay_time = Math.fround(Number(delay));
		if(keys) rc.win[0].winflags ^= keys === 'c' ? 0x80 : 0x40;
		assert.deepEqual(Buffer.from(write_rcfile(rc, 'top')), ref.stdout);
		const read = configs_file(ref.stdout.toString(), 'toprc');
		assert.equal(typeof read, 'object', String(read));
		assert.deepEqual(Buffer.from(write_rcfile(read, 'top')), ref.stdout);
	}
});

test('proc stat parser handles closing parentheses in comm and rejects missing fields', async () => {
	const {parse_stat, parse_loadavg, ProcUnavailable, parse_cpu_stat} = await import('./procfs.ts');
	const s = parse_stat('123 (a b) c) S 1 2 3 0 0 4194304 0 0 0 0 0 0', '/proc/123/stat');
	assert.equal(s.pid,123n);
	assert.equal(s.comm,'a b) c');
	assert.equal(s.field(4),1n);
	assert.throws(() => s.field(39), ProcUnavailable);
	assert.deepEqual(parse_loadavg('1.23 4.56 7.89 1/10 123\n'), {avg:[1.23,4.56,7.89],running:1n,total:10n,lastPid:123n});
	assert.throws(() => parse_cpu_stat('cpu 1 2 3'), ProcUnavailable);
});

test('default columns and row bytes match real top for a sleeping child', async () => {
	const {Fieldstab,default_rc,zap_fieldstab,calibrate_fields,task_show} = await import('./top.ts');
	const {read_task,parse_meminfo,ProcUnavailable} = await import('./procfs.ts');
	const fs = await import('node:fs/promises');
	const {spawn} = await import('node:child_process');
	const {once} = await import('node:events');
	const home = mkdtempSync(join(tmpdir(), 'vibeos-top-test-'));
	const child = spawn('/usr/bin/sleep',['30'],{stdio:'ignore'});
	try {
		await once(child,'spawn');
		const reader = {
			read: path => fs.readFile(path),
			list: path => fs.readdir(path),
			readlink: path => fs.readlink(path),
			available: () => true, // real Linux fixture only, never session fallback
			hertz: BigInt(spawnSync('getconf',['CLK_TCK']).stdout.toString().trim()),
			pageBytes: BigInt(spawnSync('getconf',['PAGESIZE']).stdout.toString().trim()),
			userName: async uid => {
				const row = (await fs.readFile('/etc/passwd','utf8')).split('\n').map(line => line.split(':')).find(row=>row[2]===String(uid));
				return row?.[0] ?? String(uid);
			},
			groupName: async gid => String(gid),
			ttyName: async () => '?',
			processorNode: async () => {throw new Error('not requested');},
		};
		const pidLength=String(Number(await fs.readFile('/proc/sys/kernel/pid_max','utf8'))).length;
		const mem_TOT=parse_meminfo(await fs.readFile('/proc/meminfo','utf8')).get('MemTotal');
		const uptime=Number((await fs.readFile('/proc/uptime','utf8')).split(' ')[0]);
		for(const width of [40,80,132,512]) {
			const rc=default_rc(), table=Fieldstab.map(f=>({...f}));
			const q={rc:rc.win[0],winnum:1,begpflg:0,endpflg:0,pflgsall:[],procflgs:[],varcolsz:0,columnhdr:'',usrseltyp:''};
			const Cpu_pmax=zap_fieldstab(table,false,pidLength,1,1,rc,false);
			const items=calibrate_fields(table,[q],width,false);
			const before=await read_task(reader,child.pid,null,items,null,uptime);
			const ref=spawnSync('/usr/bin/top',['-b','-n1','-w'+width,'-p'+child.pid],{env:{...process.env,HOME:home,XDG_CONFIG_HOME:home,LC_ALL:'C',TERM:'xterm'},timeout:3000});
			assert.ifError(ref.error);
			assert.equal(ref.status,0,ref.stderr.toString());
			const after=await read_task(reader,child.pid,null,items,before,uptime);
			const row=task_show(q,table,after,{hertz:reader.hertz,Cpu_pmax,Frame_etscale:1,mem_TOT,Restrict_some:false,zero_suppress:false,tics_scaled:0,autox:new Set(),wcwidth:()=>1},false,0,()=>String(after.PIDS_CMD),()=>true);
			// Native PUFF removes trailing ASCII spaces in batch output.
			const batch = text => text.replace(/ +$/,'');
			const bytes=ref.stdout.toString().split('\n');
			const start=bytes.findIndex(line=>line.trimStart().startsWith('PID USER'));
			assert.ok(start>=0);
			assert.equal(batch(q.columnhdr),bytes[start]);
			assert.equal(batch(row),bytes[start+1]);
		}
		await assert.rejects(read_task({...reader,available:()=>false},child.pid,null,['PIDS_TICS_ALL'],null,uptime),ProcUnavailable);
	} finally {
		child.kill();
		await once(child,'exit');
		rmSync(home,{recursive:true,force:true});
	}
});
