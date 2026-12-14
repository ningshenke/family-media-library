async page=>{
  const id=s=>page.locator("#"+s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"),null,{timeout:7500});
  const click=async n=>{await idle();await n.click({timeout:4500});await idle();};
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const errors=[];page.on("pageerror",e=>errors.push(e.message));
  const open=async title=>{
    await click(id("videoList").locator(".filmTile").filter({hasText:title}).locator(".filmDetail"));
    await click(id("editPoster"));
    await page.waitForFunction(()=>!document.querySelector("#posterTools").inert &&
      document.querySelector("#posterPreview").naturalWidth>0,null,{timeout:5000});
  };
  const ready=()=>page.waitForFunction(()=>!document.querySelector("#posterSave").disabled &&
    document.querySelector("#posterPreview").naturalWidth>0,null,{timeout:5500});
  await page.setViewportSize({width:390,height:844});
  await id("name").fill("馆员");await id("password").fill(FIXTURE_PASSWORD);await click(id("enter"));
  await click(page.locator('button[data-view="videos"]'));
  await open("群山来信");
  check((await id("posterHint").innerText())==="本地海报","sidecar");
  await click(id("posterFrame"));await ready();
  await id("posterSource").selectOption({index:2});
  await id("posterPercent").focus();
  await page.keyboard.press("End");await page.keyboard.press("ArrowLeft");
  await ready();
  check((await id("posterAt").textContent())==="98%","scrubbing");
  for(const [width,height] of [[320,600],[844,390],[1260,800],[390,844]]){
    await page.setViewportSize({width,height});
    check(await id("posterEditor").evaluate(n=>n.scrollWidth<=n.clientWidth+1 &&
      n.getBoundingClientRect().bottom<=innerHeight+1),"poster layout "+width);
  }
  await click(id("posterSave"));
  check(await id("posterEditor").isHidden(),"save "+await id("posterMessage").innerText());
  await id("filmHero").locator("img").waitFor({timeout:6000});
  check(await id("filmHero").locator("img").evaluate(img=>img.naturalHeight===270),"updated frame");
  await click(id("closeFilmWork"));
  await open("群山余晖");
  await id("posterFile").setInputFiles(FIXTURE_DIRECTORY+"/custom.png");
  await ready();await click(id("posterSave"));
  await page.waitForFunction(()=>document.querySelector("#filmHero img")?.naturalWidth===1,null,{timeout:5700});
  await click(id("editPoster"));await id("posterReset").waitFor({timeout:5000});
  await click(id("posterFrame"));await ready();await page.keyboard.press("Escape");
  check(await id("filmWork").isVisible() && await id("posterEditor").isHidden(),"cancel changed parent");
  check(!errors.length,errors.join(","));
  return "postersOK";
}
