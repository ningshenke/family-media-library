async page => {
  const el=id=>page.locator("#"+id);
  await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);await el("enter").click();
  await el("manageTab").waitFor();await page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  await page.locator('button[data-view="videos"]').click();
  await page.locator("#videoList .book").filter({hasText:"图形字幕"}).locator("button.primary").click();
  const select=page.locator("#videoSubtitles select");
  await select.waitFor();
  const pgs=await select.locator("option").filter({hasText:"PGS"}).getAttribute("value");
  if(await select.inputValue()!==pgs) throw Error("The saved picture track was not restored");
  const seek=async sec=>{
    await page.waitForFunction(()=>document.getElementById("movie")?.readyState>=2);
    await page.evaluate(t=>{const v=document.getElementById("movie");v.pause();v.currentTime=t;},sec);
    await page.waitForFunction(t=>{const v=document.getElementById("movie");return !v.seeking && Math.abs(v.currentTime-t)<0.06;},sec);
  };
  const pixels=(expected)=>page.waitForFunction(light=>{
    const v=document.getElementById("movie");if(v.readyState<2 || v.seeking)return false;
    const c=document.createElement("canvas");c.width=128;c.height=72;const ctx=c.getContext("2d");
    ctx.drawImage(v,0,0,128,72);
    return (ctx.getImageData(55,22,1,1).data[0]>160)===light && ctx.getImageData(11,11,1,1).data[0]<20;
  },expected);
  await seek(.25);await pixels(false);await seek(1.1);await pixels(true);
  await select.selectOption("");
  await page.waitForFunction(()=>!document.getElementById("videoMode").textContent.includes("图形字幕") && !document.querySelector("#videoSubtitles select").disabled && document.getElementById("movie").currentTime>.9);
  await pixels(false);
  await select.selectOption(pgs);
  await page.waitForFunction(()=>document.getElementById("videoMode").textContent.includes("图形字幕") && document.getElementById("movie").currentTime>.9);
  await pixels(true);await seek(2.1);await pixels(false);
  await el("backVideo").click();
  await page.locator("#videos").getByRole("link",{name:"下载到离线影音",exact:true}).click();
  await el("mediaKind").selectOption("video");
  await el("mediaSearch").getByRole("button").click();
  await el("mediaMatches").getByRole("checkbox",{name:/图形字幕/}).check();
  await el("mediaDownload").click();
  const saved=el("mediaSaved").locator("li").filter({hasText:"图形字幕"});
  await saved.getByRole("button",{name:"离线播放"}).waitFor();
  await saved.getByText(/PGS/).waitFor();
  await page.context().setOffline(true);await page.reload();
  await saved.getByRole("button",{name:"离线播放"}).click();
  await page.waitForFunction(()=>document.querySelector("#mediaNow video")?.readyState>=2);
  await page.evaluate(()=>{const v=document.querySelector("#mediaNow video");v.pause();v.currentTime=1.1;});
  await page.waitForFunction(()=>{
    const v=document.querySelector("#mediaNow video");
    if(v.seeking||!v.currentSrc.startsWith("blob:")||Math.abs(v.currentTime-1.1)>.1)return false;
    const c=document.createElement("canvas");c.width=128;c.height=72;
    const ctx=c.getContext("2d");ctx.drawImage(v,0,0);return ctx.getImageData(55,22,1,1).data[0]>160;
  });
  return {rendered:true,cleared:true,switchedAtSamePosition:true,offlinePixels:true};
}
