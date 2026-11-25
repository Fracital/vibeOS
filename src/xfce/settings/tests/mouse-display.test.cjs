const assert=require('node:assert/strict');
const {test}=require('node:test');
const {MouseSettings,mouseSettingsFormatValuePx,mouseSettingsFormatValueMs,mouseSettingsFormatValueS}=require('../../../../.parity/settings-tests/xfce/settings/mouse/main.js');
const {XfceDevice,xfceDeviceMakeXfconfName}=require('../../../../.parity/settings-tests/xfce/settings/mouse/xfce-device.js');
const {XfceDisplaySettings}=require('../../../../.parity/settings-tests/xfce/settings/display/display-settings.js');
const {XfconfClient,variantFor}=require('../../../../.parity/settings-tests/vgtk/platform/xfconfChannel.js');
function fixture(){
	const data=new Map(),calls=[],events=[];let emit;
	const key=(channel,path)=>channel+':'+path;
	const transport={
		async get(channel,path){return data.get(key(channel,path));},
		async getAll(){return {};},
		async set(channel,path,value){calls.push(['set',channel,path,value]);data.set(key(channel,path),value);emit(channel,path,value);},
		async reset(channel,path,recursive){calls.push(['reset',channel,path,recursive]);data.delete(key(channel,path));emit(channel,path,undefined);},
		subscribe(callback){emit=callback;return()=>{};}
	};
	const client=new XfconfClient(transport);
	return {client,data,calls,events,send:(type,payload)=>events.push([type,payload])};
}
test('mouse GTK bindings preserve upstream channel, exact type and defaults',async()=>{
	const f=fixture(),model=new MouseSettings({xfconf:f.client},f.send);
	await model.init();
	assert.ok(f.events.some(([type,p])=>type==='property'&&p.path==='/Gtk/EnablePrimaryPaste'&&p.value===true));
	await model.setBinding('/Net/DoubleClickTime',450);
	await model.setBinding('/DisableTouchpadDuration',1.5);
	await model.setBinding('/Gtk/EnablePrimaryPaste',false);
	assert.deepEqual(f.calls,[
		['set','xsettings','/Net/DoubleClickTime',variantFor(450,'i')],
		['set','pointers','/DisableTouchpadDuration',variantFor(1.5,'d')],
		['set','xsettings','/Gtk/EnablePrimaryPaste',variantFor(false,'b')]
	]);
	assert.equal(mouseSettingsFormatValuePx(8),'8 px');assert.equal(mouseSettingsFormatValueMs(250),'250 ms');assert.equal(mouseSettingsFormatValueS(1.5),'1.5 s');
	await assert.rejects(model.setBinding('/Net/DoubleClickTime',1.5),TypeError);
	model.dispose();
});
test('device writes upstream property names, inverted handedness, int arrays and Wacom rotation order',async()=>{
	const f=fixture(),device=new XfceDevice('USB Mouse / #1',f.client.channel('pointers'),true);
	assert.equal(xfceDeviceMakeXfconfName('USB Mouse / #1'),'USB_Mouse__1');
	await device.setLeftHanded(true);await device.setAccelProfile(false);await device.setScrollMethod('two-finger');await device.setClickMethod('clickfinger');await device.setTabletRotation(180);await device.setAssignedMonitor(null);
	assert.deepEqual(f.calls,[
		['set','pointers','/USB_Mouse__1/RightHanded',variantFor(false,'b')],
		['set','pointers','/USB_Mouse__1/Properties/libinput_Accel_Profile_Enabled',variantFor([0,1,0],'av')],
		['set','pointers','/USB_Mouse__1/Properties/libinput_Scroll_Method_Enabled',variantFor([1,0,0],'av')],
		['set','pointers','/USB_Mouse__1/Properties/libinput_Click_Method_Enabled',variantFor([0,1],'av')],
		['set','pointers','/USB_Mouse__1/Properties/Wacom_Rotation',variantFor(3,'i')],
		['reset','pointers','/USB_Mouse__1/AssignedMonitor',false]
	]);
});
const monitor=(id,x,y,width,height,primary=false)=>({id,x,y,width,height,primary,scale:1,workarea:{x,y,width,height}});
test('display uses actual host monitor snapshots, upstream cloned/mirrored/extended comparisons and stable selection',()=>{
	let monitors=[monitor('A',0,0,1000,800,true),monitor('B',1000,0,800,600)],update,unsub=false;
	const events=[];
	const display=new XfceDisplaySettings({monitors:()=>monitors,activeMonitor:()=> 'B',subscribe(fn){update=fn;return()=>{unsub=true;};}},(type,payload)=>events.push([type,payload]));
	display.init();
	assert.equal(display.getSelectedOutputId(),1);
	assert.equal(display.getExtendedMode(0,1),'right');assert.equal(display.getExtendedMode(1,0),'left');
	assert.equal(display.getMirroredState(),'none');assert.equal(display.isPrimary(0),true);
	update([monitor('B',0,0,800,600),monitor('A',0,0,1000,800,true)]);
	assert.equal(display.getSelectedOutputId(),0);assert.equal(display.getMirroredState(),'mirrored');assert.equal(display.isMirrored(0,1),true);
	update([monitor('A',0,0,1000,800,true),monitor('B',0,0,1000,800)]);
	assert.equal(display.getMirroredState(),'cloned');
	update([monitor('A',0,0,1000,800,true)]);
	assert.equal(display.getMirroredState(),'none');assert.equal(display.getSelectedOutputId(),0);assert.equal(display.getNActiveOutputs(),1);
	display.dispose();assert.equal(unsub,true);
});
test('cursor theme discovery reads actual guest directories and localized names',async()=>{
 const {cursorThemes}=require('../../../../.parity/settings-tests/xfce/settings/mouse/main.js');
 const fs={
 async readDir(p){if(p==='/usr/share/icons')return ['Blue','NotCursor'];throw Error('missing');},
 async stat(p){return {directory:p==='/usr/share/icons/Blue/cursors'};},
 async readFile(p){if(p==='/usr/share/icons/Blue/index.theme')return new TextEncoder().encode('[Icon Theme]\nName=Blue\nName[de]=Blau\nComment=Test\n');throw Error('missing');}
 };
 const themes=await cursorThemes({fs,env:{HOME:'/home/test',XCURSOR_PATH:'/usr/share/icons',LANG:'de_DE.UTF-8'}});
 assert.deepEqual(themes.map(t=>[t.id,t.name]),[['default','Default'],['Blue','Blau']]);
});
test('display profiles require EDID-bearing outputs and matching output count',async()=>{
 const {isUserProfile,profileNameExists,profileMatches,getProfiles}=require('../../../../.parity/settings-tests/xfce/settings/display/display-profiles.js');
 const data={'/ActiveProfile':'one','/one':'Office','/one/DP-1':'Display','/one/DP-1/EDID':'abc','/one/DP-2':'Display','/one/DP-2/EDID':'def','/bogus':'Fake','/bogus/DP-1':'Display'};
 const channel={async getProperties(p){return Object.fromEntries(Object.entries(data).filter(([k])=>p==='/'||k===p||k.startsWith(p+'/')));},async getProperty(p){return data[p];}};
 assert.equal(await isUserProfile(channel,'/one'),true);assert.equal(await isUserProfile(channel,'/bogus'),false);
 assert.equal(await profileNameExists(channel,'Office'),true);
 assert.equal(await profileMatches('one',['def','abc'],channel),true);
 assert.equal(await profileMatches('one',['abc'],channel),false);
 assert.deepEqual(await getProfiles(['abc','def'],channel,true),['one']);
});
