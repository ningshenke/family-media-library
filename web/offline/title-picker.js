"use strict";

// A native select is convenient for short lists. Long catalogs share this
// search dialog instead, keeping one page mounted even when jumping to the end.
const titlePicker=(()=>{
  function el(tag,text,id){
    const node=document.createElement(tag);
    if(text)node.textContent=text;
    if(id)node.id=id;
    return node;
  }
  function control(text,id){
    const button=el("button",text,id);
    button.type="button";
    return button;
  }
  const dialog=el("dialog","","titlePicker"),head=el("div"),heading=el("h2","","titleHeading");
  const close=control("关闭","titleClose"),all=control("全部书籍","titleAll");
  const field=el("input","","titleQuery"),message=el("p","","titleMatches");
  const results=el("div","","titleResults"),nav=el("form","","titleNav");
  const prev=control("上一页","titlePrev"),next=control("下一页","titleNext");
  const page=el("input","","titleNumber"),count=el("span"),go=el("button","跳转");
  field.type="search";field.autocomplete="off";field.maxLength=128;
  field.placeholder="书名、作者、系列、标签或格式";
  field.setAttribute("aria-label","搜索书籍");
  field.enterKeyHint="search";
  page.type="number";page.min="1";page.required=true;page.inputMode="numeric";
  page.setAttribute("aria-label","选书页码");
  message.setAttribute("role","status");
  dialog.setAttribute("aria-labelledby",heading.id);
  head.append(heading,all,close);
  nav.append(prev,page,count,go,next);
  dialog.append(head,field,message,results,nav);
  document.body.append(dialog);
  let session=null,controller,timer,serial=0,at=0;
  function cancel(){
    serial++;clearTimeout(timer);controller?.abort();controller=null;
  }
  function reset(){
    cancel();session=null;
    if(dialog.open)dialog.close();
    results.replaceChildren();nav.hidden=true;
    heading.textContent=message.textContent=field.value=count.textContent=page.value="";
    dialog.removeAttribute("aria-busy");
  }
  function choose(book){
    const current=session;
    reset();
    if(current?.valid())current.select(book);
  }
  function render(data){
    const fragment=document.createDocumentFragment();
    for(const book of data.books){
      const button=control();
      button.setAttribute("aria-pressed",String(book.id===session.active));
      const info=[book.metadata?.author,book.metadata?.series,book.format?.toUpperCase(),
        book.pages?book.pages+" 页":"",book.onShelf?"在书架":"",book.hasReview?"有书评":""];
      button.append(el("strong",book.title),el("span",info.filter(Boolean).join(" · ")));
      button.onclick=()=>choose(book);
      fragment.append(button);
    }
    results.replaceChildren(fragment);
    results.scrollTop=0;
    at=data.page;
    const pages=Math.ceil(data.total/data.pageSize);
    prev.disabled=at===0;next.disabled=at+1>=pages;
    nav.hidden=pages<=1;
    page.value=String(at+1);page.max=String(pages);count.textContent="/ "+pages;
    const first=at*data.pageSize;
    message.textContent=data.total?"共 "+data.total+" 本 · 当前 "+(first+1)+"–"+(first+data.books.length):
      "没有找到，试试书名或作者的部分文字。";
  }
  function search(number,delay=0){
    const job=session,term=field.value.trim();
    if(!job)return;
    cancel();
    const ticket=serial;
    const valid=()=>session===job && ticket===serial && dialog.open && job.valid();
    results.replaceChildren();
    nav.hidden=true;
    message.textContent="正在查找…";
    dialog.setAttribute("aria-busy","true");
    timer=setTimeout(async()=>{
      if(!valid())return;
      controller=new AbortController();
      try{
        const data=await job.load(number,term,controller.signal);
        if(!valid())return;
        if(data.page!==number || data.pageSize!==job.initial.pageSize || data.revision!==job.initial.revision)
          throw Object.assign(Error("书库已更新，请重新选书。"),{status:409});
        if(number && !data.books.length)return search(Math.max(0,Math.ceil(data.total/data.pageSize)-1));
        render(data);
      }catch(error){
        if(!valid())return;
        if(error.status===409){reset();job.changed();return;}
        message.textContent=error.message || "暂时不能读取书库。";
        const retry=control("重新读取","titleRetry");
        retry.onclick=()=>search(number);
        results.replaceChildren(retry);
      }finally{
        if(valid())dialog.removeAttribute("aria-busy");
      }
    },delay);
  }
  function open(job){
    reset();session=job;
    heading.textContent=job.title;
    all.hidden=!job.allowAll;
    render(job.initial);
    dialog.showModal();field.focus();
  }
  all.onclick=()=>choose(null);
  close.onclick=reset;
  dialog.onclose=()=>{if(!dialog.open)reset();};
  prev.onclick=()=>search(at-1);next.onclick=()=>search(at+1);
  nav.onsubmit=e=>{e.preventDefault();search(Number(page.value)-1);};
  field.oninput=e=>{
    if(e.isComposing){cancel();nav.hidden=true;results.replaceChildren();message.textContent="";return;}
    search(0,field.value?220:0);
  };
  field.oncompositionend=()=>search(0,220);
  field.onkeydown=e=>{
    if(e.key==="Enter" && !e.isComposing){e.preventDefault();search(0);field.blur();}
  };
  return {open,reset};
})();
