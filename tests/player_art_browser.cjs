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
