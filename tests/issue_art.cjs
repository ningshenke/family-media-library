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
  // Hold the real preview requests until the first mobile frame can be
  // inspected. Numbered tiles should be stable and usable before decode.
  let ready;
  const waiting=new Promise(r=>ready=r);
  const delay=async route=>{await waiting;await route.continue();};
  await page.route("**/preview",delay);
  await signIn("馆员");
  const art=()=>page.locator(".issueArt img");
  const pending=tiles.locator(".coverPending");
  await pending.nth(4).waitFor();
  const sizes=await tiles.evaluateAll(buttons=>buttons.map(b=>{
    const {x,y,width,height}=b.querySelector(".issueArt").getBoundingClientRect();
    return [x,y,width,height];
  }));
  check(await pending.evaluateAll(items=>items.every(el=>
    el.querySelector(".issueStamp")?.innerText.trim() &&
    getComputedStyle(el.querySelector(".bookLandscape")).display==="none")),"missing placeholder number");
  ready();
  await art().nth(4).waitFor();
  await page.unroute("**/preview",delay);
  check(!await pending.count() && await tiles.evaluateAll((buttons,sizes)=>buttons.every((b,i)=>{
    const {x,y,width,height}=b.querySelector(".issueArt").getBoundingClientRect();
    return [x,y,width,height].every((value,j)=>Math.abs(value-sizes[i][j])<1);
  }),sizes),"previews moved the buttons");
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
  // Two stalled requests would otherwise occupy both preview slots.
  // Use the real fetch signals, shortening just the thumbnail deadline.
  await page.evaluate(async()=>{
    const blocked=(await api("/comic-series"))[0].chapters.slice(3,5).map(c=>"/books/"+c.book+"/preview");
    const original=window.fetch,timer=window.setTimeout;
    window.setTimeout=(fn,ms,...a)=>timer(fn,ms===12000?180:ms,...a);
    window.previewTimeouts=0;
    window.fetch=(url,opts)=>{
      if(!blocked.some(s=>String(url).endsWith(s)))return original(url,opts);
      return new Promise((_,reject)=>opts.signal.addEventListener("abort",()=>{
        window.previewTimeouts++;
        reject(new DOMException("slow image","AbortError"));
      },{once:true}));
    };
    window.restorePreview=()=>{window.fetch=original;window.setTimeout=timer;};
  });
  await click(".issueSettings");await click(".issueArtToggle");
  await art().nth(2).waitFor();
  check(await page.evaluate(()=>{restorePreview();return previewTimeouts===2;}),"stalled previews did not release their slots");
  for(const n of [0,1])await tiles.nth(n).locator(".issueArt:not(.coverPending) .bookLandscape").waitFor();
  // Try the same two issues again, this time with a broken image and a
  // network error. Both must still open by number, with no full PDF fetch.
  await click(".issueSettings");await click(".issueArtToggle");
  const failed=[];
  await page.route("**/books/"+ids[3]+"/preview",r=>{
    failed.push(4);
    return r.fulfill({status:200,contentType:"image/jpeg",body:"invalid thumbnail"});
  });
  await page.route("**/books/"+ids[4]+"/preview",r=>{failed.push(5);return r.abort();});
  await click(".issueSettings");await click(".issueArtToggle");
  await art().nth(2).waitFor();
  for(const n of [0,1])await tiles.nth(n).locator(".issueArt:not(.coverPending) .bookLandscape").waitFor();
  check(failed.sort().join()==="4,5" && await art().count()===3 && !whole.length,"missing or invalid preview fallback");
  const before=await page.evaluate(id=>api("/books/"+id),saved.id);
  check(before.revision===1 && before.imageY===2500,"preview changed progress");
  await tiles.nth(1).click();
  await page.waitForFunction(()=>document.querySelector("#pdfScroll canvas")?.width>0);
  check((await find("#comicIssue").innerText()).includes("005"),"wrong PDF from fallback");
  check(!errors.length,errors.join(","));
  return {issueArtOK:true};
}
