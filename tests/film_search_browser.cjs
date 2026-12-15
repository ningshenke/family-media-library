async page=>{
  const id=s=>page.locator("#"+s);
  const group=id("familyGroups"),dialog=id("filmWork");
  const button=(root,name)=>root.getByRole("button",{name,exact:true});
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"),null,{timeout:8000});
  const click=async b=>{await idle();await b.click({timeout:4700});await idle();};
  const press=s=>click(id(s));
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const search=async text=>{
    await id("familyQuery").fill(text);await id("familyQuery").press("Enter");
    await group.locator(".videoHit").first().waitFor({timeout:5000});await idle();
  };
  const expectResume=async seconds=>{
    await page.waitForFunction(t=>{
      const m=document.querySelector("#movie");
      return m?.readyState>=2 && m.currentTime>=t-.25 && !m.seeking && !m.paused;
    },seconds,{timeout:8200});
    const now=await id("movie").evaluate(m=>{m.pause();return m.currentTime;});
    check(now<seconds+3,"wrong resume "+now);
  };
  const save=async t=>{
    await id("movie").evaluate((m,t)=>{m.currentTime=t;},t);
    await page.waitForFunction(t=>{
      const m=document.querySelector("#movie");
      return !m.seeking && Math.abs(m.currentTime-t)<.1;
    },t,{timeout:3800});
    await press("backVideo");
    check(await id("familyResults").isVisible(),"lost results on Back");
  };
  const layout=async()=>{
    for(const [width,height] of [[320,568],[568,320],[844,390],[1240,740],[390,844]]){
      await page.setViewportSize({width,height});
      check(await dialog.evaluate(d=>d.open && d.scrollWidth<=d.clientWidth+1 &&
        d.getBoundingClientRect().bottom<=innerHeight+1 &&
        [...d.querySelectorAll(".workButtons button,.workButtons .primary small,.workProgress,.playCut")].every(n=>n.scrollWidth<=n.clientWidth+1)),
        "dialog overflow "+width);
    }
  };
  let stage="initial";
  const errors=[];page.on("pageerror",e=>errors.push(e.message));
  try{
    await page.setViewportSize({width:390,height:844});
    await id("name").fill("馆员");await id("password").fill(FIXTURE_PASSWORD);await press("enter");
    await search("群山");
    check(await group.locator(".videoHit").count()===3,"wrong count");
    check((await group.innerText()).includes("看至 0:17") && (await group.innerText()).includes("导演版"),"missing resume");
    await group.locator(".videoPoster img").first().waitFor({timeout:5000});
    await click(button(group,"详情 · 群山余晖"));
    check(await id("filmWorkTitle").innerText()==="群山余晖" && !await dialog.getByText("整理版本").count(),"wrong details");
    await page.keyboard.press("Escape");
    check(await id("familyResults").isVisible() && !await dialog.isVisible(),"Escape left search");
    stage="series";
    const choose=button(group,"选集 · 群山来信");
    await click(choose);await layout();
    check((await dialog.locator(".workProgress").innerText()).includes("0:17"),"wrong series time");
    const options=button(dialog,"选集选项");
    await click(options);
    await click(button(dialog,"在看 1 集"));
    check(await dialog.locator(".filmEpisode").count()===1 &&
      (await dialog.locator(".filmEpisode .fileAction").innerText())==="续播" &&
      !(await dialog.locator(".filmEpisode").innerText()).includes("0:17") &&
      (await dialog.locator(".workProgress").innerText()).includes("0:17"),"watching filter");
    await click(options);
    check(await options.innerText()==="在看" && await dialog.locator(".episodeStates").isHidden(),"filter invisible when folded");
    await click(options);
    await click(button(dialog,"收藏剧集"));
    check(await button(dialog,"取消收藏剧集").isVisible(),"favorite not redrawn");
    check(await button(dialog,"在看 1 集").getAttribute("aria-pressed")==="true","lost filter after favorite");
    await click(button(dialog,"第 1 季"));await click(button(dialog,"第 2 季"));
    await click(dialog.locator(".filmEpisodePlay").last());
    await expectResume(0);await save(8.4);
    check(await choose.evaluate(b=>b===document.activeElement) && (await group.innerText()).includes("第 2 季 第 2 集"),"stale season result");
    stage="versions";
    await click(button(group,"版本 · 群山回响"));await layout();
    check((await dialog.locator(".suggestedCut").innerText()).includes("导演版"),"wrong suggested version");
    await click(button(dialog,"收藏此版本 · 院线版"));
    check(await button(dialog,"取消收藏此版本 · 院线版").isVisible(),"favorite version");
    await click(button(dialog,"播放 · 院线版"));await expectResume(0);await save(19.7);
    check((await group.innerText()).includes("院线版 · 看至 0:19"),"stale edition after play");
    await click(button(group,"群山回响"));await expectResume(19.7);
    check((await id("watchTitle").innerText()).includes("院线版"),"resumed wrong version");
    await press("backVideo");
    stage="specific";
    await search("群山 S01E02");
    await click(group.locator(".chooseVideo"));
    check((await dialog.locator(".workButtons .primary").innerText()).includes("第 1 季 第 2 集"),"lost exact episode");
    check(!await dialog.locator(".workProgress").count(),"time from another episode shown");
    await click(dialog.locator(".workButtons .primary"));await expectResume(0);await save(26.7);
    check((await group.innerText()).includes("看至 0:26"),"stale single hit");
    await search("群山");await click(button(group,"群山来信"));
    await expectResume(26.7);await press("backVideo");
    check(!errors.length,errors.join(","));
    return "searchFilmOK";
  }catch(e){
    throw Error(stage+" "+e.message.slice(0,235)+" "+errors.join(",").slice(0,110)+" "+(await id("status").innerText()).slice(0,120));
  }
}