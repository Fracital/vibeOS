// terminal-gdbus.c against a bus double confined to the test.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {busDouble} from './test-fixtures.mjs';
import {terminalGdbusRegisterService,terminalGdbusInvokeLaunch,terminalGdbusDisplayName,unmappedErrorName,errorFromDBus,toBytestring,fromBytestring,
	TerminalGError,TERMINAL_ERROR,TerminalErrorCode,TERMINAL_DBUS_SERVICE,TERMINAL_DBUS_PATH,TERMINAL_DBUS_INTERFACE} from './gdbus.ts';

const env={DISPLAY:':0.0'};
test('GDBus naming of the terminal-error-quark domain and bytestrings',()=>{
	assert.equal(unmappedErrorName('terminal-error-quark',3),'org.gtk.GDBus.UnmappedGError.Quark._terminal_2derror_2dquark.Code3');
	const e=errorFromDBus('org.gtk.GDBus.UnmappedGError.Quark._terminal_2derror_2dquark.Code1','User id mismatch');
	assert.ok(e.matches(TERMINAL_ERROR,TerminalErrorCode.UserMismatch));
	assert.equal(e.message,'GDBus.Error:org.gtk.GDBus.UnmappedGError.Quark._terminal_2derror_2dquark.Code1: User id mismatch');
	assert.equal(errorFromDBus('org.freedesktop.DBus.Error.ServiceUnknown','x').domain,'g-io-error-quark');
	assert.deepEqual([...toBytestring('ab')],[97,98,0]);
	assert.equal(fromBytestring([97,0,98,0]),'a');
	assert.equal(fromBytestring([97,98]),'');
	assert.equal(terminalGdbusDisplayName({DISPLAY:':1.0'}),':1');
	assert.equal(terminalGdbusDisplayName({}),'');
});
test('Launch round trip: name ownership, argv bytestrings, NO_AUTO_START',async()=>{
	const bus=busDouble(),calls=[];
	const app={async process(argv){calls.push(argv);}};
	const server=bus.connect();
	const service=await terminalGdbusRegisterService(app,server,bus.readBody,1000,env);
	assert.deepEqual(bus.log.find(e=>e.member==='RequestName').values,[TERMINAL_DBUS_SERVICE,0]);
	const argv=['xfce4-terminal','--default-working-directory','/tmp','--tab','-T','h\u00e9'];
	await terminalGdbusInvokeLaunch(async()=>bus.connect(),argv,1000,{DISPLAY:':0'});
	assert.deepEqual(calls,[argv]);
	const call=bus.log.find(e=>e.call).call;
	assert.equal(call.path,TERMINAL_DBUS_PATH);assert.equal(call.interface,TERMINAL_DBUS_INTERFACE);assert.equal(call.signature,'uayaay');
	assert.equal(call.flags,2);
	assert.deepEqual([...call.values[1]],[58,48,0]);
	// a second process queues behind the owner, as G_BUS_NAME_OWNER_FLAGS_NONE does
	const other=bus.connect();
	await terminalGdbusRegisterService(app,other,bus.readBody,1000,env);
	assert.equal(bus.owners.get(TERMINAL_DBUS_SERVICE),server);
	await service.release();
	assert.equal(bus.owners.get(TERMINAL_DBUS_SERVICE),other);
	// every client connection is closed again
	assert.equal(bus.peers.size,2);
});
test('Launch errors: user id, display and options mismatches; no service',async()=>{
	const bus=busDouble();
	const app={async process(argv){if(argv.includes('--bogus'))throw Error('Unknown option "--bogus"');}};
	await assert.rejects(terminalGdbusInvokeLaunch(async()=>bus.connect(),['x'],1000,env),e=>e instanceof TerminalGError&&e.domain==='g-io-error-quark'&&/ServiceUnknown/.test(e.message));
	await terminalGdbusRegisterService(app,bus.connect(),bus.readBody,1000,env);
	await assert.rejects(terminalGdbusInvokeLaunch(async()=>bus.connect(),['x'],1001,env),e=>e.matches(TERMINAL_ERROR,TerminalErrorCode.UserMismatch)&&e.message.endsWith(': User id mismatch'));
	await assert.rejects(terminalGdbusInvokeLaunch(async()=>bus.connect(),['x'],1000,{DISPLAY:':1'}),e=>e.matches(TERMINAL_ERROR,TerminalErrorCode.DisplayMismatch)&&e.message.endsWith(': Display mismatch'));
	await assert.rejects(terminalGdbusInvokeLaunch(async()=>bus.connect(),['x','--bogus'],1000,env),e=>e.matches(TERMINAL_ERROR,TerminalErrorCode.Options)&&e.message==='GDBus.Error:org.gtk.GDBus.UnmappedGError.Quark._terminal_2derror_2dquark.Code3: Unknown option "--bogus"');
	await assert.rejects(terminalGdbusInvokeLaunch(async()=>{throw Error('no bus');},['x'],1000,env),e=>e.domain==='g-io-error-quark');
});
test('the service answers Introspect and refuses other members and signatures',async()=>{
	const bus=busDouble();
	await terminalGdbusRegisterService({async process(){}},bus.connect(),bus.readBody,1000,env);
	const client=bus.connect();
	const [xml]=await client.call({destination:TERMINAL_DBUS_SERVICE,path:TERMINAL_DBUS_PATH,interface:'org.freedesktop.DBus.Introspectable',member:'Introspect'});
	assert.match(xml,/<method name='Launch'><arg type='u' name='uid' direction='in'\/><arg type='ay' name='display-name' direction='in'\/><arg type='aay' name='argv' direction='in'\/>/);
	await assert.rejects(client.call({destination:TERMINAL_DBUS_SERVICE,path:TERMINAL_DBUS_PATH,interface:TERMINAL_DBUS_INTERFACE,member:'Quit'}),{name:'org.freedesktop.DBus.Error.UnknownMethod'});
	await assert.rejects(client.call({destination:TERMINAL_DBUS_SERVICE,path:TERMINAL_DBUS_PATH,interface:TERMINAL_DBUS_INTERFACE,member:'Launch',signature:'s',values:['x']}),{name:'org.freedesktop.DBus.Error.InvalidArgs'});
});
