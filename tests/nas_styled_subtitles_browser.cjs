async page => {
  const id = key => page.locator("#" + key);
  const idle = () => page.waitForFunction(() => !document.body.hasAttribute("aria-busy"));
  await page.setViewportSize({width:412, height:850});
  await id("name").fill("馆员"); await id("password").fill(FIXTURE_PASSWORD); await id("enter").click();
  await id("collection").waitFor(); await idle();
  await page.locator('button[data-view="videos"]').click(); await idle();
  await page.locator("#videos .nasOpen").click(); await idle();
  await id("nasQuery").fill("家庭短片.mp4"); await id("nasQuery").press("Enter"); await idle();
  await id("nasFiles").getByRole("button",{name:"家庭短片.mp4",exact:true}).click(); await idle();
  const video = page.locator("#nasPlayer video");
  await page.waitForFunction(() => document.querySelector("#nasPlayer video")?.videoWidth === 160);
  await video.evaluate(v => { v.pause(); v.currentTime=1.1; v.playbackRate=1.5; });
  const select = id("nasPlayer").getByRole("combobox",{name:/^字幕/});
  const frame = (time, blue) => page.waitForFunction(([time,blue]) => {
    const v=document.querySelector("#nasPlayer video");
    if (v.readyState < 2 || !v.paused || v.seeking || Math.abs(v.currentTime-time)>.1 || v.playbackRate !== 1.5) return false;
    const c=document.createElement("canvas"); c.width=160;c.height=96;
    const ctx=c.getContext("2d");ctx.drawImage(v,0,0);
    const [r,g,b]=ctx.getImageData(18,16,1,1).data;
    return blue ? b>155 && r<55 : Math.max(r,g,b)<40;
  },[time,blue]);
  await frame(1.1,false);
  await select.selectOption({label:"家庭短片.特效.ass · 原排版"});
  await frame(1.1,true);
  await video.evaluate(v => {v.currentTime=2.4;}); await frame(2.4,false);
  await video.evaluate(v => {v.currentTime=1.1;}); await frame(1.1,true);
  await select.selectOption({label:"家庭短片.故障.ass · 原排版"});
  await id("nasPlayer").getByRole("button",{name:"重试"}).waitFor(); await frame(1.1,true);
  await select.selectOption({label:"家庭短片.替代.srt"});
  await frame(1.1,false);
  await page.waitForFunction(() => [...document.querySelector("#nasPlayer video").textTracks].some(t =>
    t.mode==="showing" && [...(t.activeCues || [])].some(c => c.text==="普通字幕")));
  // Hold a new prepare response until the user cancels; the playing track must survive.
  let release;
  const hold = new Promise(resolve => {release=resolve;});
  await page.route("**/prepare", async route => { await hold; await route.abort().catch(()=>{}); });
  try {
    await select.selectOption({label:"家庭短片.旧版.ssa · 原排版"});
    await id("nasPlayer").getByRole("button",{name:"取消准备"}).click();
    if (await select.locator("option:checked").textContent() !== "家庭短片.替代.srt") throw Error("Cancelled selection not restored");
    await frame(1.1,false);
  } finally { release(); await page.unroute("**/prepare"); }
  await select.selectOption("");
  if (await video.locator("track").count()) throw Error("Subtitle track remained after switching off");
  await video.evaluate(v => v.play());
  await select.selectOption({label:"家庭短片.特效.ass · 原排版"});
  await page.waitForFunction(() => {
    const v = document.querySelector("#nasPlayer video");
    return v.currentSrc.includes("/styled/") && !v.paused && !v.seeking && v.currentTime>1.4 && v.playbackRate===1.5;
  });
}
