async page=>{
  const base=new URL(page.url()).origin;
  const id=s=>page.locator("#"+s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async button=>{await idle();await button.click({timeout:6500});};
  const press=s=>click(id(s));
  const check=(ok,message)=>{if(!ok)throw Error(message);};
  const button=(el,name)=>el.getByRole("button",{name,exact:true});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  async function login(name){
    await id("name").fill(name);await id("password").fill(FIXTURE_PASSWORD);
    await press("enter");await id("collection").waitFor();
    await page.goto(base+"/offline/");
    await idle();
  }
  let stage="open";
  try{
    await page.setViewportSize({width:390,height:844});
    await login("sample");
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    stage="download audio and video";
    await press("mediaOpen");
    await click(id("mediaSearch").getByRole("button"));
    async function pick(label){
      await id("mediaMatches").getByRole("checkbox",{name:new RegExp("^"+label+"(?: ·|$)")}).check();
    }
    for(const song of ["散步","早起","细雨","归途"])await pick(song);
    await id("mediaKind").selectOption("audiobook");await pick("第一章");await pick("引子");
    await id("mediaKind").selectOption("video");await pick("山河纪行");await pick("远山");
    await press("mediaDownload");
    await page.waitForFunction(()=>document.getElementById("mediaStatus").textContent.includes("所选影音已下载"),null,{timeout:24000});
    await press("mediaBack");await idle();
    const scope=id("copyScope");
    const select=async text=>{
      const value=await scope.evaluate((e,text)=>Array.from(e.options).find(o=>o.text.startsWith(text))?.value,text);
      check(value!==undefined,"missing group "+text);
      await scope.selectOption(value);await idle();
    };
    stage="hide tag on this device";
    await page.goto(base+"/");
    await id("collection").waitFor();
    await press("moreViews");await press("openOrganizer");
    await click(page.locator('[data-space="tag"]'));
    await click(page.locator(".orgFolder").filter({hasText:"归档"}));
    await click(button(id("orgGroup"),"隐藏标签"));
    await button(id("orgGroup"),"恢复标签").waitFor();
    await page.waitForFunction(()=>!document.getElementById("organizer").hasAttribute("aria-busy"));
    stage="cold offline";
    await page.context().setOffline(true);
    await page.goto(base+"/offline/");
    await scope.waitFor({timeout:9000});await idle();
    const dialog=id("playlistDialog"),rows=id("playlistRows").locator("button"),now=id("mediaNow");
    const tab=kind=>click(id("playlistKinds").locator('[data-kind="'+kind+'"]'));
    const playing=async (index,total)=>{
      await page.waitForFunction(([index,total])=>{
        const el=document.querySelector("#mediaNow :is(audio,video)");
        return document.querySelector(".playlistIndex")?.innerText.endsWith(index+" / "+total) &&
          el && !el.paused && el.currentTime>0;
      },[index,total],{timeout:6000});
    };
    const end=()=>now.locator("audio,video").evaluate(el=>{el.currentTime=el.duration-.4;return el.play();});
    const back=async()=>{await press("mediaBack");await idle();await press("playlistOpen");};
    check(await id("playlistOpen").isHidden(),"playlist offered for everything");
    await select("隐藏区");
    check(await id("playlistOpen").isHidden(),"playlist offered for hidden items");
    await select("通勤");
    await press("playlistOpen");await dialog.waitFor();
    stage="order and viewport";
    await tab("music");
    check((await rows.locator("strong").allTextContents()).join()==="散步,早起,归途","song order "+await rows.allTextContents());
    for(const width of [320,390,1120]){
      await page.setViewportSize({width,height:width===320?568:760});
      check(await dialog.evaluate(d=>d.clientWidth>=d.scrollWidth && d.getBoundingClientRect().bottom<=innerHeight &&
        document.body.scrollWidth<=innerWidth && document.getElementById("playlistScroll").clientHeight>40),"overflow "+width);
    }
    stage="bridge plan";
    check(await page.evaluate(async()=>{
      const group=localGroups.scope(),view=copyGroups.view(await copyGroups.read(owner),group);
      const items=await mediaStore.rows("items",owner);
      const points=new Map((await mediaStore.rows("points",owner)).map(p=>[p.key,p]));
      const list=offlinePlaylist.collect(owner,view,"music",items,points);
      const scope={owner,group,id:list[1].id,kind:"music",gen:list[1].generation,sequence:offlinePlaylist.signature(group,list)};
      const plan=await mediaStore.audioPlan(scope);
      if(plan.tracks.length!==3 || plan.first.title!=="早起" || !plan.byWork.has(mediaStore.work(list[2])))return false;
      try{await mediaStore.audioPlan({...scope,sequence:"0".repeat(64)});return false;}catch{}
      points.get(mediaStore.work(list[1])).conflict=true;
      list[0].bytes=1;
      return offlinePlaylist.collect(owner,view,"music",list,points).length===1;
    }),"invalid plan or stale signature");
    stage="play second result";
    await id("playlistSearch").fill("早起");
    await page.evaluate(()=>renderShelf());
    check(await dialog.isVisible() && await rows.count()===1 && await id("playlistSearch").inputValue()==="早起","lost search");
    await click(rows.first());await playing(2,3);
    await now.locator("audio").evaluate(el=>{el.currentTime=8;});
    await page.waitForFunction(()=>document.querySelector("#mediaNow audio").currentTime>8.1);
    stage="manual previous";
    await click(button(now,"上一首"));await playing(1,3);
    stage="automatic next and resume";
    await end();await playing(2,3);
    check(await now.locator("audio").evaluate(el=>el.currentTime>=8),"lost second album offset");
    check(await page.evaluate(async()=>{
      const points=await mediaStore.rows("points",owner);
      return points.some(p=>p.title==="散步" && mediaStore.finished(p)) &&
        points.some(p=>p.title==="早起" && p.positionMs>=8000);
    }),"separate progress");
    await click(button(now,"下一首"));await playing(3,3);
    check(await button(now,"下一首").isDisabled(),"past the end");
    stage="live queue";
    await page.setViewportSize({width:390,height:784});
    const mode=now.getByLabel("播放模式",{exact:true}),mix=now.locator(".mixDialog");
    const popup=()=>click(now.getByRole("button",{name:/^播放队列/}));
    const close=()=>click(button(mix,"关闭播放队列"));
    const edit=async(song,action)=>{
      await click(button(mix,"管理曲目 · "+song));
      await click(button(mix,action));
    };
    const ordered=async names=>page.waitForFunction(names=>
      Array.from(document.querySelectorAll(".mixRow strong"),el=>el.textContent).join()===names,names,{timeout:4200});
    const style=async value=>{
      await mode.selectOption(value);
      await page.waitForFunction(value=>{
        const m=document.querySelector(".mixControls select");
        return m && !m.disabled && m.value===value;
      },value,{timeout:4500});
    };
    await now.locator("audio").evaluate(el=>{el.pause();el.currentTime=5;});
    await popup();await ordered("散步,早起,归途");
    check(await mix.evaluate(d=>d.clientWidth>=d.scrollWidth && d.getBoundingClientRect().bottom<=innerHeight),"queue width");
    await mix.getByRole("searchbox").fill("专辑1");
    await edit("散步","下一首播放");
    await ordered("早起,归途,散步");
    await edit("归途","上移");await ordered("归途,早起,散步");
    await edit("归途","下移");await ordered("早起,归途,散步");
    const grips=mix.locator(".mixGrip");
    await grips.nth(1).dragTo(grips.nth(0));
    await ordered("归途,早起,散步");
    check(await now.locator("audio").evaluate(el=>el.paused && Math.abs(el.currentTime-5)<.25),"edit restarted song");
    await close();
    stage="saved order and shuffle";
    await style("shuffle");await popup();
    const shuffled=await mix.locator(".mixRow strong").allTextContents();
    check(shuffled[0]==="归途" && new Set(shuffled).size===3,"shuffle omitted or repeated songs");await close();
    await style("one");await end();
    await page.waitForFunction(()=>{
      const a=document.querySelector("#mediaNow audio");
      return a && !a.paused && a.currentTime>0 && a.currentTime<2;
    },null,{timeout:5500});
    await playing(1,3);
    check((await now.locator(".savedAudio h2").textContent())==="归途","single repeat changed song");
    await style("all");await back();await tab("music");
    check((await rows.locator("strong").allTextContents()).join()==="归途,早起,散步","lost manual order");
    await click(rows.last());await playing(3,3);
    check(await mode.inputValue()==="all","lost loop mode");
    await end();await playing(1,3);
    stage="reset queue";
    await popup();await click(button(mix,"恢复原顺序"));await ordered("散步,早起,归途");await close();
    check(await mode.inputValue()==="order","reset order mode");
    stage="concurrent offline queue and visibility";
    const peer=await page.context().newPage();
    try{
      await peer.goto(base+"/offline/");
      const group=await scope.inputValue();
      await peer.locator("#copyScope").selectOption(group,{timeout:6000});
      // The other window changes the same queue without starting a second player.
      check(await peer.evaluate(async group=>{
        const view=copyGroups.view(await copyGroups.read(owner),group);
        const items=await mediaStore.rows("items",owner);
        const points=new Map((await mediaStore.rows("points",owner)).map(p=>[p.key,p]));
        const tracks=offlinePlaylist.collect(owner,view,"music",items,points);
        const state=await offlineMusic.open(tracks,group,true);
        await state.edit({op:"mode",target:"all",current:tracks[1].id});
        const changed=tracks.map((m,i)=>i?m:{...m,generation:"new"});
        const fresh=await offlineMusic.open(changed,group,true);
        return fresh.state().mode==="order";
      },group),"replaced file inherited a former queue");
      await page.bringToFront();
      await mode.selectOption("shuffle");
      await now.getByText(/另一窗口已更新队列/).waitFor({timeout:4500});
      check(await mode.inputValue()==="order","stale edit accepted");
      await peer.bringToFront();
      await peer.locator("#visibilityOpen").click();
      await peer.locator("#visibilityTabs").getByRole("button",{name:"文件",exact:true}).click();
      await peer.locator("#visibilityRows .visibilityRow").filter({hasText:"散步"}).first().locator("input").check({timeout:4200});
      await peer.locator("#visibilitySave").click();
      await peer.waitForFunction(()=>copyVisibility.pending()===1,null,{timeout:6500});
    }finally{await peer.close();await page.bringToFront();}
    await now.locator("audio").waitFor({state:"detached",timeout:5500});
    await back();await tab("music");
    check((await rows.locator("strong").allTextContents()).join()==="早起,归途","hidden member returned");
    await click(rows.last());await playing(2,2);
    check(await mode.inputValue()==="order","changed membership retained stale order");
    stage="video across works";
    await back();await tab("video");
    await click(rows.first());await playing(1,2);await end();await playing(2,2);
    stage="audiobook across works";
    await back();await tab("audiobook");
    await click(rows.first());await playing(1,2);await end();await playing(2,2);
    stage="overlapping tag";
    await press("mediaBack");await idle();await select("放松");
    await press("playlistOpen");await dialog.waitFor({timeout:4000});
    check(await rows.count()===2 && await id("playlistKinds").locator("button").count()===1,"wrong tag membership");
    stage="concurrent position";
    await click(rows.first());await playing(1,2);
    check(await mode.inputValue()==="order","another group inherited loop mode");
    await now.locator("audio").evaluate(el=>el.pause());
    await page.evaluate(async()=>{
      const m=(await mediaStore.rows("items",owner)).find(m=>m.title==="早起");
      await mediaStore.checkpoint(m,21000,32000);
      document.querySelector("#mediaNow audio").currentTime=2;
    });
    await page.waitForFunction(()=>document.getElementById("mediaStatus").textContent.includes("收听位置已经变更"),null,{timeout:4000});
    check(await page.evaluate(async()=>(await mediaStore.rows("points",owner)).some(p=>p.title==="早起" && p.positionMs===21000)),
      "stale player overwrote a newer checkpoint");
    await press("mediaBack");await idle();
    stage="reconnect";
    await page.context().setOffline(false);
    await press("mediaOpen");await press("mediaSync");await idle();
    await page.waitForFunction(async()=>!(await mediaStore.rows("points",owner)).some(p=>p.dirty || p.conflict),null,{timeout:8500});
    check(!errors.length,errors.join());
    return "playlistOK";
  }catch(e){
    throw Error(stage+": "+e.message.slice(0,350)+" "+errors.join()+" "+await id("message").textContent()+
      " "+await id("mediaStatus").textContent());
  }
}
