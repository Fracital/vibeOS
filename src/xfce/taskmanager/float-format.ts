// printf's round-to-nearest-even for gfloat values at 0 or 2 decimals.
export function roundedFloat(value:number,precision:boolean):string {
  const scale=precision?100:1;
  const f=Math.fround(value);
  const scaled=Math.abs(f)*scale;
  const floor=Math.floor(scaled),fraction=scaled-floor;
  const rounded=floor+(fraction>0.5||(fraction===0.5&&floor%2===1)?1:0);
  return (f<0||Object.is(f,-0)?'-':'')+(rounded/scale).toFixed(precision?2:0);
}
export function floatPercent(used:number,total:number):number {
  return total===0?0:Math.fround(Math.fround(Math.fround(used)*100)/Math.fround(total));
}
