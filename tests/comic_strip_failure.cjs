async page=>{
  const id=name=>page.locator("#"+name);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const get=path=>page.evaluate(path=>api(path),path);
  await page.setViewportSize({width:320,height:703});
  await id("name").fill("馆员");
  await id("password").fill(FIXTURE_PASSWORD);
  await id("enter").click();
  await page.locator("button[data-view=library]").click();
  await idle();
  const album=(await get("/books")).find(b=>b.format==="cbz");
  const path="/books/"+album.id;
  // Re-run after a previous conflict, which intentionally left an image anchor.
  const previous=await get(path);
  if (previous.imageY!=null) {
    await page.evaluate(({path,revision})=>api(path+"/progress","PUT",{page:0,revision}),{path,revision:previous.revision});
  }
  await page.locator("#books .volume").filter({hasText:album.title}).locator(".primary").click();
  await id("comicSurface").locator("img").waitFor();
  await idle();
  const before=await get(path);
  const failedPage="**"+path+"/comic/"+before.page;
  await page.route(failedPage,route=>route.fulfill({status:200,contentType:"image/png",body:"invalid"}));
  await id("readStrip").click();
  await id("stripRetry").waitFor();
  await idle();
  if((await get(path)).revision!==before.revision)throw Error("Corrupt comic overwrote saved page");
  await page.unroute(failedPage);
  await id("stripRetry").click();
  await id("stripPages").locator("img").first().waitFor();
  await page.waitForFunction(()=>!document.getElementById("stripIssue").disabled);
  const loaded=await get(path);
  if(loaded.imageY!==0)throw Error("Retry did not record the displayed image");
  const write="**"+path+"/progress";
  await page.route(write,route=>route.abort());
  await id("stripView").evaluate(el=>el.scrollBy(0,120));
  await id("stripRetry").waitFor();
  if((await get(path)).revision!==loaded.revision)throw Error("Unexpected progress revision");
  await page.unroute(write);
  await id("stripRetry").click();
  await page.waitForFunction(async path=>(await api(path)).imageY>3000,path);
  const saved=await get(path);
  await page.evaluate(({path,saved})=>api(path+"/progress","PUT",{page:saved.page,revision:saved.revision,imageY:9123}),{path,saved});
  await id("stripView").evaluate(el=>el.scrollBy(0,55));
  await page.waitForFunction(()=>document.getElementById("stripMessage").textContent.includes("另一客户端"));
  await id("stripBack").click();
  await idle();
  const after=await get(path);
  if(after.imageY!==9123)throw Error("Lost competing progress on close");
  return {retryAndConflict:true};
}
