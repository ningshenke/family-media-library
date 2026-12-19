async page=>{
  const $=s=>page.locator(s);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const check=(pass,msg)=>{if(!pass)throw Error(msg);};
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy],#organizer[aria-busy]"));
  async function press(s){await idle();await $(s).first().click();await idle();}
  const waitTrack=title=>page.waitForFunction(t=>{
    const audio=document.querySelector("#audioSurface audio");
    return audio?.getAttribute("aria-label").includes(t) && !audio.paused && audio.currentTime>.1;
  },title);
  const audio=$("#audioSurface audio");
  page.setDefaultTimeout(13500);
  await page.setViewportSize({width:360,height:780});
  await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);await press("#enter");
  await press("#moreViews");await press("#openOrganizer");await press('[data-space="folder"]');await press(".orgFolder");
  await $("#orgOrder").selectOption("title");await idle();
  await press("#orgGroup .orgPlay");
  await $("#orgFields select").selectOption("spoken");
  const start=$(".orgStart input");
  await start.fill("4");
  check(await $("#orgSave").isDisabled(),"invalid start");
  await start.fill("2");
  check((await $("#orgFields strong").innerText()).includes("故事3"),"missing starting chapter");
  await press("#orgSave");await waitTrack("故事3");
  check(await audio.evaluate(a=>a.currentTime>=10),"start position");
  check(await $("#audioChapter option").count()===3,"wrong chapter count");
  await press("#audioPrev");await waitTrack("故事1");
  await audio.evaluate(a=>{a.currentTime=a.duration-.5;});
  await waitTrack("故事3");
  check(await audio.evaluate(a=>a.currentTime<8),"applied resume twice");
  await audio.evaluate(a=>{a.currentTime=13;});
  await page.waitForFunction(()=>document.querySelector("#audioSurface audio").currentTime>13.1);
  await press("#audioClose");
  check(await $("#organizer").isVisible(),"lost folder");
  await press('[data-space="tag"]');await press(".orgFolder");
  await press("#orgGroup .orgPlay");
  check((await $("#orgFields select").innerText()).includes("2 章"),"wrong tag size");
  await press("#orgSave");await waitTrack("故事1");
  await audio.evaluate(a=>{a.currentTime=a.duration-.4;});
  await waitTrack("故事3");
  check(await audio.evaluate(a=>a.currentTime>=13),"cross-work resume");
  await press("#audioClose");
  check(!errors.length,errors.join(","));
  return {listeningListOK:true};
}
