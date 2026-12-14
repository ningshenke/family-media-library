async page=>{
  const id=s=>page.locator("#"+s),lead=id("watchShelfCards").locator(".spotlight");
  await id("name").fill("家人");await id("password").fill(FIXTURE_PASSWORD);
  await id("enter").click();
  await lead.waitFor({timeout:5500});
  if(!(await lead.innerText()).includes("第 2 季 第 1 集") || !(await lead.innerText()).includes("播放下一集"))
    throw Error("old unfinished episode instead of next season: "+await lead.innerText());
  await lead.locator(".mediaResume").click();
  await page.waitForFunction(()=>document.querySelector("#movie")?.currentTime>.55,null,{timeout:8000});
  await id("backVideo").click();
  await lead.waitFor({timeout:5500});
  if(!(await lead.innerText()).includes("继续观看"))throw Error("resume did not update");
  return "crossSeasonOK";
}
