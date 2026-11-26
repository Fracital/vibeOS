// Exact RGBA comparisons of the observed window bounds. No resize, mask, or tolerance.
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import sharp from 'sharp';
const root=process.argv[2],out=join(root,'diff');
await mkdir(out,{recursive:true});
const results=[];
for(const browser of ['chromium','firefox'])for(const scale of [1,2])for(const dialog of ['region','preferences']){
	const prefix=browser+'-'+scale+'x',pair=[];
	for(const [mode,dir] of [['wasm','wasm-ref-aefc3ef'],['native','native-candidate']]){
		const base=join(root,dir,prefix);
		let nodes;try{nodes=JSON.parse(await readFile(base+(dialog==='preferences'?'-preferences':'')+'-nodes.json','utf8'));}catch{break;}
		const node=nodes.filter(n=>n.cls.startsWith('vo-window')&&(mode==='wasm'?n.dataset.gtkProgram==='xfce4-screenshooter':n.dataset.appId==='native-screenshooter')&&n.text.startsWith(dialog==='preferences'?'Preferences':'Screenshot')).at(-1);
		if(!node)break;
		const {left,top,right,bottom}=node.rect;
		const rect={left:Math.round(left*scale),top:Math.round(top*scale),width:Math.round(right*scale)-Math.round(left*scale),height:Math.round(bottom*scale)-Math.round(top*scale)};
		const crop=sharp(base+'-'+dialog+'.png').extract(rect).ensureAlpha();
		await crop.clone().png().toFile(join(out,prefix+'-'+dialog+'-'+mode+'.png'));
		const {data,info}=await crop.raw().toBuffer({resolveWithObject:true});
		pair.push({data,info,rect});
	}
	if(pair.length!==2){console.log(prefix,dialog,'NO VALID PAIR');continue;}
	const [a,b]=pair,w=Math.min(a.info.width,b.info.width),h=Math.min(a.info.height,b.info.height);
	const width=Math.max(a.info.width,b.info.width),height=Math.max(a.info.height,b.info.height);
	const diff=Buffer.alloc(width*height*4);
	for(let i=0;i<diff.length;i+=4){diff[i]=255;diff[i+2]=255;diff[i+3]=255;}
	let different=0;
	for(let y=0;y<h;y++)for(let x=0;x<w;x++){
		let n=0;const ai=(y*a.info.width+x)*4,bi=(y*b.info.width+x)*4,di=(y*width+x)*4;
		for(let c=0;c<4;c++){const value=Math.abs(a.data[ai+c]-b.data[bi+c]);if(value)n++;if(c!==3)diff[di+c]=value;}
		if(n)different++;
	}
	const nonoverlap=a.info.width*a.info.height+b.info.width*b.info.height-2*w*h;
	const result={browser,scale,dialog,wasm_rect:a.rect,native_rect:b.rect,overlap_different:different,nonoverlap,different:different+nonoverlap,equal:different+nonoverlap===0};
	results.push(result);console.log(JSON.stringify(result));
	await sharp(diff,{raw:{width,height,channels:4}}).png().toFile(join(out,prefix+'-'+dialog+'-diff.png'));
}
await writeFile(join(out,'counts.json'),JSON.stringify(results,null,2)+'\n');
