import test from 'node:test';
import assert from 'node:assert/strict';
import {screenshooterParseEnvp,shellQuote,shellParseArgv,expandVariables,screenshooterCustomActionLoad,screenshooterCustomActionSave,screenshooterCustomActionExecute} from '../screenshooter-custom-actions.ts';
import {rubberBandData,cbKeyPressed,cbKeyReleased,cbButtonPressed,cbButtonReleased,cbMotionNotify,clipRectangle,sizeWindowGetOffset,captureRectangleScreenshot} from '../screenshooter-region.ts';
import {screenshooterGetFilenameForUri,screenshooterReadRcFile,screenshooterWriteRcFile} from '../screenshooter-utils.ts';
import {screenshooterGetImageFormats,screenshooterImageFormatMatchExtension,cbComboFileExtensionChanged} from '../screenshooter-format.ts';
import {main} from '../main.ts';
import {screenshooterCaptureScreenshot,activeCaptureRectangle} from '../screenshooter-capture.ts';
import {Region} from '../screenshooter-global.ts';

test('GLib shell quoting preserves arguments, never interprets operators',()=>{
	const name="/home/user/A B's.png";
	assert.deepEqual(shellParseArgv('viewer '+shellQuote(name)+' ; echo x'),['viewer',name,';','echo','x']);
	assert.deepEqual(shellParseArgv('a "" \'\' "a b" c\\ d'),['a','','','a b','c d']);
	assert.equal(shellParseArgv("a 'unterminated"),null);
	assert.deepEqual(screenshooterParseEnvp('A=1 viewer x',{HOME:'/home/user'}),{command:'viewer x',env:{HOME:'/home/user',A:'1'}});
	// Upstream sums token lengths without separators, so two assignments leave a leading space.
	assert.deepEqual(screenshooterParseEnvp('A=1 B=2 viewer x',{}),{command:' viewer x',env:{A:'1',B:'2'}});
});
test('xfce expansion uses guest env, home and passwd lookup',async()=>{
	const services={env:{HOME:'/home/user',A:'a'},home:'/home/user',homeForUser:async user=>user==='other'?'/home/other':undefined};
	assert.equal(await expandVariables('echo $HOME/$A $NONE ~other/x ~/x ~missing/x',services),'echo /home/user/a  /home/other/x /home/user/x ~missing/x');
});
test('custom actions use actual Xfconf layout, insert Imgur only once, reset deleted subtree',async()=>{
	const map=new Map(),resets=[];
	const channel={getProperty:async(k,f)=>map.has(k)?map.get(k):f,setProperty:async(k,v)=>map.set(k,v),resetProperty:async(k,recursive)=>{resets.push([k,recursive]);for(const key of map.keys())if(key.startsWith(k+'/'))map.delete(key);}};
	const actions=await screenshooterCustomActionLoad(channel);
	assert.equal(actions.length,1);assert.equal(actions[0].command,'/usr/libexec/xfce4/screenshooter/scripts/imgur-upload.sh %f %imgur_client_id');
	assert.deepEqual(await screenshooterCustomActionLoad(channel),actions);
	await screenshooterCustomActionSave([{name:'A',command:'view %f'},{name:'B',command:'x'}],channel);
	await screenshooterCustomActionSave([{name:'B',command:'x'}],channel);
	assert.deepEqual(resets,[['/actions/action-1',true]]);
	assert.deepEqual(await screenshooterCustomActionLoad(channel),[{name:'B',command:'x'}]);
});
test('custom action invalid input, substitutions, guest spawn and errors',async()=>{
	const calls=[];
	const services={env:{HOME:'/home/user'},home:'/home/user',homeForUser:async()=>undefined,spawn:async(argv,env)=>calls.push([argv,env]),warning:async(...args)=>calls.push(args),error:async(...args)=>calls.push(args)};
	await screenshooterCustomActionExecute("/tmp/a b's.png",'view','A=1 view %f %imgur_client_id',services);
	assert.deepEqual(calls[0],[['view',"/tmp/a b's.png",'66ab680b597e293'],{HOME:'/home/user',A:'1'}]);
	await screenshooterCustomActionExecute('/tmp/a','none','view',services);
	assert.deepEqual(calls[1],['Unable to execute the custom action','Invalid custom action selected']);
	const err=Error('ENOENT');services.spawn=async()=>{throw err;};
	await screenshooterCustomActionExecute('/tmp/a','View','view %f',services);
	assert.deepEqual(calls[2],['Failed to run the custom action View',err]);
});
test('rubber band: inclusive coordinates, reverse direction, Ctrl move then resize, Escape',()=>{
	const rb=rubberBandData();
	assert.equal(cbButtonPressed(3,5,5,rb),false);
	assert.equal(cbMotionNotify(1,2,rb),null);
	cbButtonPressed(1,20,30,rb);
	assert.equal(cbMotionNotify(10,15,rb),'11 x 16');
	assert.deepEqual(rb.rectangle,{x:10,y:15,width:11,height:16});
	cbKeyPressed('Control',rb);cbMotionNotify(8,12,rb);
	assert.deepEqual(rb.rectangle,{x:8,y:12,width:11,height:16});
	cbMotionNotify(2,4,rb);assert.deepEqual(rb.rectangle,{x:2,y:4,width:11,height:16});
	cbKeyReleased('Control',rb);cbMotionNotify(0,0,rb);
	assert.deepEqual(rb.rectangle,{x:0,y:0,width:14,height:21});
	assert.equal(cbButtonReleased(1,rb),true);
	cbKeyPressed('Escape',rb);assert.equal(rb.cancelled,true);
});
test('click without movement does not finish; clip both edges, delay after selection',async()=>{
	const rb=rubberBandData();cbButtonPressed(1,1,1,rb);assert.equal(cbButtonReleased(1,rb),false);
	assert.deepEqual(clipRectangle({x:-2,y:8,width:15,height:9},10,10),{x:0,y:8,width:10,height:2});
	assert.deepEqual(sizeWindowGetOffset(7,8,16,98,98,{x:0,y:0,width:100,height:100}),{x:-64,y:-21});
	const calls=[];
	const result=await captureRectangleScreenshot({x:1,y:2,width:8,height:9},10,10,0,true,async ms=>calls.push(ms),async(r,mouse)=>[r,mouse]);
	assert.deepEqual(calls,[200]);assert.deepEqual(result,[{x:1,y:2,width:8,height:8},true]);
});
test('upstream timestamp, collision and extension case',async()=>{
	const now=new Date(2026,0,2,3,4,5);
	const name=await screenshooterGetFilenameForUri('file:///home/user/Pictures','Screenshot','png',true,{exists:async u=>u.endsWith('05.png')||u.endsWith('05-1.png')},now);
	assert.equal(name,'Screenshot_2026-01-02_03-04-05-2.png');
	const formats=screenshooterGetImageFormats([{name:'webp',writable:true},{name:'avif',writable:false}]);
	assert.deepEqual(formats.filter(f=>f.supported).map(f=>f.type),['png','jpeg','bmp','webp']);
	assert.equal(screenshooterImageFormatMatchExtension(formats[1],'file.JPG'),false);
	assert.equal(screenshooterImageFormatMatchExtension(formats[1],'file.jpeg'),true);
});
test('main CLI override does not persist CLI region/action and direct-file directory',async()=>{
	const lines=[],saved=[];
	const services={stdout:s=>lines.push(s),stderr:s=>lines.push(s),help(){},formats:[],readRc:async()=>({region:'1',action:'1',screenshot_dir:'file:///Pictures'}),writeRc:async rc=>saved.push(rc),defaultUri:'file:///Pictures',fileQueries:{queryDirectory:async()=>({exists:true,directory:true,writable:true,executable:true}),exists:async()=>false},commandlineUri:p=>'file://'+p,isDirectory:async()=>false,takeScreenshot:async(sd,immediate)=>{assert.equal(immediate,true);assert.equal(sd.region,2);assert.equal(sd.action,3);assert.equal(sd.pathIsDir,false);sd.finalizeCallback(true);},regionDialogShow:async sd=>sd.finalizeCallback(false)};
	assert.equal(await main(['-w','-f'],services),1);
	assert.match(lines.pop(),/Conflicting options/);
	assert.equal(await main(['-w','-c','-s','/tmp/file.png'],services),0);
	assert.equal(saved[0].region,'1');assert.equal(saved[0].action,'1');assert.equal(saved[0].screenshot_dir,'file:///Pictures');
});

