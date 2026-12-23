"use strict";

// The active article owns progress and narration. Following text can be
// selected without changing that position. Clip the earlier page in a
// stable slot so a slow response cannot move the visible text.
function mountTextFlow({run,go,peek,neighbor,finish,continued,layout}){
  const article=document.getElementById("text");
  const toggle=document.getElementById("scrollReading");
  // A single preference makes scroll-through and fixed vertical turns
  // exclusive even if another tab updates the choice. Legacy on/off stay valid.
  const key="reader.text.scrollThrough";
  const vertical=document.getElementById("verticalScreens");
  function updateTouch(){
    const page=!!source && vertical.checked && (window.visualViewport?.scale || 1)<=1.02 &&
      getSelection()?.isCollapsed!==false;
    document.documentElement.toggleAttribute("data-vertical-screens",page);
  }
  window.visualViewport?.addEventListener("resize",updateTouch);
  document.addEventListener("selectionchange",updateTouch);
  const join=document.getElementById("joinChapters"),joinKey="reader.text.joinChapters";
  const joined=()=>!toggle.checked && join.checked;
  const mode=()=>toggle.checked?"scroll":joined()?"joined":"chapters";
  function settings(){
    const choice=textChoice(key);
    toggle.checked=choice==="on";
    vertical.checked=choice==="screens";
    updateTouch();
    join.checked=textChoice(joinKey)!=="off";
    join.disabled=toggle.checked;
    document.getElementById("joinHint").textContent=toggle.checked?
      "滚动连读已能跨章。关闭滚动连读后按此设置翻屏。":"本章读完还有空位时，接着显示下一章。关闭后每章另起一屏。";
  }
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
    if(back)preview.setAttribute("aria-hidden","true");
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
      side.box.classList.remove("boundary","chapterOpening","screenFill");
      side.preview.replaceChildren();
      side.jump.textContent=side.jump.title="";
      side.jump.disabled=true;
    }
  }
  function reset(){
    clear();
    source=null;
    updateTouch();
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
    box.style.setProperty("--focus-tail","0px");
    jump.textContent=back?"上一页":"下一页";
    if(known?.page===page)show(item,known);
    else observer.observe(box);
  }
  function display(known){
    clear();
    if(!source)return;
    const {page,start,end,heading}=source;
    if(toggle.checked)prepare(before,page-1,start,known);
    else if(!heading || (joined() && !end))return;
    // A storage page can contain just the chapter heading. Keep that page
    // active until an actual turn, just like the opt-in scrolling preview.
    after.box.classList.toggle("chapterOpening",heading && !end);
    prepare(after,page+1,end,known);
  }
  function update(page,raw,start,end,titleAt,heading,readable,sameChapter){
    const from=source;
    const item=[before.item,after.item].find(i=>i?.phase==="opening" && (i.active?.page ?? i.page)===page);
    // A page may be outside the download even if later chapters exist.
    // Never join across holes, either forward or on a reconstructed turn.
    const continues=next=>readable(next) && (joined() || sameChapter(page,next));
    source={page,raw,start,end,titleAt,heading,continues,sameChapter};
    // Reuse the outgoing page for a seamless reversal. A later turn still
    // reads the real page and checks it against the displayed copy.
    let known;
    if(item && from && article.readerProjection){
      item.destination=source;
      if(item.top!=null)item.top=Math.min(0,(item.active.block || item.side.preview).getBoundingClientRect().top-readingTop());
      known={page:from.page,raw:from.raw,projection:article.readerProjection};
    }
    settings();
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
    item.side.box.classList.remove("screenFill");
    jump.disabled=false;
    jump.textContent=reason+" · 点此重试";
    const y=jump.getBoundingClientRect().top;
    if(back && y>88)window.scrollBy(0,y-88);
    if(!back && y<0)window.scrollBy(0,y);
    preview.hidden=true;
    preview.replaceChildren();
  }
  function previewPage(page){
    return after.item?.parts?.find(p=>p.page===page);
  }
  function displayed(page){
    if(source?.page===page)return source.raw;
    if(after.item?.phase==="ready")return previewPage(page)?.raw;
  }
  function selection(){
    const sel=getSelection();
    if(!sel?.rangeCount || sel.isCollapsed || after.item?.phase!=="ready")return null;
    const range=sel.getRangeAt(0);
    const part=after.item.parts.find(p=>p.block.contains(range.commonAncestorContainer));
    if(part)return originalSelection(part.block,part.raw,part.page);
    const inText=node=>article.contains(node) || after.preview.contains(node);
    if(inText(range.startContainer) && inText(range.endContainer) &&
       (after.preview.contains(range.startContainer) || after.preview.contains(range.endContainer)))
      return joinedSelection(range,[{block:article,page:source.page,raw:source.raw},...after.item.parts]);
    return null;
  }

  // A note fetch may finish after the next turn, a local save, or the start
  // of a selection. Never replace the nodes under live selection handles.
  function paint(part){
    if(!part.pending || previewPage(part.page)!==part)return;
    const selected=getSelection();
    if(selected?.rangeCount && !selected.isCollapsed &&
       selected.getRangeAt(0).intersectsNode(part.block))return;
    part.pending=false;
    const {block,raw,projection,notes}=part;
    if(!notes.length && !block.querySelector("[data-reading-note]"))return;
    block.textContent=projection.text;
    paintTextNotes(block,raw,projection,notes,textTools.noteMarker,part.page);
    markBookParagraphs(block,false);
    layout();
  }
  document.addEventListener("selectionchange",()=>{
    for(const part of after.item?.parts || [])paint(part);
  });
  async function refreshPreview(page,initial){
    // An edit after the batch arrived takes priority over prefetched marks.
    if(initial===undefined && after.item)after.item.notesChanged=true;
    const part=previewPage(page);
    if(!part)return;
    const request=part.request={};
    const notes=initial ?? await textTools.notesFor(page,after.item.request.signal);
    if(previewPage(page)!==part || part.request!==request)return;
    part.notes=notes;
    part.pending=true;
    paint(part);
  }
  function appendPart(item,page,raw,projection,notes){
    const block=document.createElement("span");
    block.className="screenPart";
    if(!joined() && page===item.page && item.side.preview.classList.contains("leadLine")){
      block.classList.add("leadLine");
    }else if(joined() && !source.sameChapter(page-1,page)){
      const first=projection.text.split("\n",1)[0].trim();
      const lead=first && first===source.titleAt(page,0)?.trim();
      block.classList.add(lead?"leadLine":"chapterBreak");
    }
    block.readerProjection=projection;
    block.textContent=projection.text;
    markBookParagraphs(block,false);
    item.side.preview.append(block);
    item.parts.push({page,raw,projection,block});
    // A temporary annotation failure must not hide the text. Before writing,
    // the note action can fetch missing records again and check for duplicates.
    refreshPreview(page,item.notesChanged ? null : notes ?? null).catch(()=>{});
  }
  function show(item,{raw,projection}){
    if(item!==item.side.item)return;
    const {preview,jump,back}=item.side;
    preview.replaceChildren();
    const heading=projection.text.split("\n",1)[0].trim();
    const lead=!!heading && heading===source.titleAt(item.page,0)?.trim();
    preview.classList.toggle("leadLine",lead && !joined());
    item.parts=[];
    if(back){
      preview.textContent=projection.text;
      markBookParagraphs(preview,item.page===0 && !lead);
      item.parts.push({page:item.page,raw,projection});
    }else appendPart(item,item.page,raw,projection);
    preview.hidden=false;
    typeset(preview);
    item.phase="ready";
    if(!back && !toggle.checked && (!source.heading || joined()))item.side.box.classList.add("screenFill");
    layout();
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
  // In paged reading, fill unused space from consecutive allowed pages.
  // The visible end is measured from the laid-out characters, never from
  // the number of characters stored on a server page.
  function fit(edge){
    if(!source || toggle.checked || source.end)return;
    const {page,heading,continues}=source;
    if(!after.item && (!heading || joined()) && continues(page+1)){
      const line=firstReadingLine(article,edge);
      if(line || article.getBoundingClientRect().top>=edge)return;
      after.box.classList.add("screenFill");
      prepare(after,page+1);
    }
    const item=after.item;
    if(item?.phase!=="ready" || item.extending || item.failed)return;
    const last=item.parts.at(-1);
    const next=last.page+1;
    if(!continues(next) || item.parts.length>=textScreenPages-1 ||
       firstReadingLine(after.preview,edge) || after.preview.getBoundingClientRect().top>=edge)return;
    item.extending=true;
    neighbor(next,1,item.request.signal,item.ahead??=new Map(),continues).then(({raw,projection,notes})=>{
      if(item!==after.item)return;
      item.ahead.delete(next);
      appendPart(item,next,raw,projection,notes);
      item.extending=false;
      layout();
    }).catch(()=>{
      // Previously loaded text remains usable. A turn can retry this page
      // through the ordinary reader with its normal error handling.
      item.failed=true;
    });
  }

  // The in-memory turn history is unavailable after reopening, rotating
  // or continuing on a different phone. Lay out only the preceding runs
  // needed for one screen. Never visit or write their intermediate pages.
  function measure(page,projection,width){
    const probe=document.createElement("article");
    probe.className="screenMeasure";
    probe.inert=true;
    probe.setAttribute("aria-hidden","true");
    typeset(probe);
    probe.style.width=width+"px";
    probe.textContent=projection.text;
    const title=projection.text.split("\n",1)[0].trim();
    const lead=!!title && title===source.titleAt(page,0)?.trim();
    probe.classList.toggle("leadLine",lead);
    markBookParagraphs(probe,page===0 && !lead);
    document.getElementById("reader").append(probe);
    return probe;
  }

  async function previousScreen({top,height},signal,pages){
    if(!source || toggle.checked)return null;
    const current=source;
    const bounds=article.getBoundingClientRect();
    const lines=readingLines(article);
    const last=lines.findLast(line=>line.bottom<=top+2);
    let carry=last ? last.bottom-bounds.top : 0;
    // After a jump into a heading or its first body line, include enough
    // space to show the heading on the preceding screen. Otherwise the
    // forward mask can hide exactly the lines we are trying to reach.
    if(last && joined()){
      const body=openingBody(article,lines);
      if(body>=0 && lines[body].bottom>last.bottom)carry=lines[body].bottom-bounds.top;
    }
    // With a full screen of earlier lines in this article, the ordinary
    // intra-page turn can use its actual DOM without fetching more text.
    if(last && last.bottom-Math.round(bounds.top)>height)return null;
    let best=last?{page:current.page,offset:0,raw:current.raw,needed:last.bottom-bounds.top}:null;
    for(let back=1;back<textScreenPages;back++){
      const page=current.page-back;
      if(page<0 || !current.continues(page))break;
      let previous;
      try{
        previous=await neighbor(page,-1,signal,pages,current.continues);
      }catch(error){
        if(!best || signal?.aborted)throw error;
        break;
      }
      if(current!==source || signal?.aborted)return null;
      const {raw,projection}=previous;
      const probe=measure(page,projection,bounds.width);
      try{
        const rows=readingLines(probe);
        if(!rows.length)break;
        const rect=probe.getBoundingClientRect();
        const bottom=carry ? rect.bottom+carry : rows.at(-1).bottom;
        // Measure on the same pixel grid as the displayed page. Rounding
        // only after testing a fit can leave the bottom glyph clipped.
        const shift=bounds.top-top-rect.top;
        let i=rows.findIndex((_,i)=>bottom+shift-readingLineTop(rows,i,rect.top,shift)<=height);
        if(i<0)break;
        // The previous turn must leave a title and its first line together
        // for the next reverse turn, just as deferredHeading does going on.
        if(i && joined()){
          const body=openingBody(probe,rows);
          if(i<=body && rows[body].bottom-rect.top<=height){
            if(body+1<rows.length)i=body+1;
            else if(best)break;
          }
        }
        let offset=0;
        if(i){
          const line=firstReadingLine(probe,(rows[i-1].bottom+rows[i].top)/2);
          if(!line)break;
          const prefix=document.createRange();
          prefix.selectNodeContents(probe);
          prefix.setEnd(line.startContainer,line.startOffset);
          offset=projection.source(Array.from(prefix.toString()).length);
        }
        best={page,offset,raw,needed:bottom-rect.top};
        if(i)break;
        carry=bottom-rect.top;
      }finally{probe.remove();}
    }
    return best;
  }

  function openingBody(block,rows){
    if(!block.classList.contains("leadLine"))return -1;
    const last=block.querySelectorAll(".chapterTitleRun");
    if(!last.length)return -1;
    const end=last[last.length-1].getBoundingClientRect().bottom;
    return rows.findIndex(row=>row.top>=end);
  }

  // Keep a new chapter title with its first body line. The bottom mask
  // and the destination of the next turn must agree on the same break.
  function deferredHeading(edge){
    const item=after.item;
    if(!joined() || item?.phase!=="ready")return null;
    for(let i=item.parts.length-1;i>=0;i--){
      const {page,block,raw}=item.parts[i];
      if(!block.classList.contains("leadLine") || block.getBoundingClientRect().top>=edge)continue;
      const rows=readingLines(block);
      if(!rows.length || rows[0].top>=edge)continue;
      if(rows[0].top<=readingTop() || rows[0].bottom>edge)return null;
      // A narrow screen can wrap one title over several visual lines.
      // A note can split the title into several spans. Find the body
      // after the last one, even if it starts on another storage page.
      let body=rows[openingBody(block,rows)];
      if(!body){
        if(!source.continues(page+1) || !source.sameChapter(page,page+1))return null;
        const following=item.parts[i+1];
        if(following)body=readingLines(following.block)[0];
      }
      // Keep reading possible when even a whole screen cannot contain
      // this title plus one body line.
      if(body && (body.bottom<=edge ||
         body.bottom-block.getBoundingClientRect().top>edge-readingTop()))return null;
      return {page,offset:0,raw,top:rows[0].top};
    }
    return null;
  }

  function nextScreen(edge,exactBreak=false){
    // A reconstructed break can fall inside a wrapped heading. Moving the
    // entire title to the next screen would hide lines before that break.
    const deferred=!exactBreak && deferredHeading(edge);
    if(deferred)return deferred;
    const item=after.item,preview=after.preview;
    if(item?.phase!=="ready" || preview.hidden || preview.getBoundingClientRect().top>=edge)return null;
    const lines=readingLines(preview);
    const first=lines.findIndex(line=>line.bottom>edge);
    if(first===0 || !lines.length)return null;
    if(first<0)return {page:item.parts.at(-1).page+1,offset:0};
    const line=firstReadingLine(preview,(lines[first-1].bottom+lines[first].top)/2);
    if(!line)return null;
    return locationAt(item,line);
  }
  function locationAt(item,line){
    const {preview}=item.side;
    const part=item.parts.find(p=>p.block?.contains(line.startContainer)) || item.parts[0];
    const span=document.createRange();
    span.selectNodeContents(part.block || preview);
    span.setEnd(line.startContainer,line.startOffset);
    const offset=part.projection.source(Array.from(span.toString()).length);
    return {page:part.page,offset,raw:part.raw,block:part.block};
  }
  function available(item){
    return item===item.side.item && !document.hidden && !document.querySelector("dialog[open]") &&
      !document.documentElement.classList.contains("showFocusExit") &&
      (window.visualViewport?.scale || 1)<=1.02 && getSelection()?.isCollapsed!==false;
  }
  function crossed(item){
    const {back,preview}=item.side;
    const rect=preview.getBoundingClientRect();
    const inset=readingTop();
    if(!back)return rect.top<=inset+2;
    return rect.bottom>inset+12 && (rect.top>=inset || !!firstReadingLine(preview));
  }
  // Don't switch if the reader reversed direction during I/O. Convert a
  // UTF-16 DOM range through the corrected text to the original scalar index.
  function anchor(item,raw){
    if(!available(item) || !crossed(item))return null;
    const {preview}=item.side;
    const line=firstReadingLine(preview);
    const at=line ? locationAt(item,line) : item.parts[0];
    if(item.active.page!==at.page)return null;
    if(raw!==at.raw)throw Error("相邻页内容已变化，请重试。");
    item.top=(at.block || preview).getBoundingClientRect().top-readingTop();
    if(!line || item.top>=0)return 0;
    return Math.max(0,Math.min(Array.from(raw).length-1,at.offset));
  }
  function activate(item,explicit){
    if(item.phase!=="ready" || document.body.hasAttribute("aria-busy"))return;
    if(!explicit && (!available(item) || !crossed(item)))return;
    item.active=null;
    item.top=null;
    item.phase="opening";
    run(async()=>{
      try{
        await finish();
        if(item!==item.side.item)return;
        if(explicit)await go(item.page,0);
        else if(available(item) && crossed(item)){
          const line=firstReadingLine(item.side.preview);
          item.active=line ? locationAt(item,line) : item.parts[0];
          await go(item.active.page,0,{flowAnchor:raw=>anchor(item,raw)});
        }
        if(item.destination && item.destination===source && article.getClientRects().length){
          if(explicit && item.side.back)stepReadingScreen(article,-1,true);
          if(item.top!=null)shiftReadingSurface(article,article.getBoundingClientRect().top-readingTop()-item.top);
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
    layout();
    if(article.getClientRects().length)
      shiftReadingSurface(article,article.getBoundingClientRect().top-top);
  }
  function restore(){
    if(!source)return;
    const old=mode();
    settings();
    if(mode()!==old)redraw();
  }
  window.addEventListener("storage",event=>{
    if([key,joinKey].some(name=>event.key===readingPresets.key(name)))restore();
  });
  for(const [input,name,on] of [[toggle,key,"on"],[vertical,key,"screens"],[join,joinKey,"on"]]){
    input.onchange=()=>{
      saveTextChoice(name,input.checked?on:"off");
      settings();
      redraw();
      if(input===vertical && vertical.checked && article.getBoundingClientRect().top<readingTop()){
        const first=firstReadingLine(article,readingTop());
        if(first)alignReadingAnchor(article,first);
      }
    };
  }
  function syncType(){
    typeset(before.preview);
    typeset(after.preview);
  }
  return {reset,update,fit,mode,deferredHeading,selection,displayed,previewPage,refreshPreview,previousScreen,typeset:syncType,nextScreen,lastPreviewPage:()=>after.item?.parts?.at(-1)?.page,open(){
    reset();
    for(const name of [key,joinKey]){
      const scoped=readingPresets.key(name);
      if(scoped)restoreReadingTheme(scoped,()=>{if(readingPresets.key(name)===scoped)restore();});
    }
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
