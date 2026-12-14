"use strict";

// Online and downloaded books share a search session. Keep the result positions
// until the book closes, but only mount one group of excerpts at a time.
function createTextFinder({scan,scope,navigate,describe}) {
  const input=$("queryText"), list=$("matches"), status=$("findStatus");
  const stop=$("findStop"), more=$("findMore"), back=$("findBack"), panel=$("findText");
  const hits=[], per=40;
  let active=null, origin=null, selected=-1, group=0, generation=0;
  const jumps=document.createElement("div");
  jumps.id="findJumps";
  jumps.className="readerTools";
  jumps.setAttribute("role","group");
  jumps.setAttribute("aria-label","正文搜索定位");
  jumps.innerHTML=`<button id="restoreSearch" type="button" aria-label="回到搜索起点">回原处</button>
    <button id="prevMatch" type="button">上一处</button>
    <button id="showMatches" type="button"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h1m4 0h11M4 12h1m4 0h11M4 19h1m4 0h11"/></svg><span></span></button>
    <button id="nextMatch" type="button">下一处</button>
    <button id="hideMatches" type="button" aria-label="收起搜索栏">×</button>`;
  panel.after(jumps);
  const counter=$("showMatches"), previous=$("prevMatch"), next=$("nextMatch");
  const pages=document.createElement("div");
  pages.id="matchGroups";
  pages.innerHTML=`<button type="button" id="earlierMatches">上一组</button>
    <select id="matchGroup" aria-label="搜索结果范围"></select>
    <button type="button" id="laterMatches">下一组</button>`;
  list.after(pages);
  const ranges=$("matchGroup"), earlier=$("earlierMatches"), later=$("laterMatches");
  back.textContent="回到原处";
  stop.textContent="停止";
  const info=document.createElement("div");
  info.id="matchInfo";
  list.before(info);
  info.append(status,stop,back);
  more.textContent="继续查找";
  pages.append(more);
  input.setAttribute("aria-label","查找正文，忽略空白");
  input.placeholder="输入词句，忽略空白";
  list.setAttribute("aria-label","搜索结果");
  list.setAttribute("role","group");

  function syncControls(){
    const total=hits.length;
    if(selected<0)jumps.hidden=true;
    previous.disabled=selected<=0;
    next.disabled=selected+1>=total;
    const count=(selected+1)+" / "+total+(active?"+":"");
    counter.querySelector("span").textContent=count;
    counter.setAttribute("aria-label","查看搜索结果，"+count);
    back.hidden=!origin;
    pages.hidden=total<=per;
    earlier.disabled=group===0;
    const end=(group+1)*per>=total;
    more.hidden=!end || !active?.paused;
    later.hidden=!more.hidden;
    later.disabled=end;
    while(ranges.length<Math.ceil(total/per)){
      const n=ranges.length;
      ranges.add(new Option("",String(n)));
    }
    if(total){
      const last=ranges.length-1;
      ranges.options[last].textContent=(last*per+1)+" – "+total;
      ranges.selectedIndex=group;
    }
  }
  function reveal(entry){
    if(!entry || !panel.open || !list.clientHeight)return;
    entry.focus({preventScroll:true});
    list.scrollTop=Math.max(0,list.scrollTop+entry.getBoundingClientRect().top-list.getBoundingClientRect().top-
      Math.max(0,(list.clientHeight-entry.offsetHeight)/2));
  }
  new ResizeObserver(()=>{
    const current=list.querySelector("[aria-current]");
    if(current && document.activeElement===current)reveal(current);
  }).observe(list);
  function row(i){
    const hit=hits[i], entry=document.createElement("button");
    entry.className="resultButton";
    entry.type="button";
    if(i===selected)entry.setAttribute("aria-current","location");
    const label=document.createElement("span"), excerpt=document.createElement("span");
    label.className="meta";
    label.textContent=describe(hit.start);
    const ordinal=document.createElement("small");
    ordinal.textContent=String(i+1);
    const {excerptStart:start,excerptEnd:end}=hit;
    const chars=Array.from(hit.excerpt);
    if(Number.isInteger(start) && Number.isInteger(end) && start>=0 && end>start && end<=chars.length){
      const mark=document.createElement("mark");
      mark.textContent=chars.slice(start,end).join("");
      excerpt.append(chars.slice(0,start).join(""),mark,chars.slice(end).join(""));
    }else excerpt.textContent=hit.excerpt;
    entry.append(label,ordinal,excerpt);
    entry.onclick=()=>openHit(i);
    return entry;
  }
  function showGroup(n,focus=false){
    if(n<0 || n*per>=hits.length)return;
    group=n;
    list.replaceChildren();
    for(let i=n*per;i<Math.min((n+1)*per,hits.length);i++)list.append(row(i));
    list.scrollTop=0;
    syncControls();
    if(focus)reveal(list.querySelector("[aria-current]") || list.firstElementChild);
  }
  earlier.onclick=()=>showGroup(group-1,true);
  ranges.onchange=()=>showGroup(Number(ranges.value),true);
  later.onclick=()=>showGroup(group+1,true);
  function openHit(i){
    const hit=hits[i], session=generation;
    if(!hit || document.body.hasAttribute("aria-busy"))return;
    navigate(hit.start,hit,from=>{
      if(session!==generation)return;
      origin??=from;
      selected=i;
      showGroup(Math.floor(i/per));
      jumps.hidden=false;
      bookNavigator.locateMatch();
      panel.open=false;
      if(active?.paused && i+1===hits.length)void collect(active);
    });
  }
  previous.onclick=()=>openHit(selected-1);
  next.onclick=()=>openHit(selected+1);
  counter.onclick=()=>{
    if(selected<0)return;
    showGroup(Math.floor(selected/per));
    if(textTools.active())textTools.search();
    else {panel.open=true;panel.scrollIntoView({block:"start"});}
  };
  $("restoreSearch").onclick=()=>back.click();
  $("hideMatches").onclick=()=>{jumps.hidden=true;};
  back.onclick=()=>{
    if(!origin)return;
    const session=generation;
    navigate(origin,null,()=>{
      if(session!==generation)return;
      origin=null;
      selected=-1;
      list.querySelector("[aria-current]")?.removeAttribute("aria-current");
      syncControls();
      panel.open=false;
    });
  };
  panel.addEventListener("toggle",()=>{
    if(panel.open && selected>=0)reveal(list.querySelector("[aria-current]"));
  });

  function cancel(){
    if(active){
      active.controller.abort();
      void active.events.return();
      active=null;
    }
    stop.hidden=true;
    syncControls();
  }
  function resetResults(){
    generation++;
    selected=-1;
    group=0;
    list.replaceChildren();
    ranges.replaceChildren();
    hits.length=0;
    status.textContent="";
    cancel();
  }
  function reset(){
    origin=null;
    resetResults();
    $("textQuery").reset();
    panel.open=false;
  }
  function summary(search){
    return [search.scope,search.progress,"找到 "+hits.length+" 处"].filter(Boolean).join(" · ");
  }
  async function collect(search,advance=false){
    search.paused=false;
    stop.hidden=false;
    syncControls();
    const first=hits.length, until=first+200;
    try{
      while(active===search){
        const {value,done}=await search.events.next();
        if(active!==search)return;
        if(done){
          status.textContent=summary(search)+(hits.length?" · 已查完":" · 未找到匹配的文字");
          cancel();
          return;
        }
        if(value.progress!=null)search.progress=value.progress;
        if(value.hit){
          const index=hits.push(value.hit)-1;
          if(advance && index===first)showGroup(Math.floor(first/per),true);
          else if(index>=group*per && index<(group+1)*per)list.append(row(index));
          syncControls();
        }
        status.textContent=summary(search);
        if(hits.length===until){
          search.paused=true;
          stop.hidden=true;
          syncControls();
          return;
        }
      }
    }catch(error){
      if(active!==search)return;
      status.textContent=summary(search)+" · "+error.message;
      cancel();
    }
  }
  $("textQuery").onsubmit=event=>{
    event.preventDefault();
    resetResults();
    const where=scope(),query=input.value.trim();
    if(!where)return;
    const size=Array.from(query.replace(/\p{White_Space}/gu,"")).length;
    if(!size || size>200){
      status.textContent="请输入 1 到 200 个非空白字符。";
      return;
    }
    input.blur();
    const controller=new AbortController();
    active={controller,events:scan(query,controller.signal),scope:where,progress:""};
    status.textContent=where+" · 正在查找…";
    void collect(active);
  };
  input.oninput=resetResults;
  stop.onclick=()=>{
    if(active)status.textContent=summary(active)+" · 已停止查找";
    cancel();
  };
  more.onclick=()=>{if(active?.paused)void collect(active,true);};
  reset();
  return {reset};
}
