const {run} = require("./webview_session.cjs");
const action = process.argv[6];
run(async ({evaluate,until,credentials}) => {
  const idle='!document.body.hasAttribute("aria-busy")';
  await until('document.querySelector("#books h2")?.textContent.endsWith("渡口笔记") && '+idle, "old book");
  await evaluate('[...document.querySelectorAll("#books .card button")].find(b=>b.textContent==="离线阅读").click()');
  await until('document.querySelector("#text")?.innerText.includes("渡𠮷晨光") && '+idle,"offline original");
  if (action==="edit") {
    const ok=await evaluate(`(async()=>{
      const book=await one("books",owner,current.id);
      const remote=localBookmarks.rows(book);
      if(remote.length!==4)return false;
      for(const mark of remote)await localBookmarks.remove(book,mark);
      const text=activePage.text;
      for(const q of ["新书签","重试","校验","改页"]){
        const offset=Array.from(text.slice(0,text.indexOf(q))).length;
        await localBookmarks.add(book,{page:0,offset,quote:localBookmarks.quoted(text,offset)});
      }
      return localBookmarks.pending(await one("books",owner,current.id)).length===8;
    })()`);
    if(!ok) throw Error("expected eight offline bookmark edits");
  }else{
    const state=await evaluate(`(async()=>{
      const book=await one("books",owner,current.id);
      const copy=localBookmarks.rows(book).find(m=>m.localOnly && m.quote.startsWith("改页"));
      if(!copy || copy.id || copy.change)return [];
      await localBookmarks.remove(book,copy);
      const reread=await one("books",owner,current.id);
      if(localBookmarks.pending(reread).length!==1 || localBookmarks.rows(reread).some(m=>m.quote.startsWith("改页")))return [];
      return localBookmarks.rows(reread).map(m=>[m.quote.split("。")[0],m.change||"clean",m.id]);
    })()`);
    if(state.length!==5 || !["新书签","重试","重建","保留"].every(q=>
      state.some(([text,change,id])=>text===q && change==="clean" && id===credentials.ids[q])) ||
      !state.some(([text,change])=>text==="校验" && change==="add"))
      throw Error("incorrect old shelf after recovery "+JSON.stringify(state));
  }
},{openVideos:false,login:false}).catch(e=>{console.error(e.message);process.exitCode=1;});
