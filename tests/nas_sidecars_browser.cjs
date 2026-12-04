async page => {
  const id = key => page.locator("#" + key);
  const idle = () => page.waitForFunction(() => !document.body.hasAttribute("aria-busy"));
  await id("name").fill("馆员"); await id("password").fill(FIXTURE_PASSWORD); await id("enter").click();
  await id("collection").waitFor(); await idle();
  await page.locator("button[data-view=videos]").click(); await idle();
  await page.locator("#videos .nasOpen").click(); await idle();
  const playFile = async name => {
    await id("nasQuery").fill(name); await id("nasQuery").press("Enter"); await idle();
    await id("nasFiles").getByRole("button",{name,exact:true}).click(); await idle();
    await page.waitForFunction(() => document.querySelector("#nasPlayer video,#nasPlayer audio")?.readyState>=2);
  };
  await playFile("家庭短片.mp4");
  const video = page.locator("#nasPlayer video"), panel=id("nasPlayer");
  await video.evaluate(v => {v.pause(); v.currentTime=3;});
  await panel.getByText("江上的船",{exact:true}).waitFor();
  await panel.getByText("测试简介",{exact:true}).waitFor();
  const sub=panel.getByRole("combobox",{name:/^字幕/});
  const active = text => page.waitForFunction(s => [...document.querySelector("#nasPlayer video").textTracks]
    .some(t => t.mode==="showing" && [...(t.activeCues||[])].some(c => c.text===s)),text);
  await sub.selectOption({label:"家庭短片.zh.srt"}); await active("江上字幕");
  await sub.selectOption({label:"家庭短片.en.VTT"}); await active("On the river");
  await sub.selectOption({label:"家庭短片.invalid.vtt"}); await panel.getByRole("button",{name:"重试"}).waitFor();
  await sub.selectOption({label:"家庭短片.zh.srt"}); await active("江上字幕");
  await sub.selectOption(""); if (await video.locator("track").count()) throw Error("Previous subtitle retained");
  await id("nasQuery").fill(".wav"); await id("nasQuery").press("Enter"); await idle();
  await id("nasFiles").getByRole("button").first().click(); await idle();
  const choose=panel.getByRole("combobox",{name:"按歌词跳转"});
  await choose.waitFor();
  await page.waitForFunction(()=>document.querySelector("#nasPlayer audio")?.readyState>=2);
  await page.locator("#nasPlayer audio").evaluate(a=>a.pause());
  await choose.selectOption("4000");
  await page.waitForFunction(()=>Math.abs(document.querySelector("#nasPlayer audio").currentTime-4)<.15 && document.querySelector("#nasPlayer section p").textContent==="荷叶");
}
