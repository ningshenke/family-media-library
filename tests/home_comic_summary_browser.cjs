async page=>{
  const $=s=>page.locator(s),check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await idle();await $(s).click();await idle();};
  const dismiss=async s=>{await page.keyboard.press("Escape");await $(s).waitFor({state:"hidden"});};
  page.setDefaultTimeout(9000);
  const errors=[],requests=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{
    const url=new URL(r.url());
    if(url.pathname.endsWith("/api/v1/books"))requests.push(url.searchParams);
  });
  await page.setViewportSize({width:390,height:844});
  await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);
  await click("#enter");await $(".currentIssue").waitFor();
  check(await page.evaluate(()=>library.length<30),"full catalog on landing");
  const input=$("#homeIssues .homeJump input");
  if(!await input.isVisible())await click(".currentIssue");
  await $(".homeBatch").filter({hasText:"38–42 话"}).waitFor();
  check((await $("#seriesPageCount").innerText()).includes("111 / 406"),"whole position");
  check(requests.every(p=>p.get("summaries")==="1"),"unsolicited directory");
  await click(".recentListLink");
  check(await $(".issueLog .logCount").innerText()==="2 条","recent count");
  await click(".issueLog summary");
  await $(".logEntry").first().waitFor();
  check(await $(".logEntry").count()===2 && (await $(".logEntry").first().innerText()).includes("016"),"prior issues");
  await dismiss("#recentActivity");
  await click("#books .seriesVolume .missedIssues");
  const tiles=()=>$(".issueTiles [data-number]").evaluateAll(nodes=>nodes.map(n=>n.dataset.number).join());
  check(await tiles()==="5,14","shelf gaps "+await tiles());
  await dismiss("#issueBrowser");
  await click("#books .seriesVolume .volumeMenu");
  check((await $("#bookOverview").innerText()).includes("136 话 · 406 页"),"details");
  await dismiss("#bookPanel");
  await page.route(url=>url.pathname.endsWith("/books") && url.searchParams.get("view")==="directory",
    route=>route.abort(),{times:1});
  await click("#lastReading .homePick");
  check(await $("#issueBrowser").isHidden() && await $("#status.error").count()===1 &&
    (await $(".currentIssue").innerText()).includes("38"),"failed request changed resume");
  await click("#lastReading .homePick");
  check(await $(".issueTabs button").last().innerText()==="121–136","full range");
  await dismiss("#issueBrowser");
  if(!await input.isVisible())await click(".currentIssue");
  await input.fill("108");await input.press("Enter");
  await $("#reader").waitFor();
  await page.waitForFunction(()=>document.querySelector("#comicSurface img")?.naturalWidth>0);
  check((await $("#readBook").textContent()).includes("108"),"wrong issue");
  await click("#back");await $(".currentIssue").waitFor();
  check((await $(".currentIssue").innerText()).includes("108"),"resume");
  if(await $("#lastReading .homeAdd").isVisible())await click("#lastReading .homeAdd");
  else{
    await click("#lastReading .readingMore");
    await click('.homeReadingChoices button:has-text("选择入架范围")');
  }
  await click(".seriesSave .primary");
  await page.waitForFunction(()=>!document.querySelector("#lastReading .homeAdd"));
  check(!errors.length,errors.join());
  check(requests.every(p=>p.has("summaries") || p.get("view")==="directory"),"full unrelated catalog");
  return {summaryOK:true,directories:requests.filter(p=>p.get("view")==="directory").length};
}