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
  check(await rows.locator("progress:visible").evaluate(b=>b.value===6500) &&
    await rows.last().locator(".fileAction").innerText()==="续播","show the primary cut's position only once");
  const first=rows.first(),mode=dialog.getByRole("switch",{name:"先选后播"});
  const main=dialog.locator(".workButtons .primary"),info=dialog.locator(".introBody");
  const preview=info.locator(".filmStory p");
  check(await mode.getAttribute("aria-checked")==="false" && !await info.isVisible(),"mobile defaults");
  await page.setViewportSize({width:1280,height:820});
  await preview.getByText(/导演版简介/).waitFor({timeout:5500});
  check(await info.evaluate(n=>n.getBoundingClientRect().right<n.closest("#filmWorkContent")
    .querySelector(".workVersions").getBoundingClientRect().left),"desktop columns");
  await page.setViewportSize({width:390,height:844});
  await info.waitFor({state:"hidden"});
  await click(mode);
  await click(first.locator(".playCut"));
  await preview.getByText(/院线版简介/).waitFor({timeout:5000});
  check((await main.innerText()).includes("院线版") && await first.locator(".playCut").getAttribute("aria-pressed")==="true" &&
    await dialog.locator(".workProgress progress").evaluate(b=>b.value===6500),"selected cut");
  check(await first.locator(".fileAction").innerText()==="已选" &&
    await rows.locator("progress:visible").evaluate(b=>b.value===23000),"lost other cut timeline");
  const pattern="**/api/v1/videos/*/metadata";
  let unblock;
  const pending=new Promise(done=>{unblock=done;});
  await page.route(pattern,async route=>{await pending;await route.fulfill({json:{synopsis:"过期简介"}});},{times:1});
  const requested=page.waitForRequest(pattern,{timeout:4500});
  await click(rows.last().locator(".playCut"));
  await requested;
  await click(first.locator(".playCut"));
  await preview.getByText(/院线版简介/).waitFor({timeout:5000});
  unblock();
  await page.waitForTimeout(160);
  check((await preview.innerText()).includes("院线版简介") && !await id("watch").isVisible(),"late response or autoplay");
  await click(mode);
  check((await main.innerText()).includes("导演版") && !await info.isVisible(),"default was not restored");
  await click(mode);
  await click(first.locator(".playCut"));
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
  const options=dialog.getByRole("button",{name:"选集选项"});
  for(const [width,height] of [[320,568],[568,320],[390,844]]){
    await page.setViewportSize({width,height});
    await options.waitFor({timeout:3000});
    check(await dialog.locator(".filmEpisodePlay").evaluateAll(files=>files.length===2 && files.every(b=>{
      const r=b.getBoundingClientRect();
      return r.top>=0 && r.bottom<=innerHeight && b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    })),"short series choices cut off at "+width);
    check(await options.getAttribute("aria-expanded")==="false" &&
      await options.innerText()==="先选后播","folded preview not labelled");
  }
  check(!await dialog.locator(".workSeasons").count() && !await options.getAttribute("aria-controls"),
    "collapsed toolbar should be detached");
  await options.focus();await page.keyboard.press("Enter");
  check(await dialog.getByRole("group",{name:"分集筛选与播放"}).isVisible() &&
    await options.getAttribute("aria-controls")===await dialog.locator(".workSeasons").getAttribute("id"),
    "toolbar was not attached with its controls");
  check(await mode.isVisible() && await mode.getAttribute("aria-checked")==="true","preference not retained");
  await click(dialog.locator(".seasonTabs button").first());
  await click(dialog.locator(".filmEpisodePlay").first());
  check((await primary.innerText()).includes("第 1 季 第 1 集") &&
    await dialog.locator(".workProgress progress").evaluate(b=>b.value===3200),"selected episode");
  await info.getByText("暂无简介").waitFor({timeout:4500});
  await click(dialog.locator(".episodeLayout"));
  const cells=dialog.locator(".workEpisodes>button");
  check(await cells.first().getAttribute("aria-pressed")==="true","lost pick switching layout");
  const season=dialog.locator(".seasonTabs button").first();
  await season.focus();
  for(const [width,height] of [[1200,770],[390,844]]){
    await page.setViewportSize({width,height});
    await page.waitForFunction(w=>!!document.querySelector(".shortSeries")===(w<820),width,{timeout:3200});
    check(await season.evaluate(b=>b===document.activeElement) &&
      await cells.first().getAttribute("aria-pressed")==="true" && await mode.isVisible(),
      "rotation lost focus, selected episode or open options");
  }
  await click(cells.last());
  check((await primary.innerText()).includes("重新观看") && !await dialog.locator(".workProgress .filmRestart").count(),"finished episode");
  await page.keyboard.press("Escape");
  await click(tile("群山来信").locator(".filmPoster"));
  check((await primary.innerText()).includes("第 2 季 第 1 集"),"next season");
  check(await dialog.locator(".workProgress progress").evaluate(p=>p.value===17000),"previous season timeline");
  const episode=dialog.locator(".filmEpisode").first();
  await click(episode.locator("summary"));
  await episode.locator(".filmStory p").waitFor({timeout:5300});
  check((await episode.innerText()).includes("第二季首集简介"),"wrong episode description");
  await click(dialog.locator(".filmEpisodePlay").last());
  check(!await dialog.locator(".workProgress").count() && (await primary.innerText()).includes("第 2 季 第 2 集"),"unseen selection");
  await click(episode.locator(".filmEpisodePlay"));
  await click(primary);await entered(17);await save(20.5);
  await click(tile("群山来信").locator(".filmPoster"));
  await click(dialog.locator(".filmEpisodePlay").last());
  await click(dialog.locator(".workFavorite"));
  check((await primary.innerText()).includes("第 2 季 第 2 集"),"favorite lost preview");
  await click(primary);await entered(0);await save(7.5);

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
