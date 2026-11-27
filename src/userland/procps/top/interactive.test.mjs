import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import {default_rc,Fieldstab,do_key,write_rcfile,configs_file} from './top.ts';
import {initialize_nls} from './top_nls.ts';
initialize_nls();
const make=()=>({rc:default_rc(),options:{secure:false,thread_mode:false,monpids:[]},table:Fieldstab.map(f=>({...f})),topPid:123,message:'',quit:false,tasks:[{PIDS_ID_PID:123n,PIDS_CMD:'top'}]});
const oracle=String.raw`
import os,pty,subprocess,fcntl,termios,struct,select,time,tempfile,pathlib,sys,json
with tempfile.TemporaryDirectory(prefix='vibeos-top-interactive-') as h:
 m,s=pty.openpty()
 rows,cols=map(int,sys.argv[3:5])
 fcntl.ioctl(s,termios.TIOCSWINSZ,struct.pack('HHHH',rows,cols,0,0))
 env=dict(os.environ,HOME=h,XDG_CONFIG_HOME=h,TERM='xterm-256color',LC_ALL='C')
 mode=sys.argv[1]
 original=termios.tcgetattr(m)
 if mode in ['inspect','pipe']:
  path=pathlib.Path(h,'fixture')
  path.write_bytes(b'alpha\nsecond ~1 line\nthird\n')
  pathlib.Path(h,'.toprc').write_text(sys.argv[2]+'\n'+('file\tFixture\t' if mode=='inspect' else 'pipe\tFixture\tcat ')+str(path)+'\n')
 p=subprocess.Popen(['/usr/bin/top','-d','0.2' if mode=='signal' else '10'],stdin=s,stdout=s,stderr=s,env=env,start_new_session=True)
 os.close(s)
 data=b''
 def wait(marker):
  global data
  data=b''
  until=time.monotonic()+5
  while time.monotonic()<until:
   if select.select([m],[],[],.1)[0]:
    data+=os.read(m,65536)
    if marker in data:return data
  raise RuntimeError('Missing '+repr(marker)+' in '+repr(data[-500:]))
 def send(s):os.write(m,s)
 try:
  wait(b'COMMAND')
  if mode in ['help-screen','color-screen']:
   time.sleep(.12)
   while select.select([m],[],[],.01)[0]:os.read(m,65536)
   send(b'h' if mode=='help-screen' else b'Z')
   view=wait(b'\x1b[J')
   sys.stdout.buffer.write(view)
   if mode=='color-screen':
    for k in [b'S',b'2']:
     send(k);sys.stdout.buffer.write(wait(b'\x1b[J'))
   send(b'q');wait(b'COMMAND')
  elif mode=='color':
   send(b'Z');wait(b'Help for color mapping')
   for k in json.loads(sys.argv[2]):
    send(k.encode());time.sleep(.12)
    while select.select([m],[],[],.01)[0]:os.read(m,65536)
   send(b'W');wait(b'Wrote configuration')
   sys.stdout.buffer.write(next(pathlib.Path(h).rglob('toprc')).read_bytes())
  elif mode in ['inspect','pipe']:
   send(b'Y');wait(b'inspect at PID');send(b'\r');wait(b'Fixture')
   send(b'\r');view=wait(b'third')
   assert b'alpha' in view and b'second ~1 line' in view,repr(view)
   sys.stdout.buffer.write(view);send(b'q');wait(b'COMMAND')
  elif mode=='bottom':
   send(b'\x0c');sys.stdout.buffer.write(wait(b'message log, last 10 messages:'))
  elif mode=='redraw':
   # Stable task/header text; no key-triggered geometry rebuild.
   # First draw has header; subsequent refresh elides unchanged rows.
   send(b' ');wait(b'COMMAND')
   time.sleep(.15)
   while select.select([m],[],[],.01)[0]:os.read(m,65536)
   send(b'd');wait(b'Change delay');send(b'0.2\r')
   wait(b'COMMAND')
   chunk=b''
   end=time.monotonic()+.8
   while time.monotonic()<end:
    if select.select([m],[],[],.03)[0]:chunk+=os.read(m,65536)
   assert b'COMMAND' not in chunk,repr(chunk[-1000:])
   assert b'\n' in chunk,repr(chunk)
   sys.stdout.buffer.write(chunk)
  elif mode=='signal':
   assert termios.tcgetattr(m)!=original
   def pump():
    end=time.monotonic()+.1
    while time.monotonic()<end and select.select([m],[],[],.01)[0]:os.read(m,65536)
   pump()
   os.kill(p.pid,20)
   end=time.monotonic()+3
   stopped=False
   while time.monotonic()<end:
    pump()
    pid,status=os.waitpid(p.pid,os.WUNTRACED|os.WNOHANG)
    if pid and os.WIFSTOPPED(status):stopped=True;break
   assert stopped,'native top did not stop'
   assert termios.tcgetattr(m)==original,'native termios not restored before stop'
   pump()
   os.kill(p.pid,18)
   end=time.monotonic()+3
   while termios.tcgetattr(m)==original and time.monotonic()<end:pump()
   assert termios.tcgetattr(m)!=original,'native did not restore raw mode after continue'
   pump()
   fcntl.ioctl(m,termios.TIOCSWINSZ,struct.pack('HHHH',32,90,0,0))
   os.kill(p.pid,28)
   wait(b'COMMAND')
   pump()
   os.kill(p.pid,15)
   end=time.monotonic()+3
   while p.poll() is None and time.monotonic()<end:
    try:pump()
    except OSError:break
   p.wait(timeout=3)
   assert termios.tcgetattr(m)==original,'native termios not restored on exit'
   print(p.returncode)
   sys.exit(0)
  send(b'q');p.wait(timeout=3)
 finally:
  if p.poll() is None:p.kill();p.wait()
  os.close(m)
`;
function run(mode,arg='',rows=40,cols=100){const r=spawnSync('python3',['-c',oracle,mode,arg,String(rows),String(cols)],{timeout:18000});assert.ifError(r.error);assert.equal(r.status,0,r.stderr.toString());return r.stdout;}
test('Z color edits and rollback match native W bytes',async()=>{
 for(const keys of [['S','2','M','5','H','7','T','4','\r'],['T','7','q'],['S','6','a','T','2','q']]){
  const s=make(),queue=keys.map(k=>k==='\r'?'ENTER':k);
  s.rc.delay_time=10;const ref=run('color',JSON.stringify(keys));
  await do_key(s,{colorCount:256,readKey:async()=>queue.shift()??null,showText:async t=>assert.match(t,/Help for color mapping/)},'Z');
  assert.equal(write_rcfile(s.rc,'top'),ref.toString());
 }
});
test('Y reads configured guest file, displays literal data, and returns to main view',async()=>{
 const s=make(),raw=write_rcfile(s.rc,'top');
 const native=run('inspect',raw);
 assert.ok(native.includes(Buffer.from('second ~1 line')));
 s.rc=configs_file(raw+'\nfile\tFixture\t/guest/%d\n','toprc');
 const keys=['ENTER','q'],pages=[],reads=[];
 await do_key(s,{prompt:async()=>'',readKey:async()=>keys.shift()??null,showText:async t=>assert.match(t,/Fixture/),
  size:async()=>({columns:100,rows:40}),inspectRead:async(k,p)=>{reads.push([k,p]);return new TextEncoder().encode('alpha\nsecond ~1 line\nthird\n');},
  showInspection:async p=>pages.push(p)},'Y');
 assert.deepEqual(reads,[['file','/guest/123']]);
 assert.deepEqual(pages[0].rows,['alpha','second ~1 line','third']);
 assert.match(pages[0].status,/Fixture: 1-3 lines,\s+1-100 columns, 27 bytes read/);
});

