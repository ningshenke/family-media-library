"use strict";

// Freeze the starting character from the native selection. Browse the original
// text in a separate scroll area so extending a note never turns the book.
function mountExcerptPicker(){
  const modal=document.createElement("dialog");
  modal.id="excerptPicker";
  modal.setAttribute("aria-labelledby","excerptTitle");
  modal.innerHTML=`<div class="excerptHeading">
    <h2 id="excerptTitle">跨屏摘录</h2>
    <button type="button" id="excerptCancel">取消</button>
    <small>起点已固定。向下滚动，点选原文的最后一个字。</small>
  </div>
  <div id="excerptScroll" tabindex="0" aria-label="可续选的原文" autofocus>
    <div id="excerptWords"><mark></mark><span></span></div>
    <button type="button" id="excerptMore">继续加载</button>
    <div id="excerptStatus" role="status"></div>
  </div>
  <div class="excerptAdjust">
    <button type="button" id="excerptLess" aria-label="少选一个字">−</button>
    <button type="button" id="excerptEnd" title="回到选区末尾"><output></output> · 看末尾</button>
    <button type="button" id="excerptPlus" aria-label="多选一个字">＋</button>
    <button type="button" id="excerptThrough">选到屏末</button>
  </div>
  <div class="excerptCommit">
    <button type="button" id="excerptHighlight">高亮</button>
    <button type="button" id="excerptNote" class="primary">写笔记</button>
  </div>`;
  document.body.append(modal);
  const el=id=>modal.querySelector("#excerpt"+id);
  const area=el("Scroll"),words=el("Words"),more=el("More"),status=el("Status");
  const chosen=words.firstElementChild, rest=words.lastElementChild;
  const less=el("Less"),plus=el("Plus"),count=modal.querySelector("output");
  const segmenter=typeof Intl.Segmenter==="function" ? new Intl.Segmenter(undefined,{granularity:"grapheme"}) : null;
  const limit=4096, pages=13;
  let active;
  function close(){
    active?.abort.abort();
    active=null;
    if(modal.open)modal.close();
    chosen.textContent=rest.textContent=status.textContent=count.textContent="";
  }
  modal.addEventListener("close",()=>{if(!modal.open)close();});
  el("Cancel").onclick=close;
  function current(s){
    if(!s || s!==active || !modal.open)return false;
    if(s.source.valid())return true;
    close();
    return false;
  }
  function show(s){
    chosen.textContent=s.chars.slice(0,s.length).join("");
    rest.textContent=s.chars.slice(s.length).join("");
    count.textContent=s.length+" 字";
    less.disabled=s.length<=s.edges[0];
    plus.disabled=s.length===s.chars.length && (s.loading || !!s.stop);
    more.hidden=!!s.stop;
    more.disabled=s.loading;
    more.textContent=s.loading?"正在加载…":s.failed?"重试加载":"继续加载";
    status.textContent=s.stop || (s.failed?"后文暂时无法读取。仍可保存已选原文。":"");
  }
  function append(s,page,offset,raw){
    const chars=Array.from(raw).slice(offset,offset+limit-s.chars.length);
    if(!chars.length){s.stop="此处没有可接续的文字";return;}
    s.parts.push({page,offset,chars});
    s.chars.push(...chars);
    // Display and step by grapheme, but keep every saved coordinate in
    // Unicode scalars, including emoji and supplementary Chinese characters.
    s.edges=[];
    if(segmenter){
      let n=0;
      for(const {segment} of segmenter.segment(s.chars.join(""))){
        n+=Array.from(segment).length;
        s.edges.push(n);
      }
    }else s.edges=s.chars.map((_,i)=>i+1);
    s.stop=s.chars.length>=limit?"单条最多 4096 字":
      s.parts.length>=pages?"已到本次可选范围末尾":s.source.boundary(page+1);
  }
  function reveal(){
    if(!active)return;
    const bottom=chosen.getBoundingClientRect().bottom;
    const box=area.getBoundingClientRect();
    if(bottom>box.bottom-18 || bottom<box.top+40)area.scrollTop+=bottom-box.top-area.clientHeight*.6;
  }
  function setEnd(s,n,follow=false){
    s.length=n;
    show(s);
    if(follow)reveal();
  }
  async function load(s,extend=false){
    if(!current(s) || s.loading || s.stop)return;
    s.loading=true;s.failed=false;
    show(s);
    const page=s.parts.at(-1).page+1, previous=s.length;
    try{
      const raw=await s.source.read(page,s.abort.signal);
      if(!current(s))return;
      append(s,page,0,raw);
    }catch{
      if(!current(s))return;
      s.failed=true;
    }
    s.loading=false;
    const next=extend && previous===s.length && s.edges.find(n=>n>previous);
    if(next)setEnd(s,next,true);
    else show(s);
    checkTail();
  }
  function checkTail(){
    const s=active;
    if(!s || s.loading || s.failed || s.stop)return;
    if(area.scrollHeight-area.scrollTop-area.clientHeight<area.clientHeight*.6)load(s);
  }
  area.onscroll=checkTail;
  new ResizeObserver(checkTail).observe(area);
  more.onclick=()=>load(active);
  el("End").onclick=reveal;
  el("Through").onclick=()=>{
    const s=active;
    if(!current(s))return;
    const next=firstReadingLine(words,area.getBoundingClientRect().bottom-1);
    let n=s.chars.length;
    if(next){
      const prefix=document.createRange();
      prefix.selectNodeContents(words);
      prefix.setEnd(next.startContainer,next.startOffset);
      n=Array.from(prefix.toString()).length;
    }
    const end=s.edges.findLast(edge=>edge<=n);
    if(end)setEnd(s,end);
  };
  less.onclick=()=>{
    const s=active;
    if(current(s))setEnd(s,s.edges.findLast(n=>n<s.length) || s.edges[0],true);
  };
  plus.onclick=()=>{
    const s=active;
    if(!current(s))return;
    const next=s.edges.find(n=>n>s.length);
    if(next)setEnd(s,next,true);
    else load(s,true);
  };
  // A browser caret denotes the gap before or after a glyph. Resolve the
  // glyph actually under the finger, including either half of an emoji.
  words.onclick=event=>{
    const s=active;
    if(!current(s))return;
    const x=event.clientX,y=event.clientY;
    const caret=document.caretPositionFromPoint?.(x,y) || document.caretRangeFromPoint?.(x,y);
    const node=caret?.offsetNode || caret?.startContainer;
    if(!node || node.nodeType!==Node.TEXT_NODE || !words.contains(node))return;
    const at=caret.offset ?? caret.startOffset;
    const probe=document.createRange();
    for(const i of [at,at-1]){
      if(i<0 || i>=node.length)continue;
      probe.setStart(node,i);probe.setEnd(node,i+1);
      const r=probe.getBoundingClientRect();
      if(x<r.left || x>r.right || y<r.top-6 || y>r.bottom+6)continue;
      const index=(rest.contains(node)?s.length:0)+Array.from(node.data.slice(0,i+1)).length;
      const end=s.edges.find(n=>n>=index);
      if(end)setEnd(s,end);
      break;
    }
  };
  function apply(write){
    const s=active;
    if(!current(s) || document.body.hasAttribute("aria-busy"))return;
    const parts=[];
    let left=s.length;
    for(const {page,offset,chars} of s.parts){
      if(!left)break;
      const length=Math.min(left,chars.length);
      parts.push({page,offset,endOffset:offset+length,quote:chars.slice(0,length).join("")});
      left-=length;
    }
    if(left || !parts.length)return;
    const {page,offset}=parts[0];
    const item={page,offset,endOffset:offset+s.length,quote:chosen.textContent};
    if(parts.length>1)item.parts=parts;
    close();
    if(write)s.hooks.write(item);
    else s.hooks.highlight(item);
  }
  el("Highlight").onclick=()=>apply(false);
  el("Note").onclick=()=>apply(true);

  function open(item,hooks){
    close();
    const source=bookNavigator.excerptSource(item.page);
    if(!source)return false;
    const s={source,hooks,abort:new AbortController(),parts:[],chars:[],length:item.endOffset-item.offset};
    if(s.length<=0 || s.length>limit)return false;
    for(const part of item.parts || [item]){
      const raw=source.displayed(part.page);
      if(!raw || s.stop || part.page!==item.page+s.parts.length)return false;
      append(s,part.page,part.offset,raw);
    }
    if(s.chars.slice(0,s.length).join("")!==item.quote)return false;
    active=s;
    const type=getComputedStyle(document.getElementById("text"));
    words.style.fontFamily=type.fontFamily;
    words.style.fontSize=type.fontSize;
    words.style.lineHeight=type.lineHeight;
    show(s);
    modal.showModal();
    area.scrollTop=0;
    reveal();
    checkTail();
    return true;
  }
  return {open,close};
}
