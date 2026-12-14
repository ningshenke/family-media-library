async page=>{
  const el=s=>page.locator(s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await idle();await el(s).click({timeout:5000});await idle();};
  const check=(ok,label)=>{if(!ok)throw Error(label);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const pause=async episode=>{
    await page.waitForFunction(wanted=>{
      const v=document.getElementById("movie");
      return v?.readyState>=2 && !v.seeking && document.getElementById("episodeTitle").innerText===wanted;
    },episode,{timeout:8000});
    await el("#movie").evaluate(v=>v.pause());
  };
  await page.setViewportSize({width:390,height:844});
  await el("#name").fill("馆员");await el("#password").fill(FIXTURE_PASSWORD);await click("#enter");
  let releaseInfo,requested=false;
  const slow=new Promise(resolve=>{releaseInfo=resolve;});
  await page.route("**/videos/*/metadata",async route=>{
    requested=true;
    await slow;
    await route.continue().catch(()=>{});
  },{times:1});
  await click("#watchShelfCards .mediaResume");await pause("第 1 季 第 1 集");
  check(requested && await el("#watchStory").isHidden() && await el("#watchTracks").isHidden() &&
    await el("#watchSeries").isHidden(),"portrait should play while waiting for synopsis");
  await el("#watchPoster img").waitFor({timeout:5000});
  for(const width of [320,360,366,390,640,768]){
    await page.setViewportSize({width,height:850});
    check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
      [...document.querySelectorAll(".watchDetails button")].every(b=>b.clientHeight>=40 && b.scrollWidth<=b.clientWidth+1)),
      "action overflow at "+width);
  }
  await page.setViewportSize({width:390,height:844});
  await click("#jumpToTime");await el("#watchJump input").fill("0:12");await click("#watchJump button");
  await page.waitForFunction(()=>document.querySelector("#watchRail [aria-current] progress")?.value===12000);
  await click("#watchRail button:nth-child(2)");await pause("第 1 季 第 2 集");
  releaseInfo();
  await el("#watchSynopsis").getByText("第二集简介").waitFor({timeout:5000});
  check(await el("#watchAdvance").innerText()==="下一季" &&
    await el("#watchRail button:first-child progress").evaluate(n=>n.value)===12000,"wrong next season or checkpoint");
  let releasePlay;
  const prepare=new Promise(resolve=>{releasePlay=resolve;});
  await page.route("**/videos/*/play?*compatible=true*",async route=>{
    await prepare;await route.abort().catch(()=>{});
  },{times:1});
  await click("#watchOptions");await click("#videoCompatible");
  await click('[data-film="close"]');
  await click("#watchCancel");releasePlay();
  await page.waitForFunction(()=>document.querySelector("#videoError").textContent.includes("已取消"));
  check(await el("#watchSynopsis").innerText()==="第二集简介","discarded metadata returned");
  await click("#watchAdvance");await pause("第 2 季 第 1 集");
  check(await el("#watchStory").isHidden() && await el("#watchCancel").isHidden(),"previous episode content exposed");
  await click("#watchAdvance");await pause("第 2 季 第 2 集");
  check(await el("#watchAdvance").isHidden() && !errors.length,"unexpected next episode or "+errors.join(","));
  await click("#backVideo");
  check(!await el("#watchRail button,#watchPoster img").count(),"previous player was not cleared");
  return {portraitOK:true};
}
