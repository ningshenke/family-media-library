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
  await id("watchExpand").waitFor({timeout:5000});
  const synopsis=id("watchSynopsis"), short=(await synopsis.boundingBox()).height;
  check(!await id("watchNearby").isVisible() && !await id("watchAdvance").isVisible() &&
    await id("watchFacts").innerText()==="2024 · 剧情","movie showed unrelated tools or metadata");
  await click(id("watchExpand"));
  check((await synopsis.boundingBox()).height>short && (await synopsis.innerText()).includes("<b>河流尽头</b>") &&
    !await synopsis.locator("b").count(),"player did not expand literal synopsis");
  await click(id("watchExpand"));await click(id("backVideo"));
  check(await synopsis.textContent()==="" && !await id("watchPoster").locator("img").count(),"stale movie information");
  await click(card("群山来信").locator(".filmPoster"));
  const current=episodes.locator("[aria-current]");
  check(await current.innerText()==="74" && !await episodes.getByText("75",{exact:true}).count(),"wrong resume group");
  check(await episodes.locator(".filmVariant").count()===2,"same number editions separated");
  const filter=(root,name)=>root.locator(".episodeStates").getByRole("button",{name,exact:true});
  check(await episodes.locator(".episodeTarget").innerText()==="76","next episode mark");
  for(const [width,height] of [[320,568],[390,816],[568,320],[710,344],[1280,850]]){
    await page.setViewportSize({width,height});
    await page.waitForFunction(w=>!!document.querySelector(".shortSeries")===(w<820),width);
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    check(await current.evaluate(node=>{
      const rect=node.getBoundingClientRect(),dialog=node.closest("dialog");
      return rect.top>=0 && rect.bottom<=innerHeight && dialog.scrollWidth<=dialog.clientWidth &&
        [node,dialog.querySelector(".primary"),dialog.querySelector(".episodeTarget.mainFile"),
         dialog.querySelector(".episodeFind input"),
         dialog.querySelector(".shortSeries .episodeOptions") || dialog.querySelector("[data-status=finished]")].every(n=>{
          const r=n.getBoundingClientRect();
          return n.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
        });
    }),"current episode clipped at "+width);
  }
  await page.setViewportSize({width:390,height:816});
  const query=work.locator(".episodeFind input");
  const options=work.getByRole("button",{name:"选集选项"});
  const selected=()=>work.locator('.seasonTabs [aria-pressed="true"]').innerText();
  const range=work.locator(".episodeFind select");
  const group=await range.inputValue();
  check(await options.getAttribute("aria-expanded")==="false","tools unexpectedly expanded");
  await query.pressSequentially("S1E2");
  check(await selected()==="第 1 季" && (await episodes.innerText()).includes("第 1 季 第 2 集") &&
    (await work.locator(".primary").innerText()).includes("第 76 集"),"season search changed play target");
  await query.fill("");
  check(await selected()==="第 2 季" && await range.inputValue()===group,"clear lost range");
  await query.fill("S8E74");await query.press("Enter");
  check(await work.isVisible() && (await episodes.innerText()).includes("没有找到第 8 季"),
    "nonexistent season played local number");
  await query.fill("第 １ 季 第 １ 集");
  check(await selected()==="第 1 季" && await episodes.locator(".episodeResult").count()===1,"Chinese season");
  await query.fill("");
  await click(options);
  check(await filter(work,"全部 87 集").isVisible() && await filter(work,"未看 85 集").isVisible(),"counted duplicate or missing number");
  await click(filter(work,"看完 2 集"));
  check((await episodes.locator(".episodeComplete").allTextContents()).join()==="73,74","wrong completed episodes");
  await query.fill("第 ８０ 集");await episodes.getByText("本季没有匹配的分集").waitFor({timeout:2000});
  await click(filter(work,"未看 85 集"));
  check(await episodes.locator(".filmVariant").count()===2,"full width digits and two cuts");
  await click(options);
  await page.setViewportSize({width:390,height:484});
  await query.focus();
  check(await episodes.locator(".filmVariant").evaluateAll(rows=>rows.every(n=>{
    const r=n.getBoundingClientRect();
    return n.contains(document.elementFromPoint(r.x+r.width/2,r.bottom-4));
  })),"keyboard viewport obscured a version");
  await query.press("Enter");
  check(await episodes.locator(".filmVariant").first().evaluate(b=>b===document.activeElement) &&
    !await id("watch").isVisible(),"ambiguous shortcut played a cut");
  await page.setViewportSize({width:390,height:816});
  await click(options);
  const mode=work.getByRole("switch",{name:"先选后播"});
  await click(mode);
  await query.fill("第 1 季第 2 集");
  await query.press("Enter");
  check((await work.locator(".primary").innerText()).includes("第 1 季 第 2 集") &&
    !await id("watch").isVisible(),"season search bypassed preview");
  await query.fill("");
  await click(mode);
  check((await work.locator(".primary").innerText()).includes("第 76 集"),"lost original target after preview");
  await click(mode);
  await query.fill("第 ８１ 集");
  await query.dispatchEvent("keydown",{key:"Enter",isComposing:true});
  check((await work.locator(".primary").innerText()).includes("第 76 集"),"IME changed choice");
  await query.press("Enter");
  check((await work.locator(".primary").innerText()).includes("第 81 集") &&
    !await id("watch").isVisible(),"Enter bypassed selection");
  await click(mode);
  await click(work.locator(".episodeHere"));
  check(await query.inputValue()==="" && await filter(work,"全部 87 集").getAttribute("aria-pressed")==="true","locate did not reset filters");
  await work.locator(".episodeFind select").selectOption("0");
  check(await episodes.getByText("01",{exact:true}).count()===1,"first group");
  await query.fill("75");await episodes.getByText("本季没有匹配的分集").waitFor();
  await query.press("Enter");
  check(await work.isVisible() && await episodes.locator(".episodeEmpty").isVisible(),"missing number played another file");
  await click(filter(work,"未看 85 集"));
  await query.fill("第 80 集");await click(work.locator(".episodeLayout"));
  check(await episodes.locator(".filmEpisode").count()===2,"edition search");
  await click(episodes.locator("summary").last());
  await click(episodes.getByRole("button",{name:"收藏本集",exact:true}));
  check(await filter(work,"未看 85 集").getAttribute("aria-pressed")==="true" &&
    await query.inputValue()==="第 80 集" && await episodes.getByText("取消收藏本集").isVisible(),"lost state after favorite");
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
  const strip=id("watchRail");
  await page.waitForFunction(()=>{
    const box=document.getElementById("watchRail"),target=box.querySelector("[aria-current]");
    if(!target)return false;
    const r=target.getBoundingClientRect(),b=box.getBoundingClientRect();
    return r.left>=b.left && r.right<=b.right && box.scrollWidth>box.clientWidth;
  },null,{timeout:5000});
  check(await strip.locator("[aria-current]").innerText()==="76" && !await strip.getByText("75",{exact:true}).count() &&
    await strip.locator(".filmVariant").count()===2,"nearby episodes lost number or versions");
  check(await strip.locator(".episodeComplete").count()===2 && !await id("watchStory").isVisible(),"wrong completion or stale story");
  await click(id("watchAll"));
  await page.locator('[data-film="close"]').click();
  check(await id("watchAll").evaluate(n=>document.activeElement===n),"sheet did not restore trigger focus");
  await click(page.locator('[data-film="full"]'));
  await page.waitForFunction(()=>document.fullscreenElement);
  await page.setViewportSize({width:816,height:390});
  await click(page.locator('[data-film="episodes"]'));
  check(await id("episodeTiles").locator("[aria-current]").innerText()==="76","player not at current episode");
  await click(filter(id("watchSeasons"),"在看 1 集"));
  check(await id("episodeTiles").innerText()==="76","current episode classified as unseen");
  await click(filter(id("watchSeasons"),"未看 84 集"));
  const find=id("watchSeasons").locator("input");
  await find.fill("S1E1");
  check((await id("episodeTiles").innerText()).includes("第 1 季 第 1 集"),"fullscreen season lookup");
  await find.fill("Ｓ０２Ｅ７７");
  await find.press("Enter");
  await ready(77);
  check(await page.evaluate(()=>!!document.fullscreenElement),"lost fullscreen");
  await click(page.locator('[data-film="full"]'));
  await page.waitForFunction(()=>!document.fullscreenElement);
  await click(id("backVideo"));
  await click(card("群山来信").locator(".filmPoster"));
  check(await current.innerText()==="77","new watch checkpoint not selected");
  await click(options);
  await click(filter(work,"在看 2 集"));
  check((await episodes.locator("button").allTextContents()).join()==="76,77","lost progress on episode change");
  await click(work.locator(".episodeLayout"));
  await query.fill("第 ７７ 集");await query.press("Enter");await ready(77);
  await click(id("backVideo"));
  check(!errors.length,errors.join(","));
  return {seriesOK:true};
}
