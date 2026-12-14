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
  await click(id("enter"));await click(id("lastReading").locator(".homePick"));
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
  await click(dialog.locator(".issueDownload"));
  const local=id("seriesDialog");
  await local.waitFor();
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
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
