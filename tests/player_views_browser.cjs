async page=>{
  page.setDefaultTimeout(6000);
  const id=n=>page.locator("#"+n);
  const tab=n=>page.locator("#musicStage [data-pane="+n+"]");
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async n=>{await idle();await n.click();await idle();};
  const check=(ok,hint)=>{if(!ok)throw Error(hint);};
  const errors=[];
  let starts=0;
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{if(r.url().endsWith("/music/queue/play"))starts++;});
  await page.setViewportSize({width:390,height:844});
  await id("name").fill("馆员");await id("password").fill(FIXTURE_PASSWORD);
  await click(id("enter"));
  const card=page.locator('#watchShelfCards [data-kind="music"]');
  await click(card);
  const audio=page.locator("#audioSurface audio");
  await page.waitForFunction(()=>document.querySelector("#audioSurface audio")?.paused===false);
  await click(id("audioToggle"));
  await click(id("musicWords").getByText("听，远处的汽笛"));
  await page.waitForFunction(()=>document.querySelector("#miniDetail").innerText==="听，远处的汽笛");
  await audio.evaluate(a=>a.dataset.original="yes");
  const same=()=>audio.evaluate(a=>a.paused && a.dataset.original==="yes" && Math.abs(a.currentTime-21)<.15);
  await click(tab("sleeve"));
  const cdp=await page.context().newCDPSession(page);
  const swipe=async direction=>{
    const x=direction>0?75:310;
    for(let i=0;i<=6;++i){
      await cdp.send("Input.dispatchTouchEvent",{type:i?"touchMove":"touchStart",
        touchPoints:[{x:x+direction*36*i,y:245}]});
    }
    await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
  };
  await swipe(-1);
  await id("musicWords").waitFor();
  check(await id("musicWords").locator(".resumeLyrics").isHidden(),"horizontal swipe paused lyric following");
  await swipe(-1);await id("queueQuery").waitFor();
  await swipe(1);await id("musicWords").waitFor();
  await cdp.detach();
  check(await same(),"swipe sought to another lyric or started a new track");
  await tab("words").press("ArrowLeft");
  await page.locator(".musicCover").waitFor();
  await tab("sleeve").press("ArrowRight");
  await id("musicWords").waitFor();
  await click(id("audioClose"));
  check(await id("miniOrder").innerText()==="1/2" && (await card.innerText()).includes("听，远处的汽笛"),"home cue");
  await audio.evaluate(a=>{a.currentTime=15;});
  await page.waitForFunction(()=>document.querySelector("#miniDetail").innerText==="潮声又起" &&
    document.querySelector("#watchShelfCards .liveDetail")?.innerText.includes("潮声又起"));
  await page.setViewportSize({width:1280,height:800});
  await click(id("miniQueue"));await id("queueQuery").waitFor();
  check(starts===1 && await audio.evaluate(a=>a.paused && a.dataset.original==="yes" && Math.abs(a.currentTime-15)<.15),
    "mini queue re-opened stream or changed pause");
  for(const [width,height] of [[1280,800],[667,810],[651,725],[844,390],[568,320],[535,320],[320,568],[390,844]]){
    await page.setViewportSize({width,height});
    await click(tab("tracks"));
    const issue=await id("audioPlayer").evaluate(el=>{
      if(el.scrollWidth>el.clientWidth+1 || el.scrollTop>1)return "sheet overflow";
      for(const sel of ["#audioToggle","#audioPrev","#audioNext","#audioPosition","#queueQuery","#audioClose","#audioOptions"]){
        const r=el.querySelector(sel).getBoundingClientRect();
        if(r.width<36 || r.left<0 || r.right>innerWidth+1 || r.top<0 || r.bottom>innerHeight+1)return sel;
      }
      const r=el.querySelector(".musicCover").getBoundingClientRect();
      if(r.width && Math.abs(r.width-r.height)>1)return "non-square art";
    });
    check(!issue,"layout "+width+" "+issue);
  }
  await click(id("audioNext"));
  await page.waitForFunction(()=>document.querySelector("#miniTitle").innerText==="林间");
  check(await id("miniOrder").innerText()==="" && (await id("miniDetail").innerText()).includes("清晨") &&
    !(await card.innerText()).includes("潮声又起"),"stale cue");
  await click(id("audioStop"));await id("miniPlayer").waitFor({state:"hidden"});
  check(!await id("miniDetail").textContent() && !await id("miniOrder").textContent(),"cue retained");
  check(!errors.length,errors.join(","));
  return "musicViewsOK";
}
