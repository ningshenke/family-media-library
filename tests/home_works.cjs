async page=>{
  const id=s=>page.locator("#"+s);
  const cards=id("watchShelfCards"),lead=cards.locator(".spotlight"),dialog=id("filmWork");
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"),null,{timeout:8000});
  const click=async b=>{await idle();await b.click({timeout:5300});await idle();};
  const button=(root,name)=>root.getByRole("button",{name,exact:true});
  const title=lead.locator("strong");
  const errors=[];page.on("pageerror",e=>errors.push(e.message));
  async function play(control,start){
    await click(control);
    await page.waitForFunction(t=>{
      const m=document.querySelector("#movie");
      return m?.readyState>=2 && !m.paused && !m.seeking && m.currentTime>t+.1;
    },start,{timeout:8000});
    const position=await id("movie").evaluate(m=>{m.pause();return m.currentTime;});
    check(position<start+3,"wrong position "+position);
    await click(id("backVideo"));
    await lead.waitFor({timeout:5200});
    check(await id("home").isVisible(),"back left home");
  }
  await page.setViewportSize({width:390,height:844});
  await id("name").fill("馆员");await id("password").fill(FIXTURE_PASSWORD);await click(id("enter"));
  await lead.locator("img").waitFor({timeout:8000});
  await id("arrivals").waitFor();
  check((await id("arrivals").innerText()).includes("2 季 · 4 集"),"wrong distinct count");
  check(await title.innerText()==="群山来信" && (await lead.innerText()).includes("第 2 季 第 1 集"),"work title/season");
  check(await cards.locator(".mediaResume").count()===2,"duplicate film or episode");
  check((await cards.innerText()).includes("院线版") && !(await cards.innerText()).includes("导演版"),"stale version");
  for(const [width,height] of [[320,568],[390,844],[768,850],[568,320],[640,360],[844,390],[1340,850]]){
    await page.setViewportSize({width,height});
    await page.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth);
    const valid=await lead.evaluate(box=>{
      const play=box.querySelector(".resumeAction").getBoundingClientRect();
      const pick=box.querySelector(".resumeChoice").getBoundingClientRect();
      const poster=box.querySelector(".homePoster[data-framed] img");
      if(!poster)return false;
      const frame=poster.getBoundingClientRect(), info=box.querySelector(".mediaInfo").getBoundingClientRect();
      return frame.left>=info.right && (frame.bottom<=play.top || frame.left>=pick.right) &&
        play.right<pick.left && pick.right<=box.getBoundingClientRect().right &&
        pick.height>=43 && pick.bottom<=innerHeight &&
        document.elementFromPoint(pick.x+pick.width/2,pick.y+pick.height/2)?.closest(".resumeChoice")!=null &&
        document.elementFromPoint(play.x+play.width/2,play.y+play.height/2)?.closest(".mediaResume")!=null;
    });
    check(valid,"overlapping/hard to reach controls "+width);
    if(width===390){
      const poster=await id("arrivals").locator(".arrivalArt").first().boundingBox();
      const rail=await id("rail").boundingBox();
      check(poster.y+poster.height<=rail.y,"empty shelf displaced arrivals");
    }
  }
  await page.setViewportSize({width:390,height:844});
  const choose=button(lead,"选集 · 群山来信");
  await click(choose);
  await click(button(dialog,"收藏剧集"));
  check(await button(dialog,"取消收藏剧集").isVisible(),"favorite failed");
  await page.keyboard.press("Escape");
  check(await choose.evaluate(n=>n===document.activeElement),"lost focus");
  await play(lead.locator(".mediaResume"),19.6);
  await click(button(cards,"版本 · 群山回响"));
  check(await dialog.locator(".playCut").count()===2,"missing versions");
  await play(dialog.locator(".playCut").filter({hasText:"导演版"}),12);
  check(await title.innerText()==="群山回响" && (await lead.innerText()).includes("导演版"),"did not promote new cut");
  await click(button(id("watchShelf"),"最近使用"));
  const rows=id("recentActivity").locator(".mediaResume");
  check(await rows.count()===4 && await rows.filter({hasText:"群山来信"}).count()===2,"per-file history");
  await play(rows.filter({hasText:"院线版"}),8.5);
  check((await lead.innerText()).includes("院线版"),"stale home on Back");
  check(!errors.length,errors.join(","));
  return "homeWorksOK";
}
