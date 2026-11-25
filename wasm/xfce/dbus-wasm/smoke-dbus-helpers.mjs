// Exercise the JS helper paths against real wire peers on the JS daemon.
import assert from 'node:assert/strict';
import { GDBusDaemon } from './gdbus-daemon.mjs';
import { DBusWasmRouter } from './dbus-wasm-host.mjs';
import { DBusClient } from './dbus-js-client.mjs';
import { header, readBody, TYPE } from './dbus-wire.mjs';
import { planHelper, runHelper } from './dbus-helpers.mjs';

const router = new DBusWasmRouter();
const daemon = new GDBusDaemon();
router.registerBus('session', port=>daemon.accept(port));
const service = await DBusClient.connect(router);
const events = [], output = [], spawned = [];
let panelResult = true;
try {
	await service.busCall('RequestName', 'su', ['org.xfce.Panel', 0]);
	await service.busCall('RequestName', 'su', ['org.freedesktop.Notifications', 0]);
	service.onMessage(message=>{
		if(message.type !== TYPE.method_call)return;
		const member = header(message, 'member'), values = readBody(message);
		events.push([member, values]);
		if(member === 'PluginEvent')service.reply(message, 'b', [panelResult]);
		else if(member === 'GetServerInformation')service.reply(message, 'ssss', ['Xfce Notify Daemon', 'Xfce', '0.9.9', '1.2']);
		else if(member === 'Notify')service.reply(message, 'u', [42]);
	});
	const run = async argv=>{
		const plan = planHelper(argv[0], argv);
		assert(plan);
		return runHelper(plan, { router, pid: 123, write: (fd, text)=>output.push([fd,text]), run: args=>{ spawned.push(args); return 0; } });
	};
	assert.equal(await run(['xfce4-popup-applicationsmenu','--pointer']), 0);
	assert.deepEqual(events.at(-1), ['PluginEvent', ['applicationsmenu','popup',{signature:'b',value:true}]]);
	panelResult = false;
	assert.equal(await run(['xfce4-popup-applicationsmenu']), 0);
	assert.deepEqual(spawned, [['xfdesktop','--menu']]);
	assert.equal(await run(['xfce4-popup-whiskermenu','--center','-p','--instance=5']), 0);
	assert.deepEqual(events.at(-1), ['PluginEvent',['whiskermenu-5','popup',{signature:'i',value:3}]]);
	assert.equal(await run(['notify-send','-a','Demo','-u','critical','-t','5000','-i','dialog-information','-p','-h','int:test:17','Summary','Body']), 0);
	assert.deepEqual(events.at(-2), ['GetServerInformation',[]]);
	const [member, args] = events.at(-1);
	assert.equal(member,'Notify');
	assert.deepEqual(args.slice(0,6),['Demo',0,'','Summary','Body',[]]);
	assert.deepEqual(Object.fromEntries(args[6]),{
		urgency:{signature:'y',value:2},'image-path':{signature:'s',value:'dialog-information'},
		test:{signature:'i',value:17},'sender-pid':{signature:'x',value:123n}
	});
	assert.equal(args[7],5000);
	assert.deepEqual(output, [[1,'42']]);
	assert.equal(await run(['notify-send']),1);
	assert.deepEqual(output.at(-1),[2,'No summary specified.']);
	for(const argv of [['notify-send','--wait','hi'],['notify-send','--action','x=OK','hi'],['notify-send','--id-fd','3','hi'],['notify-send','-h','variant:x:1','hi'],['xfce4-popup-whiskermenu','--list']])assert.equal(planHelper(argv[0],argv),null);
	console.log('PASS JS helper wire paths: applications menu and fallback, Whisker instance/pointer/center, notification arguments/hints/id, missing summary, unsupported options keep wasm');
} finally {
	service.close();
	daemon.close();
}
