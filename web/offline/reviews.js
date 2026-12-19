"use strict";

// Keep the text, its server revision and any pending edit with the copy.
// Every mutation checks the owner, download generation and local edit stamp.
const copyReviews=(()=>{
  const valid=r=>typeof r?.body==="string" && Number.isSafeInteger(r.revision) && r.revision>=0;
  const live=b=>owner===b.owner && sameLogin();
  const clean=r=>({body:r.body,revision:r.revision,stamp:uid()});
  const same=(a,b)=>a?.revision===b?.revision && a?.body===b?.body;
  function refresh(state,remote){
    if(!valid(remote) || state?.dirty || state?.revision>remote.revision || same(state,remote))return state;
    return clean(remote);
  }
  async function write(book,change){
    return transaction(["books"],"readwrite",async({books})=>{
      const current=await read(books.get([book.owner,book.id]));
      if(!live(book) || current?.gen!==book.gen)throw Error("本机下载已变更，请重新打开。");
      const next=change(current.reviewState);
      if(next)await read(books.put({...current,reviewState:next}));
      return next;
    });
  }
  function save(book,body,server=false){
    if(Array.from(body).length>32000 || body.includes("\u0000"))throw Error("请检查书评内容，最多 32000 字。");
    return write(book,state=>{
      if(state?.stamp!==book.reviewState?.stamp)
        throw Error("此书评在另一处已更新。请先复制当前文字，重新打开后核对。");
      const other=state?.conflict;
      if(server && !other)throw Error("请重新打开书评核对。");
      if(other && (server || other.body===body))return clean(other);
      if(!other && body===(state?.body || ""))return;
      return {body,stamp:uid(),dirty:true,revision:other?.revision ?? state?.revision ?? null};
    });
  }

  async function sync(book,remote){
    const state=book.reviewState;
    if(!state?.dirty || !live(book))return;
    const path=route(book.id)+"/review";
    if(!valid(remote))remote=await call(path);
    if(!valid(remote))throw Error("无法核对书评版本，已保留本机修改。");
    const latest=await one("books",book.owner,book.id);
    if(!live(book) || latest?.gen!==book.gen || latest.reviewState?.stamp!==state.stamp)return;
    // An old download may not have a base revision. Only auto-create on
    // a never-written record. A deletion also has a nonzero revision.
    let accepted=false;
    if(!state.conflict && remote.body!==state.body && (state.revision ?? 0)===remote.revision){
      try{
        remote=await call(path,"PUT",{revision:remote.revision,body:state.body});
        accepted=true;
      }catch(e){
        if(e.status!==409)throw e;
        remote=await call(path);
      }
    }
    if(!valid(remote))throw Error("书评同步未确认，已保留本机修改。");
    await write(book,current=>{
      if(current?.stamp!==state.stamp){
        // Only advance the base of a newer edit on a confirmed write.
        // Never replace its text with an earlier response.
        if(accepted && current?.dirty && !current.conflict && current.revision===state.revision)
          return {...current,revision:remote.revision,stamp:uid()};
        return;
      }
      if(remote.body===state.body)return clean(remote);
      if(same(current.conflict,remote))return;
      return {...current,conflict:remote,stamp:uid()};
    });
  }

  const el=id=>document.getElementById(id);
  const dialog=el("copyReview"),field=el("copyReviewBody");
  let active=null;
  function reset(){
    active=null;
    if(dialog.open)dialog.close();
    field.value="";
    for(const id of ["copyReviewTitle","copyReviewHelp","copyOtherText","copyReviewCount","copyReviewError"])
      el(id).textContent="";
  }
  function close(){
    if(active?.saving)return;
    if(active && field.value!==active.start && !confirm("放弃还没有保存的书评修改？"))return;
    reset();
  }
  function counter(){
    const length=Array.from(field.value.trim()).length;
    el("copyReviewCount").textContent=length.toLocaleString("zh-CN")+" / 32,000";
    el("copyReviewError").textContent=length>32000?"书评最多 32,000 字。":"";
  }
  function disable(value){
    for(const b of dialog.querySelectorAll("button"))b.disabled=value;
    field.readOnly=value;
  }
  async function open(book,after){
    const latest=await one("books",book.owner,book.id);
    if(!live(book) || latest?.gen!==book.gen)throw Error("下载已变化，请重新打开。");
    const state=latest.reviewState, other=state?.conflict;
    el("copyReviewTitle").textContent="《"+latest.title+"》";
    el("copyReviewHelp").textContent=other?"两份书评都有改动。可以把需要的文字合到本机书评里，再选用本机版本。":
      state?.dirty?"已保存在这台设备，等待同步。":!state?"本机还未核对书评。联网后如果已有书评，会请你选择保留哪份。":
      "保存到本机后会自动同步。清空文字再保存可移除书评。";
    el("copyOther").hidden=el("copyAdopt").hidden=!other;
    el("copyOtherText").textContent=other?(other.body || "（已清空）"):"";
    el("copyReviewSave").textContent=other?"采用本机版本":"保存到本机";
    disable(false);
    field.value=state?.body || "";
    active={book:latest,after,start:field.value};
    counter();
    dialog.showModal();
    if(!other)field.focus();
  }
  async function commit(server){
    const edit=active;
    if(!edit || edit.saving || !live(edit.book))return;
    const body=field.value.trim();
    if(server && !confirm("采用服务器版本并放弃当前本机书评？"))return;
    if(!server && edit.book.reviewState?.conflict){
      if(!confirm(body?"同步时以本机文字替换刚才看到的服务器书评？":"同步时清空服务器书评？"))return;
    }else if(!server && !body && edit.start && !confirm("移除这篇书评？联网同步后其他设备也会更新。"))return;
    edit.saving=true;
    disable(true);
    try{
      const result=await save(edit.book,body,server);
      if(edit!==active || !live(edit.book))return;
      reset();
      if(result?.dirty)reconnect.request();
      await edit.after();
      if(live(edit.book))tell(result?.dirty?"书评已保存到本机，等待同步。":server?"已采用服务器书评。":"书评已核对。");
    }catch(e){
      if(edit!==active){if(live(edit.book))tell(e.message,true);return;}
      edit.saving=false;
      disable(false);
      el("copyReviewError").textContent=e.message;
    }
  }
  el("copyReviewForm").onsubmit=e=>{e.preventDefault();commit(false);};
  el("copyAdopt").onclick=()=>commit(true);
  el("copyReviewCancel").onclick=close;
  field.oninput=counter;
  dialog.oncancel=e=>{e.preventDefault();close();};
  return {refresh,sync,open,close,reset};
})();
