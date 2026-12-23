async page=>{
  const $=s=>page.locator(s);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const check=(pass,msg)=>{if(!pass)throw Error(msg);};
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy],#organizer[aria-busy]"));
  async function press(s){await idle();await $(s).first().click();await idle();}
  const waitSong=title=>page.waitForFunction(t=>{
    const audio=document.querySelector("#audioSurface audio");
    return audio?.getAttribute("aria-label")===t && !audio.paused && audio.currentTime>.1;
  },title);
  const waitMovie=id=>page.waitForFunction(key=>{
    const v=document.querySelector("#movie");
    return v && watching?.id===key && v.videoWidth && !v.paused && v.currentTime>.12;
  },id);
  const finish=()=>$("#movie").evaluate(v=>{v.currentTime=v.duration-.35;});
  const choose=async type=>{
    await press("#orgGroup .orgPlay");
    await $("#orgEdit[open]").waitFor();
    await $("#orgFields select").selectOption(type);
    check((await $("#orgFields strong").innerText()).includes(type==="videos"?"山河纪行":"林间"),"preview order");
    await press("#orgSave");
    const problem=await $("#orgError").textContent();
    check(!problem,problem);
  };
  page.setDefaultTimeout(13500);
  await page.setViewportSize({width:360,height:780});
  await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);await press("#enter");
  await press("#moreViews");await press("#openOrganizer");await press('[data-space="folder"]');await press(".orgFolder");
  check((await $("#orgCount").innerText()).includes("55 项"),"missing mixed folder");
  for(const [width,height] of [[320,568],[844,390],[1280,800],[360,780]]){
    await page.setViewportSize({width,height});
    check(await $("#orgGroup").evaluate(g=>g.scrollWidth<=g.clientWidth+1 &&
      document.getElementById("orgScroll").clientHeight>92),"overflow "+width);
  }
  const ids=await page.evaluate(async()=>{
    const rows=await api("/videos");
    return rows.sort((a,b)=>(a.series?.episode||0)-(b.series?.episode||0)).map(v=>v.id);
  });
  await choose("music");await waitSong("林间");
  check(await $("#audioChapter option").count()===2,"played entire album");
  await $("#audioSurface audio").evaluate(a=>{a.currentTime=a.duration-.4;});
  await waitSong("潮声");await press("#audioClose");
  check(await $("#organizer").isVisible(),"lost folder after music");
  await $("#orgKind").selectOption("music");await idle();
  await press('[data-layout="details"]');
  const current=$(".orgCard").filter({hasText:"潮声"});
  await current.locator(".orgPosition").filter({hasText:"正在播放"}).waitFor();
  check(await $(".orgText .orgPosition").filter({hasText:"正在播放"}).count()===1,"wrong live track");
  await current.locator(".orgMore").click();
  await $("#audioSurface audio").evaluate(a=>{a.pause();a.currentTime=3.2;});
  await $(".orgFacts .orgPosition").filter({hasText:"已暂停 0:03"}).waitFor();
  await press("#orgCancel");
  check((await current.locator(".orgPosition").innerText()).includes("已暂停 0:03"),"stale live row");
  await press(".orgPick input");await press("#orgBatch .orgPlay");
  check(await $("#orgFields option").count()===1 && (await $("#orgFields select").innerText()).includes("1 首"),
    "selected entire list");
  await press("#orgCancel");await $("#orgKind").selectOption("");await idle();
  await press("#orgGroup .orgPlay");
  await $("#orgFields select").selectOption("videos");
  await press(".orgFindStart");
  await $(".orgPickRows button").nth(2).click();
  check(await $(".orgStart input").inputValue()==="3","wrong video starting index");
  await press("#orgSave");await waitMovie(ids[3]);
  await press("#backVideo");await $("#organizer[open] .orgCard").first().waitFor();
  await choose("videos");await waitMovie(ids[0]);
  check(await $("#movie").evaluate(v=>v.currentTime>=4),"wrong resume");
  await finish();await waitMovie(ids[1]);
  await press("#watchAll");
  const jump=$(".orgVideoJump input");
  await jump.waitFor();
  check(await $(".orgVideoChoices button").count()===3 && await jump.inputValue()==="2","wrong picker");
  await press("#watchAutoNext");
  await jump.fill("3");await press(".orgVideoJump button");await waitMovie(ids[3]);
  await press("#watchAll");
  check(!await $("#watchAutoNext").isChecked() && await $("#watchNext").isDisabled(),"end or auto");
  await press(".orgVideoChoices button:nth-child(2)");await waitMovie(ids[1]);
  await finish();await page.waitForFunction(()=>document.getElementById("movie").ended);await idle();
  check(await page.evaluate(id=>watching.id===id,ids[1]),"ignored auto toggle");
  await page.evaluate(async id=>{
    const path="/me/organizer?page=0", data=await api(path);
    await api(path,"PUT",{owner:data.owner,revision:data.revision,
      change:{op:"hide",hidden:true,files:[{kind:"videos",id}]}});
  },ids[3]);
  await press("#watchAll");await press("#watchNext");
  check((await $("#videoError").textContent()).includes("已变化"),"stale playback not refused");
  await press("#backVideo");await $("#organizer[open] .orgCard").first().waitFor();
  check((await $("#orgCount").innerText()).includes("第 2 / 2 页"),"wrong return page");
  check(await page.evaluate(()=>document.activeElement.classList.contains("orgOpen")),"lost focus");
  check(!errors.length,errors.join(","));
  return {playlistOK:true};
}
