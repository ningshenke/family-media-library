async page => {
  const el=id=>page.locator("#"+id);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  await page.setViewportSize({width:412,height:840});
  await el("name").fill("家人");await el("password").fill(FIXTURE_PASSWORD);await el("enter").click();
  await el("collection").waitFor();await idle();
  await page.locator('button[data-view="videos"]').click();await idle();
  await page.locator("#videos .nasOpen").click();await idle();
  await el("nasQuery").fill("上传双语.mov");await el("nasQuery").press("Enter");await idle();
  await el("nasFiles").getByRole("button",{name:"上传双语.mov",exact:true}).click();await idle();
  await el("nasPlayer").getByRole("button",{name:"读取片内字幕"}).click();
  const nasSelect=el("nasPlayer").getByRole("combobox",{name:/^字幕/});
  const english=nasSelect.locator("option").filter({hasText:/英语|English/});
  await english.waitFor({state:"attached"});await nasSelect.selectOption(await english.getAttribute("value"));
  await el("nasPlayer").getByRole("link",{name:"下载带此字幕的影片"}).waitFor();
  await page.waitForFunction(()=>document.querySelector("#nasPlayer video")?.currentSrc.includes("/styled/") &&
    document.querySelector("#nasPlayer video").readyState>=2);
  const nasVideo=el("nasPlayer").locator("video");
  await nasVideo.evaluate(v=>{v.pause();v.currentTime=2;});
  await page.waitForFunction(()=>{
    const v=document.querySelector("#nasPlayer video");
    if(v.seeking || Math.abs(v.currentTime-2)>.1)return false;
    const c=document.createElement("canvas");c.width=384;c.height=216;
    const x=c.getContext("2d");x.drawImage(v,0,0);
    return x.getImageData(0,0,384,216).data.some((v,i)=>i%4===0 && v>110);
  });
  await page.reload();await page.locator('button[data-view="videos"]').click();await idle();
  await page.locator("#videoList .book").filter({hasText:"本地双语"}).locator("button.primary").click();
  await el("watchOptions").click();
  const select=el("videoSubtitles").getByRole("combobox");
  await select.waitFor();
  if(!(await select.locator("option:checked").textContent()).includes("英语"))throw Error("English not restored");
  const movie=el("movie");
  await page.waitForFunction(()=>document.getElementById("movie").readyState>=2);
  const src=await movie.evaluate(v=>{v.pause();return v.currentSrc;});
  async function cue(time,wanted){
    await movie.evaluate((v,t)=>{v.pause();v.currentTime=t;},time);
    await page.waitForFunction(([t,word])=>{
      const v=document.getElementById("movie");
      const showing=[...v.textTracks].filter(s=>s.mode==="showing");
      const cues=showing.flatMap(s=>[...(s.activeCues||[])].map(c=>c.text));
      return !v.seeking && Math.abs(v.currentTime-t)<.1 && showing.length===1 &&
        (word?cues.length===1 && cues[0].includes(word):!cues.length);
    },[time,wanted]);
  }
  await cue(2,"Second language");
  await select.selectOption(await select.locator("option").filter({hasText:"中文"}).getAttribute("value"));
  await cue(.70,"第一行中文");await cue(2,"");
  if(await movie.evaluate(v=>v.currentSrc)!==src)throw Error("Changing text restarted the movie");
  await page.locator('[data-film="close"]').click();
  await el("backVideo").click();await idle();
  await page.locator("#videos").getByRole("link",{name:"下载到离线影音",exact:true}).click();
  await el("mediaKind").selectOption("video");await el("mediaQuery").fill("本地双语");
  await el("mediaSearch").getByRole("button").click();
  await el("mediaMatches").getByRole("checkbox").check();await el("mediaDownload").click();
  await page.waitForFunction(()=>document.querySelector("#mediaStatus").textContent.includes("可断网播放"));
  await page.evaluate(async()=>{await navigator.serviceWorker.ready;});
  await page.context().setOffline(true);await page.reload();
  await el("mediaSaved").getByRole("button",{name:"离线播放"}).click();
  await page.waitForFunction(()=>document.querySelector("#mediaNow video")?.readyState>=2);
  for(const [t,lit] of [[.7,true],[2,false]]){
    await el("mediaNow").locator("video").evaluate((v,t)=>{v.pause();v.currentTime=t;},t);
    await page.waitForFunction(([t,lit])=>{
      const v=document.querySelector("#mediaNow video");
      if(v.seeking || Math.abs(v.currentTime-t)>.1 || !v.currentSrc.startsWith("blob:"))return false;
      const c=document.createElement("canvas");c.width=384;c.height=216;
      const x=c.getContext("2d");x.drawImage(v,0,0);
      const d=x.getImageData(0,0,384,216).data;
      let bright=0;for(let i=0;i<d.length;i+=4)if(d[i]>110)bright++;
      return lit?bright>16:bright===0;
    },[t,lit]);
  }
}
