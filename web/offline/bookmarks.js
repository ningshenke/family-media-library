"use strict";

// A snapshot belongs to the same instance/account and content ID as the
// download. Keep edits on the book so a range change can carry them forward.
const localBookmarks=(()=>{
  const rows=book=>book?.bookmarkState?.rows || [];
  const pending=book=>rows(book).filter(item=>item.change);
  const same=(a,b)=>a.page===b.page && a.offset===b.offset;
  const quoted=(text,offset)=>Array.from(text).slice(offset,offset+40).join("");
  const state=items=>({stamp:uid(),rows:items});
  function refreshed(book,remote,stamp){
    if(!Array.isArray(remote) || book?.bookmarkState?.stamp!==stamp)return book?.bookmarkState;
    const edits=pending(book);
    const clean=remote.filter(item=>!edits.some(edit=>edit.id===item.id ||
      (edit.change==="add" && same(item,edit))));
    const copies=rows(book).filter(mark=>mark.localOnly && !clean.some(m=>same(mark,m)));
    return state([...edits,...copies,...clean.map(({id,page,offset,quote})=>({id,page,offset,quote}))]);
  }
  async function update(book,fn){
    return transaction(["books"],"readwrite",async ({books})=>{
      const live=await read(books.get([book.owner,book.id]));
      if(owner!==book.owner || !sameLogin())throw Error("账号已切换。");
      if(!live || live.gen!==book.gen)throw Error("下载范围已更新，请重新打开这本书。");
      const items=rows(live);
      if(!fn(items))return false;
      await read(books.put({...live,bookmarkState:state(items)}));
      return true;
    });
  }
  function add(book,item){
    return update(book,items=>{
      const existing=items.find(m=>same(m,item));
      if(existing){
        if(existing.change==="remove")throw Error("此处的书签正在移除，同步后可重新添加。");
        if(existing.quote!==item.quote)throw Error("此处已有书签，但原文有变化。请核对下载。");
        return false;
      }
      items.unshift({...item,change:"add",token:uid()});
      return true;
    });
  }
  function remove(book,item){
    return update(book,items=>{
      const index=items.findIndex(m=>same(m,item) && m.id===item.id && m.token===item.token);
      const live=items[index];
      if(!live || live.change==="remove")throw Error("书签刚刚更新，请重新打开书签列表。");
      if(live.sending)throw Error("服务器还未确认这条书签，请先同步再移除。");
      if(live.change==="add" || live.localOnly)items.splice(index,1);
      else items[index]={...live,change:"remove",token:uid()};
      return true;
    });
  }
  // Reserve the exact edit before sending. If the response is lost a new
  // export resolves it. A stale delete must never remove a new ID at the
  // same position, and repeated additions are unique on the server.
  async function sync(book,remote){
    if(!pending(book).length)return;
    if(!Array.isArray(remote))throw Error("请更新家庭库服务端以同步书签。");
    for(const edit of pending(book)){
      const found=remote.find(m=>same(m,edit));
      if(edit.change==="add" && found && found.quote!==edit.quote)
        throw Error("书签附近的原文已变化，请核对下载。");
      const send=edit.change==="add" ? !found : found?.id===edit.id && found.quote===edit.quote;
      if(send){
        const active=await update(book,items=>{
          const live=items.find(m=>m.token===edit.token);
          if(!live)return false;
          live.sending=true;
          return true;
        });
        if(!active)continue;
      }
      let id=found?.id;
      try{
        if(send && edit.change==="add"){
          const result=await call(route(book.id)+"/bookmarks","POST",
            {page:edit.page,offset:edit.offset,expectedQuote:edit.quote});
          id=result.id;
        }else if(send){
          await call("/me/bookmarks/"+edit.id,"DELETE");
        }
      }catch(error){
        if(error.status>=400 && error.status<500){
          await update(book,items=>{
            const live=items.find(m=>m.token===edit.token);
            if(!live)return false;
            delete live.sending;
            return true;
          });
        }
        throw error;
      }
      await update(book,items=>{
        const index=items.findIndex(m=>m.token===edit.token);
        if(index===-1)return false;
        if(edit.change==="remove")items.splice(index,1);
        else items[index]={page:edit.page,offset:edit.offset,quote:edit.quote,id};
        return true;
      });
    }
  }
  return {rows,pending,quoted,refreshed,add,remove,sync};
})();
