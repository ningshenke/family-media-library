async page=>{
  page.setDefaultTimeout(7000);
  const $=selector=>page.locator(selector);
  const errors=[],writes=[],whole=[],art=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{
    if(r.method()!=="GET" && /\/(progress|reading-status|shelf|opened)$/.test(r.url()))writes.push(r.method());
    if(r.url().endsWith("/content") || /\/comic\/\d+$/.test(r.url()))whole.push(1);
    if(r.url().endsWith("/preview"))art.push(1);
  });
  const check=(ok,why)=>{if(!ok)throw Error(why);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await idle();await $(s).click();await idle();};
  const directory=$("#issueBrowser");
  const blocks=$(".issueBlocks button");
  const counts=()=>$(".issueCounts strong").allTextContents();
  const selected=async n=>{
    await directory.waitFor();
    await page.waitForFunction(n=>document.activeElement?.dataset.index===String(n),n);
    const focused=await $(".issueTiles button:focus").getAttribute("data-index");
    check(focused===String(n),"wrong focus "+focused);
  };
  const close=async()=>{await page.keyboard.press("Escape");await directory.waitFor({state:"hidden"});};
  const login=async name=>{
    await $("#name").fill(name);await $("#password").fill(FIXTURE_PASSWORD);await click("#enter");
    await $(".issueOverview").waitFor();
  };
  await page.setViewportSize({width:390,height:844});
  await login("馆员");
  check((await counts()).join()==="3,2,151","wrong initial states "+await counts());
  const toggle=$(".issueMapToggle");
  check(await toggle.getAttribute("aria-expanded")==="false" && !await blocks.count(),"map should start closed");
  await click(".issueMapToggle");
  check(await blocks.count()===6 && await $(".currentBlock").innerText()==="25–48","wrong anchor");
  const marks=await $(".issueBlocks button").first().locator("i").evaluateAll(nodes=>nodes.map(
    n=>n.dataset.kind+":"+n.style.flexGrow));
  check(marks.join()==="finished:1,reading:1,new:1,finished:1,new:20","incorrect runs "+marks);
  await $(".issuePageList .issueArt img").nth(4).waitFor();
  const requests=art.length;
  await click(".issueBlockNav button:last-child");
  check(await blocks.count()===1 && await blocks.first().innerText()==="145–156","range paging");
  await click(".issueBlockNav button:first-child");
  check(art.length===requests && !whole.length,"inspecting the map fetched more books");
  for(const [width,height] of [[320,568],[390,844],[768,970],[1280,800],[390,844]]){
    await page.setViewportSize({width,height});
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    check(await $(".issueOverview").evaluate(node=>node.scrollWidth<=node.clientWidth+1 &&
      [...node.querySelectorAll("button")].every(b=>b.offsetHeight>=40 && b.scrollWidth<=b.clientWidth+1)),
      "map overflow "+width);
  }
  await click(".issueMapToggle");
  check(await blocks.first().isHidden(),"map did not close");
  await click(".issueMapToggle");
  await page.emulateMedia({colorScheme:"dark"});
  await click(".issueCounts [data-kind=finished]");await selected(1);
  check((await $(".issueTiles button").count())===2 && (await $(".issueActions h3").innerText()).includes("已读 3"),
    "finished filter");
  await close();
  await click(".issueCounts [data-kind=reading]");await selected(38);
  check(await $(".issueTiles [aria-current]").getAttribute("data-index")==="38","active issue");
  await close();
  await blocks.nth(2).click();await selected(49);
  check(await $('.issueTiles [data-number="72"]').count()===2 &&
    !await $('.issueTiles [data-number="71"]').count(),"sparse range");
  await close();
  await click(".issueCounts [data-kind=new]");await selected(3);
  check(!await $(".issueTiles [aria-current]").count(),"preview moved current chapter");
  // 71 is missing, 72 has a finished copy. 1, 2, 4 and 38 have history.
  check((await $(".issueInfo > p").innerText()).includes("读完 3 话"),"completion inferred from position");
  check(await $(".issueGaps").innerText()==="漏读 66 话","incorrect gap count");
  await click(".issueGaps");
  const gaps=[];
  for(let i=0;i<3;i++){
    if(i)await click('.issueRanges [aria-label="下一个话数区间"]');
    gaps.push(...await $(".issueTiles button").evaluateAll(ns=>ns.map(b=>Number(b.dataset.number))));
  }
  check(gaps.join()===Array.from({length:70},(_,i)=>i+1).filter(n=>![1,2,4,38].includes(n)).join(),
    "invented, repeated or lost an earlier issue");
  await click(".issueRefine");
  check(await $('.issueFilters [data-kind="missed"]').getAttribute("aria-pressed")==="true","filter not active");
  await click('.issueFilters [data-kind="all"]');
  await directory.getByRole("button",{name:"定位上次",exact:true}).click();
  await selected(38);await close();
  check(!writes.length && !whole.length,"browsing wrote history or loaded original");
  await click(".issueCounts [data-kind=new]");await selected(3);
  await click(".issueGaps");
  await click('.issueTiles [data-index="3"]');
  await page.waitForFunction(()=>document.querySelector("#comicSurface img")?.naturalWidth);
  await click("#back");await $(".issueOverview").waitFor();
  check(await blocks.first().isVisible(),"map preference lost after reading");
  check((await counts()).join()==="3,3,150","read state not refreshed "+await counts());
  await click(".issueCounts [data-kind=reading]");await directory.waitFor();
  check(await $(".issueGaps").innerText()==="漏读 65 话","backfill lost the other gaps");
  await close();
  await click(".issueToggle");check(await $(".issueOverview").isHidden(),"folded grid retained the overview");
  await click(".issueToggle");
  await click("#moreViews");await click("#memberSecurity");await click("#logout");
  check(!await blocks.count(),"old member entries retained");
  await login("家人");
  check(await toggle.getAttribute("aria-expanded")==="false","another member inherited map preference");
  check((await counts()).join()==="0,0,156" && await $(".issueCounts [data-kind=reading]").isDisabled(),
    "another member inherited progress");
  await click(".issueMapToggle");
  await click(".issueCounts [data-kind=new]");await directory.waitFor();
  check(!await $(".issueGaps").isVisible(),"another member inherited gaps");
  await close();
  check(!errors.length,errors.join(", "));
  return "overviewOK";
}