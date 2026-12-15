async page=>{
  const id=s=>page.locator("#"+s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const press=async s=>{await idle();await id(s).click({timeout:5500});await idle();};
  const check=(ok,reason)=>{if(!ok)throw Error(reason);};
  const cards=page.locator("#books > .bookDownload:visible"),book=cards.filter({hasText:"青山渡"});
  const cover=book.getByRole("button",{name:"打开《青山渡》",exact:true});
  const flag=page.locator('#localFlags [data-flag="pending"]');
  const errors=[];
  page.on("pageerror",err=>errors.push(err.message));
  let stage="prepare";
  try{
    const origin=await page.evaluate(()=>location.origin);
    await page.setViewportSize({width:390,height:844});
    await id("name").fill("馆员");await id("password").fill(FIXTURE_PASSWORD);
    await press("enter");await id("collection").waitFor();
    await page.goto(origin+"/offline/");
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    for(const title of ["远方的群山和灯塔下那条开满野花的小路","青山渡"]){
      await press("catalog");
      await id("catalogBook").selectOption({label:title});await idle();
      if(title==="青山渡"){await id("first").fill("3");await id("last").fill("6");}
      await press("download");
      await cards.filter({hasText:title}).waitFor({timeout:8500});
    }
    stage="extend toward saved point";
    await book.getByRole("button",{name:"补到上次位置"}).click({timeout:4500});await idle();
    check((await id("pickSummary").innerText()).includes("3–172") && await id("pickKeep").isChecked(),
      "missing intermediate pages or saved chapter");
    await press("chooseBack");
    stage="partial range";
    await page.context().setOffline(true);
    await page.reload();
    await cover.waitFor({timeout:5500});await idle();
    const warning=await book.locator(".outsideRange").innerText({timeout:4000});
    check(warning.includes("已下载第 3–6 页") && warning.includes("上次在第 163 页，未下载"),warning);
    await cover.click();await idle();
    const preview=await page.evaluate(async()=>{
      const p=await one("positions",owner,current.id);
      return [activePage.number,offlineOffset,p.page,Boolean(p.dirty)];
    });
    check(preview.join()==="2,0,162,false","preview changed progress "+JSON.stringify(preview));
    stage="bookmark outside range";
    await press("toggleTools");await id("bookMarks").locator("summary").click();
    const outside=id("marks").locator(".resultButton").filter({hasText:"此页未下载"});
    await outside.waitFor({timeout:3500});
    check(await outside.isDisabled() && (await outside.innerText()).includes("第 163 页"),"missing range hint");
    await press("saveBookmark");
    check(await page.evaluate(async()=>{
      const p=await one("positions",owner,current.id);
      const copy=await one("books",owner,current.id);
      return p.page===162 && !p.dirty && localBookmarks.pending(copy).length===1;
    }),"bookmark in partial preview overwrote progress");
    await press("closeActions");
    await press("openChapters");await press("leaveBook");
    await book.locator(".outsideRange").waitFor({timeout:4000});
    stage="filter";
    await flag.waitFor({timeout:5000});
    check(await flag.innerText()==="待同步 1","count pending works");
    await id("localQuery").fill("远方");
    await flag.click();
    check(await cards.count()===1 && await cover.isVisible(),"pending filter");
    await flag.click();
    check(await cards.count()===2,"pending filter reset");
    stage="intentional navigation";
    await cover.click();await press("openProgress");await press("nextChapter");
    const label=await id("openProgress").getAttribute("aria-label");
    await press("openChapters");await press("leaveBook");
    const meter=book.locator(".deviceMeter progress");
    await meter.waitFor({timeout:5000});
    const info=await book.locator(".deviceInfo").innerText();
    check(info.includes("第4章") && info.includes("渡口的灯") && info.includes("第 4 / 245 页"),info);
    check(label===await meter.getAttribute("aria-label") && label.startsWith("全书进度 "),label+" "+info);
    stage="card layout";
    for(const width of [320,390,844,1280]){
      await page.setViewportSize({width,height:780});
      check(await cards.evaluateAll(nodes=>nodes.length===2 && nodes.every(card=>
        card.scrollWidth<=card.clientWidth+1) && document.documentElement.scrollWidth<=innerWidth),"overflow at "+width);
    }
    stage="reconnect";
    await page.context().setOffline(false);
    await flag.waitFor({state:"hidden",timeout:18000});
    check(!errors.length,errors.join(", "));
    return "bookCardsOK";
  }catch(e){
    const msg=await id("message").textContent({timeout:1000}).catch(()=>"");
    throw Error(stage+" "+msg+" "+errors.join(", ").slice(0,100)+" "+e.message.slice(0,300));
  }finally{await page.context().setOffline(false);}
}
