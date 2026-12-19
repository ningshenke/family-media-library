async page=>{
  let stage="login";
  try{
    await page.setViewportSize({width:390,height:740});
    const cdp=await page.context().newCDPSession(page);
    await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:5});
    async function touch(type,x,y){await cdp.send("Input.dispatchTouchEvent",{type,touchPoints:x==null?[]:[{x,y}]});}
    async function swipe(x1,x2,y=380){
      await touch("touchStart",x1,y);
      for(let i=1;i<=5;i++)await touch("touchMove",x1+(x2-x1)*i/5,y);
      await touch("touchEnd");
    }
    async function tap(x,y){await touch("touchStart",x,y);await touch("touchEnd");}
    const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
    const el=id=>page.locator("#"+id);
    await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);await el("enter").click();
    async function open(title){
      await el("books").locator(".book").filter({has:page.getByRole("heading",{name:title,exact:true})})
        .getByRole("button",{name:title,exact:true}).click();
      await el("text").waitFor();await idle();
    }
    await open("渡口");
    const location=()=>page.evaluate(()=>[scrollY,reading.page,reading.offset].join());
    const at=await location();
    const row=()=>el("moreReading").getAttribute("aria-expanded");
    await tap(195,375);await el("searchInBook").waitFor({timeout:3000});
    if(await row()!=="true" || await location()!==at)throw Error("Centre tap moved text");
    await tap(195,375);await el("searchInBook").waitFor({state:"hidden",timeout:3000});
    if(await row()!=="false" || await location()!==at)throw Error("Second tap moved text");
    await tap(195,375);await tap(195,375);await page.waitForTimeout(460);
    if(await row()!=="false" || await location()!==at)throw Error("Double tap toggled the toolbar");
    await page.evaluate(()=>getSelection()?.removeAllRanges());
    await el("moreReading").click();await el("openTypeset").click();await el("readingSheet").waitFor();
    if(!await el("typesetPane").isVisible())throw Error("Missing typesetting controls");
    await el("closeTypeset").click();
    await el("enterReadingFocus").click();
    await page.waitForFunction(()=>document.documentElement.dataset.readingFocus==="page" && !document.querySelector("#back").offsetHeight);
    stage="first screen";
    const lastVisible=await el("text").evaluate(article=>{
      const nodes=document.createTreeWalker(article,NodeFilter.SHOW_TEXT);
      const range=document.createRange();
      let index=0,last=-1;
      while(nodes.nextNode()){
        let p=0;
        for(const ch of nodes.currentNode.data){
          range.setStart(nodes.currentNode,p);p+=ch.length;range.setEnd(nodes.currentNode,p);
          const rect=range.getBoundingClientRect();
          if(rect.width && rect.bottom<=innerHeight)last=index;
          index++;
        }
      }
      return last;
    });
    await swipe(310,78);await page.waitForFunction(()=>reading.page===0 && reading.offset>0);await idle();
    const first=await page.evaluate(()=>({scroll:scrollY,offset:reading.offset,page:reading.page}));
    const gap=await el("text").evaluate((a,[last,next])=>
      Array.from(a.textContent).slice(last+1,next).join("").trim(),[lastVisible,first.offset]);
    if(first.scroll<=0 || first.offset<=lastVisible || gap)throw Error("Skipped or repeated a line");
    stage="selection";
    await el("text").evaluate(a=>{
      const nodes=document.createTreeWalker(a,NodeFilter.SHOW_TEXT);
      const start=nodes.nextNode(),range=document.createRange();
      range.setStart(start,2);range.setEnd(start,6);getSelection().removeAllRanges();getSelection().addRange(range);
    });
    await swipe(310,78);
    if(!await page.evaluate(p=>reading.page===p.page && reading.offset===p.offset && Math.abs(scrollY-p.scroll)<2,first))
      throw Error("Selection caused navigation");
    await page.evaluate(()=>getSelection().removeAllRanges());
    const saved=await page.evaluate(()=>api("/books/"+reading.book.id));
    if(saved.page!==first.page || saved.offset!==first.offset)throw Error("Viewport position did not reach server");
    stage="boundary";
    // A gesture near the end of a page may land on the continuation.
    // Wait for its text to arrive instead of touching the empty loading slot.
    const ready=()=>page.waitForFunction(()=>
      document.elementFromPoint(60,380)?.closest("#text,#flowText") &&
      document.elementFromPoint(310,380)?.closest("#text,#flowText"));
    const starts=[first.offset];
    for(let n=0;n<8;n++){
      await ready();
      const from=starts.at(-1);
      await swipe(310,78);
      await page.waitForFunction(off=>reading.page>0 || reading.offset>off,from);
      await idle();
      if(await page.evaluate(()=>reading.page>0))break;
      starts.push(await page.evaluate(()=>reading.offset));
    }
    await page.waitForFunction(()=>reading.page===1);
    const backTo=async off=>{
      await page.waitForFunction(off=>reading.page===0 && reading.offset===off,off);
      await idle();
    };
    await swipe(75,308);await backTo(starts.pop());
    stage="edge and center";
    await ready();await tap(60,380);await backTo(starts.pop() ?? 0);
    stage="tap center";await ready();
    await tap(195,375);
    await page.waitForFunction(()=>document.documentElement.classList.contains("showFocusExit"));
    await el("exitReadingFocus").click();await idle();
    if(await page.evaluate(()=>!!document.documentElement.dataset.readingFocus || !document.querySelector("#readingShortcuts #back").offsetHeight ||
        !document.querySelector("#searchInBook").offsetHeight ||
        !document.querySelector("#readingDock").offsetHeight))throw Error("Reader controls stayed hidden");
    await el("back").click();await idle();
    stage="publication";
    await open("海港");await el("toggleTools").click();await el("openEdition").click();await el("editionDialog").waitFor();await idle();
    await el("enterEditionFocus").click();
    await page.waitForFunction(()=>document.documentElement.dataset.readingFocus==="edition" && !document.querySelector(".editionFooter").offsetHeight);
    stage="publication forward swipe";
    // Hold a real progress write. A swipe during that write must stay in
    // the reader without committing another position or going back in history.
    const progress="**/api/v1/books/*/progress";
    let release;
    const pending=new Promise(resolve=>{release=resolve;});
    await page.route(progress,async r=>{await pending;await r.continue();},{times:1});
    try{
      const saving=page.waitForRequest(progress,{timeout:5000});
      await swipe(300,82);await saving;
      await page.waitForFunction(()=>editionView.frame.contentWindow.scrollY>0 && editionView.section===editionView.sections[0]);
      stage="reverse swipe while saving";
      const top=await page.evaluate(()=>editionView.frame.contentWindow.scrollY);
      await swipe(82,300);await page.waitForTimeout(400);
      if(!await page.evaluate(y=>document.body.hasAttribute("aria-busy") &&
          document.querySelector("#editionDialog").open && editionView.frame.contentWindow.scrollY===y,top))
        throw Error("swipe left the pending screen");
    }finally{release();}
    await idle();
    stage="publication reverse swipe";await swipe(82,300);
    await page.waitForFunction(()=>editionView.frame.contentWindow.scrollY<25);
    stage="publication footnote";
    await page.frameLocator("#editionStage iframe").getByText("潮汐注",{exact:true}).click();
    await page.waitForFunction(()=>editionView.path.endsWith("two.xhtml") && editionView.history.length>0);await idle();
    await page.keyboard.press("Escape");
    await page.waitForFunction(()=>!document.documentElement.dataset.readingFocus && document.querySelector("#editionDialog").open);
    await el("editionReturn").click();
    await page.waitForFunction(()=>editionView.path.endsWith("one.xhtml"));
  }catch(error){
    const state=await page.evaluate(()=>({status:document.querySelector("#status")?.textContent,focus:document.documentElement.dataset.readingFocus,
      url:location.pathname,title:document.title,page:typeof reading==="undefined"?null:reading?.page,scroll:scrollY,height:innerHeight,article:document.querySelector("#text")?.getBoundingClientRect().toJSON()}));
    throw Error(stage+" "+JSON.stringify(state)+" "+error.message);
  }
}
