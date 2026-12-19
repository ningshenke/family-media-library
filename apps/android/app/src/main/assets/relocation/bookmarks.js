"use strict";

// The old origin is never contacted. Its offline book owns the pending edits,
// including those outside the current partial download. Page the edits, not books.
async function movedBookmarks(op,owner,input) {
  if(op==="bookmarkList"){
    const limit=20, after=input.after;
    return transaction(["books"],"readonly",({books})=>new Promise((resolve,reject)=>{
      const range=after ? IDBKeyRange.bound([owner,after[0]],[owner,[]]) : prefix(owner);
      const cursor=books.openCursor(range), items=[];
      cursor.onerror=()=>reject(cursor.error);
      cursor.onsuccess=()=>{
        const row=cursor.result;
        if(!row){ resolve({items}); return; }
        const book=row.value;
        const changes=(book.bookmarkState?.rows || []).filter(m=>m.change && m.token &&
          (!after || book.id!==after[0] || m.token>after[1]));
        // Tokens survive an acknowledgement of another edit, unlike an array index.
        changes.sort((a,b)=>a.token<b.token?-1:a.token>b.token?1:0);
        for(const mark of changes){
          if(items.length===limit){
            const last=items[limit-1];
            resolve({items,after:[last.id,last.token]});
            return;
          }
          items.push({id:book.id,title:book.title,token:mark.token,page:mark.page,
            deleting:mark.change==="remove",excerpt:Array.from(mark.quote).slice(0,16).join("")});
        }
        row.continue();
      };
    }));
  }

  return transaction(["books"],op==="bookmarkDraft"?"readonly":"readwrite",async ({books})=>{
    const book=await read(books.get([owner,input.id]));
    const rows=book?.bookmarkState?.rows || [];
    const index=rows.findIndex(m=>m.change && m.token===input.token);
    const live=rows[index];
    if(!live || !["add","remove"].includes(live.change) ||
       !Number.isSafeInteger(live.page) || live.page<0 ||
       !Number.isSafeInteger(live.offset) || live.offset<0 ||
       typeof live.quote!=="string" || Array.from(live.quote).length>40 ||
       (live.change==="remove" && !(Number.isSafeInteger(live.id) && live.id>0)))
      throw Error("旧书签已变化，请重新核对。");
    const record={book:input.id,page:live.page,offset:live.offset,quote:live.quote};
    const stamp=sha256(JSON.stringify([book.gen,live.token,live.change,live.id,record]));
    if(op==="bookmarkDraft")return {record,stamp,deleting:live.change==="remove",serverId:live.id};
    if(stamp!==input.stamp)throw Error("旧书签已变化，请重新核对。");
    if(op==="bookmarkReserve"){
      // Match normal offline sync: an ambiguous network failure must be retried
      // before the user can cancel a possibly committed addition.
      live.sending=true;
    }else if(op==="bookmarkFinish"){
      if(input.relocated){
        if(live.change!=="add" || !Number.isSafeInteger(input.current?.id) || input.current.id<=0)
          throw Error("无法确认新位置的书签。");
        // A different edition can put a different passage here. Keep the
        // original anchor usable offline without linking its delete to the new ID.
        rows[index]={page:live.page,offset:live.offset,quote:live.quote,token:live.token,localOnly:true};
      }else if(input.current){
        const {id,quote}=input.current;
        if(!Number.isSafeInteger(id) || id<=0 || quote!==live.quote)
          throw Error("新书房的书签已变化，请重新核对。");
        rows[index]={id,quote,page:live.page,offset:live.offset};
      }else rows.splice(index,1);
    }else throw Error("未知的书签操作。");
    await read(books.put({...book,bookmarkState:{stamp:uid(),rows}}));
    return {};
  });
}
