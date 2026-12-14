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
  await page.context().setOffline(false);
  await id("mediaSync").click();
  await page.waitForFunction(async()=>{
    const [m]=await mediaStore.rows("items",owner);
    const p=await mediaStore.point(owner,mediaStore.work(m));
    return !p.dirty && !p.conflict;
  },null,{timeout:8000});
  const ok=await page.evaluate(async()=>{
    const [m]=await mediaStore.rows("items",owner);
    if(!m.artBytes || m.bytes!==m.size || m.artBytes!==(await mediaStore.artwork(m)).length)return false;
    await mediaStore.artwork(m,{etag:"outdated",art:null});
    if(!await mediaStore.artwork(m))return false;
    await mediaStore.remove(m,true);
    return !await mediaStore.artwork(m) && !(await mediaStore.rows("items",owner)).length;
  });
  if(!ok)throw Error("cover ownership, size, version or cleanup");
  return "artOK";
}
