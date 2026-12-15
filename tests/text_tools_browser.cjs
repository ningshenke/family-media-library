async page=>{
  const id=s=>page.locator("#"+s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async l=>{await idle();await l.click({timeout:5000});await idle();};
  const press=s=>click(id(s));
  const open=()=>press("toggleTools");
  const check=(ok,reason)=>{if(!ok)throw Error(reason);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const position=()=>id("text").evaluate(n=>[scrollY,n.getBoundingClientRect().top,document.documentElement.scrollWidth]);
  async function select(value){
    await id("text").evaluate((article,value)=>{
      const walker=document.createTreeWalker(article,NodeFilter.SHOW_TEXT);
      while(walker.nextNode()){
        const text=walker.currentNode,i=text.data.indexOf(value);
        if(i<0)continue;
        const r=document.createRange();
        r.setStart(text,i);r.setEnd(text,i+value.length);
        const sel=getSelection();sel.removeAllRanges();sel.addRange(r);
        return;
      }
      throw Error("quote not found");
    },value);
    await id("selectionActions").waitFor({timeout:3000});
  }
  async function annotate(local,quote,note){
    await select(quote);await press("selectionNote");
    const saved=await id(local?"quote":"noteQuote").textContent();
    check(saved===quote,"incorrect quote "+saved);
    await id(local?"note":"noteBody").fill(note);
    await click(id("noteForm").locator(".primary"));
    await open();
    const section=id(local?"localPageNotes":"pageNotes");
    await click(section.locator("summary"));
    check((await section.innerText()).includes(note),"annotation missing");
    await press("closeActions");
  }
  async function checkTools(local){
    check(!await id("toc").isVisible() && await id("openChapters").isVisible(),"duplicate contents");
    check((await position())[1]<120,"tools before text");
    await press("moreReading");await press("nextScreen");
    for(const [width,height] of [[390,844],[320,568],[740,360],[1160,720]]){
      await page.setViewportSize({width,height});
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      const before=await position();
      await open();
      check(await id("undoJump").isHidden(),"ordinary screen turn created a jump");
      check(await id("readerActions").evaluate(el=>el.open && el.scrollWidth<=el.clientWidth+1 &&
        Array.from(document.querySelectorAll("#readingDock > button:not([hidden])")).filter(b=>b.offsetHeight).every(b=>{
          const r=b.getBoundingClientRect();
          return r.width>=42 && r.left>=-1 && r.right<=innerWidth+1 && r.bottom<=innerHeight+1;
        })),"tools overflow "+width);
      await page.keyboard.press("Escape");
      await id("readerActions").waitFor({state:"hidden"});
      const after=await position();
      check(Math.abs(after[1]-before[1])<2 && before[0]>0,"sheet shifted text "+before+" -> "+after);
    }
    await page.setViewportSize({width:390,height:844});
    await open();await press("toolFocus");
    check(await page.evaluate(()=>document.documentElement.dataset.readingFocus==="page"),"enter focus");
    check(await id("readingDock").isHidden(),"controls cover text");
    await page.keyboard.press("Tab");
    check(await id("exitReadingFocus").evaluate(b=>b===document.activeElement),"keyboard toolbar access");
    await open();await press("toolFocus");
    check(await page.evaluate(()=>!document.documentElement.dataset.readingFocus),"exit focus");
    if(!local){
      await open();await click(id("speechTools").locator("summary"));
      check(await id("speechStart").isVisible() && await id("speechRate").isVisible(),"narration inaccessible");
      await press("closeActions");
    }
    await press("openChapters");await id("filterChapter").fill("潮生");
    await click(id("chapterRows").locator("button").first());
  }
  let stage="online";
  try{
    await page.setViewportSize({width:390,height:844});
    await id("name").fill("馆员");await id("password").fill(FIXTURE_PASSWORD);await press("enter");
    await click(id("books").locator(".volumeName"));
    await id("text").waitFor();await idle();
    await checkTools(false);
    stage="online selection";
    await select("第1行");await press("selectionPoint");
    await id("readingNotice").filter({hasText:"书签"}).waitFor({timeout:5000});
    await annotate(false,"第2行，灯影🌙","船上的灯");
    await open();await press("downloadBook");await press("download");
    const read=id("books").getByRole("button",{name:"离线阅读",exact:true});
    await read.waitFor();await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    await page.context().setOffline(true);await page.reload();
    stage="offline";
    await click(read);await checkTools(true);
    stage="local selection";
    await select("第3行");await press("selectionPoint");
    await id("readingNotice").filter({hasText:"书签已保存在本机"}).waitFor({timeout:3000});
    await select("第3行");await open();await click(id("localPageNotes").locator("summary"));
    await press("pin");
    await id("readingNotice").filter({hasText:"已记住"}).waitFor({timeout:3000});
    check(await page.evaluate(async()=>(await one("positions",owner,current.id)).offset===
      Array.from(activePage.text.split("第3行")[0]).length),"offline pin offset");
    await annotate(true,"第4行，灯影🌙","离线记下的灯");
    stage="offline search";
    await open();await click(id("findText").locator("summary"));
    await id("queryText").fill("渡月");await click(id("textQuery").locator("button"));
    await click(id("matches").locator("button").first());
    check(!await id("readerActions").isVisible() && (await id("text").innerText()).includes("渡月"),"jump");
    await open();await click(id("findText").locator("summary"));await press("findBack");
    check((await id("text").innerText()).includes("潮生") && !await id("readerActions").isVisible(),"return");
    await open();await press("toolLeave");await read.waitFor();
    await page.context().setOffline(false);
    await id("localFlags").waitFor({state:"hidden",timeout:20000});
    check(!errors.length,errors.join(", "));
    return "trayOK";
  }catch(e){
    const message=await id("readerActions").textContent({timeout:1000}).catch(()=>"");
    throw Error(stage+" "+errors.join(", ").slice(0,160)+" "+e.message.slice(0,350)+" "+message.slice(-125));
  }finally{await page.context().setOffline(false);}
}