test('bottom message log heading and toggle match native PTY; unavailable data stays unknown',async()=>{
 const {bot_item_show,bottom_items}=await import('./top.ts');
 const native=run('bottom');
 const s=make();s.messages=['old message','new message'];
 await do_key(s,{},'\x0c');
 const panel=bot_item_show(s,100,40,()=>1);
 assert.ok(native.includes(Buffer.from(panel.header)));
 assert.deepEqual(panel.parts,['new message','old message']);
 await do_key(s,{},'\t');assert.equal(s.bottom.focus,0);
 await do_key(s,{},'BTAB');assert.equal(s.bottom.focus,-1);
 await do_key(s,{},'\x0c');assert.equal(bot_item_show(s,100,40,()=>1),null);
 await do_key(s,{},'\x0b');assert.ok(bottom_items(s).length);
 assert.deepEqual(bot_item_show(s,100,40,()=>1).parts,['?']);
 s.tasks[0].PIDS_CMDLINE_V='top\0-b\0';
 assert.deepEqual(bot_item_show(s,100,40,()=>1).parts,['top','-b']);
});
test('normal termination, stop/continue contract and resize match native signal semantics',async()=>{
 const {apply_signal,signal_action}=await import('./signals.ts');
 assert.equal(run('signal').toString().trim(),'0');
 const events=[],host={restore:async()=>events.push('restore'),enter:async()=>events.push('enter'),suspendSelf:async()=>events.push('stop/continue'),invalidate:()=>events.push('redraw'),error:async()=>{}};
 assert.deepEqual(await apply_signal(host,15,false),{exit:0,redraw:false});
 assert.equal(signal_action(1,true),'ignore');
 assert.deepEqual(await apply_signal(host,20,false),{exit:null,redraw:true});
 assert.deepEqual(events,['restore','stop/continue','enter','redraw']);
 assert.deepEqual(await apply_signal(host,28,false),{exit:null,redraw:true});
 await assert.rejects(apply_signal({...host,suspendSelf:undefined},20,false),/unavailable/);
});
test('native PTY steady refresh omits unchanged header; terminal PUFF does likewise',async()=>{
 const native=run('redraw');
 assert.ok(!native.includes(Buffer.from('COMMAND')));
 const {TopTerminal}=await import('./terminal-host.ts');
 const output=[];const t=new TopTerminal({size:async()=>({rows:24,columns:80}),write:async b=>{output.push(new TextDecoder().decode(b));return b.length;}},'xterm-256color',()=>1);
 const frame='summary\n\x1b[K\nPID USER COMMAND\n123 user sleep';
 await t.showFrame(frame,1,'','');
 assert.match(output.join(''),/PID USER COMMAND/);output.length=0;
 await t.showFrame(frame,1,'','');
 assert.doesNotMatch(output.join(''),/PID USER COMMAND|123 user sleep/);
 assert.match(output.join(''),/\x1b\[K/);output.length=0;
 t.invalidate();await t.showFrame(frame,1,'','');assert.match(output.join(''),/PID USER COMMAND/);
});

test('inspection pipe is guest-only and preserves binary/control/search spans',async()=>{
 const {insp_mkrow_raw,insp_mkrow_utf8}=await import('./inspection.ts');
 const s=make(),raw=write_rcfile(s.rc,'top');
 assert.ok(run('pipe',raw).includes(Buffer.from('second ~1 line')));
 s.rc=configs_file(raw+'\npipe\tFixture\tcat /guest/%d\n','toprc');
 const keys=['ENTER','q'],calls=[];
 await do_key(s,{prompt:async()=>'',readKey:async()=>keys.shift()??null,showText:async()=>{},size:async()=>({columns:100,rows:40}),
  inspectRead:async(kind,target)=>{calls.push([kind,target]);return Uint8Array.of(65,0,27,126,49,255);},showInspection:async page=>assert.equal(page.rows[0],'A^@^[~1<FF>')},'Y');
 assert.deepEqual(calls,[['pipe','cat /guest/123']]);
 assert.deepEqual(insp_mkrow_raw(Uint8Array.of(65,0,27,66),0,20,Uint8Array.of(66)).map(s=>[s.text,s.kind]),[['A','normal'],['^@^[','control'],['B','match']]);
 assert.deepEqual(insp_mkrow_utf8(new TextEncoder().encode('é界'),0,3,new Uint8Array(),c=>c===0x754c?2:1).map(s=>s.text),['é界']);
});

test('help and Z screen output matches native terminal escape bytes',async()=>{
 const {TopTerminal}=await import('./terminal-host.ts');
 for(const [rows,columns] of [[40,100],[39,99],[24,80]])for(const [mode,key] of [['help-screen','h'],['color-screen','Z']]){
  const state=make();state.rc.delay_time=10;
  const output=[];
  const terminal=new TopTerminal({size:async()=>({rows,columns}),write:async b=>{output.push(Buffer.from(b));return b.length;}},'xterm-256color',()=>1);
  terminal.configureWindow(state.rc.win[0]);
  const keys=key==='Z'?['S','2','q']:['q'];
  await do_key(state,{colorCount:256,readKey:async()=>keys.shift()??null,showText:(t,m)=>terminal.showText(t,m),configureWindow:q=>terminal.configureWindow(q)},key);
  const actual=Buffer.concat(output),reference=run(mode,'',rows,columns).toString().replace(/\r\n/g,'\n');
  assert.equal(actual.toString(),reference,mode+' '+columns+'x'+rows);
 }
});
