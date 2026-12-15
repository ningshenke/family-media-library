"use strict";

// Only the active article owns selection, notes, narration and progress.
// Keep one neighbouring page on either side. The upper slot has a stable
// height, so the visible text doesn't move when a slow response arrives.
function mountTextFlow({run,go,peek,finish,continued}){
  const article=document.getElementById("text");
  const toggle=document.getElementById("scrollReading");
  const key="reader.text.scrollThrough";
  let source=null;
  function slot(back){
    const box=document.createElement("section");
    const jump=document.createElement("button");
    const preview=document.createElement("article");
    box.id=back?"flowBefore":"readingFlow";
    box.hidden=preview.hidden=true;
    jump.id=back?"flowReturn":"flowJump";
    jump.type="button";
    preview.id=back?"flowPrevious":"flowText";
    preview.setAttribute("aria-hidden","true");
    if(back){
      const crop=document.createElement("div");
      crop.append(preview);
      box.append(crop,jump);
      article.before(box);
    }else{
      box.append(jump,preview);
      article.after(box);
    }
    const side={box,jump,preview,back,item:null};
    jump.onclick=()=>{
      const item=side.item;
      if(item?.phase==="retry"){
        item.pending=false;
        load(item);
      }
      else if(item)activate(item,true);
    };
    return side;
  }
  const before=slot(true),after=slot(false);
  const observer=new IntersectionObserver(entries=>{
    for(const entry of entries){
      const item=(entry.target===before.box?before:after).item;
      if(entry.isIntersecting && item?.phase==="waiting")load(item);
    }
  },{rootMargin:"100% 0px"});
  function clear(){
    observer.disconnect();
    for(const side of [before,after]){
      side.item?.request.abort();
      side.item=null;
      side.box.hidden=side.preview.hidden=true;
      side.box.classList.remove("boundary","chapterOpening");
      side.preview.replaceChildren();
      side.jump.textContent=side.jump.title="";
      side.jump.disabled=true;
    }
  }
  function reset(){
    clear();
    source=null;
  }
  function prepare(side,page,boundary,known){
    const {box,back,jump}=side;
    if(page<0)return;
    box.hidden=false;
    if(boundary){
      box.classList.add("boundary");
      jump.textContent=boundary;
      return;
    }
    const item={side,page,phase:"waiting",request:new AbortController()};
    side.item=item;
    jump.textContent=back?"上一页":"下一页";
    if(known?.page===page)show(item,known);
    else observer.observe(box);
  }
  function display(known){
    clear();
    if(!source)return;
    const {page,start,end,heading}=source;
    if(toggle.checked)prepare(before,page-1,start,known);
    else if(!heading)return;
    // A storage page can contain just the chapter heading. Keep that page
    // active until an actual turn, just like the opt-in scrolling preview.
    after.box.classList.toggle("chapterOpening",heading && !end);
    prepare(after,page+1,end,known);
  }
  function update(page,raw,start,end,titleAt,heading){
    const from=source;
    const item=[before.item,after.item].find(i=>i?.phase==="opening" && i.page===page);
    source={page,raw,start,end,titleAt,heading};
    // Reuse the outgoing page for a seamless reversal. A later turn still
    // reads the real page and checks it against the displayed copy.
    let known;
    if(item && from && article.readerProjection){
      item.destination=source;
      if(item.top!=null)item.top=Math.min(0,item.side.preview.getBoundingClientRect().top);
      known={page:from.page,raw:from.raw,projection:article.readerProjection};
    }
    toggle.checked=textChoice(key)==="on";
    display(known);
  }
  function typeset(preview){
    if(preview.hidden)return;
    preview.dataset.face=article.dataset.face;
    for(const name of ["size","leading","inset","gap","indent","tracking"]){
      const prop="--book-"+name;
      preview.style.setProperty(prop,article.style.getPropertyValue(prop));
    }
  }
  function retry(item,reason){
    const {jump,preview,back}=item.side;
    if(item!==item.side.item)return;
    item.phase="retry";
    jump.disabled=false;
    jump.textContent=reason+" · 点此重试";
    const y=jump.getBoundingClientRect().top;
    if(back && y>88)window.scrollBy(0,y-88);
    if(!back && y<0)window.scrollBy(0,y);
    preview.hidden=true;
    preview.replaceChildren();
  }
  function show(item,{raw,projection}){
    if(item!==item.side.item)return;
    const {preview,jump,back}=item.side;
    item.raw=raw;
    item.projection=projection;
    preview.textContent=projection.text;
    const heading=projection.text.split("\n",1)[0].trim();
    const lead=!!heading && heading===source.titleAt(item.page,0)?.trim();
    preview.classList.toggle("leadLine",lead);
    markBookParagraphs(preview,item.page===0 && !lead);
    preview.hidden=false;
    typeset(preview);
    item.phase="ready";
    jump.disabled=false;
    jump.textContent=!back && source.heading ? "进入正文" : (back?"回到第 ":"第 ")+(item.page+1)+" 页";
    jump.title=back?"回到上一页末段":"从这一页开始阅读";
  }
  async function load(item){
    const {box,jump,back}=item.side;
    observer.unobserve(box);
    item.phase="loading";
    jump.disabled=true;
    jump.textContent=back?"正在读取上一页…":"正在接续下一页…";
    try{
      show(item,await peek(item.page,item.request.signal));
      if(item.pending && item===item.side.item)activate(item,false);
    }catch{
      retry(item,back?"上一页暂时不可用":"下一页暂时不可用");
    }
  }
  function available(item){
    return item===item.side.item && !document.hidden && !document.querySelector("dialog[open]") &&
      !document.documentElement.classList.contains("showFocusExit") &&
      (window.visualViewport?.scale || 1)<=1.02 && getSelection()?.isCollapsed!==false;
  }
  function crossed(item){
    const {back,preview}=item.side;
    const rect=preview.getBoundingClientRect();
    if(!back)return rect.top<=2;
    return rect.bottom>12 && (rect.top>=0 || !!firstReadingLine(preview));
  }
  // Don't switch if the reader reversed direction during I/O. Convert a
  // UTF-16 DOM range through the corrected text to the original scalar index.
  function anchor(item,raw){
    if(!available(item) || !crossed(item))return null;
    if(raw!==item.raw)throw Error("相邻页内容已变化，请重试。");
    const {preview}=item.side;
    item.top=preview.getBoundingClientRect().top;
    const line=firstReadingLine(preview);
    if(!line || item.top>=0)return 0;
    const range=document.createRange();
    range.selectNodeContents(preview);
    range.setEnd(line.startContainer,line.startOffset);
    const offset=item.projection.source(Array.from(range.toString()).length);
    return Math.max(0,Math.min(Array.from(raw).length-1,offset));
  }
  function activate(item,explicit){
    if(item.phase!=="ready" || document.body.hasAttribute("aria-busy"))return;
    if(!explicit && (!available(item) || !crossed(item)))return;
    item.phase="opening";
    run(async()=>{
      try{
        await finish();
        if(item!==item.side.item)return;
        if(explicit)await go(item.page,0);
        else if(available(item) && crossed(item))
          await go(item.page,0,{flowAnchor:raw=>anchor(item,raw)});
        if(item.destination && item.destination===source && article.getClientRects().length){
          if(explicit && item.side.back)stepReadingScreen(article,-1,true);
          if(item.top!=null)shiftReadingSurface(article,article.getBoundingClientRect().top-item.top);
          if(!explicit || item.side.back)continued();
        }
        if(item===item.side.item)item.phase="ready";
      }catch(error){
        retry(item,"接续失败");
        throw error;
      }
    });
  }
  function redraw(){
    const top=article.getBoundingClientRect().top;
    display();
    if(article.getClientRects().length)
      shiftReadingSurface(article,article.getBoundingClientRect().top-top);
  }
  function restore(){
    if(!source)return;
    const value=textChoice(key)==="on";
    if(toggle.checked===value)return;
    toggle.checked=value;
    redraw();
  }
  window.addEventListener("storage",event=>{
    if(event.key===readingPresets.key(key))restore();
  });
  toggle.onchange=()=>{
    saveTextChoice(key,toggle.checked?"on":"off");
    redraw();
  };
  new MutationObserver(()=>{
    typeset(before.preview);
    typeset(after.preview);
  }).observe(article,{attributes:true,attributeFilter:["style","data-face"]});
  return {reset,update,open(){
    reset();
    const scoped=readingPresets.key(key);
    if(scoped)restoreReadingTheme(scoped,()=>{if(readingPresets.key(key)===scoped)restore();});
  },advance(forward){
    const item=(forward?after:before).item;
    if(!item)return;
    if(item.phase==="ready")activate(item,false);
    else if(item.phase!=="opening"){
      // Keep a slow/failed neighbour's retry control and the current page
      // in view, even on a large PageUp or a fast fling.
      if(item.phase!=="retry")item.pending=true;
      const y=item.side.jump.getBoundingClientRect().top;
      if(!forward && y>88)window.scrollBy(0,y-88);
      if(forward && y<0 && item.phase==="retry")window.scrollBy(0,y);
    }
  }};
}
