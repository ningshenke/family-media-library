async page=>{
  const el=k=>page.locator("#"+k);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const check=(ok,text)=>{if(!ok)throw Error(text);};
  const click=async node=>{await idle();await node.click({timeout:5000});await idle();};
  const panel=el("seriesDialog");
  const button=name=>panel.getByRole("button",{name,exact:true});
  const tiles=panel.locator(".seriesTiles button");
  const state=key=>panel.locator('.directoryFilters [data-state="'+key+'"]');
  const numbers=()=>tiles.evaluateAll(rows=>rows.map(n=>Number(n.dataset.number)));
  const lookup=async n=>{
    await panel.getByPlaceholder("输入话数").fill(n);
    await click(button("查找"));
  };
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  let stage="online";
  try{
    await page.setViewportSize({width:390,height:844});
    await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);await click(el("enter"));
    await el("homeIssues").waitFor();
    await click(el("homeIssues").locator(".issuePicker"));
    const intro=el("issueBrowser").locator(".issueIntro");
    await click(intro.locator("summary"));
    check((await intro.innerText()).includes("风从山间来"),"Cover metadata was not resolved");
    await click(el("issueBrowser").locator(".issueDownload"));
    await panel.waitFor();await idle();
    stage="download";
    await click(button("整套全选"));
    await click(button("49–52"));
    for(const i of [49,50,51])await click(tiles.filter({hasText:"第0"+i+"话"}));
    await click(button("下载所选"));
    await page.waitForFunction(()=>document.querySelector("#message").textContent.includes("漫画已下载"),null,{timeout:45000});
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    stage="offline";
    await page.context().setOffline(true);await page.reload();
    const card=el("books").locator(".seriesCard");
    await click(card.locator(".downloadArt"));
    await panel.locator(".localJacket img").waitFor({timeout:6500});
    check(await panel.locator(".localJacket img").evaluate(img=>img.naturalWidth>0),"PDF cover did not decode");
    check(await state("all").getAttribute("aria-label")==="全部 49 话","Counted missing issues or cover");
    await click(state("reading"));
    check((await numbers()).join(",")==="7,23","Reading classification");
    await click(state("finished"));
    check((await numbers()).join(",")==="5","Finished classification");
    await click(state("new"));
    check(await state("new").getAttribute("aria-label")==="未读 46 话","Skipped issues counted as seen");
    await lookup("第 ０５０ 话");
    check((await panel.getByRole("status").innerText()).includes("没有第 50 话"),"Missing issue selected a neighbour");
    await lookup("０５２");
    check(await tiles.first().evaluate(b=>b.dataset.number==="52" && document.activeElement===b),"Lookup should focus, not open");
    await click(panel.locator(".directoryNav button").last());
    check((await numbers())[0]===52,"Descending order");
    for(const [width,height] of [[320,568],[740,360],[1160,760],[390,844]]){
      await page.setViewportSize({width,height});
      await click(panel.locator(".directoryNav button").first());
      check(await panel.evaluate(p=>{
        const current=p.querySelector(".seriesTiles [aria-current]");
        const box=current.getBoundingClientRect(), grid=p.querySelector(".seriesTiles").getBoundingClientRect();
        return p.scrollWidth<=p.clientWidth+1 && current.dataset.number==="23" &&
          box.y>=grid.y-1 && box.bottom<=grid.bottom+1 && p.querySelector(".directoryFind").getBoundingClientRect().bottom<=innerHeight+1;
      }),"Lost current issue at "+width);
    }
    stage="marks";
    await click(button("关闭"));
    await click(card.locator("details > summary").first());
    const edit=card.locator(".markControl select").first();
    await edit.selectOption("reading");await idle();
    await click(card.locator(".localDirectoryOpen"));
    await click(state("pending"));
    check((await numbers()).join(",")==="5","Draft missing or wrong issue");
    await click(state("reading"));
    check((await numbers()).join(",")==="5,7,23","Draft did not take priority");
    await click(button("关闭"));
    await page.context().setOffline(false);await click(el("sync"));await idle();
    check(!errors.length,errors.join(", "));
    return "directoryOK";
  }catch(e){
    throw Error(stage+" "+e.message.slice(0,270)+" "+errors.join(", ").slice(0,160)+" "+(await panel.innerText({timeout:1000})).slice(0,160));
  }finally{await page.context().setOffline(false);}
}