async page=>{
  const base=new URL(page.url()).origin;
  const id=s=>page.locator("#"+s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async el=>{await idle();await el.click({timeout:6500});};
  const press=s=>click(id(s));
  const check=(ok,message)=>{if(!ok)throw Error(message);};
  const cards=page.locator("#books > .localMedia:visible");
  const group=k=>page.locator('#books .mediaSet[data-kind="'+k+'"]');
  const video=group("video"),list=id("setRows"),now=id("mediaNow");
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  let stage="download";
  try{
    await page.setViewportSize({width:390,height:844});
    await id("name").fill("馆员");await id("password").fill(FIXTURE_PASSWORD);await press("enter");
    await id("collection").waitFor();await page.goto(base+"/offline/");
    await idle();await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    await press("mediaOpen");
    for(const [kind,title,count] of [["music","潮声",3],["audiobook","第一章",3],["video","群山来信",7]]){
      if(kind==="music")await click(id("mediaSearch").getByRole("button"));
      else await id("mediaKind").selectOption(kind);
      await id("mediaMatches").getByText(title,{exact:false}).first().waitFor({timeout:6500});
      const choices=id("mediaMatches").getByRole("checkbox");
      check(await choices.count()===count,"catalog "+kind);
      for(const choice of await choices.all())await choice.check();
    }
    stage="review";
    const saved=id("mediaSaved"),feature=id("mediaFeature"),search=id("savedQuery");
    const action=(where,name)=>where.getByRole("button",{name,exact:true});
    await press("mediaReviewToggle");
    check(await id("mediaSelected").locator("li").count()===13,"selection across kinds");
    await click(action(id("mediaSelected"),"移出 · 潮声"));
    check(await id("mediaDownload").textContent()==="下载所选（12）","remove offscreen selection");
    await press("mediaReviewToggle");await id("mediaKind").selectOption("music");
    const song=id("mediaMatches").getByRole("checkbox",{name:/潮声/});
    await song.waitFor();check(!await song.isChecked(),"removed song still checked");
    await song.check();await press("mediaDownload");
    await page.waitForFunction(()=>document.getElementById("mediaStatus").textContent.includes("可断网播放"),null,{timeout:20000});
    check(!await id("mediaPicker").isVisible(),"picker still open");
    await press("mediaBack");await idle();await video.waitFor();
    stage="cold start";
    await page.context().setOffline(true);await page.reload();await video.waitFor();await idle();
    await press("mediaOpen");await idle();await feature.waitFor();
    check(!await id("mediaPicker").isVisible(),"local catalogue buried");
    check(await saved.locator("section").count()===4 && await saved.locator("li").count()===13,"library groups");
    check(await saved.locator('[data-kind="video"]').count()===2,"series with same title merged");
    check(await saved.locator('li:visible').count()===13,"cut hidden across fold");
    check((await feature.innerText()).includes("0:07"),"no real progress");
    for(const [width,height] of [[320,568],[844,390],[1280,800],[390,844]]){
      await page.setViewportSize({width,height});
      check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
        [...document.querySelectorAll("#mediaHeader,#mediaSaved section,#mediaFeature,#savedTools,#mediaCollection button")].every(n=>n.scrollWidth<=n.clientWidth+1)),"overflow "+width);
      check(await feature.locator("button").evaluate(b=>b.getBoundingClientRect().bottom<=innerHeight),"resume not in first screen");
    }
    stage="resume";
    await click(action(feature,"继续观看"));
    await page.waitForFunction(()=>document.querySelector("#mediaNow video")?.currentTime>=7);
    check(await now.locator("video").evaluate(v=>{v.pause();return v.currentSrc.startsWith("blob:") && v.currentTime<10 && v.videoWidth>0;}),"offline position");
    await click(action(now,"关闭播放"));await feature.waitFor();
    stage="filters";
    await search.fill("Ｓ２Ｅ２");
    const visible=saved.locator("li:visible");
    check(await visible.count()===2 && !await feature.isVisible(),"exact episode");
    await click(action(id("savedTypes"),"音乐"));
    await id("savedReset").waitFor();await press("savedReset");
    await click(action(id("savedTypes"),"有声书"));await search.fill("第 二 章");
    check(await visible.count()===1 && await visible.locator("strong").textContent()==="第二章","audio lookup");
    await click(action(visible,"离线播放"));
    await page.waitForFunction(()=>document.querySelector("#mediaNow audio")?.readyState>=2);
    await click(action(now,"关闭播放"));
    await visible.waitFor();check(await visible.locator("strong").textContent()==="第二章","lost filter");
    await click(action(visible,"管理下载 · 第二章"));
    // The CLI takes over native dialogs before the page listener can dismiss them.
    await page.evaluate(()=>{
      const confirm=window.confirm;
      window.confirm=prompt=>{window.confirm=confirm;window.dismissedDownload=prompt;return false;};
    });
    await click(action(visible,"移除下载"));await idle();
    check(await page.evaluate(()=>window.dismissedDownload?.includes("第二章")),"no removal prompt");
    check(await saved.locator("li").count()===13 &&
      await page.evaluate(async()=>(await mediaStore.rows("items",owner)).length===13),"removed after cancel");
    await press("mediaBack");await video.waitFor();await idle();
    stage="from shelf";
    await click(video.locator(".setActions button").first());
    await list.waitFor();
    await click(list.getByRole("button",{name:/管理下载/}).first());
    await saved.waitFor();
    check(await saved.locator(".fileActions:visible").count()===1,"file from shelf not focused");
    await press("signOut");await id("media").waitFor({state:"hidden"});
    check(!await saved.locator("li").count() && !await feature.locator("button").count() &&
      !await id("mediaSelected").locator("li").count(),"stale account");
    check(!errors.length,errors.join(" "));
    return {hubOK:true};
  }catch(e){throw Error(stage+" "+e+" "+errors.join(" "));}
}
