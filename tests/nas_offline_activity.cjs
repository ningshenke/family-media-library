async page=>{
  await page.goto(new URL("/",page.url()).href);
  await page.waitForFunction(()=>document.querySelector("#collection") && !document.querySelector("#collection").hidden && !document.body.hasAttribute("aria-busy"));
  await page.locator("button[data-view=videos]").click();
  await page.waitForFunction(()=>!document.querySelector("#videos").hidden && !document.body.hasAttribute("aria-busy"));
  await page.locator("#videos .nasOpen").click();
  await page.waitForFunction(()=>document.querySelector("#nasChoice option") && !document.body.hasAttribute("aria-busy"));
  let release;
  const delayed=new Promise(r=>{release=r;});
  const slow=url=>url.pathname.endsWith("/files") && url.searchParams.get("query")==="第一次查询";
  await page.route(slow,async route=>{await delayed;await route.continue().catch(()=>{});});
  const first=page.waitForRequest(request=>slow(new URL(request.url())));
  await page.locator("#nasQuery").fill("第一次查询");
  await page.locator("#nasFilter").getByRole("button").click();await first;
  await page.locator("#nasQuery").fill("家庭短片");
  await page.locator("#nasFilter").getByRole("button").click();
  release();
  await page.locator("#nasFiles").getByRole("button",{name:"家庭短片.mp4"}).click();
  const video=page.locator("#nasPlayer video");
  await page.waitForFunction(()=>document.querySelector("#nasPlayer video")?.readyState>=2);
  await video.evaluate(async v=>{
    v.pause();v.currentTime=1;await new Promise(r=>v.addEventListener("seeked",r,{once:true}));
    await v.play();await new Promise(r=>setTimeout(r,1350));v.pause();
    v.currentTime=11;await new Promise(r=>v.addEventListener("seeked",r,{once:true}));
  });
  await page.locator("button[data-view=statistics]").click();
  await page.locator("#statWorks").getByText(/家庭短片/).waitFor();
  await page.locator("#statCalendar button").first().waitFor();
  return {calendar:true};
}
