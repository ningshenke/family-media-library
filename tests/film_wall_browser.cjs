async page=>{
  const id=s=>page.locator("#"+s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"),null,{timeout:9000});
  const click=async node=>{await idle();await node.click({timeout:5000});await idle();};
  const check=(ok,message)=>{if(!ok)throw Error(message);};
  const tiles=id("videoList").locator(".filmTile");
  const card=text=>tiles.filter({has:page.getByRole("heading",{name:text,exact:true})});
  const show=card("群山来信"), group=card("群山回响");
  const listMode=()=>id("videoList").evaluate(n=>n.classList.contains("filmList"));
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  async function enter(name){
    await id("name").fill(name);await id("password").fill(FIXTURE_PASSWORD);
    await click(id("enter"));await click(page.locator('button[data-view="videos"]'));
    await tiles.first().waitFor({timeout:4800});
  }
  async function play(tile,expected,seconds=0){
    await click(tile.locator(".filmQuickPlay"));
    await page.waitForFunction(t=>{
      const m=document.querySelector("#movie");
      return m?.readyState>=2 && m.currentTime>t+0.5 && !m.seeking && !m.paused;
    },seconds,{timeout:10000});
    const at=await id("movie").evaluate(m=>{m.pause();return m.currentTime;});
    check(at<seconds+4,"wrong start "+at);
    const title=(await id("watchTitle").innerText())+(await id("episodeTitle").innerText());
    check(title.includes(expected),"expected "+expected+" got "+title);
    await click(id("backVideo"));
    await tiles.first().waitFor({timeout:5000});
  }

  await page.setViewportSize({width:390,height:844});
  await enter("馆员");
  check(await id("filmCount").innerText()==="75 部" && await tiles.count()===36,"first page");
  await id("filmSort").selectOption("title");
  check(!await card("旅行日记071").count(),"test film already visible");
  await id("familyQuery").fill("旅行日记071");
  check(await tiles.count()===1 && await id("filmMore").isHidden(),"search beyond first page");
  await id("familyQuery").fill("");
  await id("filmState").selectOption("unseen");
  check(await id("filmCount").innerText()==="72 部" && await id("watchRecent").isHidden(),"unseen");
  await click(id("favoriteVideosOnly"));
  check(!await tiles.count() && await id("filmMore").isHidden(),"empty favorites");
  await click(id("videoList").getByText("查看全部"));
  check(await tiles.count()===36 && await id("filmState").inputValue()==="all","clear filters");
  await id("filmState").selectOption("finished");
  check(await tiles.count()===1 && await card("群山余晖").count()===1,"completed film");
  await id("filmState").selectOption("started");
  check(await tiles.count()===2 && (await show.innerText()).includes("看完 1 / 4 集"),"group progress");
  await click(show.locator(".filmPoster"));
  check((await id("filmWorkMeta").innerText()).includes("看完 1 集"),"episode selector");
  await click(id("filmWork").locator(".workFavorite"));
  await click(id("closeFilmWork"));
  await click(id("favoriteVideosOnly"));
  check(await tiles.count()===1 && await show.locator(".filmHeart").isVisible(),"favorite in progress");
  check((await show.locator(".filmQuickPlay").getAttribute("aria-label")).includes("播放下一集"),"no next episode");
  await play(show,"第 2 季 第 2 集");
  await click(id("favoriteVideosOnly"));
  await play(group,"导演版",12);
  await id("familyQuery").fill("S01E0");
  check(await show.count()===1 && !await show.locator(".filmQuickPlay").count(),"ambiguous shortcut");
  await id("familyQuery").fill("S01E02");
  await play(show,"第 1 季 第 2 集");
  check(await id("familyQuery").inputValue()==="S01E02","query lost");
  await id("familyQuery").fill("");
  await id("filmState").selectOption("all");
  await id("filmSort").selectOption("recent");
  for(const width of [320,360,390,720,940,1240,1440]){
    await page.setViewportSize({width,height:844});
    const fits=await page.evaluate(()=>{
      const card=document.querySelector("#watchRecentCards .filmResume");
      const time=card.querySelector(".filmTime"), value=time.textContent;
      time.textContent="已看 1:11:22 / 1:41:50";
      const rect=node=>node.getBoundingClientRect();
      const title=rect(card.querySelector("strong")), clock=rect(time), play=rect(card.querySelector(".filmPlay"));
      const inspect=rect(card.parentNode.querySelector(".inspectFilm"));
      const safe=time.scrollWidth<=time.clientWidth+1 && title.bottom<=clock.top && clock.bottom<=play.top &&
        clock.bottom<=inspect.top && play.right<inspect.left && inspect.right<=rect(card).right;
      time.textContent=value;
      return safe && document.documentElement.scrollWidth<=innerWidth && [...document.querySelectorAll(".filmTile")].every(tile=>{
        const btn=rect(tile.querySelector(".filmQuickPlay")), pos=tile.querySelector(".filmLocation");
        return !pos || rect(pos).right<=btn.left+3;
      });
    });
    check(fits,"overlap "+width);
  }
  await page.setViewportSize({width:390,height:844});
  await id("familyQuery").fill("旅行日记000");
  await play(card("旅行日记000"),"旅行日记000");
  await id("familyQuery").fill("");
  await click(id("filmLayout"));
  check(await listMode() && (await group.locator(".filmListPoint").innerText()).includes("导演版 · 已看"),"list");
  await page.reload();await idle();
  if(!await id("videos").isVisible())await click(page.locator('button[data-view="videos"]'));
  await tiles.first().waitFor({timeout:5000});
  check(await listMode(),"layout lost on reload");
  await id("filmSort").selectOption("title");
  await click(id("filmMore"));
  check(await tiles.count()===72,"second page");
  await click(id("filmMore"));
  check(await tiles.count()===75 && await id("filmMore").isHidden(),"last page");
  await play(card("旅行日记071"),"旅行日记071");
  check(await tiles.count()===75 && await listMode() && await card("旅行日记071").evaluate(n=>{
    const r=n.getBoundingClientRect();return r.bottom>0 && r.top<innerHeight;
  }),"browsing range lost");
  await click(page.locator("#profileMenu summary"));await click(id("memberSecurity"));await click(id("logout"));
  let unavailable=0;
  await page.route("**/api/v1/videos/*/poster*",async route=>{
    unavailable++;await route.fulfill({status:204});
  });
  await enter("读者");
  check(!await listMode() && await tiles.count()===36,"layout or page leaked");
  await id("filmState").selectOption("unseen");
  check(await id("filmCount").innerText()==="75 部" && !await tiles.locator(".filmHeart").count(),"progress leaked");
  const art=tiles.first().locator(".filmArt");
  await art.scrollIntoViewIfNeeded();
  await page.waitForTimeout(350);
  const signature=()=>art.evaluate(n=>[n.dataset.palette,n.querySelector(".posterScene").innerHTML].join("/"));
  const initial=await signature();
  check(unavailable>0 && await art.locator(".posterScene").isVisible() && await art.locator(".posterName").isVisible() &&
    await tiles.evaluateAll(ns=>new Set(ns.map(n=>n.querySelector(".filmArt").dataset.palette)).size)>1,"no fallback artwork");
  await click(id("filmLayout"));
  check(await art.locator(".posterScene").isHidden() && await art.locator(".posterName").isHidden(),"tiny list poster");
  await click(id("filmLayout"));
  check(await signature()===initial && await art.locator(".posterScene").isVisible(),"unstable work art");
  check(!errors.length,errors.join(","));
  return "filmWallOK";
}
