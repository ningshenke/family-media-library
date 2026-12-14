async page=>{
  const base=new URL(page.url()).origin;
  const id=s=>page.locator("#"+s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  await id("name").fill("馆员");
  await id("password").fill(FIXTURE_PASSWORD);
  await id("enter").click();
  await id("collection").waitFor();
  await page.goto(base+"/offline/");
  await idle();
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await id("mediaOpen").click();
  await id("mediaSearch").getByRole("button").click();
  await id("mediaMatches").getByRole("checkbox",{name:/^潮声/}).check();
  await id("mediaDownload").click();
  await page.waitForFunction(()=>document.getElementById("mediaStatus").textContent.includes("可断网播放"),null,{timeout:14000});
  await id("mediaBack").click();
  await idle();
  await page.context().setOffline(true);
  await page.reload();
  await page.waitForFunction(()=>document.querySelector(".mediaArt img")?.naturalWidth>0,null,{timeout:8000});
  await id("mediaOpen").click();
  await id("mediaSaved").getByRole("button",{name:"离线播放"}).click();
  await page.waitForFunction(()=>document.querySelector("#mediaNow audio")?.readyState>=2);
  await id("mediaNow").locator("audio").evaluate(a=>a.pause());
  await id("mediaNow").getByText("潮声又起").click();
  await page.waitForFunction(()=>{
    const a=document.querySelector("#mediaNow audio");
    return a.paused && !a.seeking && Math.abs(a.currentTime-15)<.1 &&
      document.querySelector("#mediaNow .lyricLines [aria-current]")?.textContent.includes("潮声又起");
  });
  await id("mediaNow").getByRole("button",{name:"关闭播放"}).click();
  await idle();
  const protectedPoint=await page.evaluate(async()=>{
    const [m]=await mediaStore.rows("items",owner);
    const p=await mediaStore.point(owner,mediaStore.work(m));
    return p.dirty && Math.abs(p.positionMs-15000)<100 && !await mediaStore.remove(m,true);
  });
  if(!protectedPoint)throw Error("Unsynced lyric seek should prevent automatic cleanup");
  const receipt=page.waitForResponse(r=>r.url().endsWith("/offline/media/audio-progress") &&
    r.request().method()==="PUT" && r.ok(),{timeout:9000});
  await page.context().setOffline(false);
  await id("mediaSync").click();
  const saved=await (await receipt).json();
  if(Math.abs(saved.positionMs-15000)>100) throw Error("Unexpected server checkpoint");
  // Await the asynchronous IndexedDB read itself on every poll. A Promise
  // returned by an in-page predicate is truthy before the write commits.
  await page.evaluate(async revision=>{
    const [m]=await mediaStore.rows("items",owner);
    const end=performance.now()+8000;
    do {
      const p=await mediaStore.point(owner,mediaStore.work(m));
      if(!p.dirty && !p.conflict && p.revision===revision && Math.abs(p.positionMs-15000)<100) return;
      await new Promise(requestAnimationFrame);
    } while(performance.now()<end);
    throw Error("The acknowledged checkpoint was not committed locally");
  },saved.revision);
  const ok=await page.evaluate(async()=>{
    const [m]=await mediaStore.rows("items",owner);
    if(!m.artBytes || m.bytes!==m.size || m.artBytes!==(await mediaStore.artwork(m))?.length)
      throw Error("Offline cover size or completeness");
    await mediaStore.artwork(m,{etag:"outdated",art:null});
    if(!await mediaStore.artwork(m)) throw Error("Stale artwork update replaced a cover");
    if(!await mediaStore.remove(m,true)) {
      const p=await mediaStore.point(owner,mediaStore.work(m));
      throw Error("Clean download retained: "+JSON.stringify([p?.dirty,!!p?.conflict,sameLogin(),m.owner===owner]));
    }
    return !await mediaStore.artwork(m) && !(await mediaStore.rows("items",owner)).length;
  });
  if(!ok)throw Error("Artwork or item still present after cleanup");
  return "artOK";
}
