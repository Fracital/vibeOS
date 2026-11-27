// process-window.c: view_stuck callbacks. The adjustment is the real
// GtkScrolledWindow adjustment, not a separate DOM scroll position.
export class ScrollStick {
  private stuck=true;
  get isStuck(){return this.stuck;}
  adjustmentChanged(value:number):number {
    if(this.stuck)return 0;
    if(value===0)this.stuck=true;
    return value;
  }
  input(verticalDelta?:number):void {
    if(verticalDelta===undefined||verticalDelta>0)this.stuck=false;
  }
  cursorChanged(cursor:readonly number[]|undefined,end:readonly number[]|undefined):void{
    if(!cursor||!end)return;
    for(let i=0;i<Math.min(cursor.length,end.length);i++){
      if(cursor[i]<end[i])return;
      if(cursor[i]>end[i]){this.stuck=false;return;}
    }
    if(cursor.length>=end.length)this.stuck=false;
  }
}
