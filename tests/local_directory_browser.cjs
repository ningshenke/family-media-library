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
    await click(el("home").locator(".homePick"));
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
    const requests=[];
    page.on("request",req=>{if(/\/api\/v1\/books\//.test(req.url()))requests.push(req.url());});
    await click(card.locator(".downloadArt"));
    await panel.locator(".localJacket img").waitFor({timeout:6500});
    check(await panel.locator(".localJacket img").evaluate(img=>img.naturalWidth>0),"PDF cover did not decode");
    check(await state("all").getAttribute("aria-label")==="本机 49 话","Counted missing issues or cover");
    stage="local art";
    const toggle=button("分话预览");
    const canvas=n=>panel.locator('.seriesTiles [data-number="'+n+'"] canvas');
    const picture=async n=>{
      await canvas(n).waitFor({timeout:10000});
      return canvas(n).evaluate(c=>{
        const color=c.getContext("2d").getImageData(c.width/2,c.height/2,1,1).data;
        return [c.width,c.height,...color];
      });
    };
    const current=await picture(23);
    check(current[0]<=240 && current[1]<=240 && current[5]===255,"missing or oversized image");
    check(await panel.locator(".seriesTiles canvas").count()<24,"offscreen gallery decoded all issues");
    await page.evaluate(()=>{
      window.testReadChunks=[];
      const stored=storedPdfChunk;
      storedPdfChunk=async(b,i)=>{
        if(b.series.number===25)window.testReadChunks.push(i);
        return stored(b,i);
      };
    });
    await click(button("25–48"));
    const pdf=await picture(25);
    check(pdf[2]>=100 && pdf[2]<170 && pdf[5]===255,"large PDF preview is blank");
    check(await page.evaluate(()=>new Set(window.testReadChunks).size>0 && new Set(window.testReadChunks).size<20),
      "loaded entire large PDF for a preview");
    await panel.locator(".seriesTiles").evaluate(grid=>grid.scrollTop=grid.scrollHeight);
    await picture(48);
    await click(toggle);
    check(!await panel.locator(".localIssueArt").count(),"numbers still rendering thumbnails");
    await click(toggle);
    await picture(48);
    check((await numbers())[0]===25,"switched group while toggling art");
    await click(button("1–24"));
    const smallPdf=await picture(2);
    const folder=await picture(3);
    check(smallPdf[2]<90 && smallPdf[5]===255 && folder[5]===255,"wrong PDF or folder preview");
    // Simulate damaged bytes and a partial page range in this temporary vault.
    await click(button("关闭"));
    await page.evaluate(async()=>{
      const rows=await list("books",owner);
      const byNo=n=>rows.find(b=>b.series.number===n);
      const first=byNo(1), short=byNo(4);
      const asset=await one("assets",owner,first.id,first.gen,0);
      window.restoreFixture=()=>transaction(["assets","books"],"readwrite",async s=>{
        await read(s.assets.put(asset));await read(s.books.put(short));
      });
      await transaction(["assets","books"],"readwrite",async s=>{
        await read(s.assets.put({...asset,checksum:"broken"}));
        await read(s.books.put({...short,plan:{...short.plan,count:1}}));
      });
    });
    await click(card.locator(".localDirectoryOpen"));
    await lookup("1");
    for(const n of [1,4]){
      await panel.locator('.seriesTiles [data-number="'+n+'"] [data-unavailable]').waitFor({timeout:5000});
      check(!await canvas(n).count(),"incomplete or damaged data displayed");
    }
    await picture(2);await picture(3);
    await click(toggle);
    await click(button("关闭"));
    await page.evaluate(()=>window.restoreFixture());
    await click(card.locator(".localDirectoryOpen"));
    check(await toggle.getAttribute("aria-pressed")==="false" && !await panel.locator(".localIssueArt").count(),
      "lost number-only setting");
    await click(toggle);
    await picture(23);
    // Interleave active PDF work, range replacement and dialog teardown.
    for(let i=0;i<3;i++){
      await click(button("25–48"));
      await click(button("1–24"));
    }
    // The active range anchors the last visit (23), so #1 is offscreen.
    await picture(23);
    check(!await canvas(1).count(),"loaded a distant thumbnail after rapid switching");
    await lookup("1");
    await picture(1);
    check(!requests.length,"online requests for offline art "+requests.length);
    stage="stalled decoder";
    await page.evaluate(()=>{
      const picture=stripSource.picture;
      window.stalled=false;
      const hold=new Promise(resolve=>window.releasePreview=resolve);
      stripSource.picture=async (b,n)=>{
        if(b.series.number===26 && !window.stalled){
          window.stalled=true;
          await hold;
        }
        return picture(b,n);
      };
    });
    await click(button("25–48"));
    await page.waitForFunction(()=>window.stalled,null,{timeout:6500});
    await panel.locator(".seriesTiles").evaluate(grid=>grid.scrollTop=grid.scrollHeight);
    await picture(48);
    await page.evaluate(()=>window.releasePreview());
    await panel.locator(".seriesTiles").evaluate(grid=>grid.scrollTop=0);
    await picture(26);
    check(!await canvas(48).count(),"kept offscreen canvas after scrolling back");
    await click(button("1–24"));
    stage="offline";
    await click(state("reading"));
    check((await numbers()).join(",")==="7,23","Reading classification");
    await click(state("finished"));
    check((await numbers()).join(",")==="5","Finished classification");
    await click(state("new"));
    check(await state("new").getAttribute("aria-label")==="未读 46 话","Skipped issues counted as seen");
    await lookup("第 ０５０ 话");
    check((await panel.getByRole("status").innerText()).includes("第 50 话未下载") &&
      await panel.locator('.seriesTiles [data-remote][data-number="50"]').isVisible(),"Missing issue selected a neighbour");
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
        const art=current.querySelector(".localIssueArt").getBoundingClientRect();
        const hit=document.elementFromPoint(box.x+box.width/2,box.y+box.height/2);
        return hit?.closest("button")===current && art.top>=box.top-1 && art.bottom<=box.bottom+1 &&
          p.scrollWidth<=p.clientWidth+1 && current.dataset.number==="23" &&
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
    stage="offline reading";
    await click(card.locator(".localDirectoryOpen"));
    await lookup("12");
    await click(panel.locator('.seriesTiles [data-number="12"]'));
    await click(el("seriesChapters"));
    check(await panel.locator(".readerSheetHead").isVisible() && !await panel.locator(".localJacket").count(),
      "Missing compact offline directory");
    const jump=async n=>{
      await panel.getByPlaceholder("输入话数").fill(n);
      await click(panel.locator(".jumpNow"));
    };
    await jump("50");
    check((await panel.getByRole("status").innerText()).includes("第 50 话未下载") &&
      await panel.locator('.seriesTiles [data-remote][data-number="50"]').isVisible(),"Opened missing local chapter");
    await jump("第０３３话");
    await panel.waitFor({state:"hidden",timeout:3000});
    await click(el("seriesChapters"));
    check(await panel.locator(".seriesTiles [aria-current]").getAttribute("data-number")==="33","Wrong offline issue");
    await click(button("关闭选话"));
    await click(el("back"));
    await card.waitFor();
    check(!requests.length,"Offline jump requested data from the server");
    await page.context().setOffline(false);await click(el("sync"));await idle();
    check(!errors.length,errors.join(", "));
    return "directoryOK";
  }catch(e){
    throw Error(stage+" "+e.message.slice(0,270)+" "+errors.join(", ").slice(0,160)+" "+(await panel.innerText({timeout:1000})).slice(0,160));
  }finally{await page.context().setOffline(false);}
}