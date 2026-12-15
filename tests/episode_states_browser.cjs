async page=>{
  const work=page.locator("#filmWork");
  const episodes=work.locator(".workEpisodes");
  const state=name=>work.locator(".episodeStates").getByRole("button",{name,exact:true});
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  await page.setViewportSize({width:320,height:568});
  await page.locator("#name").fill("馆员");
  await page.locator("#password").fill(FIXTURE_PASSWORD);
  await page.locator("#enter").click();
  await page.locator('button[data-view="videos"]').click();
  await page.locator('#videoList .filmDetail[aria-label*="群山来信"]').click();
  await work.getByRole("button",{name:"选集选项"}).click();
  await state("缺失 1 集").click({timeout:4500});
  const lost=episodes.locator("button");
  check(await lost.count()===1 && await lost.isDisabled() && await lost.innerText()==="76","missing file or invented episode");
  const search=work.locator(".episodeFind input");
  await search.fill("S2E76");await search.press("Enter");
  check(await work.isVisible() && await lost.isDisabled(),"Enter opened a missing file");
  await search.fill("");
  await state("在看 2 集").click();
  check(await episodes.locator("button").count()===3 && await episodes.locator(".filmVariant").count()===2,
    "duplicate files counted separately or hidden");
  await work.locator(".episodeLayout").click();
  const cuts=episodes.locator(".filmEpisodePlay").filter({hasText:"第 80 集"});
  const watched=cuts.filter({hasText:"0:07 / 0:48"}), unseen=cuts.filter({hasText:"未看"});
  check(await cuts.count()===2 && await watched.count()===1 && await unseen.count()===1 &&
    await watched.locator("progress").evaluate(p=>p.value===7000 && p.max===48000) &&
    !await unseen.locator("progress").count(),"cuts share a position");
  check(await watched.locator(".fileTime").isHidden() &&
    await work.locator(".workProgress progress").evaluate(p=>p.value===7000),
    "selected cut did not own the main timeline");
  await search.fill("80");await search.press("Enter");
  check(await cuts.first().evaluate(b=>b===document.activeElement),"edition selection skipped in list");
  await state("未看 82 集").click();
  await work.locator(".episodeFind input").fill("８０");
  check(await episodes.locator(".episodeEmpty").isVisible(),"alternate edition repeated as unseen");
  await work.locator(".episodeHere").click();
  check(await state("全部 87 集").getAttribute("aria-pressed")==="true" &&
    (await episodes.locator("[aria-current]").innerText()).includes("第 80 集"),"lost current cut");
  return {statesOK:true};
}
