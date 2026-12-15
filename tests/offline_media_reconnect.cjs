async page=>{
  const el=id=>page.locator("#"+id);
  await page.context().setOffline(false);
  await el("mediaSync").click();
  await el("mediaConflicts").getByText(/进度冲突/).waitFor();
  await el("mediaConflicts").getByRole("button",{name:"保留本机位置"}).click();
  await page.waitForFunction(()=>!document.getElementById("mediaSpace").textContent.includes("待同步") && !document.getElementById("mediaConflicts").childElementCount);
  await el("mediaAdd").click();
  await el("mediaKind").selectOption("audiobook");
  await el("mediaMatches").getByRole("checkbox",{name:/^渡口续章 ·/}).check();
  await el("mediaDownload").click();
  await page.waitForFunction(()=>document.getElementById("mediaStatus").textContent.includes("可断网播放"));
  const first=el("mediaSaved").locator("li").filter({has:page.getByText("渡口",{exact:true})});
  await first.getByRole("button",{name:"离线播放"}).click();
  await page.waitForFunction(()=>document.querySelector("#mediaNow audio")?.readyState>=2);
  await el("mediaNow").locator("audio").evaluate(async v=>{v.currentTime=v.duration-.2;await v.play()});
  await el("mediaNow").getByRole("heading",{name:"渡口续章",exact:true}).waitFor();
  await page.waitForFunction(()=>document.querySelector("#mediaNow audio")?.readyState>=2);
  await el("mediaNow").locator("audio").evaluate(v=>{v.pause();v.currentTime=3.4});
  await page.waitForFunction(()=>!document.querySelector("#mediaNow audio").seeking);
  await el("mediaNow").getByRole("button",{name:"关闭播放"}).click();
  await el("mediaSpace").getByText(/待同步/).waitFor();
  await el("mediaSync").click();
  await page.waitForFunction(()=>!document.getElementById("mediaSpace").textContent.includes("待同步"));
  const row=el("mediaSaved").locator("li").filter({has:page.getByText("星港",{exact:true})});
  // Simulate a later online viewer on the same account, then pull its clean checkpoint.
  await page.evaluate(async()=>{
    const catalog=await call("/offline/media?kind=video"),film=catalog.items[0];
    await call("/videos/"+film.id+"/progress","PUT",{positionMs:4500,durationMs:9000,revision:film.progress.revision});
  });
  await el("mediaSync").click();
  await page.waitForFunction(async()=>(await mediaStore.rows("points",owner)).some(p=>p.kind==="video"&&!p.dirty&&p.positionMs===4500));
  await row.getByRole("button",{name:"离线播放"}).click();
  await page.waitForFunction(()=>document.querySelector("#mediaNow video")?.currentTime>=4.49);
  await el("mediaNow").locator("video").evaluate(v=>v.pause());
  await el("mediaNow").getByRole("button",{name:"关闭播放"}).click();
  await row.getByRole("button",{name:/管理下载/}).click();
  page.once("dialog",d=>d.accept());await row.getByRole("button",{name:"移除下载"}).click();
  await row.waitFor({state:"hidden"});
  await el("signOut").click();
  await el("media").waitFor({state:"hidden"});
  if(await el("mediaSaved").locator("li").count())throw Error("Old account remained visible after logout");
  return {synced:true};
}
