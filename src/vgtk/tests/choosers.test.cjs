const {test}=require('node:test');
const assert=require('node:assert/strict');
const {guestPath,listGuestDirectory,readFontFaces,GuestFontService}=require('../../../.parity/vgtk-tests/platform/choosers.js');

test('guest path normalization and directory filtering',async()=>{
	assert.equal(guestPath('/home/user/../user/./a'),'/home/user/a');
	assert.throws(()=>guestPath('relative'));
	const fs={readDir:async()=>['.hidden','foo','folder','..','bad/name','gone'],stat:async path=>{
		if(path.endsWith('/gone'))throw Error('ENOENT');
		return {size:0,mtime:0,directory:path.endsWith('/folder')};
	}};
	assert.deepEqual((await listGuestDirectory(fs,'/home/user')).map(f=>f.name),['folder','foo']);
	assert.deepEqual((await listGuestDirectory(fs,'/home/user',{foldersOnly:true})).map(f=>f.name),['folder']);
});
function fontFixture(){
	const strings=['Guest Family','Bold','Guest Family Bold'];
	const encoded=strings.map(s=>Buffer.from(s,'utf16le').swap16());
	const namesLength=6+36+encoded.reduce((s,b)=>s+b.length,0);
	const nameAt=44,osAt=nameAt+namesLength;
	const b=Buffer.alloc(osAt+6);
	b.writeUInt32BE(0x10000,0);b.writeUInt16BE(2,4);
	b.write('name',12);b.writeUInt32BE(nameAt,20);b.writeUInt32BE(namesLength,24);
	b.write('OS/2',28);b.writeUInt32BE(osAt,36);b.writeUInt32BE(6,40);
	b.writeUInt16BE(3,nameAt+2);b.writeUInt16BE(42,nameAt+4);
	let pos=0;
	for(let i=0;i<3;i++){
		const row=nameAt+6+i*12;
		b.writeUInt16BE(3,row);b.writeUInt16BE(1,row+2);b.writeUInt16BE(0x409,row+4);
		b.writeUInt16BE([1,2,4][i],row+6);b.writeUInt16BE(encoded[i].length,row+8);b.writeUInt16BE(pos,row+10);
		encoded[i].copy(b,nameAt+42+pos);pos+=encoded[i].length;
	}
	b.writeUInt16BE(700,osAt+4);return b;
}
test('font catalogue uses SFNT metadata and guest file URL lease',async()=>{
	const bytes=fontFixture(),path='/guest/fonts/unrelated-filename.ttf';
	assert.deepEqual(readFontFaces(bytes,path),[{family:'Guest Family',face:{name:'Guest Family Bold',style:'Bold',weight:700,path,spacing:0}}]);
	assert.deepEqual(readFontFaces(new Uint8Array(3),path),[]);
	const fs={readDir:async()=>['unrelated-filename.ttf'],stat:async()=>({size:bytes.length,mtime:0,directory:false}),readFile:async()=>bytes,openUrl:async p=>({url:'blob:guest',releaseId:p})};
	const fonts=new GuestFontService(fs,['/guest/fonts']);
	assert.equal((await fonts.list())[0].name,'Guest Family');
	assert.deepEqual(await fonts.load('Guest Family Bold'),{url:'blob:guest',releaseId:path});
	assert.equal(await fonts.load('Host Font'),undefined);
});
