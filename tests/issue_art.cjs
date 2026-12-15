async page=>{
  const find=s=>page.locator(s);
  const check=(ok,message)=>{if(!ok)throw Error(message);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await idle();await find(s).click();await idle();};
  const row=".issuePageList",tiles=find(row+" button");
  const signIn=async name=>{
    await find("#name").fill(name);
    await find("#password").fill(FIXTURE_PASSWORD);
    await click("#enter");
    await find(row).waitFor();
  };
  page.setDefaultTimeout(8500);
  const errors=[],previews=[],whole=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{
    if(r.url().endsWith("/preview"))previews.push(r.url());
    if(r.url().endsWith("/content"))whole.push(r.url());
  });
  await page.setViewportSize({width:390,height:844});
  await signIn("馆员");
  const art=()=>page.locator(".issueArt img");
  await art().nth(4).waitFor();
  check(previews.length===5 && !whole.length,"unexpected transfer");
  check(await tiles.nth(2).getAttribute("aria-current")==="step","wrong center");
  const saved=await page.evaluate(()=>library.find(b=>b.page!=null));
  check(saved.imageY===2500 && saved.progressRevision===1,"position lost");
  // A delayed image for the next group cannot replace the current one
  // after rotating back to the five files centered on the saved chapter.
  const ids=await page.evaluate(async()=>(await api("/comic-series"))[0].chapters.map(c=>c.book));
  const slow="**/books/"+ids[8]+"/preview";
  let release,seen;
  const gate=new Promise(r=>release=r),intercepted=new Promise(r=>seen=r);
  await page.route(slow,async r=>{seen();await gate;await r.abort().catch(()=>{});});
  await page.setViewportSize({width:1280,height:820});
  await tiles.nth(7).waitFor();
  await click('.issueRanges [aria-label="下一组选话"]');
  await Promise.race([intercepted,page.waitForTimeout(4000).then(()=>{throw Error("no slow request");})]);
  await page.setViewportSize({width:390,height:844});
  await click(".returnIssue");
  release();
  await art().nth(4).waitFor();
  check(await tiles.count()===5 && await tiles.nth(2).getAttribute("aria-current")==="step","wrong row on return");
  await click(".issueToggle");
  check(!(await art().count()) && await find("#homeIssueGrid").isHidden(),"fold kept previews");
  await click(".issueToggle");
  await art().nth(4).waitFor();
  // The open directory shares cached bytes, but owns independent object
  // URLs. Turning it off must not remove shortcuts from the page beneath.
  await page.unroute(slow);
  await click("#homeIssues .homePick");
  const directory=find("#issueBrowser .issueTiles");
  await directory.locator('[aria-current] img').waitFor();
  await directory.locator('[data-number="1"] img').waitFor();
  const url=await directory.locator('[aria-current] img').getAttribute("src");
  check(!whole.length && url.startsWith("blob:"),"full file instead of JPEG preview");
  await click("#issueBrowser .directoryArt");
  check(!await directory.locator(".issueArt").count(),"disabled previews retained");
  check(await page.evaluate(value=>{const image=new Image();image.src=value;return image.decode().then(()=>false,()=>true);},url),"stale object URL");
  await click("#issueBrowser .issueClose");
  check(await art().count()===5,"closing directory disturbed home");
  const requests=previews.length;
  await click(".issueSettings");await click(".issueArtToggle");
  check(await art().count()===0 && await tiles.count()===5,"opt out");
  await page.reload();await tiles.first().waitFor();await idle();
  await page.waitForTimeout(400);
  check(previews.length===requests && !(await art().count()),"opt out lost after reload");
  await click(".issueSettings");await click(".issueMode");
  check(await tiles.count()===8 && !(await art().count()),"number-only groups");
  check(await find("#lastReading[data-book]").count() && await find(".homeDownload").count(),"missing private links");
  await click("#moreViews");await click("#memberSecurity");await click("#logout");
  check(!await tiles.count() && !await find("#lastReading[data-book],.homeDownload,.previewIssue").count(),
    "private shortcuts after logout");
  await signIn("家人");
  await art().nth(4).waitFor();
  check(previews.length===requests+5 && await tiles.count()===5,"another member inherited display or cache");
  await click("#moreViews");await click("#memberSecurity");await click("#logout");
  await signIn("馆员");
  await click(".issueSettings");await click(".issueMode");
  const fail=await page.evaluate(async()=>(await api("/comic-series"))[0].chapters[4].book);
  await page.route("**/books/"+fail+"/preview",r=>r.abort());
  await click(".issueSettings");await click(".issueArtToggle");
  await art().nth(3).waitFor();
  check(!await tiles.nth(1).locator("img").count() && !whole.length,"bad thumbnail downloaded full PDF");
  const before=await page.evaluate(id=>api("/books/"+id),saved.id);
  check(before.revision===1 && before.imageY===2500,"preview changed progress");
  await tiles.nth(1).click();
  await page.waitForFunction(()=>document.querySelector("#pdfScroll canvas")?.width>0);
  check((await find("#comicIssue").innerText()).includes("005"),"wrong PDF from fallback");
  check(!errors.length,errors.join(","));
  return {issueArtOK:true};
}
