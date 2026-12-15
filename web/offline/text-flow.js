"use strict";

// Only the current article owns selection, history and narration. The following
// sheet shows one viewport of the next page until it crosses the reading line.
function mountTextFlow({run,go,peek,finish,continued}){
  const article=document.getElementById("text");
  const toggle=document.getElementById("scrollReading");
  const box=document.createElement("section");
  box.id="readingFlow";
  box.hidden=true;
  box.innerHTML='<button type="button" id="flowJump"></button><article id="flowText" aria-hidden="true" hidden></article>';
  article.after(box);
  const jump=box.firstChild,preview=box.lastChild;
  const key="reader.text.scrollThrough";
  let source=null,next=null;
  const observer=new IntersectionObserver(entries=>{
    if(entries.some(e=>e.isIntersecting) && next?.phase==="waiting")load(next);
  },{rootMargin:"0px 0px 100% 0px"});
  function clear(){
    observer.disconnect();
    next?.request.abort();
    next=null;
    box.hidden=preview.hidden=true;
    preview.replaceChildren();
    jump.textContent=jump.title="";
    jump.disabled=true;
  }
  function reset(){
    clear();
    source=null;
  }
  function display(){
    clear();
    if(!source || !toggle.checked)return;
    const {page,end}=source;
    box.hidden=false;
    if(end){
      jump.textContent=end;
      return;
    }
    next={page,phase:"waiting",request:new AbortController()};
    jump.textContent="第 "+(page+1)+" 页";
    observer.observe(box);
  }
  function update(page,end,title){
    source={page,end,title};
    if(next?.top!=null && next.page===page-1){
      next.destination=source;
      next.top=Math.min(0,preview.getBoundingClientRect().top);
    }
    toggle.checked=textChoice(key)==="on";
    display();
  }
  function typeset(){
    if(preview.hidden)return;
    preview.dataset.face=article.dataset.face;
    for(const name of ["size","leading","inset","gap","indent","tracking"]){
      const prop="--book-"+name;
      preview.style.setProperty(prop,article.style.getPropertyValue(prop));
    }
  }
  function retry(item,reason){
    if(next!==item)return;
    item.phase="retry";
    jump.disabled=false;
    jump.textContent=reason+" · 点此重试";
    const y=jump.getBoundingClientRect().top;
    if(y<0)window.scrollBy(0,y-readingHeight()/2);
    preview.hidden=true;
    preview.replaceChildren();
  }
  async function load(item){
    observer.disconnect();
    item.phase="loading";
    jump.disabled=true;
    jump.textContent="正在接续下一页…";
    try{
      const {raw,projection}=await peek(item.page,item.request.signal);
      if(next!==item)return;
      item.raw=raw;
      item.projection=projection;
      preview.textContent=projection.text;
      const heading=projection.text.split("\n",1)[0].trim();
      preview.classList.toggle("leadLine",!!heading && heading===source.title?.trim());
      markBookParagraphs(preview,false);
      preview.hidden=false;
      typeset();
      item.phase="ready";
      jump.disabled=false;
      jump.textContent="第 "+(item.page+1)+" 页";
      jump.title="从这一页开始阅读";
    }catch{
      retry(item,"下一页暂时不可用");
    }
  }
  function available(item){
    return item===next && !document.hidden && !document.querySelector("dialog[open]") &&
      !document.documentElement.classList.contains("showFocusExit") &&
      (window.visualViewport?.scale || 1)<=1.02 && getSelection()?.isCollapsed!==false;
  }
  function atTop(){
    return preview.getBoundingClientRect().top<=2;
  }
  // Refresh and validate the actual page before committing a position. If the
  // reader scrolled back during I/O, leave the current article in place.
  function anchor(item,raw){
    if(!available(item) || !atTop())return null;
    if(raw!==item.raw)throw Error("下一页内容已变化，请重试。");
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
    if(!explicit && (!available(item) || !atTop()))return;
    item.phase="opening";
    run(async()=>{
      try{
        await finish();
        if(item!==next)return;
        if(explicit)await go(item.page,0);
        else if(available(item) && atTop()){
          await go(item.page,0,{flowAnchor:raw=>anchor(item,raw)});
          if(item.destination && item.destination===source && article.getClientRects().length){
            shiftReadingSurface(article,article.getBoundingClientRect().top-item.top);
            continued();
          }
        }
        if(item===next)item.phase="ready";
      }catch(error){
        retry(item,"接续失败");
        throw error;
      }
    });
  }
  jump.onclick=()=>{
    if(next?.phase==="retry")load(next);
    else if(next)activate(next,true);
  };
  function restore(){
    if(!source)return;
    const value=textChoice(key)==="on";
    if(toggle.checked===value)return;
    toggle.checked=value;
    display();
  }
  window.addEventListener("storage",event=>{
    if(event.key===readingPresets.key(key))restore();
  });
  toggle.onchange=()=>{
    saveTextChoice(key,toggle.checked?"on":"off");
    display();
  };
  new MutationObserver(typeset).observe(article,{attributes:true,attributeFilter:["style","data-face"]});
  return {reset,update,open(){
    reset();
    const scoped=readingPresets.key(key);
    if(scoped)restoreReadingTheme(scoped,()=>{if(readingPresets.key(key)===scoped)restore();});
  },advance(){
    if(next?.phase==="ready")activate(next,false);
  }};
}
