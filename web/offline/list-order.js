"use strict";

// Positions refer to the visible sequence of one checked server revision.
// Keep a local draft until Save. Undo stores only one inverse per gesture.
function mountReadingOrder(fields,{name,titles,start,anchor=start},control,element,save,error,dialog){
  const root=element("section","","runArrange");
  const heading=element("strong",name),hint=element("p","拖动左侧手柄，或点书名后输入目标序号。");
  const tools=element("div","","arrangeTools");
  const query=element("input","");
  query.type="search";query.placeholder="书名或序号";query.setAttribute("aria-label","查找书名或序号");
  const find=control("查找",search),undo=control("撤销",revert);
  tools.append(query,find,undo);
  const rows=element("ol","","arrangeRows");
  rows.setAttribute("aria-label","清单中的读物");
  const status=element("p","","arrangeStatus");
  status.setAttribute("role","status");
  const actions=element("div","","arrangeActions");
  const position=element("input","");
  position.type="number";position.min=1;position.inputMode="numeric";
  position.setAttribute("aria-label","目标序号");
  const go=control("移动",relocate,"quiet arrangeMove");
  const drop=control("移出",exclude,"quiet arrangeDrop");
  actions.append(element("span","目标序号"),position,go,drop);
  root.append(heading,hint,tools,rows,status,actions);
  fields.append(root);
  const order=titles.map((_,i)=>i),history=[];
  let at=start,drag=null;
  const target=()=>"第 "+(at+1)+" / "+order.length+" 项";
  function repaint(focus=""){
    const from=Math.floor(at/50)*50,end=Math.min(order.length,from+50);
    rows.replaceChildren();
    rows.start=from+1;
    const page=(text,i)=>{
      const line=element("li","","arrangePage");
      line.append(control(text,()=>{at=i;repaint("title");}));
      rows.append(line);
    };
    if(from)page("前 50 项",from-1);
    for(let i=from;i<end;i++){
      const id=order[i],title=titles[id];
      const row=element("li","","arrangeRow");
      row.dataset.index=i;
      const select=control("",()=>{at=i;repaint("title");},"quiet arrangeTitle");
      select.append(element("span",String(i+1)),element("strong",title));
      if(id===anchor)select.append(element("small","续读"));
      select.setAttribute("aria-pressed",i===at);
      select.title=title;
      const grip=control("⠿",()=>{},"quiet arrangeGrip");
      grip.setAttribute("aria-label","拖动或按上下键移动第 "+(i+1)+" 项 "+title);
      grip.onpointerdown=e=>begin(e,i);
      grip.onkeydown=e=>{
        if(e.key!=="ArrowUp" && e.key!=="ArrowDown")return;
        e.preventDefault();
        const to=i+(e.key==="ArrowUp"?-1:1);
        if(to>=0 && to<order.length)move(i,to,"grip");
      };
      row.append(grip,select);rows.append(row);
    }
    if(end<order.length)page("后 "+Math.min(50,order.length-end)+" 项",end);
    const current=rows.querySelector('[aria-pressed="true"]');
    if(focus) (focus==="grip"?current.previousElementSibling:current).focus({preventScroll:true});
    current.scrollIntoView({block:"nearest"});
    const removed=titles.length-order.length;
    status.textContent=target()+(removed?" · 待移出 "+removed+" 项":"");
    position.max=order.length;position.value=at+1;
    drop.disabled=order.length===1;
    drop.title=drop.disabled?"至少保留一本读物":"只从清单移出，保留原件和阅读记录";
    undo.disabled=!history.length;
    save.disabled=order.length===titles.length && order.every((n,i)=>n===i);
    error.textContent="";
  }
  function move(from,to,focus){
    if(from!==to){
      const [id]=order.splice(from,1);
      order.splice(to,0,id);
      history.push({id,from,to});
    }
    at=to;repaint(focus);
  }
  function relocate(){
    const to=position.valueAsNumber;
    if(!Number.isInteger(to) || to<1 || to>order.length){
      status.textContent="请输入 1 到 "+order.length+" 的序号。";position.focus();return;
    }
    move(at,to-1,"title");
  }
  function exclude(){
    if(order.length===1)return;
    const [id]=order.splice(at,1);
    history.push({id,from:at});
    at=Math.min(at,order.length-1);repaint("title");
    status.textContent+="，保存后生效。";
  }
  function revert(){
    if(!history.length)return;
    const {id,from,to}=history.pop();
    if(to!=null)order.splice(to,1);
    order.splice(from,0,id);at=from;repaint("title");
  }
  function search(){
    const q=query.value.trim().toLocaleLowerCase();
    if(!q){query.focus();return;}
    const n=Number(q);
    if(Number.isInteger(n) && n>0 && n<=order.length)at=n-1;
    else{
      const matches=id=>titles[id].toLocaleLowerCase().includes(q);
      let i=order.findIndex((id,i)=>i>at && matches(id));
      if(i<0)i=order.findIndex(matches);
      if(i<0){status.textContent="没有匹配的读物。";return;}
      at=i;
    }
    repaint();
  }
  for(const [input,confirm] of [[position,relocate],[query,search]]){
    input.onkeydown=e=>{if(e.key==="Enter" && !e.isComposing){e.preventDefault();confirm();}};
  }
  function begin(e,from){
    if(drag || !e.isPrimary || e.button!==0)return;
    const grip=e.currentTarget,pointer=e.pointerId,origin=grip.parentElement;
    const lines=[...rows.querySelectorAll(".arrangeRow")];
    const first=Number(lines[0].dataset.index);
    let y=e.clientY,to=from,hover=origin,frame;
    const update=()=>{
      if(!root.isConnected || !dialog.open || fields.inert){finish(false);return;}
      const box=rows.getBoundingClientRect();
      const speed=y<box.top+26?-7:y>box.bottom-26?7:0;
      if(speed)rows.scrollTop+=speed;
      const size=origin.getBoundingClientRect().height;
      const offset=y-lines[0].getBoundingClientRect().top;
      const index=Math.max(0,Math.min(lines.length-1,Math.floor(offset/size)));
      if(to!==first+index){
        hover.removeAttribute("data-drop");hover=lines[index];to=first+index;
        if(to!==from)hover.dataset.drop=to>from?"after":"before";
        status.textContent="第 "+(from+1)+" 项 → 第 "+(to+1)+" 项";
      }
      frame=requestAnimationFrame(update);
    };
    const finish=commit=>{
      if(drag!==grip)return;
      drag=null;cancelAnimationFrame(frame);
      grip.onpointermove=grip.onpointerup=grip.onpointercancel=grip.onlostpointercapture=null;
      origin.classList.remove("lifting");hover.removeAttribute("data-drop");
      if(commit)move(from,to,"grip");
      else status.textContent=target();
    };
    grip.setPointerCapture(pointer);drag=grip;
    origin.classList.add("lifting");
    grip.onpointermove=ev=>{if(ev.pointerId===pointer)y=ev.clientY;};
    grip.onpointerup=ev=>{
      if(ev.pointerId!==pointer)return;
      y=ev.clientY;cancelAnimationFrame(frame);update();finish(true);
    };
    grip.onlostpointercapture=grip.onpointercancel=()=>finish(false);
    update();
  }
  repaint();
  return ()=>order.slice();
}
