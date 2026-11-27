export function checkGtkShadow(module,api,color,dpr){
 const bg=[246/255,245/255,244/255,1];
 const black=[0,0,0,.07],blue=[.15,.32,.87,.42];
 let checks=0,pixels=0;
 for(const [width,height] of [[104,87],[105,34],[88,32]])for(const [index,shadow] of [
 {x:0,y:1,radius:2,spread:0,color:black},
 {x:0,y:1,radius:0,spread:0,color:black},
 {x:1,y:-1,radius:3,spread:0,color:blue},
 {x:-1,y:2,radius:2,spread:1,color:blue},
 ].entries()){
  const box={x:12,y:12,width,height,corners:[[5,5],[5,5],[5,5],[5,5]]};
  const w=(width+24)*dpr,h=(height+24)*dpr;
  const out=module._malloc(w*h*4),data=module._malloc(24*8);
  try{
   new Float64Array(module.HEAPU8.buffer,data,24).set([box.x,box.y,width,height,...box.corners.flat(),shadow.x,shadow.y,shadow.radius,shadow.spread,...shadow.color,...bg]);
   if(!module.ccall('vgtk_test_gtk_outset','number',Array(5).fill('number'),[w,h,dpr,data,out]))throw Error('GTK shadow oracle');
   const expected=new Uint32Array(module.HEAPU8.buffer,out,w*h),actual=new Uint32Array(w*h);actual.fill(color.cairoSolidArgb32(...bg));
   api.gtkOutsetShadowOver(actual,w,h,dpr,box,shadow);
   let differences=0;const sample=[];
   for(let i=0;i<actual.length;i++)if(actual[i]!==expected[i]){differences++;if(sample.length<8)sample.push({x:i%w,y:Math.floor(i/w),expected:expected[i].toString(16),actual:actual[i].toString(16)});}
   if(differences)throw Error(JSON.stringify({dpr,width,height,index,differences,sample}));
   checks++;pixels+=w*h;
  }finally{module._free(data);module._free(out);}
 }
 return {checks,pixels};
}
