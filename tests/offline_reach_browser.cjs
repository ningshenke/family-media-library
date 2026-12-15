async page=>{
  const el=id=>page.locator("#"+id);
  const panel=el("seriesDialog"),card=el("books").locator(".seriesCard");
  const tiles=panel.locator(".seriesTiles button");
  const button=(name,scope=panel)=>scope.getByRole("button",{name,exact:true});
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async target=>{await idle();await target.click({timeout:4500});};
  const check=(ok,message)=>{if(!ok)throw Error(message);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const reach=card.locator(".seriesExtent");
  const fill=()=>button("补第 2 话",card);
  const ready=async()=>{await card.waitFor({timeout:6000});await idle();};
  const download=async total=>{
    await click(button("下载所选"));
    await page.waitForFunction(total=>document.getElementById("seriesTask").hidden &&
      document.getElementById("message").textContent.includes("漫画已下载 "+total+" 项"),total,{timeout:18000});
    await ready();
  };
  let stage="download";
  try{
    await page.setViewportSize({width:390,height:844});
    await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);
    await click(el("enter"));await el("collection").waitFor();await idle();
    const base=await page.evaluate(()=>location.origin);
    const ids=await page.evaluate(async()=>(await api("/comic-series"))[0].chapters.map(x=>x.book));
    await page.goto(base+"/offline/");
    await click(el("seriesCatalog"));
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    for(const i of [0,2,3,4,5,6])await click(tiles.nth(i));
    await download(6);
    await page.context().setOffline(true);await page.reload();await ready();
    stage="offline boundary";
    check((await card.innerText()).includes("已下载 5 / 6 话 · 6 份"),"duplicate counted as distinct");
    check((await reach.innerText()).includes("第 2 话未下载"),"missing local issue");
    for(const [width,height] of [[320,568],[740,360],[1180,760],[390,844]]){
      await page.setViewportSize({width,height});
      check(await card.evaluate(box=>{
        const b=box.querySelector(".fillIssue"),r=b.getBoundingClientRect();
        const v=box.querySelector(".downloadArt").getBoundingClientRect();
        return box.scrollWidth<=box.clientWidth+1 && r.height>=40 && r.right<=innerWidth && v.bottom<=r.top+1;
      }),"overlap at "+width);
    }
    await click(fill());await idle();
    check((await el("message").innerText()).includes("连接家庭库") && !await panel.isVisible(),"offline action");
    await click(card.locator(".localDirectoryOpen"));
    check((await panel.locator(".localReach").innerText()).includes("第 2 话未下载"),"directory gap");
    await click(button("关闭"));
    stage="changed catalog";
    await page.context().setOffline(false);
    const catalog="**/comic-series?offline=1";
    await page.route(catalog,async route=>{
      const response=await route.fetch(),json=await response.json();
      json[0].chapters[1].book="a".repeat(64);
      await route.fulfill({response,json});
    });
    await click(fill());await panel.waitFor();await idle();
    check(await button("下载所选").isDisabled() && await tiles.nth(1).getAttribute("aria-pressed")!=="true" &&
      (await panel.innerText()).includes("请重新选择"),"stale catalog preselected a replacement");
    await page.unroute(catalog);await click(button("关闭"));
    stage="repair";
    await click(fill());await panel.waitFor();await idle();
    check((await panel.getByRole("status").innerText()).includes("已选 1 项 · 第 2 话") &&
      await tiles.nth(1).getAttribute("aria-pressed")==="true","single repair selection");
    check(await page.evaluate(async id=>!(await one("books",owner,id)),ids[1]),"download started without confirmation");
    await download(1);
    await page.context().setOffline(true);await page.reload();await ready();
    check((await reach.innerText()).includes("可连读至第003话 · 目录缺第 4 话") &&
      !await card.locator(".fillIssue").count(),"catalog gap presented as repairable");
    stage="manual scroll";
    check((await card.innerText()).includes("已下载 6 / 6 话 · 7 份"),"distinct count after repair");
    await click(card.locator(".localDirectoryOpen"));
    await click(panel.locator('[data-number="3"]'));
    await el("comicSurface").locator("img").waitFor();await idle();
    await click(el("readStrip"));
    await el("stripPages").locator('[data-issue="2"][data-page="2"]').waitFor({timeout:6500});
    await el("stripView").evaluate(v=>v.scrollTop=v.scrollHeight);
    await el("stripPages").locator('[data-issue="2"][data-page="3"]').waitFor({timeout:6000});
    await el("stripView").evaluate(v=>v.scrollTop=v.scrollHeight);
    await page.waitForFunction(()=>document.getElementById("stripRange").value==="3",null,{timeout:5000});
    await page.waitForFunction(()=>document.getElementById("stripTail").textContent.includes("目录缺第 4 话"),null,{timeout:5500});
    check(await el("stripNextIssue").isDisabled() && !await el("stripPages").locator('[data-issue="3"]').count(),"gap crossed while scrolling");
    await click(el("stripPaged"));await idle();
    await page.waitForFunction(()=>document.getElementById("position").innerText.startsWith("3 / "));await idle();
    check((await el("next").innerText())==="选话" && await el("comicNextIssue").isDisabled(),"page edge crossed gap");
    await click(el("next"));await panel.waitFor();
    check((await panel.locator(".localReach").innerText()).includes("目录缺第 4 话"),"drawer gap");
    stage="duplicate";
    await click(panel.locator('[data-number="5"]'));
    await el("comicSurface").locator("img").waitFor();await idle();
    check(await el("comicPrevIssue").isDisabled() && await el("comicNextIssue").isDisabled(),"duplicate selected implicitly");
    await click(el("seriesChapters"));
    check((await panel.locator(".localReach").innerText()).includes("第 6 话有多份") &&
      await panel.locator('[data-number="6"]').count()===2,"missing copy choices");
    check(await page.evaluate(async ids=>{
      for(const i of [1,4,5,6]){
        const p=await one("positions",owner,ids[i]);
        if(p?.dirty || p?.revision || (await one("books",owner,ids[i])).pendingOpen)return false;
      }
      return true;
    },ids),"unused issues marked as visited");
    stage="partial copies";
    await page.context().setOffline(false);
    const shorten=async id=>{
      await page.goto(base+"/offline/?book="+id);
      await el("pickByPage").waitFor();await click(el("pickByPage"));
      await el("last").fill("2");
      if(await el("pickKeep").isChecked())await click(el("pickKeep"));
      await page.evaluate(()=>{window.confirm=text=>text.includes("旧副本");});
      await click(el("download"));
      await page.waitForFunction(()=>document.getElementById("message").textContent.startsWith("已下载《"),null,{timeout:12000});
      await ready();
      check(await page.evaluate(async id=>(await one("books",owner,id)).plan.count===2,id),"partial not stored");
    };
    await shorten(ids[4]);
    check((await card.innerText()).includes("已下载 6 / 6 话"),"one complete copy is enough");
    await shorten(ids[1]);
    await page.context().setOffline(true);await page.reload();await ready();
    check((await card.innerText()).includes("完整 5 / 6 话 · 另 1 话不全"),"partial copy counted as complete");
    await click(card.locator(".localDirectoryOpen"));
    await panel.waitFor();await idle();
    check((await panel.innerText()).includes("完整 5 / 6 话 · 另 1 话不全"),"directory and shelf disagree "+(await panel.innerText()).slice(0,200));
    check(!errors.length,errors.join(" / "));
    return "offlineReachOK";
  }catch(e){
    throw Error(stage+" "+e.message.slice(0,400)+" "+errors.join(" / ").slice(0,120));
  }finally{await page.context().setOffline(false);}
}
