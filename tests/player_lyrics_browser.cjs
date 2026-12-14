async page=>{
  const id=name=>page.locator("#"+name);
  const audio=page.locator("#audioSurface audio");
  const rows=page.locator("#musicWords .lyricLines");
  const tab=name=>page.locator("#musicStage [data-pane="+name+"]");
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.setViewportSize({width:1260,height:920});
  await id("name").fill("馆员");
  await id("password").fill(FIXTURE_PASSWORD);
  await id("enter").click();
  await page.locator('#watchShelfCards [data-kind="music"]').click();
  await page.waitForFunction(()=>document.querySelector("#audioSurface audio")?.paused===false);
  await id("audioToggle").click();
  await page.waitForFunction(()=>document.querySelector(".musicCover img")?.naturalWidth>0);
  await rows.getByText("听，远处的汽笛").click();
  const at=async (time,lyric)=>{
    await page.waitForFunction(([seconds,text])=>{
      const a=document.querySelector("#audioSurface audio");
      const line=document.querySelector("#musicWords [aria-current]");
      return a?.paused && !a.seeking && Math.abs(a.currentTime-seconds)<.15 && line?.innerText.includes(text);
    },[time,lyric],{timeout:4000});
  };
  await at(21,"汽笛");
  const fits=async()=>{
    const ok=await id("audioPlayer").evaluate(el=>{
      const r=el.getBoundingClientRect(), play=el.querySelector("#audioToggle").getBoundingClientRect();
      return r.left>=0 && r.right<=innerWidth+1 && el.scrollWidth<=el.clientWidth+1 &&
        play.bottom<=innerHeight && el.querySelector(".musicTabs").scrollWidth<=el.clientWidth+1;
    });
    if(!ok) throw Error("Playback controls do not fit "+page.viewportSize().width);
  };
  await fits();
  await page.setViewportSize({width:390,height:844});
  await tab("sleeve").waitFor();
  await fits();
  if (!await rows.isVisible()) throw Error("Expected timed lyrics");
  if ((await id("audioMessage").innerText()).includes("无法播放")) throw Error("Pause reported a playback error");
  await id("audioOptions").click();
  await id("audioJump").locator("input").fill("0:25");
  await id("audioJump").locator("button").click();
  await at(25,"落日");
  await id("audioVolume").fill("56");
  if (Math.abs(await audio.evaluate(a=>a.volume)-.56)>.01) throw Error("Volume not applied");
  await id("audioOptions").click();
  await rows.hover();
  await page.mouse.wheel(0,220);
  const follow=page.getByRole("button",{name:"回到当前歌词"});
  await follow.waitFor();
  await page.waitForFunction(()=>document.querySelector(".lyricLines").scrollTop>340);
  const before=await rows.evaluate(el=>el.scrollTop);
  await audio.evaluate(a=>a.currentTime=15);
  await at(15,"潮声又起");
  if ((await rows.evaluate(el=>el.scrollTop))<before-2) throw Error("Interrupted browsing");
  await follow.click();
  await page.waitForFunction(()=>document.querySelector(".lyricLines").scrollTop<120);
  await tab("sleeve").click();
  await page.locator(".musicCover img").waitFor();
  if(await rows.isVisible()) throw Error("Double view");
  await tab("words").click();
  await at(15,"潮声又起");
  await id("audioClose").click();
  await id("miniExpand").click();
  await at(15,"潮声又起");
  await page.setViewportSize({width:320,height:640});
  await fits();
  await tab("tracks").click();
  await id("musicTracks").getByText("林间",{exact:true}).click();
  await page.waitForFunction(()=>document.querySelector("#audioTrack").innerText==="林间" &&
    document.querySelector(".musicCover img")?.naturalWidth>0 &&
    document.querySelector("#audioSurface audio")?.paused===false);
  if(await rows.count() || await tab("words").isVisible()) throw Error("Stale lyrics");
  if(!(await id("musicTracks").locator("[aria-current]").innerText()).includes("林间")) throw Error("Stale selection");
  await id("audioPrev").click();
  await tab("words").click();
  await rows.getByText("潮声又起").click();
  await page.waitForFunction(()=>document.querySelector("#musicWords [aria-current]")?.innerText.includes("防波堤"));
  if(await audio.evaluate(a=>a.paused || a.currentTime<17)) throw Error("Live sync");
  await id("audioStop").click();
  await id("audioPlayer").waitFor({state:"hidden"});
  if(await page.locator("#musicWords *,#musicTracks *,.musicCover img,.soundBadge img").count()) throw Error("Playback state retained");
  if(errors.length) throw Error(errors.join("; "));
  return "lyricsOK";
}
