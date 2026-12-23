"use strict";

// The catalog remains authoritative. Only the current window is kept while
// reading. In particular, never build a synthetic comic series or preload a
// different work through the current work's page/annotation cache.
const readingList=(()=>{
  const point=()=>window.fileOrganizer?.readingList();
  function current(book){
    const entry=point()?.entry;
    return entry && (!book || entry.item.id===book.id) ? entry : null;
  }

  async function visit(index){
    const p=point();
    if(!p || p.entry?.item.index===index)return;
    const before=p.entry;
    const valid=()=>p===point() && p.entry===before;
    const named=p.program.named;
    if(named && !p.runRevision)throw Error("清单已变化，请返回我的文件重新打开。");
    const lists="/me/organizer/reading/lists";
    const plan=named?await api(lists,"POST",{owner:named.owner,change:{
      op:"resume",id:named.id,revision:p.runRevision,index
    }}):await api("/me/organizer/playback","POST",{scope:p.program.scope,index});
    if(!valid())return;
    const item=plan.reading.find(b=>b.index===index);
    if(!item)throw Error("读物已移出列表，请返回我的文件。");
    const book=await visibleBook(item.id);
    if(!valid())return;
    if(!book)throw Error("读物已隐藏或移出，请返回我的文件。");
    if(before){
      await bookNavigator.finish();
      await reading?.progressWrite;
      if(!valid())return;
    }
    const entry={item,total:plan.books,nearby:plan.reading};
    await openBook(book,{
      organized:true,
      async activate(){
        if(!valid())return false;
        // Keep the old strip on screen if the target cannot be opened.
        await comicStrip.finishForSwitch();
        if(!valid())return false;
        if(!named){
          p.page=Math.floor(item.row/p.pageSize);
          p.focus=item.id;
        }
        p.entry=entry;
        return true;
      }
    });
    // Only checkpoint an opened work. Previews, stale clicks and a failed
    // open must never displace the last successful continuation point.
    if(p!==point() || p.entry!==entry || p.runRevision==null)return;
    const request=new AbortController(),timer=setTimeout(()=>request.abort(),10000);
    try{
      const result=named?await api(lists,"POST",{owner:named.owner,change:{
        op:"advance",id:named.id,revision:p.runRevision,index,book:item.id
      }},request.signal):await api("/me/organizer/reading","POST",{
        owner:p.program.scope.owner,revision:p.runRevision,
        change:{op:"remember",scope:p.program.scope,index,book:item.id}
      },request.signal);
      p.runRevision=result.revision;
    }catch(error){
      if(p!==point())return;
      if(error.status===409)p.runRevision=null;
      notice(error.status===409?"另一处的连读记录或文件已变化，本次连读不再更新列表。":
        "未能保存连读列表。请稍后从我的文件重新开始连读。",true);
    }finally{clearTimeout(timer);}
  }
  function neighbor(dir){
    const entry=current();
    return entry?.nearby.find(b=>b.index===entry.item.index+dir);
  }
  async function turn(dir){
    const next=neighbor(dir);
    if(next)await visit(next.index);
  }
  function adjacent(book){
    const entry=current(book);
    if(!entry)return null;
    const steps=dir=>{
      const next=neighbor(dir);
      if(next)return {label:next.title,select:()=>{
        if(current()===entry)action(()=>turn(dir));
      }};
    };
    steps.files=true;
    return steps;
  }
  function attach(button,book){
    const entry=current(book);
    if(button.id==="comicIssue"){
      // Once a long chapter has scrolled, the top bar may be off-screen.
      // Keep the list available from the dock, including in focus mode.
      $("orgChapterList")?.remove();
      if(entry && !$("bookNavigator").hidden){
        const jump=element("button","连读列表");
        jump.id="orgChapterList";
        jump.setAttribute("aria-haspopup","dialog");
        jump.onclick=()=>{
          if(busy || current()!==entry)return;
          $("readingSheet").close();
          picker(entry);
        };
        $("leaveBook").after(jump);
      }
    }
    if(!entry)return false;
    button.hidden=false;
    button.replaceChildren(room.icon("grid"),element("span",(entry.item.index+1)+" / "+entry.total));
    button.setAttribute("aria-label","连读列表，第 "+(entry.item.index+1)+" 项，共 "+entry.total+" 项");
    button.onclick=()=>{if(!busy && current()===entry)picker(entry);};
    return true;
  }
  function picker(entry){
    const modal=element("dialog","","orgReading");
    modal.id="orgReading";
    modal.setAttribute("aria-labelledby","orgReadingTitle");
    const title=element("strong",point().program.label);
    title.id="orgReadingTitle";
    const header=element("header");
    const close=element("button","关闭","quiet");
    close.onclick=()=>modal.close();
    header.append(title,close);
    const jump=element("form","","orgVideoJump");
    const number=element("input");
    number.type="number";number.min=1;number.max=entry.total;number.required=true;
    number.value=entry.item.index+1;number.inputMode="numeric";number.setAttribute("aria-label","读物序号");
    const go=element("button","跳转","primary");
    go.type="submit";
    jump.append(number,element("span","/ "+entry.total+" 项"),go);
    const error=element("p","");
    error.setAttribute("role","alert");
    const list=element("div","","orgReadingItems");
    const select=index=>{
      if(busy || current()!==entry)return;
      if(index===entry.item.index)return modal.close();
      action(async()=>{
        modal.inert=true;
        try{
          await visit(index);
          modal.close();
        }catch(e){
          if(current()!==entry){modal.close();throw e;}
          error.textContent=e.message;
        }finally{modal.inert=false;}
      });
    };
    jump.onsubmit=e=>{e.preventDefault();select(number.valueAsNumber-1);};
    for(const item of entry.nearby){
      const button=element("button",(item.index+1)+" · "+item.title,"quiet");
      if(item===entry.item)button.setAttribute("aria-current","true");
      button.onclick=()=>select(item.index);
      list.append(button);
    }
    modal.append(header,jump,error,list);
    document.body.append(modal);
    modal.oncancel=e=>{if(busy)e.preventDefault();};
    modal.onclose=()=>modal.remove();
    modal.showModal();
    list.querySelector("[aria-current]").scrollIntoView({block:"nearest"});
  }
  return {visit,turn,neighbor,current,adjacent,attach};
})();
