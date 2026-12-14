async page => {
  const el = s => page.locator(s), movie = el("#movie");
  const wait = fn => page.waitForFunction(fn, undefined, {timeout:9000});
  const ready = () => wait(() => {
    const v = document.querySelector("#movie");
    return v?.videoWidth > 0 && v.readyState >= 2 && !v.error && !v.seeking;
  });
  const play = async name => {
    await el("#videoList .filmTile").filter({hasText:name}).locator(".filmPoster").click();
    await ready();
  };
  const check = (ok, reason) => { if (!ok) throw Error(reason); };
  await page.setViewportSize({width:375,height:812});
  await el("#name").fill("馆员");
  await el("#password").fill(FIXTURE_PASSWORD);
  await el("#enter").click();
  await el('button[data-view="videos"]').click();
  await play("双语");
  await movie.evaluate(v => v.pause());
  check((await el("#videoMode").innerText()).includes("H.264"), "expected compatibility file");
  check(await movie.evaluate(v=> v.currentTime >= 2 && v.currentTime < 4), "lost initial position");
  await el("#watchOptions").click();
  const chosen = el("#audioChoices [aria-pressed=true]");
  check((await chosen.innerText()).includes("英语"), "saved second audio");
  await movie.evaluate(v=>{v.currentTime=5.2;v.playbackRate=1.25;});
  await ready();
  await el("#videoSubtitles select").selectOption({index:1});
  const cue = () => wait(() => Array.from(document.querySelector("#movie").textTracks).some(t =>
    t.mode==="showing" && Array.from(t.activeCues||[]).some(c=>c.text.includes("海面"))));
  await cue();
  check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),"mobile overflow");
  const chinese = el("#audioChoices button").filter({hasText:"国语配音"});
  await page.route("**/audio-choice?*",route=>route.abort(),{times:1});
  await chinese.click();
  await wait(()=>document.querySelector("#videoAudio output").textContent &&
    !document.querySelector("#audioChoices").hasAttribute("aria-busy"));
  check((await chosen.innerText()).includes("英语"),"failed change replaced selected audio");
  await ready();
  const previous = await movie.evaluateHandle(v=>v.textTracks[0]);
  await chinese.click();
  await wait(()=>document.querySelector("#audioChoices [aria-pressed=true]").textContent.includes("国语配音"));
  await ready();
  await cue();
  check(await movie.evaluate(v=>v.paused && v.playbackRate===1.25 && Math.abs(v.currentTime-5.2)<.25),"lost position or speed");
  check(await previous.evaluate(t=>t.mode==="disabled"),"stale cue retained on source change");
  await previous.dispose();
  await el('[data-film="close"]').click();
  await page.setViewportSize({width:1280,height:800});
  check(await el("#audioChoices").evaluate(n=>n.scrollWidth<=n.clientWidth+1),"clipped audio");
  await el("#backVideo").click();
  await play("旧编码");
  await wait(()=>document.querySelector("#videoMode").textContent.includes("H.264"));
  await movie.evaluate(async v=>{v.muted=true;await v.play();});
  await wait(()=>document.querySelector("#movie").currentTime>.45);
  return {decoded:true};
}
