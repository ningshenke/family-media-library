async page=>{
  const base=new URL(page.url()).origin;
  const id=n=>page.locator("#"+n);
  const dialog=id("seriesDialog"),shelf=page.locator("#books .seriesCard");
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async locator=>{await idle();await locator.click({timeout:6000});};
  const check=(ok,message)=>{if(!ok)throw Error(message);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const snap=async()=>page.evaluate(async()=>{
    const jackets=await offlineJackets.snapshot(owner),art=[...jackets.values()][0];
    return {count:jackets.size,source:art?.source,custom:art?.custom,
      digest:art?.blob && sha256(await art.blob.arrayBuffer()),stamp:art?.stamp,
      books:(await list("books",owner)).map(b=>b.id)};
  });
  const set=book=>page.evaluate(async book=>{
    const [group]=await call("/comic-series?gallery=1");
    await call("/me/comic-jacket","PUT",{...group.jacket,folder:group.folder,book});
  },book);
  const refresh=()=>page.evaluate(async()=>offlineSeries.refresh(await list("books",owner)));
  async function login(name){
    await id("name").fill(name);
    await id("password").fill(FIXTURE_PASSWORD);
    await id("enter").click();
    await id("collection").waitFor({timeout:7000});
    await idle();
  }
  async function imageHash(selector){
    const image=page.locator(selector);
    await image.waitFor({timeout:6000});
    return image.evaluate(async el=>{
      await el.decode();
      const [art]=(await offlineJackets.snapshot(owner)).values();
      const expected=new Image();
      expected.src=URL.createObjectURL(art.blob);
      try{
        await expected.decode();
        const pixels=img=>{
          const c=document.createElement("canvas");
          c.width=img.naturalWidth;c.height=img.naturalHeight;
          const ctx=c.getContext("2d");
          ctx.drawImage(img,0,0);
          return sha256(ctx.getImageData(0,0,c.width,c.height).data.buffer);
        };
        if(pixels(el)!==pixels(expected))throw Error("displayed pixels differ");
        return sha256(await art.blob.arrayBuffer());
      }finally{URL.revokeObjectURL(expected.src);}
    });
  }
  async function download(numbers){
    await click(id("seriesCatalog"));
    for(const n of numbers)await click(dialog.locator(".seriesTiles button").filter({hasText:"第00"+n+"话"}));
    await click(dialog.getByRole("button",{name:"下载所选",exact:true}));
    await page.waitForFunction(()=>document.getElementById("seriesTask").hidden &&
      document.getElementById("message").textContent.includes("漫画已下载"),null,{timeout:25000});
    await idle();
    await shelf.waitFor();
  }
  let stage="login";
  try{
    await page.setViewportSize({width:390,height:844});
    await login("馆员");
    const ids=await page.evaluate(async()=>(await api("/comic-series"))[0].chapters.map(c=>c.book));
    await page.goto(base+"/offline/");
    await page.waitForFunction(()=>!!owner);
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    stage="download without the chosen PDF";
    let previews=0,originals=0,digest;
    page.on("response",response=>{
      if(response.url().endsWith("/"+ids[2]+"/preview")){
        ++previews;
        digest=response.headers()["x-reader-sha256"];
      }else if(response.url().includes("/"+ids[2]+"/"))++originals;
    });
    await download([1,4]);
    const first=await snap(),thumb="#books .seriesCard > .downloadArt img";
    check(first.books.length===2 && !first.books.includes(ids[2]) && first.count===1 &&
      first.custom && first.source===ids[2] && first.digest===digest && !!digest && previews===1 && !originals,
      "expected one verified thumbnail only "+JSON.stringify({first,previews,originals,digest}));
    check(await imageHash(thumb)===digest,"shelf artwork");
    await refresh();
    check(previews===1 && (await snap()).stamp===first.stamp,"unchanged image fetched twice");
    stage="cold offline directory";
    await page.context().setOffline(true);
    await page.reload();
    check(await imageHash(thumb)===digest,"offline shelf lost image");
    const quick=id("quickIssues");
    const tiles=quick.locator(".quickTiles button");
    check(await tiles.evaluateAll(rows=>rows.map(r=>r.dataset.number).join(","))==="1,4","gap replaced by adjacent number");
    await quick.locator("canvas").first().waitFor({timeout:5000});
    const order=quick.locator(".quickOrder");
    await order.selectOption("newest");
    check(await tiles.evaluateAll(rows=>rows.map(r=>r.dataset.number).join(","))==="4,1","newest first");
    await page.evaluate(()=>renderShelf());
    check(await order.inputValue()==="newest" &&
      await tiles.evaluateAll(rows=>rows.map(r=>r.dataset.number).join(","))==="4,1","foreground refresh lost sort");
    await order.selectOption("reading");
    check(await tiles.evaluateAll(rows=>rows.map(r=>r.dataset.number).join(","))==="1,4","restore reading neighborhood");
    for(const [width,height] of [[320,568],[844,390],[1200,800],[390,844]]){
      await page.setViewportSize({width,height});
      check(await quick.evaluate(el=>{
        const rect=el.getBoundingClientRect();
        const card=document.querySelector("#books .seriesCard").getBoundingClientRect();
        return document.documentElement.scrollWidth<=innerWidth && (rect.top>=card.bottom-1 || rect.left>=card.right-1)
          && card.top<heightLimit() && !document.querySelector("#localQuery").getClientRects().length;
        function heightLimit(){return Math.min(190,innerHeight/2);}
      }),"shelf sizing "+width);
    }
    const parts=shelf.locator("details > .card");
    check(!await parts.count(),"created individual controls for a collapsed series");
    await click(shelf.locator("summary"));
    await parts.last().waitFor();
    check(await parts.count()===2,"missing downloaded issues");
    await click(shelf.locator("summary"));
    await click(shelf.locator(".downloadArt"));
    check(await imageHash("#seriesDialog .localJacket img")===digest,"offline directory lost image");
    check(await dialog.locator(".jacketMark").isVisible(),"missing personal cover indicator");
    for(const [width,height] of [[320,568],[844,390],[1200,800],[390,844]]){
      await page.setViewportSize({width,height});
      check(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.querySelector(".directoryStart .primary").getBoundingClientRect().right<=innerWidth),"directory overflow "+width);
    }
    await click(dialog.locator(".directoryPreview"));
    await page.keyboard.press("Escape");
    await dialog.waitFor({state:"hidden"});
    await quick.locator(".numbersOnly").waitFor({timeout:3000});
    check(!await quick.locator("canvas,.localIssueArt").count(),"preview opt-out ignored");
    await page.context().setOffline(false);
    await page.evaluate(async()=>{if(syncing)await syncing;});
    stage="directory artwork and stale response";
    await set(ids[3]);await refresh();
    const changed=await snap();
    check(changed.source===ids[3] && changed.digest && changed.digest!==digest,"directory image not adopted");
    await set(ids[2]);
    let allow,held;
    const ready=new Promise(resolve=>held=resolve),gate=new Promise(resolve=>allow=resolve);
    const pdf="**/"+ids[2]+"/preview";
    await page.route(pdf,async route=>{
      const response=await route.fetch();held();await gate;await route.fulfill({response});
    });
    const stale=refresh();
    await Promise.race([ready,page.waitForTimeout(8000).then(()=>{throw Error("preview not requested");})]);
    await set(ids[5]);await refresh();
    allow();await stale;
    await page.unroute(pdf);
    const newer=await snap();
    check(newer.source===ids[5] && newer.digest && newer.digest!==digest,"late response overwrote CBZ");
    stage="bad checksum and recovery";
    await set(ids[2]);
    await page.route(pdf,route=>route.fulfill({contentType:"image/jpeg",body:"broken",headers:{"x-reader-sha256":"00"}}));
    await refresh();
    check(!(await snap()).digest,"unverified image or old choice retained");
    await page.unroute(pdf);
    await click(id("sync"));await idle();
    check((await snap()).digest===first.digest && await imageHash(thumb)===first.digest,"sync did not recover");
    stage="reset and partial removal";
    await set(null);
    await click(id("sync"));await idle();
    const reset=await snap();
    check(!reset.custom && reset.source===ids[0] && reset.digest && reset.digest!==first.digest,"reset default");
    const remove=async()=>{
      if(!await shelf.locator("details").first().evaluate(e=>e.open))await click(shelf.locator("summary").first());
      // Limit consent to the requested local test issue, never a server original.
      await page.evaluate(()=>{
        const original=window.confirm;
        window.confirm=message=>{
          window.confirm=original;
          return message==="从本机移除《第001话》的下载？服务器原件会保留。";
        };
      });
      await click(shelf.getByRole("button",{name:"移除下载",exact:true}).first());
      await idle();
    };
    await remove();
    check((await snap()).books.length===1 && await imageHash(thumb)===reset.digest,"lost shared cover");
    stage="account isolation";
    await click(id("signOut"));await idle();
    await page.goto(base+"/");await login("读者");
    await page.goto(base+"/offline/");
    await page.waitForFunction(()=>!!owner);
    check(!(await snap()).count,"member saw previous cache");
    await download([1]);
    await set(ids[2]);await refresh();
    check((await snap()).custom,"independent personal cover");
    await remove();
    check(!(await snap()).count && !(await snap()).books.length,"orphaned jacket");
    await click(id("signOut"));await idle();
    await page.goto(base+"/");await login("馆员");
    await page.goto(base+"/offline/");
    check(await imageHash(thumb)===reset.digest,"other account removed first cache");
    stage="one tap jump from the local strip";
    await download([1,3,5]);
    await set(ids[2]);
    await page.context().setOffline(true);
    await page.reload();
    await quick.locator(".numbersOnly").waitFor({timeout:5000});
    await click(quick.locator('button[data-number="4"]'));
    await id("comicSurface").locator("img").waitFor({timeout:5000});
    check(await page.evaluate(id=>current.id===id,ids[4]),"opened a different issue");
    await click(id("next"));
    await page.waitForFunction(()=>document.getElementById("position").textContent.startsWith("2 / "));
    await click(id("back"));
    await quick.locator('[aria-current="step"][data-number="4"]').waitFor({timeout:4000});
    stage="position sync during delayed PDF";
    let release,started;
    const requested=new Promise(resolve=>started=resolve);
    const waitForRelease=new Promise(resolve=>release=resolve);
    await page.route(pdf,async r=>{
      started();await waitForRelease;await r.continue();
    });
    const progress=page.waitForResponse(r=>r.url().endsWith("/"+ids[4]+"/progress") &&
      r.request().method()==="PUT" && r.ok(),{timeout:7000});
    try{
      await page.context().setOffline(false);
      await Promise.all([progress,Promise.race([requested,page.waitForTimeout(6500).then(()=>{throw Error("preview not started");})])]);
      check((await snap()).source===ids[0],"new picture arrived before network release");
    }finally{release();}
    await page.waitForFunction(async id=>[...(await offlineJackets.snapshot(owner)).values()][0]?.source===id,
      ids[2],{timeout:6500});
    check(!errors.length,errors.join(" / "));
    return "offlineJacketsOK";
  }catch(e){
    const status=await page.evaluate(()=>document.getElementById("message")?.textContent).catch(()=>"");
    throw Error(stage+" "+status+" "+errors.join(", ").slice(0,150)+" "+e.message.slice(0,440));
  }
}
