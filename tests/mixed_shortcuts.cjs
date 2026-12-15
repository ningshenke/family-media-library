async page=>{
  page.setDefaultTimeout(7500);
  const $=s=>page.locator(s),check=(ok,message)=>{if(!ok)throw Error(message);};
  const idle=()=>page.waitForFunction(()=>document.body && !document.body.hasAttribute("aria-busy"));
  const click=async s=>{await idle();await $(s).click();await idle();};
  const input=$("#homeIssues .homeJump input"),batch=$("#homeIssues .homeBatch");
  const waitRange=async range=>{
    await $("#lastReading .currentIssue").waitFor();
    if(!await input.isVisible())await click(".currentIssue");
    await batch.filter({hasText:range}).waitFor();
    const link=new URL(await batch.getAttribute("value"),page.url());
    check(link.searchParams.get("book")===await $("#lastReading").getAttribute("data-book") &&
      link.searchParams.has("ahead"),"stale issue or range");
    return link.searchParams.get("group");
  };
  const next='.readingSwitch [data-direction="right"]';
  const errors=[],writes=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{if(r.method()!=="GET" && /\/(progress|play|player|listen|shelf|opened)(\?|$)/.test(r.url()))writes.push(r.url());});
  await page.setViewportSize({width:390,height:844});
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);
  await click("#enter");await $("#resumeStrip").waitFor();
  check(await input.isHidden() && await batch.isHidden(),"phone shortcuts did not fold");
  const primary=await waitRange("12–16 话");
  for(const [width,height] of [[320,568],[390,844],[740,360],[768,940],[960,810],[1366,900]]){
    await page.setViewportSize({width,height});
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    if(height===360){
      check(!await input.isVisible() && await $("#lastReading .homePick").isVisible(),"landscape directory");
      continue;
    }
    const status=await page.evaluate(()=>{
      const row=document.querySelector("#homeIssues");
      const fields=[...row.querySelectorAll(".homeJump input,.homeJump button,.homeBatch")];
      if(row.scrollWidth>row.clientWidth+1 || document.documentElement.scrollWidth>innerWidth+1)return "overflow";
      for(const n of fields){
        const b=n.getBoundingClientRect();
        if(b.width<36 || b.height<36 || !n.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)))
          return n.className+" "+JSON.stringify(b);
      }
      return "";
    });
    check(!status,width+" "+status);
  }
  await page.setViewportSize({width:390,height:844});
  const summary=".resumePicker summary";
  const total=$("#seriesPageCount");
  check(await total.isVisible() && (await total.innerText()).includes("35 / 96"),"wrong overall page");
  await click(".currentIssue");
  check(await total.isHidden() && await input.isHidden() && await batch.isHidden(),"fold shortcuts");
  await click(".currentIssue");
  await click(summary);
  check((await $(".resumeChoices small").allInnerTexts()).join("/")===
    "渡过群山/山河纪行/林间/山居笔记","wrong work previews");
  await page.setViewportSize({width:320,height:668});
  const boundaries=await page.evaluate(()=>{
    const controls=[...document.querySelectorAll("#resumeStrip .resumeKinds button:not([hidden]),#resumeStrip summary,#resumeStrip .recentListLink,.currentIssue,.homeJump button,.homeBatch")];
    // Exaggerate measured type sizes without multiplying inherited scaling.
    const sizes=[...document.querySelectorAll("#roomBar *,#homeResume *,#resumeStrip *")].filter(n=>n instanceof HTMLElement)
      .map(n=>[n,parseFloat(getComputedStyle(n).fontSize)]);
    for(const [n,size] of sizes)n.style.fontSize=(size*1.35)+"px";
    const ok=document.documentElement.scrollWidth<=innerWidth && controls.every(n=>{
      const b=n.getBoundingClientRect();
      return b.width>=42 && b.height>=40 && b.right<=innerWidth && b.left>=0 && n.scrollWidth<=n.clientWidth+1;
    }) && [...document.querySelectorAll(".resumeChoices small")].every(n=>n.clientHeight>10);
    for(const [n] of sizes)n.style.removeProperty("font-size");
    return ok;
  });
  check(boundaries,"large text overflows or hides work names");
  await page.setViewportSize({width:960,height:720});
  await $('[data-resume="music"]').waitFor();
  check(!await $(summary).count(),"mobile picker left on desktop");
  await page.setViewportSize({width:390,height:844});
  await click(summary);
  await click('[data-resume="music"]');
  check(await input.isHidden() && await $(".quickRead").isVisible(),"expanded controls leaked into tile");
  await click(summary);
  await click('[data-resume="books"]');
  for(const kind of ["videos","headset","music"]){
    check(await $('.resumeLine[data-kind="'+kind+'"]').evaluate(n=>
      getComputedStyle(n,"::after").content.includes(n.dataset.shortKind)),"missing type "+kind);
  }
  await input.fill("19");
  await click(next);
  const second=await waitRange("2–6 话");
  await click(summary);
  check(await $("#resumeWork-books").innerText()==="云海行舟","picker kept old series");
  await page.keyboard.press("Escape");
  check(primary!==second && !await input.inputValue(),"range or number leaked to second series");
  await click(next);
  check(await $("#homeIssues").isHidden() && !await batch.count(),"previous comic tools left on novel");
  await click(next);
  check(await waitRange("12–16 话")===primary && !writes.length,"switch wrote history");
  await idle();await batch.click();
  await $("#seriesDialog").waitFor();
  check((await $("#seriesDialog [role=status]").innerText()).includes("已选 5 项 · 第 12–16 话"),"wrong plan");
  check((await $("#seriesDialog option:checked").textContent()).includes("渡过群山"),"wrong group");
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await $("#seriesDialog").getByRole("button",{name:"下载所选",exact:true}).click();
  await page.waitForFunction(()=>document.getElementById("message").textContent.includes("漫画已下载 5 项"),null,{timeout:26000});
  await page.goto(new URL("/",page.url()).href);
  await waitRange("17–21 话");
  check((await $("#homeCopyHint").textContent()).includes("12–16 话已下载"),"lost local status");
  await page.setViewportSize({width:1366,height:900});
  check(await $(".issueShortcuts .onDevice").count()===3,"wrong nearby download markers");
  await page.setViewportSize({width:390,height:844});
  await input.fill("第２８话");await input.press("Enter");
  await page.waitForFunction(()=>document.querySelector("#comicSurface img")?.naturalWidth>0 &&
    document.getElementById("comicIssue").innerText.includes("028"));
  await click("#back");await waitRange("28–32 话");
  check(!errors.length,errors.join(" / "));
  return "mixedShortcutsOK";
}
