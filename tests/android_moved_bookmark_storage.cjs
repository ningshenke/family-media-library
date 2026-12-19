// Test the installed (network-disabled) bridge against disposable book rows.
const {run} = require("./webview_session.cjs");
run(async ({evaluate,until})=>{
  await until('typeof movedBookmarks==="function"', "bookmark recovery bridge");
  const ok=await evaluate(`(async()=>{
    const who="fixture-"+uid(), other=who+"-other";
    const put=(owner,id,count,gen)=>transaction(["books"],"readwrite",async ({books})=>{
      const rows=Array.from({length:count},(_,i)=>({token:String(i).padStart(3,"0"),
        change:"add",quote:"青山",page:i,offset:0}));
      await read(books.put({owner,id,gen,title:"山行",bookmarkState:{rows,stamp:uid()}}));
    });
    const call=(op,data)=>movedBookmarks("bookmark"+op,who,data);
    try{
      await put(who,"a",24,"initial");
      await put(who,"b",17,"other");
      await put(other,"a",1,"other");
      const a=await call("List",{});
      if(a.items.length!==20 || !a.after)return false;
      const one=a.items[19];
      const key={...one,stamp:(await call("Draft",one)).stamp};
      await call("Reserve",key);
      if(!(await call("Draft",one)).record)return false;
      await call("Finish",{...key,current:{id:601,quote:"青山"}});
      const b=await call("List",{after:a.after});
      const c=await call("List",{after:b.after});
      const all=[...a.items,...b.items,...c.items];
      if(b.items.length!==20 || c.items.length!==1 || c.after ||
          new Set(all.map(m=>m.id+":"+m.token)).size!==41)return false;
      const last=c.items[0];
      const draft=await call("Draft",last);
      await put(who,"b",17,"replacement");
      for(const op of ["Reserve","Finish"]){
        let refused=false;
        try{await call(op,{...last,stamp:draft.stamp,current:{id:602,quote:"青山"}});}
        catch(e){refused=e.message.includes("已变化");}
        if(!refused)return false;
      }
      return (await movedBookmarks("bookmarkList",other,{})).items.length===1 &&
        (await call("Draft",last)).stamp!==draft.stamp;
    }finally{
      await transaction(["books"],"readwrite",async({books})=>{
        await read(books.delete(prefix(who)));await read(books.delete(prefix(other)));
      });
    }
  })().catch(error=>String(error.stack||error))`);
  if(typeof ok==="string")throw Error(ok);
  if(!ok)throw Error("recovery receipt or cursor is invalid");
  console.log("PASS installed bridge, 41 edits, removed cursor, stale receipt and account scope");
},{openVideos:false,login:false,installedRecovery:true}).catch(e=>{console.error(e.message);process.exitCode=1;});
