"use strict";

// A directory owns at most one decoder and a small set of visible canvases.
// Keep this independent of the reader. Looking at a tile must never open a
// book, start the reading timer, download an asset or write a checkpoint.
function offlineIssueGallery(tiles,books) {
  const queue=new Map();
  const visible=new Set();
  const account=owner;
  let worker,active,closed=false,running=false;
  const valid=()=>!closed && owner===account && sameLogin() && tiles.isConnected;

  function size(canvas,width,height){
    // Tall strips show the opening panel, not a sliver of the entire strip.
    if(!(width>0 && height>0 && Number.isFinite(width+height)))throw Error("无效的图页");
    const scale=240/Math.max(width,Math.min(height,width*1.5));
    canvas.width=Math.ceil(width*scale);
    canvas.height=Math.ceil(Math.min(height,width*1.5)*scale);
    return scale;
  }

  async function firstPage(book,canvas,signal){
    if(!book.pdfSource){
      const blob=await stripSource.picture(book,0);
      if(signal.aborted || !valid())return;
      const image=await createImageBitmap(blob);
      try{
        if(signal.aborted || !valid())return;
        const scale=size(canvas,image.width,image.height);
        canvas.getContext("2d").drawImage(image,0,0,image.width*scale,image.height*scale);
      }finally{image.close();}
      return;
    }
    // Do not bootstrap the plain HTTP tab runtime just to show a preview.
    // Installed apps and service workers already own their offline PDF engine.
    if(tabOnlyPdf() && !tabPdfWorker)throw Error("本页未加载 PDF 组件");
    const lib=await pdfEngine();
    if(signal.aborted || !valid())return;
    if(!tabPdfWorker && !worker)worker=new lib.PDFWorker();
    const view={state:{download:book},strip:true,thumbnail:true,abort:new AbortController(),previewWorker:worker};
    let render,closing;
    const stop=()=>{
      view.abort.abort();
      render?.cancel();
      if(view.task && !closing)closing=view.task.destroy().catch(()=>{});
    };
    signal.addEventListener("abort",stop,{once:true});
    try{
      // openStoredPdf validates each requested chunk by owner, id, generation
      // and checksum. Its range transport has read-ahead disabled.
      const doc=await openStoredPdf(view);
      if(signal.aborted || !valid())return;
      const page=await doc.getPage(1);
      if(signal.aborted || !valid())return;
      const {width,height}=page.getViewport({scale:1});
      const viewport=page.getViewport({scale:size(canvas,width,height)});
      render=page.render({canvasContext:canvas.getContext("2d"),viewport});
      await render.promise;
    }finally{
      signal.removeEventListener("abort",stop);
      if(view.task && !closing)closing=view.task.destroy().catch(()=>{});
      await closing;
    }
  }

  async function pump(){
    if(running || !valid())return;
    running=true;
    try{
      while(valid() && queue.size){
        const [slot,book]=queue.entries().next().value;
        queue.delete(slot);
        const controller=new AbortController();
        const {signal}=controller;
        active={slot,controller};
        const canvas=document.createElement("canvas");
        const timeout=setTimeout(()=>controller.abort(),10000);
        // A PDF worker can stop without resolving its loading promise.
        // Retire the slot on cancellation even if the decoder never settles.
        const cancelled=new Promise(resolve=>signal.addEventListener("abort",resolve,{once:true}));
        try{
          await Promise.race([firstPage(book,canvas,signal),cancelled]);
          if(signal.aborted || !valid() || !visible.has(slot))continue;
          const live=await one("books",book.owner,book.id);
          if(!valid() || !visible.has(slot) || signal.aborted ||
             live?.gen!==book.gen || live.series?.key!==book.series.key)continue;
          slot.replaceChildren(canvas);
        }catch{
          // Missing or damaged bytes are confined to this tile. Its original
          // issue number and read/sync state are still available.
        }finally{
          clearTimeout(timeout);
          if(!canvas.isConnected){
            canvas.width=canvas.height=0;
            if(valid() && visible.has(slot) && !queue.has(slot))slot.dataset.unavailable="";
          }
          active=null;
        }
      }
    }finally{
      running=false;
      if(closed)worker?.destroy();
    }
  }

  const items=new Map();
  const observer=new IntersectionObserver(changes=>{
    if(!valid())return;
    for(const {target:slot,isIntersecting} of changes){
      if(isIntersecting){
        visible.add(slot);
        if(!slot.firstChild && !slot.hasAttribute("data-unavailable"))queue.set(slot,items.get(slot));
      }else{
        visible.delete(slot);
        queue.delete(slot);
        if(active?.slot===slot)active.controller.abort();
        const canvas=slot.firstElementChild;
        if(canvas){canvas.width=canvas.height=0;canvas.remove();}
      }
    }
    pump();
  },{root:tiles,rootMargin:"56px 0px"});
  for(const [i,button] of [...tiles.children].entries()){
    const book=books[i];
    const slot=node("span",null,"localIssueArt");
    slot.setAttribute("aria-hidden","true");
    button.prepend(slot);
    if(book.owner!==account || !comicCopyComplete(book,{format:book.format,pages:book.series.pages})){
      slot.dataset.unavailable="";
      continue;
    }
    items.set(slot,book);
    observer.observe(slot);
  }
  return ()=>{
    closed=true;
    observer.disconnect();
    queue.clear();
    visible.clear();
    active?.controller.abort();
    if(!running)worker?.destroy();
    for(const slot of items.keys()){
      const canvas=slot.firstElementChild;
      if(canvas)canvas.width=canvas.height=0;
    }
  };
}
