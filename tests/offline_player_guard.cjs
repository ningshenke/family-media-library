async page=>{
  const base=new URL(page.url()).origin,context=page.context();
  const errors=[],check=(ok,message)=>{if(!ok)throw Error(message);};
  const click=async (win,selector)=>{
    const idle=()=>win.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
    await idle();await win.locator(selector).click();await idle();
  };
  const watch=win=>{win.on("pageerror",e=>errors.push(e.message));win.setDefaultTimeout(10000);};
  watch(page);
  await page.locator("#name").fill("sample");await page.locator("#password").fill(FIXTURE_PASSWORD);
  await click(page,"#enter");await page.locator("#collection").waitFor();
  await page.goto(base+"/offline/");await page.locator("#mediaOpen:enabled").waitFor();
  await click(page,"#mediaOpen");await click(page,"#mediaSearch button");
  for(const title of ["溪水","松林","风铃"])await page.getByRole("checkbox",{name:new RegExp("^"+title)}).check();
  await click(page,"#mediaDownload");await page.locator("#mediaStatus").filter({hasText:"所选影音已下载"}).waitFor();
  const tab=await context.newPage();watch(tab);
  await tab.goto(base+"/offline/");await tab.locator("#manageSpace:enabled").waitFor();
  const open=async()=>{await tab.bringToFront();await click(tab,"#manageSpace");await tab.locator("#spaceDialog").waitFor();};
  const item=tab.locator("#spaceList label").filter({hasText:"松林"}).locator("input");
  const approve=()=>tab.evaluate(()=>{
    const prompt=window.confirm;
    window.confirm=text=>{window.confirm=prompt;return text.includes("移除所选 1 项下载");};
  });
  const count=()=>tab.evaluate(async()=>(await mediaStore.rows("items",owner)).length);
  const playAndPause=async(sync=true)=>{
    await page.bringToFront();
    await page.locator("#mediaSaved li").filter({hasText:"溪水"}).locator(".filePlay").click();
    const audio=page.locator("#mediaNow audio");
    await page.waitForFunction(()=>document.querySelector("#mediaNow audio")?.readyState>=2);
    const start=await audio.evaluate(el=>el.currentTime);
    await page.waitForFunction(time=>document.querySelector("#mediaNow audio")?.currentTime>time+0.4,start);
    await page.locator("#mediaNow audio").evaluate(el=>el.pause());
    await page.waitForFunction(async()=> (await mediaStore.rows("points",owner)).some(p=>p.dirty));
    if(!sync)return;
    await click(page,"#mediaSync");
    await page.locator("#mediaStatus").filter({hasText:"已同步"}).waitFor();
    await page.waitForFunction(async()=> (await mediaStore.rows("points",owner)).every(p=>!p.dirty));
  };
  // Open and select before the other window acquires playback. The
  // subsequent sync clears dirty flags but does not close the player.
  await open();await item.check();await playAndPause();
  const modes=page.locator("#mediaNow .mixControls select");
  await modes.selectOption("all");
  await page.waitForFunction(()=>!document.querySelector("#mediaNow .mixControls select").disabled);
  check(await page.locator("#mediaNow audio").evaluate(el=>el.paused),"changed mode restarted playback");
  await tab.bringToFront();await approve();await click(tab,"#spaceRemove");
  check(await count()===3,"stale clean-up removed a paused playlist item");
  await open();
  check(await tab.locator("#spaceList input:disabled").count()===3,"peer list unprotected");
  const removed=await tab.evaluate(async()=>{
    const song=(await mediaStore.rows("items",owner)).find(m=>m.title==="松林");
    return mediaStore.remove(song);
  });
  check(!removed && await count()===3,"removal bypassed active playback");
  await click(tab,"#closeSpace");
  await page.bringToFront();await page.getByRole("button",{name:"关闭播放",exact:true}).click();
  await page.locator("#mediaNow audio").waitFor({state:"detached"});
  await click(page,"#mediaSync");
  await page.waitForFunction(async()=> (await mediaStore.rows("points",owner)).every(p=>!p.dirty));
  await open();check(await item.isEnabled(),"stale lock after close");await click(tab,"#closeSpace");
  await playAndPause(false);
  check(await modes.inputValue()==="all","lost offline album loop setting");
  await page.close();
  // Closing a page can leave one last playback checkpoint. It must stay
  // protected independently of the browser releasing the playback locks.
  await tab.waitForFunction(async()=>!(await navigator.locks.query()).held.some(l=>l.name.startsWith("offline-player/")));
  await open();
  check(await item.isDisabled() && (await tab.locator("#spaceList").innerText()).includes("待同步"),
    "pending position lost on window close");
  await click(tab,"#closeSpace");await click(tab,"#sync");
  await tab.waitForFunction(async()=> (await mediaStore.rows("points",owner)).every(p=>!p.dirty));
  await open();check(await item.isEnabled(),"closing window did not release the player");
  await item.check();await approve();await click(tab,"#spaceRemove");
  check(await count()===2,"failed to remove after release");
  check(!errors.length,errors.join(", "));
  return {guardOK:true};
}