async page=>{
  const id=name=>page.locator("#"+name),dialog=id("filmWork");
  const tile=t=>id("videoList").locator(".filmTile").filter({has:page.getByRole("heading",{name:t,exact:true})});
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"),null,{timeout:7000});
  const click=async loc=>{await idle();await loc.click({timeout:5000});await idle();};
  const check=(test,why)=>{if(!test)throw Error(why);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const entered=async start=>{
    await page.waitForFunction(t=>{
      const m=document.querySelector("#movie");
      return m?.readyState>=2 && !m.paused && !m.seeking && m.currentTime>=t-.25;
    },start,{timeout:8000});
    const time=await id("movie").evaluate(m=>{m.pause();return m.currentTime;});
    check(time<start+3,"started at "+time);
  };
  const save=async t=>{
    await id("movie").evaluate((m,t)=>{m.currentTime=t;},t);
    await page.waitForFunction(t=>{
      const m=document.querySelector("#movie");
      return !m.seeking && Math.abs(m.currentTime-t)<.1;
    },t,{timeout:4100});
    await click(id("backVideo"));
  };
  await page.setViewportSize({width:390,height:844});
  await id("name").fill("馆员");await id("password").fill(FIXTURE_PASSWORD);
  await click(id("enter"));await click(page.locator('button[data-view="videos"]'));
  await click(tile("群山回响").locator(".filmPoster"));
  const rows=dialog.locator(".versionRow");
  check(await rows.count()===2,"missing cuts");
  check(await rows.locator("progress").evaluateAll(b=>b.map(n=>n.value).join(",")==="6500,23000"),"cut positions");
  check(await dialog.locator(".workProgress progress").evaluate(b=>b.value===23000),"wrong main timeline");
  const first=rows.first();
  await first.locator("summary").focus();await page.keyboard.press("Enter");
  await first.locator(".filmStory p").waitFor({timeout:5300});
  const text=await first.innerText();
  check(text.includes("院线版简介") && !text.includes("导演版简介") && text.includes("2024"),"wrong local description");
  for(const [width,height] of [[320,568],[568,320],[844,390],[1280,760],[390,844]]){
    await page.setViewportSize({width,height});
    check(await dialog.evaluate(d=>[d,...d.querySelectorAll(".versionRow,.playCut,.fileTime,.workProgress,.fileDetails,.workButtons")]
      .every(n=>n.scrollWidth<=n.clientWidth+1)),"sheet overflow "+width);
  }
  const more=first.locator(".filmStory button");
  await click(more);check(await more.getAttribute("aria-expanded")==="true","long description");
  await click(more);
  await click(first.locator(".filmRestart"));
  await entered(0);check((await id("watchTitle").innerText()).includes("院线版"),"restart used suggested cut");
  await save(9.5);

  await click(tile("群山来信").locator(".filmPoster"));
  const primary=dialog.locator(".workButtons .primary");
  check((await primary.innerText()).includes("第 2 季 第 1 集"),"next season");
  check(await dialog.locator(".workProgress progress").evaluate(p=>p.value===17000),"previous season timeline");
  const episode=dialog.locator(".filmEpisode").first();
  await click(episode.locator("summary"));
  await episode.locator(".filmStory p").waitFor({timeout:5300});
  check((await episode.innerText()).includes("第二季首集简介"),"wrong episode description");
  await click(primary);await entered(17);await save(20.5);

  await click(tile("群山余晖").locator(".filmDetail"));
  await dialog.locator(".filmStory p").waitFor({timeout:5300});
  check((await dialog.innerText()).includes("群山余晖的独立简介"),"single description");
  // Block one autoplay exactly as a browser without a playback grant would.
  await page.evaluate(()=>{
    const original=HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play=function(){
      if(this.id!=="movie")return original.call(this);
      HTMLMediaElement.prototype.play=original;
      this.dataset.blocked="true";
      return Promise.reject(new DOMException("Autoplay denied","NotAllowedError"));
    };
  });
  await click(dialog.locator(".workProgress .filmRestart"));
  await page.waitForFunction(()=>{
    const m=document.querySelector("#movie");
    return m?.dataset.blocked && m.currentTime===0 && m.paused;
  },null,{timeout:7100});
  await click(id("backVideo"));
  await click(tile("群山余晖").locator(".filmDetail"));
  check(await dialog.locator(".workProgress progress").evaluate(p=>p.value===19000),"autoplay erased progress");
  await page.keyboard.press("Escape");
  check(!errors.length,errors.join(","));
  return "fileDetailsOK";
}
