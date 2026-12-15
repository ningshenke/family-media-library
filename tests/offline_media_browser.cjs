async page=>{
  const el=id=>page.locator("#"+id);
  await page.setViewportSize({width:390,height:844});
  await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);await el("enter").click();
  await el("moreViews").click();
  await el("memberHub").getByRole("link",{name:"离线影音",exact:true}).click();
  await el("mediaSearch").getByRole("button").click();
  const pick=async name=>el("mediaMatches").getByRole("checkbox",{name:new RegExp("^"+name+"(?: ·|$)")}).check();
  await pick("海风");
  await el("mediaKind").selectOption("audiobook");await pick("渡口");
  await el("mediaKind").selectOption("video");await pick("星港");
  let interrupted=false;
  await page.route("**/api/v1/offline/media/audio/*",async route=>{
    if(!interrupted && route.request().headers().range?.startsWith("bytes=2097152-")){
      interrupted=true;return route.abort();
    }
    return route.continue();
  });
  await el("mediaDownload").click();
  await page.waitForFunction(()=>document.getElementById("mediaStatus").textContent.includes("未完成"));
  const card=title=>el("mediaSaved").locator("li").filter({has:page.getByText(title,{exact:true})});
  await page.reload();
  await card("海风").getByRole("button",{name:"继续下载"}).click();
  await page.waitForFunction(()=>document.querySelectorAll("#mediaSaved li").length===3 && document.getElementById("mediaStatus").textContent.includes("可断网播放"));
  if(!interrupted)throw Error("Expected an interrupted Range request");
  await page.context().setOffline(true);
  await page.reload();
  await el("mediaSpace").getByText(/3 项下载/).waitFor();
  for(const [name,seconds] of [["海风",4],["渡口",3],["星港",2]]){
    await card(name).getByRole("button",{name:"离线播放"}).click();
    const player=el("mediaNow").locator("video,audio");
    await page.waitForFunction(()=>document.querySelector("#mediaNow video, #mediaNow audio")?.readyState>=2);
    const result=await player.evaluate(async(v,sec)=>{
      await v.play();
      await new Promise(resolve=>v.addEventListener("timeupdate",resolve,{once:true}));
      v.pause();v.currentTime=sec;
      return {blob:v.currentSrc.startsWith("blob:"),decoded:v.tagName!=="VIDEO"||v.videoWidth>0};
    },seconds);
    if(!result.blob||!result.decoded)throw Error("Expected decoded local media");
    await page.waitForFunction(()=>!document.querySelector("#mediaNow video, #mediaNow audio").seeking);
    await el("mediaNow").getByRole("button",{name:"关闭播放"}).click();
    await el("mediaNow").getByRole("button",{name:"关闭播放"}).waitFor({state:"hidden"});
  }
  await el("mediaSpace").getByText(/3 项进度待同步/).waitFor();
  return {offline:true};
}
