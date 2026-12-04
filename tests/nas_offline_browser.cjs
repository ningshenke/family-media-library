async page=>{
  const el=id=>page.locator("#"+id);
  await el("name").fill("家人");await el("password").fill(FIXTURE_PASSWORD);await el("enter").click();
  await page.waitForFunction(()=>document.querySelector("#collection") && !document.querySelector("#collection").hidden && !document.body.hasAttribute("aria-busy"));
  await page.locator('button[data-view="videos"]').click();
  await page.waitForFunction(()=>!document.querySelector("#videos").hidden && !document.body.hasAttribute("aria-busy"));
  await page.locator("#videos .nasOpen").click();await el("nasLibrary").getByRole("link",{name:"下载到离线影音"}).click();
  async function select(q){
    await el("mediaQuery").fill(q);await el("mediaSearch").getByRole("button").click();
    await el("mediaMatches").getByRole("checkbox",{name:new RegExp(q)}).check();
  }
  for(const q of ["江畔朗读","江畔续章","家庭短片"])await select(q);
  let interrupted=false;
  await page.route("**/nas/*/files/*/download",route=>{
    if(!interrupted && route.request().headers().range?.startsWith("bytes=2097152-")){
      interrupted=true;return route.abort();
    }
    return route.continue();
  });
  await el("mediaDownload").click();
  await page.waitForFunction(()=>document.querySelector("#mediaStatus").textContent.includes("未完成"));
  if(!interrupted)throw Error("Expected interrupted second Range");
  await page.reload();
  const card=q=>el("mediaSaved").locator("li").filter({has:page.getByText(q,{exact:true})});
  await card("江畔朗读.wav").getByRole("button",{name:"继续下载"}).click();
  await page.waitForFunction(()=>document.querySelector("#mediaStatus").textContent.includes("可断网播放"));
  await page.context().setOffline(true);await page.reload();
  for(const [q,time] of [["江畔朗读.wav",3],["江畔续章.wav",2],["家庭短片.mp4",4]]){
    await card(q).getByRole("button",{name:"离线播放"}).click();
    const player=el("mediaNow").locator("video,audio");
    await page.waitForFunction(()=>document.querySelector("#mediaNow video,#mediaNow audio")?.readyState>=2);
    if(q.startsWith("家庭"))await page.waitForFunction(()=>{
      const v=document.querySelector("#mediaNow video");
      return v.videoWidth>0 && v.textTracks[0]?.cues?.[0]?.text==="江边";
    });
    if(q.startsWith("江畔朗读"))await el("mediaNow").getByText("同步歌词",{exact:false}).first().waitFor();
    await player.evaluate(async(v,sec)=>{
      if(!v.currentSrc.startsWith("blob:"))throw Error("Expected cached source");
      await v.play();await new Promise(r=>v.addEventListener("timeupdate",r,{once:true}));
      await new Promise(r=>setTimeout(r,530));v.pause();v.currentTime=sec;await new Promise(r=>v.addEventListener("seeked",r,{once:true}));
    },time);
    await el("mediaNow").getByRole("button",{name:"关闭播放"}).click();
    await el("mediaNow").getByRole("button",{name:"关闭播放"}).waitFor({state:"hidden"});
  }
  await el("mediaSpace").getByText(/3 项进度待同步/).waitFor();
  return {offline:true};
}
