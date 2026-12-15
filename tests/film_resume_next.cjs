async page=>{
  const id=s=>page.locator("#"+s);
  await page.setViewportSize({width:390,height:844});
  await id("name").fill("家人");await id("password").fill(FIXTURE_PASSWORD);
  await id("enter").click();await page.locator('button[data-view="videos"]').click();
  const cards=id("watchRecentCards").locator(".filmResume");
  await cards.first().waitFor({timeout:6000});
  if(await cards.count()!==1 || !(await cards.first().innerText()).includes("第 2 季 第 1 集") ||
     !(await cards.first().innerText()).includes("播放下一集"))throw Error("expected next season");
  if(!await id("filmTurn").isHidden() || !await id("filmShowAll").isHidden())throw Error("pager for a single work");
  await cards.first().click();
  await page.waitForFunction(()=>document.querySelector("#movie")?.currentTime>.65,null,{timeout:8500});
  if(!(await id("episodeTitle").textContent()).includes("第 2 季 第 1 集"))throw Error("wrong episode");
  await id("backVideo").click();
  await id("watchRecentCards").waitFor({timeout:6000});
  return "resumeSeasonOK";
}
