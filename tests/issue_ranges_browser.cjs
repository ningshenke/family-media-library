async page=>{
  page.setDefaultTimeout(7000);
  const id=n=>page.locator("#"+n);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async b=>{await idle();await b.click();await idle();};
  const check=(ok,why)=>{if(!ok)throw Error(why);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const origin=new URL(page.url()).origin;
  const full="1–24,25–48,49–72,73–96,97–120,121–136";
  const selected=selector=>page.locator(selector+' [aria-pressed="true"]').innerText();
  const dialog=id("issueBrowser");
  const checkDirectory=async()=>{
    check((await dialog.locator(".issueTabs button").allTextContents()).join()===full,"issue range order");
    check(await selected("#issueBrowser .issueTabs")==="25–48","selected issue range");
    check(await dialog.locator(".issueTiles [aria-current]").getAttribute("data-number")==="38","selected issue");
  };
  await page.setViewportSize({width:390,height:844});
  await id("name").fill("馆员");await id("password").fill(FIXTURE_PASSWORD);
  await click(id("enter"));
  const panel=id("homeIssues");
  await panel.waitFor();
  const fits=async row=>row.evaluate(node=>node.scrollWidth<=node.clientWidth+1 &&
    [...node.children].every(b=>b.scrollWidth<=b.clientWidth+1 && b.getBoundingClientRect().height>=36));
  check(!await id("books").locator(".seriesEntry").count(),"repeated empty shelf");
  check(await panel.locator(".issuePageList [aria-current]").getAttribute("aria-label")==="第038话","mobile anchor");
  const download=page.locator(".bookHeading .homeDownload");
  check(await download.isVisible(),"missing download shortcut");
  const href=await download.getAttribute("href");
  await click(panel.locator(".homePick"));
  check(await dialog.locator(".issueDownload").getAttribute("href")===href,"download target changed");
  for(const width of [320,390]){
    await page.setViewportSize({width,height:width===320?568:844});
    const strip=dialog.locator(".issueTabs");
    await page.waitForFunction(()=>{
      const active=document.querySelector(".issueTabs [aria-pressed=true]");
      const a=active.getBoundingClientRect(),b=active.parentElement.getBoundingClientRect();
      return a.left>=b.left-1 && a.right<=b.right+1;
    });
    check(await strip.evaluate(node=>{
      const rect=node.getBoundingClientRect();
      const tabs=[...node.children];
      return rect.height<=48 && new Set(tabs.map(b=>b.offsetTop)).size===1 &&
        tabs.every(b=>b.scrollWidth<=b.clientWidth+1 && b.offsetHeight>=38) &&
        tabs.filter(b=>{
          const r=b.getBoundingClientRect();
          return r.left>=rect.left-1 && r.right<=rect.right+1;
        }).length===3;
    }),"clipped range or label at "+width);
    check(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth &&
      d.querySelector(".issueTiles").getBoundingClientRect().top<310),"too little gallery space");
    const toggle=dialog.getByRole("button",{name:"筛选与排序"});
    for(let i=0;i<3;i++){
      await click(toggle);
      check(await toggle.getAttribute("aria-expanded")==="true","missing filters");
      await page.keyboard.press("Escape");
      check(await toggle.evaluate(t=>t===document.activeElement && t.getAttribute("aria-expanded")==="false"),
        "Escape closed directory or lost focus");
    }
  }
  const next=dialog.getByRole("button",{name:"下一个话数区间"});
  const prev=dialog.getByRole("button",{name:"上一个话数区间"});
  await click(prev);
  check(await selected("#issueBrowser .issueTabs")==="1–24" &&
    await prev.getAttribute("aria-disabled")==="true","first range boundary");
  await click(next);
  await checkDirectory();
  const activeRange=dialog.locator('.issueTabs [aria-pressed=true]');
  await activeRange.press("ArrowRight");
  check(await activeRange.innerText()==="49–72","right key");
  await activeRange.press("ArrowLeft");
  await checkDirectory();
  await activeRange.press("End");
  check(await next.getAttribute("aria-disabled")==="true" && await activeRange.innerText()==="121–136","end key");
  await activeRange.press("Home");
  check(await activeRange.innerText()==="1–24","home key");
  for(let n=0;n<5;n++)await click(next);
  check(await dialog.locator('[data-number="136"]').count()===1,"cannot reach final chapter");
  await click(dialog.getByText("定位上次"));
  await checkDirectory();
  await click(dialog.getByRole("button",{name:"关闭选话"}));
  await click(page.locator('#navigation [data-view="library"]'));
  check((await page.locator(".quickRanges button").allTextContents()).join()===full,"library ranges");
  check(await selected(".quickRanges")==="25–48","library group");
  check((await page.locator(".quickGrid [aria-current]").innerText()).startsWith("38"),"library anchor");
  await click(id("bookActions").locator("summary"));
  check(await id("folderToggle").isVisible() && await id("pickStart").isVisible(),"organize actions");
  await click(id("pickStart"));
  check(await page.locator(".quickHeading select").inputValue()==="25–48 话","selection range");
  await click(id("pickCancel"));
  check(await id("bookActions").locator("summary").evaluate(el=>el===document.activeElement),"lost keyboard focus");
  await page.setViewportSize({width:1120,height:780});
  await id("pickStart").waitFor();
  check(await id("folderToggle").isVisible(),"desktop folder navigation");
  await page.setViewportSize({width:390,height:844});
  await id("pickStart").waitFor({state:"hidden"});
  await click(id("books").locator(".issuePicker"));
  await checkDirectory();
  check(await dialog.locator(".issueDownload").getAttribute("href")===href,"gallery download target");
  await click(dialog.getByRole("button",{name:"关闭选话"}));
  await click(page.locator('#navigation [data-view="shelf"]'));
  await click(download);
  const local=id("seriesDialog");
  await local.waitFor();
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  check(await fits(local.locator(".seriesRanges")),"clipped download ranges");
  const range=text=>local.locator(".seriesRanges").getByRole("button",{name:text,exact:true});
  const tile=n=>local.locator(".seriesTiles button").filter({hasText:"第"+String(n).padStart(3,"0")+"话"});
  await click(range("25–48"));
  for(const i of [25,38,48])await click(tile(i));
  await click(range("1–24"));
  await click(tile(1));
  await click(local.getByRole("button",{name:"下载所选"}));
  await page.waitForFunction(()=>document.getElementById("seriesTask").hidden &&
    document.getElementById("message").textContent.includes("漫画已下载"),null,{timeout:25000});
  await page.goto(origin+"/offline/");
  await id("books").locator(".seriesCard").waitFor();
  await page.context().setOffline(true);
  try{
    await page.reload();
    await click(id("books").getByRole("button",{name:"离线选话"}));
    check((await local.locator(".seriesRanges button").allTextContents()).join()==="1,25–48","partial copies shifted groups");
    await click(range("25–48"));
    check(await local.locator(".seriesTiles button").count()===3,"wrong number of offline files");
    await click(tile(38));
    await page.waitForFunction(()=>document.querySelector("#comicSurface img")?.naturalWidth>0);
    check((await id("position").textContent()).startsWith("2 /"),"offline resume page");
  }finally{await page.context().setOffline(false);}
  check(!errors.length,errors.join());
  return "stableRanges";
}
