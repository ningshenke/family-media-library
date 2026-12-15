async page=>{
  const el=s=>page.locator(s),movie=el("#mediaNow video");
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const cue=async(t,expected)=>{
    await movie.evaluate((v,time)=>{v.pause();v.currentTime=time;},t);
    await page.waitForFunction(([time,text])=>{
      const v=document.querySelector("#mediaNow video");
      if(v.seeking || Math.abs(v.currentTime-time)>.06 || !v.currentSrc.startsWith("blob:"))return false;
      const tracks=Array.from(v.textTracks).filter(t=>t.mode==="showing");
      if(text===null)return !tracks.length;
      return tracks.length===1 && (tracks[0].activeCues?.[0]?.text || "")===text;
    },[t,expected],{timeout:5000});
  };
  await page.setViewportSize({width:390,height:844});
  await el("#name").fill("家人");await el("#password").fill(FIXTURE_PASSWORD);await el("#enter").click();
  await el("#collection").waitFor();await idle();
  await el('button[data-view="videos"]').click();await idle();
  await el("#videoList .filmQuickPlay").click();await idle();await el("#watchOptions").click();
  const select=el("#videoSubtitles select");
  await select.waitFor();
  if(!(await select.locator("option:checked").innerText()).includes("English"))throw Error("English not restored");
  await select.selectOption(await select.locator("option").filter({hasText:"中文"}).getAttribute("value"));
  await el('[data-film="close"]').click();await el("#backVideo").click();await idle();
  await el("#videos").getByRole("link",{name:"下载到离线影音",exact:true}).click();
  await el("#mediaKind").selectOption("video");await el("#mediaSearch button").click();
  await el("#mediaMatches").getByRole("checkbox").check();await el("#mediaDownload").click();
  await page.waitForFunction(()=>document.querySelector("#mediaStatus").textContent.includes("可断网播放"));
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await page.context().setOffline(true);
  try{
    await page.reload();
    await el("#mediaSaved").getByRole("button",{name:"离线播放",exact:true}).click();
    await page.waitForFunction(()=>document.querySelector("#mediaNow video")?.readyState>=2);
    await cue(.7,"第一行中文");await cue(2,"");
    await el("#mediaNow .savedControls").getByRole("button",{name:"字幕",exact:true}).click();
    const switcher=el(".filmSheet select");
    await switcher.selectOption(await switcher.locator("option").filter({hasText:"English"}).getAttribute("value"));
    await cue(2,"Second language");await cue(.7,"");
    await switcher.selectOption("-1");await cue(2,null);
    return {tracksOK:true};
  }finally{await page.context().setOffline(false);}
}
