async page=>{
  const id=s=>page.locator("#"+s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async l=>{await idle();await l.click({timeout:5000});await idle();};
  const press=s=>click(id(s));
  const check=(ok,reason)=>{if(!ok)throw Error(reason);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const open=async()=>{
    await press("toggleTools");await click(id("bookMarks").locator("summary"));
    await id("toolTitle").filter({hasText:"本书书签"}).waitFor({timeout:3000});
    await id("bookmarkPreview").filter({hasText:"第"}).waitFor({timeout:3000});
  };
  const read=id("books").getByRole("button",{name:"离线阅读",exact:true});
  const rows=id("marks").locator(".bookmarkRow");
  let stage="login";
  try{
    await page.setViewportSize({width:390,height:844});
    await id("name").fill("馆员");await id("password").fill(FIXTURE_PASSWORD);await press("enter");
    await click(id("books").locator(".volumeName"));await id("text").waitFor();await idle();
    await open();await rows.first().waitFor();
    check(await rows.count()===2,"initial bookmarks");
    await press("returnTools");await press("downloadBook");await press("download");
    await read.waitFor();await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    await page.context().setOffline(true);await page.reload();
    stage="initial offline snapshot";
    await click(read);await open();await rows.first().waitFor({timeout:3500});
    check(await rows.count()===2,"download did not cache remote marks");
    // Forks restored from the same backup can allocate one ID at different
    // positions. The second mark must still open, and a stale one must fail.
    check(await page.evaluate(async()=>{
      const book=await one("books",owner,current.id);
      const [first,other]=localBookmarks.rows(book);
      const raw={...other,id:first.id};
      const selected={kind:"bookmark",book:book.id,gen:book.gen,raw};
      const fork={...book,bookmarkState:{rows:[first,raw]}};
      await localNotebook.verify(selected,fork);
      try{
        await localNotebook.verify(selected,{...fork,bookmarkState:{rows:[first]}});
        return false;
      }catch(error){return error.message.includes("已变化");}
    }),"reused ID at a different anchor");
    await click(rows.filter({hasText:"第12行"}).locator(".resultButton"));
    check(await page.evaluate(()=>offlineOffset===Array.from(activePage.text.split("第12行")[0]).length &&
      document.querySelector("#text mark.focus")?.textContent==="第"),"wrong first jump");
    await open();
    check((await id("bookmarkPreview").innerText()).includes("第12行"),"wrong preview");
    await press("closeActions");
    stage="selection";
    const pick=async line=>{
      await id("text").evaluate((article,line)=>{
        const nodes=document.createTreeWalker(article,NodeFilter.SHOW_TEXT);
        while(nodes.nextNode()){
          const t=nodes.currentNode,i=t.data.indexOf(line);
          if(i<0)continue;
          const r=document.createRange();r.setStart(t,i);r.setEnd(t,i+line.length);
          const sel=getSelection();sel.removeAllRanges();sel.addRange(r);return;
        }
        throw Error("missing line");
      },line);
      await press("selectionPoint");
    };
    await pick("第14行");
    await id("readingNotice").filter({hasText:"保存在本机"}).waitFor({timeout:3000});
    await pick("第14行");
    await id("readingNotice").filter({hasText:"已有书签"}).waitFor({timeout:3000});
    check(await page.evaluate(async()=>(await one("positions",owner,current.id)).offset===
      Array.from(activePage.text.split("第12行")[0]).length),"selection overwrote progress");
    await open();
    await rows.filter({hasText:"待同步"}).waitFor({timeout:3000});
    for(const [width,height] of [[320,568],[740,360],[1280,800],[390,844]]){
      await page.setViewportSize({width,height});
      check(await id("readerActions").evaluate(el=>el.scrollWidth<=el.clientWidth+1 &&
        [...el.querySelectorAll(".bookmarkRow button")].every(b=>b.offsetHeight>=40 && b.offsetWidth>=40)),
        "bookmark overflow or small targets "+width);
    }
    stage="offline removals";
    for(const line of ["第12行","第8行"]){
      await page.evaluate(()=>{window.confirm=message=>message.includes("移除这条书签");});
      await click(rows.filter({hasText:line}).locator("button").last());
    }
    check(await rows.count()===1,"removed wrong marks");
    await press("closeActions");await press("back");await read.waitFor();
    check(await page.evaluate(async()=>{
      const [book]=await list("books",owner);
      return bookProtection(book,null,[],null)==="待同步" && localBookmarks.pending(book).length===3;
    }),"pending edits can be erased");
    stage="cold offline reopen";
    await page.reload();await click(read);await open();
    await rows.filter({hasText:"第14行"}).waitFor({timeout:3000});
    await click(rows.first().locator(".resultButton"));
    check(await page.evaluate(()=>offlineOffset===Array.from(activePage.text.split("第14行")[0]).length),
      "reopened at the wrong scalar offset");
    await press("back");await read.waitFor();
    check(!errors.length,errors.join(", "));
    return "offlineEditsOK";
  }catch(e){throw Error(stage+" "+errors.join(", ").slice(0,120)+" "+e.message.slice(0,340));}
}