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
	const { default_rc, configs_file, write_rcfile, do_key, Fieldstab } = await import('./top.ts');
	const script = String.raw`
import os,pty,subprocess,fcntl,termios,struct,select,time,tempfile,pathlib,sys,json
with tempfile.TemporaryDirectory(prefix='vibeos-top-oracle-') as h:
 m,s=pty.openpty()
 fcntl.ioctl(s,termios.TIOCSWINSZ,struct.pack('HHHH',24,80,0,0))
 env=dict(os.environ,HOME=h,XDG_CONFIG_HOME=h,TERM='xterm',LC_ALL='C')
 if len(sys.argv)>3: pathlib.Path(h,'.toprc').write_bytes(bytes.fromhex(sys.argv[3]))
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
  wait_for(b'Tasks:' if len(sys.argv)>3 else b'COMMAND')
  if sys.argv[2]:
   for key in json.loads(sys.argv[2]):
    os.write(m,key.encode())
    until=time.monotonic()+.2
    while time.monotonic()<until:
     if select.select([m],[],[],.01)[0]: os.read(m,65536)
  os.write(m,b'W')
  if len(sys.argv)>3:
   wait_for(b'save anyway?')
   os.write(m,b'y')
  wait_for(b'Wrote configuration')
  os.write(m,b'q')
  p.wait(timeout=3)
  sys.stdout.buffer.write(pathlib.Path(h,'.toprc').read_bytes() if len(sys.argv)>3 else next(pathlib.Path(h).rglob('toprc')).read_bytes())
 finally:
  if p.poll() is None: p.kill();p.wait()
  os.close(m)
`;
	const cases=[['3',''], ['1.234',''], ['3','c'], ['3','S'], ['3','E'], ['3','e'], ['3','1'], ['3','t'], ['3','m'], ['3','V'], ['3','H'], ['3','tttmmm']].map(([delay,keys])=>({delay,keys:[...keys],main:[...keys],editor:[],prompts:[]}));
	cases.push({delay:'3',keys:['f','\x1bOH','d','s','\x1bOC','\x1bOB','\r','q'],main:['f'],editor:['HOME','d','s','RIGHT','DOWN','ENTER','q'],prompts:[]},
		{delay:'3',keys:['o','COMMAND=top','\r'],main:['o'],editor:[],prompts:['COMMAND=top']},
		{delay:'3',keys:['o','COMMAND=top','\r','O','!USER=root','\r'],main:['o','O'],editor:[],prompts:['COMMAND=top','!USER=root']});
	for(const {delay,keys,main,editor,prompts} of cases) {
		const ref = spawnSync('python3', ['-c', script, delay, JSON.stringify(keys)], {timeout:18000});
		assert.ifError(ref.error);
		assert.equal(ref.status, 0, ref.stderr.toString());
		const rc = default_rc();
		rc.delay_time = Math.fround(Number(delay));
		const state={rc,options:fresh(),table:Fieldstab.map(f=>({...f})),topPid:null,message:'',quit:false};
		const host={readKey:async()=>editor.shift()??null,prompt:async()=>prompts.shift()??null,showText:async()=>{},showFields:async()=>{},size:async()=>({columns:80,rows:24})};
		for(const key of main) await do_key(state,host,key);
		assert.equal(write_rcfile(rc, 'top'), ref.stdout.toString(),JSON.stringify(keys));
		const read = configs_file(ref.stdout.toString(), 'toprc');
		assert.equal(typeof read, 'object', String(read));
		assert.deepEqual(Buffer.from(write_rcfile(read, 'top')), ref.stdout);
	}
	// Legacy field bytes are high-bit flagged Latin-1, not UTF-8 text.
	// Compare upgrades of every recognized old Id against native W/y.
	for(const id of ['a','f','g','h','i','j']){
		const rc=default_rc();
		const max=id==='a'?26:['f','g'].includes(id)?55:['h','i'].includes(id)?70:86;
		const initial=write_rcfile(rc,'top').replace('Id:k','Id:'+id);
		let w=0;
		const source=Buffer.from(initial.replace(/fieldscur=[\d \n\t]+(?=winflags)/g,()=>{
			const q=rc.win[w++];
			const chars=id==='a'?'AbcdefghijklmnopqrstuvwxyZ':String.fromCharCode(...q.fieldscur.slice(0,max).map(f=>(f>>1)|((f&1)?128:0)));
			return 'fieldscur='+chars+'\n\t';
		}),'latin1');
		const ref=spawnSync('python3',['-c',script,'3','[]',source.toString('hex')],{timeout:18000});
		assert.ifError(ref.error);
		assert.equal(ref.status,0,id+': '+ref.stderr.toString());
		const parsed=configs_file(source,'toprc');
		assert.equal(typeof parsed,'object',id+': '+String(parsed));
		assert.equal(parsed.compatibility,true);
		assert.equal(write_rcfile(parsed,'top'),ref.stdout.toString(),id);
		const state={rc:parsed,options:fresh(),table:Fieldstab.map(f=>({...f})),topPid:null,message:'',quit:false};
		let saved=false,answer='n';
		const host={promptKey:async()=>answer,saveRc:async()=>{saved=true;return 'toprc';}};
		await do_key(state,host,'W');assert.equal(saved,false);
		answer='Y';await do_key(state,host,'W');assert.equal(saved,true);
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

test('summary text, graph delimiters, and clipping with deterministic inputs', async () => {
	const {summary_show,default_rc,sum_rx,show_special} = await import('./top.ts');
	const rc=default_rc();
	const cpu={id:-1,coreType:0,tics:[10n,0n,5n,85n,0n,0n,0n,0n,0n,0n]};
	const sample={clock:[12,34,56],uptime:90120,users:1,load:[.1,.2,.3],
		tasks:{total:4,running:1,sleeping:2,other:0,stopped:0,zombied:1},
		cpu,cpus:[],mem:{total:1024000n,free:512000n,available:768000n,cached:250000n,buffers:6000n,swapTotal:102400n,swapFree:102400n}};
	const lines=[
		'top - 12:34:56 up 1 day,  1:02,  1 user,  load average: 0.10, 0.20, 0.30',
		'Tasks:   4 total,   1 running,   2 sleeping,   0 stopped,   1 zombie',
		'%Cpu(s): 10.0 us,  5.0 sy,  0.0 ni, 85.0 id,  0.0 wa,  0.0 hi,  0.0 si,  0.0 st ',
		'MiB Mem :   1000.0 total,    500.0 free,    250.0 used,    250.0 buff/cache     ',
		'MiB Swap:    100.0 total,    100.0 free,      0.0 used.    750.0 avail Mem '
	];
	for(const cols of [40,80,132]) {
		const result=summary_show(sample,rc,rc.win[0],'top',false,cols,24,()=>1,false);
		assert.deepEqual(result,{text:lines.map(l=>l.slice(0,cols)).join('\n')+'\n',rows:5});
	}
	assert.equal(sum_rx({total:100n,part1:20n,part2:30n,length:10,adjust:Math.fround(.1),style:1}).graph,'[~1||~7|||~8     ] ~1');
	assert.equal(show_special('a~1bc~2d\n',3,()=>1,['','<1>','<2>'],'</>'),'<1>a</><2>bc</>\n');
});

test('window_show sorts real field descriptors, preserves ties, and selects UIDs', async () => {
	const {Fieldstab,default_rc,window_show,wins_usrselect,frame_hlp} = await import('./top.ts');
	const rc=default_rc(), table=Fieldstab.map(f=>({...f}));
	const index=table.findIndex(f=>f.field==='EU_PID');
	const q={rc:rc.win[0],winnum:1,begpflg:0,endpflg:0,pflgsall:[index],procflgs:[index],varcolsz:0,columnhdr:'PID ',usrseltyp:''};
	q.rc.sortindx=index;
	const a={PIDS_ID_PID:2n}, b={PIDS_ID_PID:9n}, c={PIDS_ID_PID:9n};
	const rows=[a,b,c];
	const f={hertz:100n,Cpu_pmax:100,Frame_etscale:1,mem_TOT:1n,Restrict_some:false,zero_suppress:false,tics_scaled:0,autox:new Set(),wcwidth:()=>1};
	const selection={usrseltyp:'',usrselflg:true,usrseluid:null};
	const result=window_show(q,table,rows,f,false,10,10,selection);
	assert.deepEqual(rows,[b,c,a]);
	assert.equal(result.rows,4);
	q.rc.winflags^=4;
	window_show(q,table,rows,f,false,10,10,selection);
	assert.deepEqual(rows,[a,b,c]);
	assert.equal(wins_usrselect({PIDS_ID_EUID:1000n},{usrseltyp:'u',usrselflg:true,usrseluid:1000}),true);
	assert.equal(wins_usrselect({PIDS_ID_RUID:1000n},{usrseltyp:'U',usrselflg:false,usrseluid:1000}),false);
	assert.equal(frame_hlp([q,q],0,12),5);
});

test('batch frame separator and geometry cache', async () => {
	const {Fieldstab,default_rc,adj_geometry,frame_make,zap_fieldstab} = await import('./top.ts');
	const rc=default_rc(), table=Fieldstab.map(f=>({...f}));
	zap_fieldstab(table,false,7,1,1,rc,false);
	const index=table.findIndex(f=>f.field==='EU_PID');
	const q={rc:rc.win[0],winnum:1,begpflg:0,endpflg:0,pflgsall:[index],procflgs:[index],varcolsz:0,columnhdr:'PID ',usrseltyp:''};
	q.rc.sortindx=index;
	q.rc.winflags&=~(0x4000|0x2000|0x1000);
	const state={w_set:false,w_cols:0,w_rows:0};
	const geometry=adj_geometry(state,80,24,true,-1,{COLUMNS:'132',LINES:'20'},q.rc);
	assert.equal(geometry.Screen_cols,132);
	assert.equal(geometry.Screen_rows,20);
	assert.equal(adj_geometry(state,80,24,true,-1,{COLUMNS:'90'},q.rc).Screen_cols,132);
	const f={hertz:100n,Cpu_pmax:100,Frame_etscale:1,mem_TOT:1n,Restrict_some:false,zero_suppress:false,tics_scaled:0,autox:new Set(),wcwidth:()=>1};
	const s={usrseltyp:'',usrselflg:true,usrseluid:null};
	const sample={};
	const p=[{PIDS_ID_PID:2n}];
	const first=frame_make(sample,rc,[q],table,p,f,'top',false,80,24,true,s);
	assert.equal(first,'\nPID\n'+String(2).padStart(table[index].width,' '));
	assert.equal(frame_make(sample,rc,[q],table,p,f,'top',false,80,24,false,s),'\n\n'+first);
});

test('interactive dispatch, field management, filters and real rc bytes', async () => {
	const {default_rc,Fieldstab,do_key,configs_file,write_rcfile,osel_matched,forest_begin,forest_display} = await import('./top.ts');
	initialize_nls();
	const rc=default_rc(), table=Fieldstab.map(f=>({...f})), s={rc,options:fresh(),table,topPid:123,message:'',quit:false};
	let keys=[],prompts=[],saved='',shown=[],effects=[];
	const host={readKey:async()=>keys.shift()??null,prompt:async text=>{shown.push(text);return prompts.shift()??null;},showText:async text=>shown.push(text),showFields:async (header,cells)=>{shown.push(header);assert.equal(cells.cells.length,78);},
		size:async()=>({columns:132,rows:40}),kill:async(pid,sig)=>effects.push(['kill',pid,sig]),setpriority:async(pid,nice)=>{effects.push(['nice',pid,nice]);throw Error('Function not implemented');},
		saveRc:async text=>{saved=text;return '/home/dev/.config/procps/toprc';},signalNumber:name=>name==='TERM'?15:null};
	const w=rc.win[0];
	keys=['q'];await do_key(s,host,'h');assert.match(shown.at(-1),/Help for Interactive Commands/);
	const original=w.winflags;
	await do_key(s,host,'c');assert.equal(w.winflags,original^0x80);
	await do_key(s,host,'V');assert.ok(w.winflags&2);
	await do_key(s,host,'H');assert.equal(s.options.thread_mode,true);
	await do_key(s,host,'E');assert.equal(rc.summ_mscale,2);
	await do_key(s,host,'e');assert.equal(rc.task_mscale,1);
	await do_key(s,host,'1');assert.equal(Boolean(w.winflags&0x8000),false);
	await do_key(s,host,'t');assert.equal(w.graph_cpus,1);
	await do_key(s,host,'m');assert.equal(w.graph_mems,1);
	keys=['HOME','d','s','RIGHT','DOWN','ENTER','q'];await do_key(s,host,'f');
	assert.equal(w.sortindx,0);assert.equal(w.winflags&2,0);
	prompts=['COMMAND=Sleep'];await do_key(s,host,'o');
	assert.ok(osel_matched(w.filters,table.findIndex(f=>f.field==='EU_CMD'),'sleep'));
	prompts=['','TERM'];await do_key(s,host,'k');
	prompts=['','5'];await do_key(s,host,'r');
	assert.deepEqual(effects,[['kill',123,15],['nice',123,5]]);
	assert.match(s.message,/Failed renice of PID 123 to 5: Function not implemented/);
	await do_key(s,host,'W');assert.match(saved,/type=111,\tfilter=COMMAND=Sleep/);
	const loaded=configs_file(saved,'toprc');assert.equal(typeof loaded,'object');assert.equal(write_rcfile(loaded,'top'),saved);
	const tree=forest_begin([{PIDS_ID_PID:1n,PIDS_ID_TGID:1n,PIDS_ID_PPID:0n,PIDS_TICS_BEGAN:1n},{PIDS_ID_PID:2n,PIDS_ID_TGID:2n,PIDS_ID_PPID:1n,PIDS_TICS_BEGAN:2n},{PIDS_ID_PID:3n,PIDS_ID_TGID:3n,PIDS_ID_PPID:0n,PIDS_TICS_BEGAN:3n}]);
	assert.deepEqual(tree.map(p=>p.eu_TREE_LVL),[0,1,0]);
	assert.equal(forest_display(tree[1],2,'child'),' `- child');
	await do_key(s,host,'q');assert.ok(s.quit);
});
