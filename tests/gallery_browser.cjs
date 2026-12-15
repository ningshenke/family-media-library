async page=>{
  const id=name=>page.locator("#"+name), check=(ok,msg)=>{ if(!ok)throw Error(msg); };
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async target=>{await idle();await target.click({timeout:6500});await idle();};
  const button=(parent,name)=>parent.getByRole("button",{name,exact:true});
  const tiles=page.locator("#videoList .filmTile");
  const work=id("filmWork");
  const card=title=>tiles.filter({has:page.getByRole("heading",{name:title,exact:true})});
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  let step="login";
  try {
    await page.setViewportSize({width:390,height:844});
    await id("name").fill("馆员");await id("password").fill(FIXTURE_PASSWORD);await click(id("enter"));
    await click(page.locator('button[data-view="videos"]'));
    check(await tiles.count()===9 && await card("群山来信").count()===2,"same name series merged");
    step="responsive layout";
    for(const width of [320,390,720,721,820,900,1280]){
      await page.setViewportSize({width,height:844});
      await page.waitForFunction(()=>document.querySelector("#videoList .filmTile").offsetWidth>0);
      const fit=await page.evaluate(()=>{
        const bounds=s=>document.querySelector(s).getBoundingClientRect();
        return document.documentElement.scrollWidth<=innerWidth && bounds(".filmResume").top<240 &&
          bounds(".filmPoster").bottom<(innerWidth<=900 ? bounds("#rail").top : innerHeight);
      });
      check(fit,"initial view clipped at "+width);
    }
    await page.setViewportSize({width:390,height:844});
    await page.locator(".filmResume img").first().waitFor({timeout:5000});
    const cover=card("远航").locator(".filmArt"), still=card("白夜").locator(".filmArt");
    await cover.scrollIntoViewIfNeeded();
    await cover.locator("img").waitFor({timeout:5500});
    check(await cover.locator(".posterName").isHidden() && await cover.locator(".posterScene").isHidden() &&
      await cover.evaluate(n=>n.querySelector("img").offsetHeight===n.offsetHeight),"sidecar poster replaced or cropped");
    await still.scrollIntoViewIfNeeded();
    await still.locator(".autoStill").waitFor({timeout:5500});
    check(await still.locator(".posterName").isVisible() && await still.locator(".posterScene").isHidden() &&
      await still.evaluate(n=>n.querySelector("img").offsetHeight<n.offsetHeight),"missing still or title");
    await id("videos").evaluate(n=>n.scrollIntoView({block:"start"}));
    check(await id("videoAdmin").isHidden(),"tools open on first visit");
    const recent=id("watchRecentCards").locator(".filmResume:visible");
    check(await recent.count()===2 && (await recent.first().innerText()).includes("群山来信"),"two recent works");
    await recent.first().locator(".portrait img").waitFor({timeout:4500});
    check(await recent.first().locator(".portrait img").evaluate(n=>getComputedStyle(n).objectFit==="contain"),
      "portrait cropped in the banner");
    await click(page.locator(".filmPanel .inspectFilm").first());
    check(await id("filmWorkMeta").innerText().then(t=>t.includes("4 集")),"opened other same-name series");
    await click(id("closeFilmWork"));
    await click(id("openWatchHistory"));
    check(await id("watchHistoryRows").locator("button").count()===2,"full history");
    await page.keyboard.press("Escape");
    check(await id("watchHistory").isHidden(),"history stayed open");
    step="admin controls";
    await click(id("addFilm"));await id("videoDirectory").waitFor();await click(id("closeFilmTools"));
    await click(page.locator("#filmOptions summary"));await click(id("openFilmRules"));
    await id("ruleMode").waitFor();await click(id("closeFilmTools"));
    await click(page.locator("#filmOptions summary"));await click(id("openFilmScan"));
    await click(id("startVideoScan"));
    await page.waitForFunction(()=>document.querySelector("#videoScanStatus").textContent.includes("扫描完成"));
    await click(id("closeFilmTools"));
    step="search and favorite";
    await click(button(id("filmFilters"),"电影"));
    check(await tiles.count()===7 && await id("watchRecent").isHidden(),"movie filter");
    await click(button(id("filmFilters"),"剧集"));
    check(await tiles.count()===2,"series filter");
    await id("familyQuery").fill("S02E02");
    check(await tiles.count()===1,"episode search");
    await click(tiles.locator(".filmPoster"));
    check(await work.locator(".filmMatch").count()===1 && await work.locator(".filmMatch").isVisible(),"match hidden");
    check((await work.locator(".workButtons .primary").innerText()).includes("第 2 季 第 2 集") &&
      !await work.locator(".workProgress").count(),"filtered query used the last episode");
    await click(work.locator(".filmMatch summary"));
    await click(button(work,"收藏本集"));
    check(await work.locator(".filmMatch").innerText().then(t=>t.includes("已收藏")),"lost episode favorite");
    await click(button(work,"收藏剧集"));await click(id("closeFilmWork"));
    await id("familyQuery").fill("");await click(id("favoriteVideosOnly"));
    check(await tiles.count()===1,"favorites only");
    await click(tiles.locator(".filmPoster"));
    check(await work.locator(".seasonTabs button").count()===2,"missing seasons after filtering");
    for(const season of ["第 2 季","第 1 季"]){
      await click(button(work,season));
      check(await work.locator(".filmEpisode").count()===2,"missing episodes of "+season);
    }
    step="resume and return";
    await click(work.locator("button.primary"));
    await page.waitForFunction(()=>document.querySelector("#movie")?.currentTime>7.3,null,{timeout:10000});
    await click(id("backVideo"));
    check(await tiles.count()===1 && await id("favoriteVideosOnly").isChecked(),"lost filters on return");
    await click(button(id("filmFilters"),"全部"));
    await id("filmSort").selectOption("recent");
    check((await tiles.first().innerText()).includes("群山来信"),"watch order");
    await id("filmSort").selectOption("title");
    step="version group";
    await click(card("远航").locator(".filmDetail"));
    await click(button(work,"整理版本"));
    await id("versionTitle").fill("星港典藏");await id("versionQuery").fill("乙片");
    await click(button(id("versionCandidates"),"加入"));
    await click(id("saveVersions"));
    check(await tiles.count()===8,"versions split");
    check(await recent.filter({hasText:"星港典藏"}).count()===1,"resume name after merge");
    await click(card("星港典藏").locator(".filmPoster"));
    check(await work.locator(".playCut:visible").count()===2,"direct version choice");
    const firstCut=work.locator(".versionRow").first();
    await click(firstCut.locator(".episodeTools summary"));
    await click(button(firstCut,"编辑影片资料"));
    await id("filmForm").waitFor();await click(id("filmClose"));
    await click(button(work,"整理版本"));
    await page.evaluate(()=>{window.confirm=message=>message.startsWith("拆开「星港典藏」");});
    await click(id("splitVersions"));
    check(await tiles.count()===9,"split action");
    check(await recent.filter({hasText:"远航"}).count()===1 && !(await recent.filter({hasText:"星港典藏"}).count()),"resume name after split");
    step="long scroll";
    await click(card("长夏").locator(".filmDetail"));
    await click(button(work,"编辑影片资料"));await id("filmForm").waitFor();await click(id("filmClose"));
    await click(id("closeFilmWork"));
    await page.evaluate(()=>scrollTo(0,document.body.scrollHeight));
    await click(tiles.last().locator(".filmPoster"));
    if(await work.isVisible())await click(work.locator("button.primary").first());
    await click(id("backVideo"));
    check(await page.evaluate(()=>scrollY>100),"lost position");
    await click(page.locator("#profileMenu summary"));await click(id("memberSecurity"));await click(id("logout"));
    check(!await tiles.count() && !await page.locator("#videos img").count(),"poster not cleared");
    check(!errors.length,errors.join(","));
    return {galleryOK:true};
  } catch(e) {throw Error(step+" "+e.message+" "+errors.join(",")+" "+await id("status").innerText());}
}
