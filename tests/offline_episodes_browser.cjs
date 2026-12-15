async page=>{
  const base=new URL(page.url()).origin;
  const id=s=>page.locator("#"+s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async el=>{await idle();await el.click({timeout:6500});};
  const press=s=>click(id(s));
  const check=(ok,message)=>{if(!ok)throw Error(message);};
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
    await id("mediaKind").selectOption("video");
    await id("mediaMatches").getByText("群山来信",{exact:false}).first().waitFor({timeout:6500});
    const choices=id("mediaMatches").getByRole("checkbox");
    check(await choices.count()===7,"catalog");
    for(const choice of await choices.all())await choice.check();
    await press("mediaDownload");
    await page.waitForFunction(()=>document.getElementById("mediaStatus").textContent.includes("可断网播放"),null,{timeout:20000});
    await press("mediaBack");await idle();await video.waitFor();
    await page.context().setOffline(true);await page.reload();
    await video.waitFor({timeout:8000});await idle();
    stage="shelf";
    check(await page.evaluate(async()=>{
      const source=(await mediaStore.rows("items",owner))[0];
      const only={...source,title:"序",series:{...source.series,title:"向北",episode:6,season:3}};
      const set=mediaSets.collect({items:[only],points:new Map()}).sets[0];
      // The single-download card shows its filename, but still indexes the series title.
      set.title=only.title;set.words="序向北";
      return mediaSets.find(set,"向北").length===1 && mediaSets.find(set,"S3E6").length===1 &&
        !mediaSets.find(set,"S2E6").length;
    }),"single episode search");
    check((await video.innerText()).includes("5 集 · 6 个文件"),"counted a second cut as another episode");
    await id("localQuery").fill("第２季第２集");
    await click(video.locator(".primary"));
    const rows=list.locator(".setRow"),box=id("setQuery");
    await list.waitFor({timeout:3500});
    check(await rows.count()===2 && (await list.innerText()).includes("特别版"),"missing cut");
    await box.press("Enter");check(await list.isVisible(),"picked a cut without asking");
    await box.fill("02");await id("setSeason").selectOption({label:"第 1 季"});
    check(await rows.count()===1,"season filter");
    await box.fill("S02E02");
    check(await rows.count()===2,"cross season");
    await box.fill("02");check(await rows.count()===1,"lost season selection");
    await box.fill("S1E1");
    await box.dispatchEvent("keydown",{key:"Enter",isComposing:true});
    check(await list.isVisible(),"selected during IME composition");
    await box.press("Enter");await idle();
    stage="play";
    const player=now.locator("video"),tools=now.locator(".savedControls"),panel=now.locator(".filmSheet");
    const action=name=>click(tools.getByRole("button",{name,exact:true}));
    const film=key=>click(now.locator('[data-film="'+key+'"]'));
    const at=async sec=>{
      await page.waitForFunction(n=>document.querySelector("#mediaNow video")?.currentTime>=n,sec,{timeout:6300});
      return player.evaluate(v=>{v.pause();return v.currentTime;});
    };
    await at(7);
    check(!await now.locator(".mediaSeek").isVisible(),"jump form left open");
    await action("指定时间");await panel.locator("input").fill("00:00:09");
    await click(panel.getByText("跳转播放位置"));
    await page.waitForFunction(async()=>(await mediaStore.rows("points",owner)).some(p=>p.positionMs===9000),null,{timeout:4700});
    await action("字幕");await panel.locator("label select").first().selectOption("-1");
    check(await player.evaluate(v=>v.textTracks[0].mode==="disabled"),"subtitle toggle");
    await film("close");
    stage="fullscreen";
    await film("full");
    await page.waitForFunction(()=>document.querySelector(".cinema.filmFull"));
    const real=await page.evaluate(()=>!!document.fullscreenElement);
    await film("episodes");
    const menu=panel.locator(".savedEpisodes"),q=menu.locator("input");
    await menu.locator("[aria-current]").waitFor({timeout:3300});
    check((await menu.locator("[aria-current]").innerText()).includes("0:09"),"old progress in player");
    check(await menu.locator(".setRow").count()===6,"other work in player");
    await q.fill("S2E2");
    await q.press("Enter");check(await menu.isVisible(),"enter selected arbitrary cut");
    for(const [width,height] of [[320,568],[844,390],[1280,800],[390,844]]){
      await page.setViewportSize({width,height});
      check(await menu.evaluate(m=>[m.closest("dialog"),...m.querySelectorAll(".setTools,.setRow")].every(n=>n.scrollWidth<=n.clientWidth+1)),"overflow "+width);
    }
    await click(menu.locator(".setRow button").filter({hasText:"特别版"}));
    await page.waitForFunction(()=>document.querySelector("#mediaNow > p")?.textContent.includes("特别版") &&
      document.querySelector("#mediaNow video")?.currentTime>0,null,{timeout:6000});
    await player.evaluate(v=>v.pause());
    check(await page.evaluate(real=>document.querySelector(".cinema.filmFull") &&
      (!real || document.fullscreenElement===document.querySelector(".cinema")),real),"lost fullscreen");
    await film("episodes");
    await menu.locator("[aria-current]").waitFor({timeout:3300});
    await q.fill("第2季第1集");await q.press("Enter");
    await page.waitForFunction(()=>document.querySelector("#mediaNow > p")?.textContent.includes("第 2 季 · 第 1 集") &&
      document.querySelector("#mediaNow video")?.currentTime>0,null,{timeout:6200});
    await player.evaluate(v=>{v.pause();v.currentTime=11;});
    await page.waitForFunction(async()=>(await mediaStore.rows("points",owner)).some(p=>p.positionMs===11000),null,{timeout:4000});
    await film("full");
    check(await tools.getByText("下一集").count()===0,"ambiguous autoplay target");
    stage="conflict";
    const elsewhere=await page.evaluate(async()=>{
      const p=(await mediaStore.rows("points",owner)).find(p=>p.positionMs===11000);
      return {id:p.chapter,revision:p.revision,auth:sessionToken};
    });
    const old=await page.evaluate(async id=>(await mediaStore.rows("items",owner)).find(m=>m.id===id),elsewhere.id);
    const response=await page.request.put(base+"/api/v1/videos/"+elsewhere.id+"/progress",{
      headers:{Authorization:"Bearer "+elsewhere.auth},
      data:{positionMs:14000,durationMs:48000,revision:elsewhere.revision}
    });
    check(response.ok(),"second device write");
    await page.context().setOffline(false);
    const conflicts=id("mediaConflicts");
    const remote=conflicts.getByRole("button",{name:"采用服务器位置"});
    await remote.waitFor({timeout:7400});
    check(!await player.count(),"old video still active");
    check(!(await id("message").innerText()).includes("已离线"),"stale offline message");
    const diff=await conflicts.innerText();
    check(diff.includes("0:11") && diff.includes("0:14"),"positions not compared");
    const saved=id("mediaSaved").locator("li").filter({hasText:"第 2 季 · 第 1 集"}).getByText("离线播放");
    await click(saved);
    await page.waitForFunction(()=>document.querySelector("#mediaStatus").textContent.includes("请先核对"),null,{timeout:3200});
    check(!await player.count(),"conflict bypass");
    await click(remote);
    await remote.waitFor({state:"hidden",timeout:4600});
    check(await page.evaluate(async stale=>{
      try{await mediaStore.checkpoint(stale,18000,48000);}
      catch{return (await mediaStore.point(owner,mediaStore.work(stale))).positionMs===14000;}
      return false;
    },old),"late event overwrote the selected position");
    await click(saved);check(await at(14)<16,"server selection lost");
    check(!errors.length,errors.join(" "));
    return "offlineEpisodesOK";
  }catch(e){
    throw Error(stage+" · "+e.message+" · "+errors.join(" ")+" · "+(await page.locator("body").innerText()).slice(0,420));
  }
}
