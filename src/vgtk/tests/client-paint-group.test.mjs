export function checkClientPaintGroup(module,api,dpr){
 const width=47*dpr,height=39*dpr,bytes=width*height*4;
 let checks=0,pixels=0;
 const rect=(x,y,width,height)=>({x:x*dpr,y:y*dpr,width:width*dpr,height:height*dpr});
 const raster=(r,seed,clip)=>{
  const stride=r.width*4+8,pixels=new Uint8Array(stride*r.height);
  for(let y=0;y<r.height;y++)for(let x=0;x<r.width;x++){
   const a=(x*37+y*51+seed)%256,p=y*stride+x*4;
   pixels.set([Math.floor(a*.21),Math.floor(a*.73),Math.floor(a*.49),a],p);
  }
  return {kind:'raster',rect:r,pixels,stride,clip};
 };
 const group=new api.ClientPaintGroup(width,height);
 for(let seed=0;seed<32;seed++){
  const layers=[
   {kind:'solid',rect:rect(0,0,47,39),rgba:[.91,.89,.87,seed%2?1:.3]},
   {kind:'solid',rect:rect(-3,7,35,32),rgba:[.15,.49,.78,.7]},
   raster(rect(2,-2,31,27),seed,rect(4,1,27,19)),
   raster(rect(22,22,30,23),seed+29,rect(20,20,26,18)),
   {kind:'solid',rect:rect(4,3,19,11),rgba:[.2,.31,.41,1],clip:rect(7,5,12,8)},
   raster(rect(40,1,11,28),seed+117),
  ];
  const rs=[],cs=[],rasterBytes=[];
  for(const l of layers){
   const r=l.rect,c=l.clip??r;
   rs.push(r.x,r.y,r.width,r.height,c.x,c.y,c.width,c.height,l.kind==='raster'?1:0,l.stride??0,rasterBytes.length);
   cs.push(...(l.rgba??[0,0,0,0]));
   if(l.kind==='raster')rasterBytes.push(...l.pixels);
  }
  const buffers=[new Int32Array(rs),new Float64Array(cs),new Uint8Array(rasterBytes),new Uint8Array(bytes)];
  const ptrs=buffers.map(v=>module._malloc(v.byteLength));
  try{
   buffers.forEach((v,i)=>module.HEAPU8.set(new Uint8Array(v.buffer),ptrs[i]));
   if(!module.ccall('vgtk_test_client_group','number',Array(7).fill('number'),[width,height,layers.length,...ptrs]))throw Error('client group oracle failed');
   group.compose(layers);
   const actual=group.readPixels(),expected=module.HEAPU8.subarray(ptrs[3],ptrs[3]+bytes);
   for(let i=0;i<bytes;i++)if(actual[i]!==expected[i])throw Error(JSON.stringify({seed,dpr,i,actual:actual[i],expected:expected[i]}));
   pixels+=width*height;checks++;
   // Opaque output has no presentation premultiplication loss.
   if(seed%2&&typeof document!=='undefined'){
    const canvas=document.createElement('canvas');
    group.present(canvas,dpr);
    const rgba=canvas.getContext('2d').getImageData(0,0,width,height).data;
    for(let i=0;i<bytes;i+=4)if(rgba[i]!==expected[i+2]||rgba[i+1]!==expected[i+1]||rgba[i+2]!==expected[i]||rgba[i+3]!==255)throw Error('client presentation mismatch');
    pixels+=width*height;checks++;
   }
  }finally{ptrs.forEach(p=>module._free(p));}
 }
 return {checks,pixels};
}
