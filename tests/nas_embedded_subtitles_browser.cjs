async page => {
  const el=id=>page.locator("#"+id);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  await page.setViewportSize({width:412,height:850});
  await el("name").fill("家人"); await el("password").fill(FIXTURE_PASSWORD); await el("enter").click();
  await el("collection").waitFor();await idle();
  await page.locator('button[data-view="videos"]').click();await idle();
  await page.locator("#videos .nasOpen").click();await idle();
  await el("nasQuery").fill("内嵌短片.mkv");await el("nasQuery").press("Enter");await idle();
  let probes=0;
  page.on("request",req=>{if(req.url().endsWith("/embedded-subtitles"))probes++;});
  await el("nasFiles").getByRole("button",{name:"内嵌短片.mkv",exact:true}).click();await idle();
  const online=el("nasPlayer");
  if(probes)throw Error("Opening the film started an unsolicited probe");
  await online.getByRole("button",{name:"读取片内字幕"}).click();
  const select=online.getByRole("combobox",{name:/^字幕/});
  const pgs=select.locator("option").filter({hasText:"PGS"});
  await pgs.waitFor({state:"attached"});
  const label=await pgs.textContent();
  await select.selectOption({label});
  await online.getByRole("link",{name:"下载带此字幕的影片"}).waitFor();
  // Draw the selected MP4 before and after the bitmap disappears.
  async function frame(container,t,visible){
    const video=el(container).locator("video");
    await video.evaluate((v,t)=>{v.pause();v.currentTime=t;},t);
    await page.waitForFunction(([id,t,visible])=>{
      const v=document.querySelector("#"+id+" video");
      if(v.readyState<2 || v.seeking || Math.abs(v.currentTime-t)>.1)return false;
      const c=document.createElement("canvas");c.width=128;c.height=72;
      const ctx=c.getContext("2d");ctx.drawImage(v,0,0,128,72);
      const value=ctx.getImageData(52,22,1,1).data[0];
      return visible?value>160:value<40;
    },[container,t,visible]);
  }
  await page.waitForFunction(()=>document.querySelector("#nasPlayer video")?.currentSrc.includes("/styled/") &&
    document.querySelector("#nasPlayer video").readyState>=2);
  await frame("nasPlayer",0.9,true);await frame("nasPlayer",2.2,false);
  await online.getByRole("link",{name:"下载带此字幕的影片"}).click();
  await page.waitForFunction(()=>document.querySelector("#mediaMatches input")?.checked);
  if(await el("mediaMatches").locator("option:checked").textContent()!==label)throw Error("Embedded track changed");
  // The offline catalog also exposes discovery without first choosing a track in the player.
  await el("mediaMatches").getByRole("checkbox").uncheck();
  await el("mediaQuery").fill("内嵌短片.mkv");
  await el("mediaSearch").getByRole("button").click();
  await el("mediaMatches").getByRole("button",{name:"选择下载字幕"}).click();
  await el("mediaMatches").getByRole("button",{name:"读取片内字幕"}).click();
  const version=el("mediaMatches").getByRole("combobox");
  await version.locator("option").filter({hasText:"PGS"}).waitFor({state:"attached"});
  await version.selectOption({label});
  await el("mediaMatches").getByRole("checkbox").check();
  await el("mediaDownload").click();
  await page.waitForFunction(()=>document.querySelector("#mediaStatus").textContent.includes("可断网播放"));
  await page.evaluate(async()=>{await navigator.serviceWorker.ready;});
  await page.context().setOffline(true);await page.reload();
  await el("mediaSaved").getByRole("button",{name:"离线播放"}).click();
  await page.waitForFunction(()=>document.querySelector("#mediaNow video")?.videoWidth===128);
  await frame("mediaNow",0.9,true);await frame("mediaNow",2.2,false);
}
