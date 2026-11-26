// GNU Readline 8.2, display.c: single-row update_line, puts_face,
// _rl_move_cursor_relative and rl_redisplay. Wrapped and wide rows use
// a full repaint; the short single-column path preserves termcap bytes.
export const DISPLAY = String.raw`
    const displayPrompt = prompt => prompt.replace(/\x1b\[[0-9;?]*[A-Za-z]/g,"");
    const displayCols = (text,start=0) => cols(Array.from(text),start);
    const makeDisplay = (prompt=this.prompt, mark=null, point=this.cursor) => {
      const prefix=displayPrompt(prompt), start=displayCols(prefix);
      const cs=chars(), text=visible(this.buffer,start);
      const begin=mark?Math.max(0,Math.min(cs.length,mark[0])):0;
      const end=mark?Math.max(begin,Math.min(cs.length,mark[1])):0;
      const before=visible(cs.slice(0,begin).join(""),start);
      const marked=visible(cs.slice(begin,end).join(""),start+displayCols(before,start));
      const after=visible(cs.slice(end).join(""),start+displayCols(before+marked,start));
      const cells=Array.from(prefix+text);
      const faces=cells.map((_,i)=>!!mark&&i>=Array.from(prefix+before).length&&i<Array.from(prefix+before+marked).length);
      return {prompt,cells,faces,point:start+cols(cs.slice(0,point),start),
        width:start+displayCols(text,start), raw:prompt+before+(marked?"\x1b[7m"+marked+"\x1b[27m":"")+after};
    };
    const puts_face = (line,from,to) => {
      let out="", face=false;
      for(let i=from;i<to;i++){
        if(line.faces[i]!==face){face=line.faces[i];out+=face?"\x1b[7m":"\x1b[27m";}
        out+=line.cells[i];
      }
      if(face)out+="\x1b[27m";
      return out;
    };
    const _rl_move_cursor_relative = (current,next) => {
      if(current===next)return "";
      if(next===0||next+1<current-next)return "\r"+forward(next);
      return next>current?forward(next-current):back(current-next);
    };
    const update_line = (old,line) => {
      let first=0,oe=old.cells.length,ne=line.cells.length;
      const same=(a,b)=>old.cells[a]===line.cells[b]&&old.faces[a]===line.faces[b];
      while(first<oe&&first<ne&&same(first,first))first++;
      let current=old.point, out="";
      const move=p=>{out+=_rl_move_cursor_relative(current,p);current=p;};
      if(first===oe&&first===ne){move(line.point);return out;}
      let ols=oe-1,nls=ne-1,wsatend=true;
      while(ols>first&&nls>first&&same(ols,nls)){
        if(old.cells[ols]===" ")wsatend=false;
        ols--;nls--;
      }
      if(wsatend){ols=oe;nls=ne;}
      else if(!same(ols,nls)){if(ols<oe)ols++;if(nls<ne)nls++;}
      const diff=nls-ols, count=ne-first;
      move(first);
      if(diff>0){
        if(ols<oe){out+="\x1b["+diff+"@"+puts_face(line,first,nls);current+=nls-first;}
        else{out+=puts_face(line,first,ne);current+=count;}
      }else if(2*count>=-diff){
        if(diff)out+="\x1b["+(-diff)+"P";
        if(nls>first){out+=puts_face(line,first,nls);current+=nls-first;}
      }else{
        out+=puts_face(line,first,ne);current+=count;
        if(oe>ne)out+="\x1b[K";
      }
      move(line.point);
      return out;
    };
    const resetDisplay = () => {this.displayState=makeDisplay();};
    const rl_redisplay = (prompt=this.prompt, mark=null, point=this.cursor, quick=false) => {
      const line=makeDisplay(prompt,mark,point);
      const old=this.displayState||line, columns=this.completionCols?.()||80;
      const simple=old.width===old.cells.length&&line.width===line.cells.length&&
        old.width<columns&&line.width<columns&&
        (old.prompt===line.prompt||(!old.prompt.includes("\x1b")&&!line.prompt.includes("\x1b")));
      if(simple&&quick)echo("\r"+line.raw+(old.width>line.width?"\x1b[K":"")+back(line.width-line.point));
      else if(simple)echo(update_line(old,line));
      else{
        const oldRow=Math.floor(old.point/columns), newRow=Math.floor(line.point/columns), endRow=Math.floor(line.width/columns);
        echo("\r"+(oldRow?"\x1b["+oldRow+"A":"")+"\x1b[J"+line.raw+
          (line.width!==line.point?"\r"+(endRow>newRow?"\x1b["+(endRow-newRow)+"A":"")+forward(line.point%columns):""));
      }
      this.displayState=line;
    };
    if(!this.displayState)resetDisplay();
`;
