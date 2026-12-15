async page => {
  const id = key => page.locator("#"+key);
  const audio = page.locator("#audioSurface audio");
  const idle = () => page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const errors=[];
  let grants=0;
  page.on("pageerror",e=>errors.push(e.stack || e.message));
  page.on("request",r=>{ if (r.url().endsWith("/music/queue/play")) grants++; });
  const navigate = async view=>{
    await idle();
    await page.locator('#navigation [data-view="'+view+'"]').click();
    await idle();
  };
  const check = async (title,playing=true)=>{
    await page.waitForFunction(([t,on])=>{
      const a=document.querySelector("#audioSurface audio");
      return a && a.paused!==on && a.readyState>=2 && a.getAttribute("aria-label")===t &&
        document.getElementById("miniTitle").textContent===t;
    },[title,playing],{timeout:5000});
  };
  const fits = async key=>{
    const ok=await id(key).evaluate(el=>{
      const r=el.getBoundingClientRect();
      return r.left>=-1 && r.right<=innerWidth+1 && r.bottom<=innerHeight+1 &&
        el.scrollWidth<=el.clientWidth+1 && document.documentElement.scrollWidth<=innerWidth;
    });
    if (!ok) {
      const bounds=await id(key).evaluate(el=>[el.clientWidth,el.scrollWidth,document.documentElement.scrollWidth]);
      throw Error(key+" bounds [client, scroll, page] "+bounds+" at width "+page.viewportSize().width);
    }
  };
  await page.setViewportSize({width:390,height:844});
  await id("name").fill("馆员");
  await id("password").fill(FIXTURE_PASSWORD);
  await id("enter").click();
  await page.locator('#watchShelfCards [data-kind="music"]').click();
  await check("林间");
  await idle();
  await fits("audioPlayer");
  const initial=await audio.evaluate(a=>{a.dataset.original="first";return a.currentTime;});
  await id("audioClose").click();
  await id("miniPlayer").waitFor();
  const live = page.locator('#watchShelfCards [data-kind="music"]');
  if (!(await live.innerText()).includes("正在播放")) throw Error("Stale home playback status");
  await live.click();
  await id("audioPlayer").waitFor();
  await id("audioClose").click();
  await idle();
  // Check the first layout too. The category row can outlive the wide
  // viewport until the media query listener runs on the next frame.
  for(const width of [1280,820,390,320,820,320,820,320,820,320]) {
    await page.setViewportSize({width,height:800});
    await fits("miniPlayer");
    if (width<900 && !await id("miniPlayer").evaluate(el=>el.getBoundingClientRect().bottom<=
        document.getElementById("rail").getBoundingClientRect().top)) throw Error("Overlapping navigation");
  }
  await navigate("music");
  await id("familyQuery").fill("林间");
  await id("familyQuery").press("Enter");
  await idle();
  await id("familyQuery").fill("云海");
  await id("mediaScope").click();
  await id("familyResults").waitFor();
  await check("林间");
  await navigate("library");
  await page.locator("#books .seriesVolume .volumeMenu").first().click();
  const details=page.locator("#bookPanel");
  const strip=details.getByRole("button",{name:"切到连读"});
  await (await strip.count()?strip:details.getByRole("button",{name:"继续阅读"})).click();
  await id("strip").waitFor();
  await idle();
  await fits("miniPlayer");
  await id("miniToggle").click();
  await check("林间",false);
  const after=await audio.evaluate(a=>[a.dataset.original,a.currentTime]);
  if(after[0]!=="first" || after[1]<=initial || grants!==1) throw Error("Playback was restarted");
  await id("miniExpand").click();
  await id("audioPlayer").waitFor();
  await fits("audioPlayer");
  await id("audioPosition").focus();
  await page.keyboard.press("Home");
  await page.waitForFunction(()=>document.querySelector("#audioSurface audio").currentTime<1);
  await id("audioClose").click();
  await id("miniToggle").click();
  await check("林间");
  await id("miniNext").click();
  await check("潮声");
  await id("miniPrev").click();
  await check("林间");
  await id("stripPaged").click();
  await id("comicSeek").waitFor({timeout:5000});
  await idle();
  for(const [width,height] of [[320,568],[740,360],[1200,760]]) {
    await page.setViewportSize({width,height});
    await fits("miniPlayer");
    if (!await id("next").evaluate(el=>{
      const mini=document.getElementById("miniPlayer").getBoundingClientRect();
      const row=el.getBoundingClientRect();
      return row.bottom<=mini.top && row.height>=40;
    })) throw Error("Player obscured a page turn or target below 40 px at "+width+"×"+height);
  }
  await id("enterReadingFocus").click();
  if (await id("miniPlayer").isVisible()) throw Error("Player over focused page");
  await check("林间");
  await page.keyboard.press("Escape");
  await page.setViewportSize({width:320,height:800});
  await id("readStrip").click();
  await id("strip").waitFor();
  await idle();
  await id("stripBack").click();
  await idle();
  await page.locator("#books .volume").filter({hasText:"林间手记"}).locator(".primary").click();
  await idle();
  await check("林间");
  // Exercise the actual reader controls without invoking an external voice.
  await page.evaluate(()=>{
    window.speechSynthesis.speak=utterance=>{window.testVoice=true;utterance.onstart();};
    window.speechSynthesis.cancel=()=>{window.testVoice=false;};
  });
  await id("toggleTools").click();
  await id("speechTools").locator("summary").click();
  await id("speechEngine").selectOption("browser");
  await id("speechStart").click();
  await page.waitForFunction(()=>window.testVoice===true);
  await check("林间",false);
  await id("miniToggle").click();
  await check("林间");
  if (await page.evaluate(()=>window.testVoice)) throw Error("Speech overlapping playback");
  await id("back").click();
  await idle();
  await navigate("shelf");
  await page.locator('#watchShelfCards [data-kind="videos"]').click();
  await page.waitForFunction(()=>document.getElementById("movie")?.paused===false);
  await check("林间",false);
  await id("backVideo").click();
  await idle();
  await id("miniToggle").click();
  await check("林间");
  if (grants!==1) throw Error("Unexpected new queue grant");
  await id("miniStop").click();
  await idle();
  if (await audio.count() || await id("miniPlayer").isVisible()) throw Error("Stop did not release audio");
  await page.locator('#watchShelfCards [data-kind="headset"]').click();
  await id("audioPlayer").waitFor();
  await idle();
  await id("audioClose").click();
  await id("miniPlayer").waitFor();
  if(await id("miniNext").getAttribute("aria-label")!=="下一章") throw Error("Expected audiobook controls");
  await id("profileMenu").locator("summary").click();
  await id("memberSecurity").click();await id("logout").click();
  await id("enter").waitFor();
  if (await audio.count() || await id("miniTitle").textContent() || await id("audioTrack").textContent()) {
    throw Error("Private playback survived sign-out");
  }
  if (errors.length) throw Error(errors.join(", "));
  return {miniPlayer:true};
}
