import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
const {parse_main,main_loop,WATCH_DIFF,WATCH_CUMUL,WATCH_EXEC,WATCH_COLOR,WATCH_EQUEXIT}=await import('./watch.ts');
test('watch procps-ng 4.0.4 native CLI bytes',async t=>{
	for(const [argv,extra] of [[['--help'],{}],[['-h'],{}],[['--version'],{}],[['-v'],{}],[[],{}],[['--nope'],{}],[['-Z'],{}],[['--interval=nope','echo','hi'],{}],[['-q','nope'],{}],[['--interval'],{}],[['--color=1'],{}],[['--no'],{}],[['--help'],{WATCH_INTERVAL:'bad'}]])await t.test(JSON.stringify([argv,extra]),()=>{
		const env={LC_ALL:'C',PATH:'/usr/bin:/bin',...extra};const expected=spawnSync('watch',argv,{env});
		assert.deepEqual(parse_main(argv,env),{stdout:expected.stdout.toString(),stderr:expected.stderr.toString(),status:expected.status});
	});
});
test('option order, stop at first command, interval clamp, difference mode',()=>{
	const options=parse_main(['-Ccdpermanent','-x','-n.01','--equexit=2.9','printf','-h'],{},true);
	assert.equal(options.flags,WATCH_DIFF|WATCH_CUMUL|WATCH_EXEC|WATCH_COLOR|WATCH_EQUEXIT);
	assert.equal(options.interval,.1);assert.equal(options.max_cycles,2);assert.deepEqual(options.command_argv,['printf','-h']);
	assert.equal(parse_main(['-n99999999999','x']).interval,4294967295);
	assert.equal(parse_main(['x','-n','1']).command,'x -n 1');
});
test('main loop precise cadence, equexit counter and terminal cleanup',async()=>{
	let now=10000000,runs=0,ended=0;const sleeps=[];
	const options=parse_main(['-p','-q2','-n.1','printf','x']);
	const io={signal:new AbortController().signal,get_time_usec:()=>now,screen_size_changed:()=>false,output_header:async()=>{},run_command:async()=>{now+=20000;return ++runs>=2;},usleep:async n=>{sleeps.push(n);now+=n;},endwin:async()=>{ended++;}};
	assert.equal(await main_loop(options,io),0);assert.equal(runs,4);assert.deepEqual(sleeps,[80000,80000,80000]);assert.equal(ended,1);
});
