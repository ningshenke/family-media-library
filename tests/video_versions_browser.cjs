async page=>{
  const el=id=>page.locator("#"+id);
  const ready=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async btn=>{await btn.waitFor();await ready();await btn.click()};
  const card=title=>el("videoList").locator(".book").filter({has:page.getByRole("heading",{name:title,exact:true})});
  const btn=(loc,name)=>loc.getByRole("button",{name,exact:true});
  await page.setViewportSize({width:390,height:844});
  await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);await el("enter").click();
  await click(page.locator('button[data-view="videos"]'));
  const details=el("filmWork");
  await click(card("甲片").locator(".filmDetail"));
  await click(btn(details,"整理版本"));await el("versionTitle").fill("星港银幕");
  await el("versionQuery").fill("乙片");await click(btn(el("versionCandidates"),"加入"));
  const fields=el("versionMembers").getByRole("textbox");
  await fields.nth(0).fill("院线版");await fields.nth(1).fill("导演版");
  await click(el("saveVersions"));
  const film=card("星港银幕");
  await click(film.locator(".filmDetail"));await click(btn(details,"收藏影片"));await ready();
  await click(el("closeFilmWork"));
  await el("favoriteVideosOnly").check();await film.waitFor();
  if(await card("丙片").count())throw Error("Favorite filter returned other films");
  await click(film.locator("button.primary"));
  await click(details.locator("button.primary"));
  const chooser=el("watchVersion");
  await page.waitForFunction(()=>document.getElementById("movie")?.videoWidth>0 && Math.abs(document.getElementById("movie").currentTime-1.8)<.25);
  await click(el("watchAdvance"));
  await chooser.selectOption({label:"2 · 导演版"});
  await page.waitForFunction(()=>document.getElementById("movie")?.videoWidth>0 && Math.abs(document.getElementById("movie").duration-7)<.25);
  await el("movie").evaluate(v=>{v.pause();v.currentTime=3.5});
  await page.waitForFunction(()=>!document.getElementById("movie").seeking && document.getElementById("watchProgress").textContent.includes("0:03"));
  await click(el("backVideo"));await click(film.locator(".filmDetail"));await click(btn(details,"取消收藏影片"));
  await ready();await el("favoriteVideosOnly").uncheck();
  await click(film.locator(".filmDetail"));await click(btn(details,"整理版本"));
  // The CLI yields to the user on native dialogs. Confirm this fixture
  // only, checking which group is going to be split before accepting.
  await page.evaluate(()=>{
    const original=window.confirm;
    window.confirm=message=>{
      window.confirm=original;
      return message.startsWith("拆开「星港银幕」") && message.includes("观看进度会保留");
    };
  });
  await click(el("splitVersions"));
  await card("甲片").waitFor();await card("乙片").waitFor();
  return {split:true};
}
