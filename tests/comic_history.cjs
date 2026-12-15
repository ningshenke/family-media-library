async page=>{
  const $=selector=>page.locator(selector);
  const check=(ok,reason)=>{if(!ok)throw Error(reason);};
  page.setDefaultTimeout(6000);
  await page.setViewportSize({width:320,height:568});
  await $("#name").fill("追漫");
  await $("#password").fill(FIXTURE_PASSWORD);
  await $("#enter").click();
  await $(".recentListLink").click();
  const recent=$("#recentActivity");
  const works=recent.locator(".mediaResume");
  check(await works.count()===2 && (await works.nth(1).innerText()).includes("归航"),
    "A long series displaced the novel");
  check((await works.first().innerText()).includes("第090话"),"wrong current chapter");
  const log=recent.locator(".issueLog");
  check((await log.locator(".logCount").innerText())==="29 条","incorrect history size");
  const entries=log.locator(".logEntry");
  check(await entries.count()===0,"created rows before opening");
  await log.locator("summary").focus();
  await page.keyboard.press("Enter");
  await entries.first().waitFor();
  check(await entries.count()===12 && (await entries.first().innerText()).includes("第072话"),
    "first page in history has the wrong order");
  const copies=entries.filter({hasText:"第072话"});
  check(await copies.count()===2 &&
    (await copies.first().innerText()).includes("下篇") &&
    (await copies.first().getAttribute("data-book"))!==(await copies.last().getAttribute("data-book")),
    "duplicate issue numbers lost their identity");
  for(const n of [24,29]){
    await log.locator(".logMore").click();
    check(await entries.count()===n,"earlier entries missing");
  }
  const keys=await entries.evaluateAll(items=>items.map(item=>item.dataset.book));
  check(new Set(keys).size===29 && !await log.locator(".logMore").isVisible(),"duplicate row or extra pagination");
  check(await recent.evaluate(n=>n.scrollWidth<=n.clientWidth && n.querySelector(".recentRows").scrollWidth<=n.clientWidth),
    "narrow viewport overflow");
  check(await entries.evaluateAll(items=>items.every(i=>i.offsetHeight>=44 && i.scrollWidth<=i.clientWidth+1)),
    "clipped history row");
  await log.locator("summary").click();
  check(!await entries.first().isVisible(),"history did not close");
  await log.locator("summary").click();
  check(await entries.count()===29,"lost loaded pages on reopen");
  // Hold the open timestamp request until Back has been clicked. Checking
  // only after aria-busy cleared would miss a dropped navigation request.
  let release;
  const hold=new Promise(resolve=>{release=resolve;});
  const recording=page.waitForRequest("**/books/*/opened");
  await page.route("**/books/*/opened",async route=>{
    await hold;
    await route.continue();
  },{times:1});
  await entries.last().filter({hasText:"第001话"}).click();
  await page.waitForFunction(()=>document.querySelector("#comicSurface img")?.naturalWidth>0 &&
    document.querySelector("#comicIssue").innerText.includes("第001话") &&
    document.querySelector("#position").innerText.startsWith("2 / "));
  await recording;
  try{
    await $("#back").click();
  }finally{
    release();
  }
  await $("#lastReading").waitFor();
  check((await $("#lastReading .currentIssue").innerText()).includes("第 1 话"),"selected old chapter did not resume");
  return "longHistoryOK";
}