test('extension replacement follows upstream last-dot rule',()=>{
	assert.equal(cbComboFileExtensionChanged('Screenshot.png','jpg'),'Screenshot.jpg');
	assert.equal(cbComboFileExtensionChanged('Screenshot','bmp'),'Screenshot.bmp');
	assert.equal(cbComboFileExtensionChanged('a.b.png','webp'),'a.b.webp');
});
test('capture dispatcher passes real region flags and cancels without capturing',async()=>{
	const calls=[],bytes=new Uint8Array([1,2,3]);
	const host={width:100,height:80,selectRegion:async()=>null,fullscreen:async m=>{calls.push(['full',m]);return bytes;},window:async(m,b)=>{calls.push(['window',m,b]);return bytes;},region:async(r,m)=>{calls.push(['region',r,m]);return bytes;},sleep:async ms=>calls.push(['sleep',ms])};
	assert.equal(await screenshooterCaptureScreenshot(Region.Fullscreen,0,false,true,host),bytes);
	assert.equal(await screenshooterCaptureScreenshot(Region.ActiveWindow,0,true,false,host),bytes);
	assert.equal(await screenshooterCaptureScreenshot(Region.Select,2,false,true,host),null);
	host.selectRegion=async()=>({x:90,y:70,width:20,height:30});
	assert.equal(await screenshooterCaptureScreenshot(Region.Select,2,false,true,host),bytes);
	assert.deepEqual(calls,[['full',false],['window',true,false],['sleep',2000],['region',{x:90,y:70,width:10,height:10},false]]);
});

test('active-window capture falls back to root and clips offscreen edges',()=>{
	const root={x:0,y:0,width:100,height:80};
	assert.deepEqual(activeCaptureRectangle(root,null),root);
	assert.deepEqual(activeCaptureRectangle(root,{x:-10,y:60,width:30,height:40}),{x:0,y:60,width:20,height:20});
	assert.deepEqual(activeCaptureRectangle(root,{x:120,y:0,width:10,height:10}),{x:120,y:0,width:0,height:10});
});
