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
    await swipe(310,78);await page.waitForFunction(()=>reading.page===0 && reading.offset>0);await idle();
    const first=await page.evaluate(()=>({scroll:scrollY,offset:reading.offset,page:reading.page}));
    if(first.scroll<=0 || first.scroll>740)throw Error("Skipped a screen");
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
    for(let n=0;n<8 && !await page.evaluate(()=>reading.page>0);n++){await swipe(310,78);await idle();}
    await page.waitForFunction(()=>reading.page===1);
    await swipe(75,308);await page.waitForFunction(()=>reading.page===0 && reading.offset>0);await idle();
    stage="edge and center";
    await tap(60,380);
    await page.waitForFunction(off=>reading.offset<off,first.offset);await idle();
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
    stage="publication forward swipe";await swipe(300,82);
    await page.waitForFunction(()=>editionView.frame.contentWindow.scrollY>0 && editionView.section===editionView.sections[0]);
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
