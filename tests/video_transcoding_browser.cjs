async page => {
  const el=id=>page.locator("#"+id);
  let step="opening";
  try {
  await el("name").fill("馆员"); await el("password").fill(FIXTURE_PASSWORD);
  await el("enter").click(); await el("manageTab").waitFor();
  await page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  await page.locator('button[data-view="videos"]').click();
  const open=async title=>{
    const play=page.locator("#videoList .book").filter({has:page.getByRole("heading",{name:title,exact:true})}).locator("button.primary");
    await play.waitFor();
    await page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
    await play.click();
  };
  step="resume";
  await open("兼容影片");
  await page.waitForFunction(()=>document.getElementById("movie")?.videoWidth>0 && Math.abs(document.getElementById("movie").currentTime-2.1)<.3);
  if(!(await el("videoMode").innerText()).includes("H.264"))throw Error("Playback did not use the compatibility file");
  step="decode";
  await el("movie").evaluate(async v=>{v.muted=true;await v.play()});
  await page.waitForFunction(()=>document.getElementById("movie").currentTime>2.5);
  step="seek";
  await el("movie").evaluate(v=>{v.pause();v.currentTime=5.2});
  await page.waitForFunction(()=>!document.getElementById("movie").seeking && document.getElementById("watchProgress").textContent.includes("0:05"));
  step="reopen";
  await el("backVideo").click(); await open("兼容影片");
  await page.waitForFunction(()=>Math.abs(document.getElementById("movie")?.currentTime-5.2)<.3);
  step="fallback";
  await el("backVideo").click(); await open("旧编码");
  await page.waitForFunction(()=>document.getElementById("movie")?.videoWidth>0 && document.getElementById("movie").readyState>=2);
  // JPEG 2000 is not decodable in this browser. Its actual media error must request the rendition automatically.
  await page.waitForFunction(()=>document.getElementById("videoMode").textContent.includes("H.264") && document.getElementById("movie").videoWidth>0);
  return {played:true};
  } catch (err) {
    const state=await page.evaluate(()=>{
      const v=document.getElementById("movie");
      return {status:document.getElementById("status").textContent,width:v?.videoWidth, time:v?.currentTime, ready:v?.readyState, error:v?.error?.code,
        mode:document.getElementById("videoMode").textContent, progress:document.getElementById("watchProgress").textContent,
        message:document.getElementById("videoError").textContent};
    });
    throw Error(step+" "+JSON.stringify(state)+" "+err.message);
  }
}
