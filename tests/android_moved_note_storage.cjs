// Exercise the installed recovery helper's IndexedDB transactions in a synthetic namespace.
const {run} = require("./webview_session.cjs");
run(async ({evaluate,until}) => {
  await until('typeof movedNotes==="function"', "APK recovery view");
  const result = await evaluate(`(async () => {
    const who = "fixture-"+uid(), book="book", fresh="new";
    const row = {owner:who,id:book,page:0,offset:0,endOffset:1,quote:"舟",note:"手稿",tags:[],color:"blue",
      revision:0,dirty:"save",stamp:"initial"};
    try {
      await transaction(["books","notes"],"readwrite",async s=>{
        await read(s.books.add({owner:who,id:book,title:"分页演练",gen:"initial"}));
        for(let i=0;i<28;i++) await read(s.notes.add({...row,key:"f"+i}));
        await read(s.notes.add({...row,key:fresh}));
        await read(s.notes.add({...row,key:"s17",serverId:17,revision:1,quote:"山",note:"尚未处理"}));
      });
      const a=await movedNotes("noteList",who,{});
      const b=await movedNotes("noteList",who,{after:a.after});
      const keys=new Set([...a.items,...b.items].map(i=>i.key));
      if(a.items.length!==25 || b.items.length!==5 || b.after!==null || keys.size!==30) throw Error("cursor");
      const ack={id:book,key:fresh,stamp:"older",current:{id:17,revision:2,color:"blue",note:"手稿",tags:[]}};
      let stale=false;
      try {await movedNotes("noteFinish",who,ack);} catch(e){stale=e.message.includes("已变化");}
      if(!stale) throw Error("stale draft acknowledged");
      const saved=await movedNotes("noteFinish",who,{...ack,stamp:"initial"});
      const rows=await list("notes",who,book);
      if(saved.separateCopy!==true || !rows.some(n=>n.key==="s17" && n.dirty==="save" && n.note==="尚未处理") ||
        !rows.some(n=>n.localOnly && n.note==="手稿") || rows.some(n=>n.key===fresh)) throw Error("receipt");
      return true;
    } finally {
      await transaction(["books","notes"],"readwrite",async s=>{
        await read(s.notes.delete(prefix(who)));await read(s.books.delete([who,book]));
      });
    }
  })()`);
  if(result!==true)throw Error("Missing recovery verification");
  console.log("PASS installed APK storage: paged drafts, stale phone edit, distinct dirty notes with the same numeric ID");
},{openVideos:false,login:false,installedRecovery:true}).catch(e=>{console.error(e.message);process.exitCode=1});
