export function checkLinearGradient(module,api,dpr){
 const width=101*dpr,height=87*dpr,bounds={x:0,y:0,width,height};
 const endpoints=[
  [0,87,0,0,0,0],
  [-50.5,0,50.5,0,-50.5,0],
  [0,43.5,0,-43.5,-50.5,-43.5],
  [3.125,7.75,34.25,52.875,-2.25,4.5],
  [55,8,2,70,.375,-1.125],
 ];
 const rgb=(r,g,b,a=1)=>[r/255,g/255,b/255,a];
 const gradients=[
  [{offset:2/87,rgba:rgb(237,235,233)},{offset:1,rgba:rgb(246,245,244)}],
  [{offset:0,rgba:rgb(246,245,244)},{offset:1/87,rgba:rgb(248,248,247)}],
  [{offset:.125,rgba:[.19,.31,.87,.3]},{offset:.45,rgba:[.82,.23,.18,.77]},{offset:.45,rgba:[.13,.45,.62,1]},{offset:.86,rgba:[.87,.49,.14,.12]}],
 ];
 const out=module._malloc(width*height*4),p=module._malloc(48),s=module._malloc(5*8*4);
 let checks=0,pixels=0;
 try{
  for(const values of endpoints)for(const stops of gradients)for(const [extendIndex,extend] of ['none','repeat','reflect','pad'].entries()){
   new Float64Array(module.HEAPU8.buffer,p,6).set(values);
   new Float64Array(module.HEAPU8.buffer,s,stops.length*5).set(stops.flatMap(v=>[v.offset,...v.rgba]));
   const matrix={xx:1/dpr,yx:0,xy:0,yy:1/dpr,x0:values[4],y0:values[5]};
   const src=api.linearGradientSource(values.slice(0,2),values.slice(2,4),stops,matrix,bounds,extend);
   if(!module.ccall('vgtk_test_linear_gradient','number',Array(8).fill('number'),[width,height,dpr,extendIndex,stops.length,p,s,out]))throw Error('Gradient oracle failure');
   const actual=module.HEAP32.subarray(out/4,out/4+width*height);
   for(let i=0;i<actual.length;i++){
    const expected=src.word(i),word=actual[i]>>>0;
    if(word!==expected)throw Error(JSON.stringify({dpr,values,stops,extend,x:i%width,y:Math.floor(i/width),actual:expected.toString(16),expected:word.toString(16)}));
   }
   checks++;pixels+=width*height;
  }
 }finally{[out,p,s].forEach(v=>module._free(v));}
 return {checks,pixels};
}
