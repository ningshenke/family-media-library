async page=>{
  const el=s=>page.locator(s), cmd=k=>'[data-film="'+k+'"]';
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await el(s).first().click();await idle();};
  const movie=()=>el("video").first();
  const check=(ok,what)=>{if(!ok)throw Error(what);};
  const paused=()=>movie().evaluate(v=>v.pause());
  const ready=()=>page.waitForFunction(()=>document.querySelector("video")?.readyState>=2 && !document.querySelector("video").seeking);
  const position=async seconds=>{
    await page.waitForFunction(t=>Math.abs(document.querySelector("video").currentTime-t)<.3,seconds,{timeout:4500});
  };
  const cue=()=>page.waitForFunction(()=>Array.from(document.querySelector("video").textTracks)
      .some(t=>t.mode==="showing" && Array.from(t.activeCues||[]).some(c=>c.text.includes("山那边"))),null,{timeout:6000});
  const jump=async at=>{
    await click(cmd("jump"));
    await el(".filmSheet .mediaSeek input").fill(at);
    await click(".filmSheet .mediaSeek button");await ready();
  };
  const errors=[];
  page.on("pageerror",err=>errors.push(err.message));
  let stage="start";
  try{
    await page.setViewportSize({width:390,height:844});
    await el("#name").fill("馆员");await el("#password").fill(FIXTURE_PASSWORD);await click("#enter");
    await el("#watchShelfCards button").first().waitFor();
    await click("#arrivals .arrivalPlay");await ready();await paused();
    check(await movie().evaluate(v=>v.currentTime>=7 && v.currentTime<11 && v.videoWidth===640),"failed resume");
    stage="time and tracks";
    await jump("0:00:12");await position(12);
    await click("#watchOptions");
    await el("#videoSubtitles select").selectOption({index:1});
    await cue();await click(cmd("close"));
    await click(cmd("speed"));await click(".filmSpeeds button:nth-child(5)");
    check(await movie().evaluate(v=>v.playbackRate===1.5),"incorrect playback speed");
    stage="gestures";
    const cdp=await page.context().newCDPSession(page);
    await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:5});
    async function touch(type,x,y){await cdp.send("Input.dispatchTouchEvent",{type,touchPoints:x==null?[]:[{x,y}]});}
    async function tap(x,y){await touch("touchStart",x,y);await touch("touchEnd");}
    async function swipe(x,y,dx,dy,cancel=false){
      await touch("touchStart",x,y);
      for(let i=1;i<=6;i++)await touch("touchMove",x+dx*i/6,y+dy*i/6);
      await touch(cancel?"touchCancel":"touchEnd");
    }
    const top=(await el("#screen").boundingBox()).y;
    await movie().evaluate(v=>{document.activeElement.blur();return v.play();});
    await page.waitForSelector("#screen.filmIdle",{timeout:5500});
    await tap(45,top+36);
    await page.waitForTimeout(440);
    check(!await el("#screen").evaluate(n=>n.classList.contains("filmIdle")),"first touch failed to wake controls");
    const play=await el(cmd("play")).boundingBox();
    await tap(play.x+play.width/2,play.y+play.height/2);
    await page.waitForFunction(()=>document.querySelector("video").paused,null,{timeout:2200});
    await jump("12");
    await tap(355,top+42);await tap(355,top+42);await position(22);
    await swipe(30,top+45,100,0,true);await position(22);
    await swipe(30,top+45,130,0);await position(38);
    await swipe(24,top+44,0,70);await swipe(365,top+40,0,94);
    check(await movie().evaluate(v=>v.volume<.65 && v.style.filter.startsWith("brightness(0.")),"volume and image");
    await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:false});
    await jump("15");await position(15);
    stage="fullscreen";
    await click(cmd("full"));await page.waitForFunction(()=>document.fullscreenElement?.id==="screen");
    await page.setViewportSize({width:844,height:390});
    await click(cmd("episodes"));
    await el("#watchAutoNext").check();
    await click("#episodeTiles button:nth-child(2)");await ready();
    check(await page.evaluate(()=>watching.player.playbackRate===1.5 && document.fullscreenElement?.id==="screen" &&
      document.querySelector("#episodeTitle").textContent.includes("第 2 集")),"fullscreen lost during switch");
    await movie().evaluate(async v=>{v.currentTime=v.duration-.45;await v.play();});
    stage="automatic next season";
    await page.waitForFunction(()=>document.querySelector("#episodeTitle").textContent.includes("第 2 季 第 1 集") &&
      document.querySelector("#movie").currentTime>.15,null,{timeout:8000});
    await paused();await jump("11");await position(11);
    stage="failed switch";
    await page.route("**/api/v1/videos/*/play?*",r=>r.fulfill({status:503,json:{error:{message:"模拟暂不可用"}}}),{times:1});
    await click(cmd("next"));await el("#videoError").waitFor({state:"attached"});
    await position(11);
    check(await movie().evaluate(v=>v.readyState>=2 && !v.error),"failed switch destroyed previous player");
    check((await el("#status").innerText()).includes("模拟暂不可用"),"missing failure feedback");
    await click(cmd("full"));await page.waitForFunction(()=>!document.fullscreenElement);
    await click("#watchAll");await el("#watchAutoNext").uncheck();await click(cmd("close"));
    await click("#backVideo");await idle();
    stage="download";
    await page.setViewportSize({width:320,height:568});
    await page.goto(new URL("/offline/?media=video",page.url()).href);
    await el("#mediaKind").selectOption("video");await click("#mediaSearch button");
    await el("#mediaMatches li").filter({hasText:"S01E01"}).getByRole("checkbox").first().check();
    await click("#mediaDownload");
    await page.waitForFunction(()=>document.querySelector("#mediaStatus").textContent.includes("可断网播放"),null,{timeout:9000});
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    stage="offline";
    await page.context().setOffline(true);await page.reload();
    await el("#mediaSaved").getByRole("button",{name:"离线播放",exact:true}).click();
    await ready();await paused();await cue();
    check(await movie().evaluate(v=>v.currentSrc.startsWith("blob:") && v.currentTime>=14.9 && v.currentTime<18),"offline resume");
    await click(cmd("full"));await page.waitForFunction(()=>document.fullscreenElement);
    await page.setViewportSize({width:844,height:390});
    const initial=await movie().evaluate(v=>v.currentTime);
    const seek=el(".filmFoot input");await seek.scrollIntoViewIfNeeded();
    const bar=await seek.boundingBox();
    await page.mouse.move(bar.x+bar.width*.8,bar.y+bar.height/2);await page.mouse.down();
    await el(".filmPreview canvas").waitFor({timeout:4000});
    check(await movie().evaluate((v,t)=>v.paused && v.currentTime===t,initial),"offline preview moved player");
    await page.keyboard.press("Escape");await page.mouse.up();
    check(await el(".filmPreview").isHidden() && await movie().evaluate(v=>v.currentTime)===initial,"offline preview cancel");
    await click(cmd("full"));await page.waitForFunction(()=>!document.fullscreenElement);
    await page.setViewportSize({width:320,height:568});
    await click(cmd("tracks"));await el(".filmSheet select").selectOption("-1");
    check(await movie().evaluate(v=>v.textTracks[0].mode==="disabled"),"offline subtitles not disabled");
    await click(cmd("close"));await jump("0:15");await position(15);
    await el("#mediaNow").getByRole("button",{name:"关闭播放"}).click();
    check(!errors.length,errors.join(","));
    return {offlineCues:true};
  }catch(e){
    const info=await page.evaluate(()=>[document.querySelector("#status")?.textContent,document.querySelector("#mediaStatus")?.textContent,
      document.querySelector("#episodeTitle")?.textContent,document.querySelector("video")?.currentTime]);
    throw Error(stage+" "+JSON.stringify(info)+" "+errors.join(",")+" "+e.message);
  }finally{await page.context().setOffline(false);}
}
