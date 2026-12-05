async page => {
  const el=id=>page.locator("#"+id), idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  await page.setViewportSize({width:412,height:850});
  await el("name").fill("家人");await el("password").fill(FIXTURE_PASSWORD);await el("enter").click();
  await el("collection").waitFor();await idle();
  await page.locator('button[data-view="videos"]').click();await idle();
  await page.locator("#videos .nasOpen").click();await idle();
  await el("nasQuery").fill("家庭短片.mp4");await el("nasQuery").press("Enter");await idle();
  await el("nasFiles").getByRole("button",{name:"家庭短片.mp4",exact:true}).click();await idle();
  await el("nasPlayer").getByRole("combobox",{name:/^字幕/}).selectOption({label:"家庭短片.中文.ass · 原排版"});
  await el("nasPlayer").getByRole("link",{name:"下载带此字幕的影片"}).click();
  const choices=el("mediaMatches");
  await page.waitForFunction(()=>document.querySelector("#mediaMatches input")?.checked);
  if(await choices.locator("option:checked").textContent()!=="家庭短片.中文.ass · 原排版")throw Error("Original or other subtitle was selected");
  const requests=[];
  await page.route("**/sidecars/*/download", route=>{
    const range=route.request().headers().range;
    if(range)requests.push(range);
    if(requests.length===2 && range?.startsWith("bytes=2097152-"))return route.abort();
    return route.continue();
  });
  await el("mediaDownload").click();
  await page.waitForFunction(()=>document.querySelector("#mediaStatus").textContent.includes("未完成"),undefined,{timeout:85000});
  if(requests.length!==2)throw Error("Expected one saved chunk and an interrupted second chunk");
  // A fresh search may offer the original, but must not silently replace the partial styled file.
  await el("mediaQuery").fill("家庭短片.mp4");
  await el("mediaSearch").getByRole("button").click();
  await choices.getByRole("checkbox").check();
  await el("mediaDownload").click();
  await page.waitForFunction(()=>document.querySelector("#mediaStatus").textContent.includes("另一种下载版本"));
  await page.reload();
  const card=el("mediaSaved").locator("li").filter({has:page.getByText("家庭短片.mp4",{exact:true})});
  await card.getByRole("button",{name:"继续下载"}).click();
  await page.waitForFunction(()=>document.querySelector("#mediaStatus").textContent.includes("可断网播放"));
  if(!requests[2]?.startsWith("bytes=2097152-"))throw Error("The first chunk was downloaded twice");
  await card.getByText(/中文.ass · 原排版/).waitFor();
  await page.evaluate(async()=>{await navigator.serviceWorker.ready;});
  await page.context().setOffline(true);await page.reload();
  await card.getByRole("button",{name:"离线播放"}).click();
  const player=el("mediaNow").locator("video");
  await page.waitForFunction(()=>document.querySelector("#mediaNow video")?.videoWidth===640);
  await player.evaluate(v=>{v.pause();v.currentTime=1.1;});
  const frame=(time,blue)=>page.waitForFunction(([t,b])=>{
    const v=document.querySelector("#mediaNow video");
    if(v.seeking || !v.currentSrc.startsWith("blob:") || Math.abs(v.currentTime-t)>.1 || v.readyState<2)return false;
    const c=document.createElement("canvas");c.width=160;c.height=96;
    const x=c.getContext("2d");x.drawImage(v,0,0,160,96);
    const [r,g,value]=x.getImageData(18,16,1,1).data;
    return b?value>150 && r<60:Math.max(r,g,value)<40;
  },[time,blue]);
  await frame(1.1,true);await player.evaluate(v=>{v.currentTime=2.5;});await frame(2.5,false);
}
