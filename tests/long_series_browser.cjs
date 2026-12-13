async page=>{
  const id=s=>page.locator("#"+s),idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async node=>{await idle();await node.click({timeout:5500});await idle();};
  const check=(ok,what)=>{if(!ok)throw Error(what);};
  const work=id("filmWork"),episodes=work.locator(".workEpisodes");
  const card=name=>page.locator("#videoList .filmTile").filter({hasText:name});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.setViewportSize({width:320,height:568});
  await id("name").fill("馆员");await id("password").fill(FIXTURE_PASSWORD);await click(id("enter"));
  await click(page.locator('button[data-view="videos"]'));
  await click(card("长夏").locator(".filmDetail"));
  await click(work.getByText("展开简介",{exact:true}));
  check(await work.locator(".filmStory").innerText().then(t=>t.includes("<b>河流尽头</b>")) &&
    !await work.locator(".filmStory b").count(),"synopsis changed markup");
  await click(id("closeFilmWork"));
  await click(card("长夏").locator(".filmPoster"));
  await page.waitForFunction(()=>document.querySelector("#movie")?.readyState>=1);
  check(await id("movie").evaluate(v=>v.paused && v.currentTime===0),"finished movie starts at end");
  await click(id("backVideo"));
  await click(card("群山来信").locator(".filmPoster"));
  const current=episodes.locator("[aria-current]");
  check(await current.innerText()==="74" && !await episodes.getByText("75",{exact:true}).count(),"wrong resume group");
  check(await episodes.locator(".filmVariant").count()===2,"same number editions separated");
  for(const [width,height] of [[320,568],[390,816],[1280,850]]){
    await page.setViewportSize({width,height});
    check(await current.evaluate(node=>{
      const rect=node.getBoundingClientRect(),dialog=node.closest("dialog");
      return rect.top>=0 && rect.bottom<=innerHeight && dialog.scrollWidth<=dialog.clientWidth;
    }),"current episode clipped at "+width);
  }
  await page.setViewportSize({width:390,height:816});
  const query=work.locator(".episodeFind input");
  await work.locator(".episodeFind select").selectOption("0");
  check(await episodes.getByText("01",{exact:true}).count()===1,"first group");
  await query.fill("75");await episodes.getByText("本季没有匹配的分集").waitFor();
  await query.fill("第 80 集");await click(work.locator(".episodeLayout"));
  check(await episodes.locator(".filmEpisode").count()===2,"edition search");
  await click(episodes.locator("summary").last());
  await click(episodes.getByRole("button",{name:"收藏本集",exact:true}));
  check(await query.inputValue()==="第 80 集" && await episodes.getByText("取消收藏本集").isVisible(),"lost state after favorite");
  await click(work.locator(".episodeHere"));
  await page.waitForFunction(()=>{
    const list=document.querySelector(".workEpisodes"),r=list.querySelector("[aria-current]")?.getBoundingClientRect();
    const box=list.getBoundingClientRect();
    return r && r.top>=box.top-1 && r.bottom<=box.bottom+1;
  },null,{timeout:2500});
  await click(work.locator(".episodeLayout"));
  await click(work.getByRole("button",{name:"第 1 季",exact:true}));
  check(await episodes.locator("button").count()===2,"first season");
  await click(work.locator(".episodeHere"));
  check(await current.innerText()==="74","lost last episode");
  const play=work.locator(".primary");
  check((await play.innerText()).includes("第 76 集"),"did not skip the missing number");
  await click(play);
  const ready=async n=>{
    await page.waitForFunction(n=>document.querySelector("#episodeTitle").textContent.endsWith(n+" 集") &&
      document.querySelector("#movie").currentTime>.35,n,{timeout:7500});
    await id("movie").evaluate(v=>v.pause());
  };
  await ready(76);
  await click(page.locator('[data-film="full"]'));
  await page.waitForFunction(()=>document.fullscreenElement);
  await page.setViewportSize({width:816,height:390});
  await click(page.locator('[data-film="episodes"]'));
  check(await id("episodeTiles").locator("[aria-current]").innerText()==="76","player not at current episode");
  await id("watchSeasons").locator("input").fill("77");
  await click(id("episodeTiles").getByText("77",{exact:true}));
  await ready(77);
  check(await page.evaluate(()=>!!document.fullscreenElement),"lost fullscreen");
  await click(page.locator('[data-film="full"]'));
  await page.waitForFunction(()=>!document.fullscreenElement);
  await click(id("backVideo"));
  await click(card("群山来信").locator(".filmPoster"));
  check(await current.innerText()==="77","new watch checkpoint not selected");
  check(!errors.length,errors.join(","));
  return {seriesOK:true};
}
