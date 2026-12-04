async page => {
  const el=id=>page.locator("#"+id);
  await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);await el("enter").click();
  await el("manageTab").waitFor();await page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  await page.locator('button[data-view="videos"]').click();
  await page.locator("#videoList .book").filter({hasText:"内嵌影片"}).locator("button.primary").click();
  const select=page.locator("#videoSubtitles select");
  await select.waitFor();
  const styled=await select.locator("option").filter({hasText:"ASS 原排版"}).getAttribute("value");
  if(await select.inputValue()!==styled) throw Error("The saved ASS track was not restored");
  const seek=async sec=>{
    await page.waitForFunction(()=>document.getElementById("movie")?.readyState>=2);
    await page.evaluate(t=>{const v=document.getElementById("movie");v.pause();v.currentTime=t;},sec);
    await page.waitForFunction(t=>{const v=document.getElementById("movie");return !v.seeking && Math.abs(v.currentTime-t)<0.06;},sec);
  };
  const pixels=(expected)=>page.waitForFunction(light=>{
    const v=document.getElementById("movie");if(v.readyState<2 || v.seeking)return false;
    const c=document.createElement("canvas");c.width=160;c.height=96;const ctx=c.getContext("2d");
    ctx.drawImage(v,0,0,160,96);
    return (ctx.getImageData(18,16,1,1).data[2]>160)===light && ctx.getImageData(2,2,1,1).data[0]<20;
  },expected);
  await seek(.25);await pixels(false);await seek(1.1);await pixels(true);
  await select.selectOption("");
  await page.waitForFunction(()=>!document.getElementById("videoMode").textContent.includes("ASS 原排版") && !document.querySelector("#videoSubtitles select").disabled && document.getElementById("movie").currentTime>.9);
  await pixels(false);
  await select.selectOption(styled);
  await page.waitForFunction(()=>document.getElementById("videoMode").textContent.includes("ASS 原排版") && document.getElementById("movie").currentTime>.9);
  await pixels(true);await seek(2.1);await pixels(false);
  // Exercise removal while the active MP4 contains this uploaded track.
  await page.locator("#videoSubtitles input[type=file]").setInputFiles(FIXTURE_DIRECTORY+"/styled.ass");
  await page.waitForFunction(()=>document.querySelector("#videoSubtitles select")?.selectedOptions[0]?.textContent==="styled.ass" && document.getElementById("movie").readyState>=2);
  await seek(1.1);await pixels(true);
  page.once("dialog",d=>d.accept());
  await page.getByRole("button",{name:"移除所选上传字幕"}).click();
  await page.waitForFunction(()=>document.querySelector("#videoSubtitles select").value==="" && !document.getElementById("videoMode").textContent.includes("ASS"));
  await seek(1.1);await pixels(false);
  await select.selectOption(styled);await pixels(true);
  await el("backVideo").click();
  await page.locator("#videos").getByRole("link",{name:"下载到离线影音",exact:true}).click();
  await el("mediaKind").selectOption("video");
  await el("mediaSearch").getByRole("button").click();
  await el("mediaMatches").getByRole("checkbox",{name:/内嵌影片/}).check();
  await el("mediaDownload").click();
  const saved=el("mediaSaved").locator("li").filter({hasText:"内嵌影片"});
  await saved.getByRole("button",{name:"离线播放"}).waitFor();
  await saved.getByText(/ASS 原排版/).waitFor();
  await page.context().setOffline(true);await page.reload();
  await saved.getByRole("button",{name:"离线播放"}).click();
  await page.waitForFunction(()=>document.querySelector("#mediaNow video")?.readyState>=2);
  await page.evaluate(()=>{const v=document.querySelector("#mediaNow video");v.pause();v.currentTime=1.1;});
  await page.waitForFunction(()=>{
    const v=document.querySelector("#mediaNow video");
    if(v.seeking||!v.currentSrc.startsWith("blob:")||Math.abs(v.currentTime-1.1)>.1)return false;
    const c=document.createElement("canvas");c.width=160;c.height=96;
    const ctx=c.getContext("2d");ctx.drawImage(v,0,0);return ctx.getImageData(18,16,1,1).data[2]>160;
  });
  return {rendered:true,cleared:true,switchedAtSamePosition:true,offlinePixels:true};
}
