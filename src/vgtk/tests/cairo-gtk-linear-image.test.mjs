export function checkGtkLinearImage(module,api,dpr){
 let checks=0,pixels=0;
 const values=[
 'linear-gradient(to top, rgb(237,235,233) 2px, rgb(246,245,244))',
 'linear-gradient(to top, rgb(246,245,244), rgb(248,248,247) 1px)',
 'linear-gradient(rgb(246,245,244), rgb(246,245,244))',
 'linear-gradient(33deg, rgba(19,53,77,.3) 12%, rgb(75,135,222), rgba(41,72,12,.7) 88%)',
 'linear-gradient(to bottom right, #c7f3aa 4px, #ff00a5 23%, #abc)',
 'repeating-linear-gradient(to left, #123 2px, #abc 17px, #def 30px)',
 'linear-gradient(270deg, #111 60%, #fff 30%, #abc)',
 ];
 for(const [width,height] of [[101,87],[105,29],[88,32]])for(const css of values){
  const image=api.parseGtkLinearImage(css);if(!image)throw Error('Parse '+css);
  const w=width*dpr,h=height*dpr,bounds={x:0,y:0,width:w,height:h};
  const src=api.gtkLinearImageSource(image,{x:0,y:0,width,height},dpr,bounds);
  const direction=image.direction,angle=typeof direction==='number'?direction:({'to top':0,'to right':90,'to bottom':180,'to left':270}[direction]??(180*Math.atan2(direction.includes('top')?-width:width,direction.includes('left')?-height:height)/Math.PI+90));
  const out=module._malloc(w*h*4),data=module._malloc(image.stops.length*48);
  try{
   new Float64Array(module.HEAPU8.buffer,data,image.stops.length*6).set(image.stops.flatMap(s=>[s.position===undefined?0:s.position.unit==='px'?1:2,s.position?.value??0,...s.color]));
   if(!module.ccall('vgtk_test_gtk_linear_image','number',Array(8).fill('number'),[w,h,dpr,angle,+image.repeating,image.stops.length,data,out]))throw Error('GTK image oracle');
   const actual=new Uint32Array(module.HEAPU8.buffer,out,w*h);
   for(let i=0;i<actual.length;i++)if(actual[i]!==src.word(i))throw Error(JSON.stringify({css,dpr,width,height,x:i%w,y:Math.floor(i/w),expected:actual[i].toString(16),actual:src.word(i).toString(16)}));
   checks++;pixels+=w*h;
  }finally{module._free(data);module._free(out);}
 }
 return {checks,pixels};
}
