async page=>{
  const id=s=>page.locator("#"+s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"),null,{timeout:7000});
  const click=async b=>{await idle();await b.click({timeout:4800});await idle();};
  const check=(ok,message)=>{if(!ok)throw Error(message);};
  const recent=id("watchRecentCards").locator(".filmResume:visible"), log=id("watchHistoryRows");
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.setViewportSize({width:390,height:844});
  await id("name").fill("馆员");await id("password").fill(FIXTURE_PASSWORD);await click(id("enter"));
  await click(page.locator('button[data-view="videos"]'));
  check(await recent.count()===2 && await recent.filter({hasText:"群山来信"}).count()===1,"resume count");
  check((await recent.nth(0).innerText()).includes("导演版") &&
    (await recent.nth(1).innerText()).includes("第 2 季 第 1 集"),"wrong work or cut");
  await click(id("filmShowAll"));
  check(await recent.count()===3 && (await recent.last().innerText()).includes("群山余晖"),"expand recent");
  await click(id("filmShowAll"));
  for(const width of [320,720,940,1240,390]){
    await page.setViewportSize({width,height:780});
    await page.waitForFunction(n=>Array.from(document.querySelectorAll("#watchRecentCards .filmResume"))
      .filter(b=>b.offsetWidth).length===n,width>=1240?3:2,{timeout:3400});
    check(await id("watchRecent").evaluate(n=>n.scrollWidth<=n.clientWidth+1 &&
      [...n.querySelectorAll(".filmResume:not([hidden]) .filmTime")].every(s=>s.scrollWidth<=s.clientWidth+1)),
      "overflow "+width);
  }
  async function play(card,label,seconds) {
    await click(card);
    await page.waitForFunction(t=>{
      const m=document.querySelector("#movie");
      return m?.readyState>=2 && m.currentTime>t+0.45 && !m.seeking && !m.paused;
    },seconds,{timeout:9500});
    const at=await id("movie").evaluate(m=>{m.pause();return m.currentTime;});
    check(at<seconds+3,"wrong resume "+at);
    const title=(await id("watchTitle").textContent())+(await id("episodeTitle").textContent());
    check(title.includes(label),"wrong target "+title);
    await click(id("backVideo"));
    check(await id("videos").isVisible() && await id("watchHistory").isHidden(),"back to gallery");
  }
  await play(recent.filter({hasText:"群山回响"}),"导演版",12);
  await play(recent.filter({hasText:"群山来信"}),"第 2 季 第 1 集",17);
  await click(id("openWatchHistory"));
  check(await log.locator(".filmResume").count()===12,"first page");
  await page.route("**/watch-history?*before=*",r=>r.abort(),{times:1});
  await click(id("watchMore"));
  await page.waitForFunction(()=>document.querySelector("#watchHistoryError").textContent.length>0,null,{timeout:4200});
  check(await log.locator(".filmResume").count()===12,"history lost on error");
  await click(id("watchMore"));
  await id("watchMore").waitFor({state:"hidden",timeout:4000});
  check(await log.locator(".filmResume").count()===16 && await log.getByText("群山来信",{exact:true}).count()===2,
    "history pages missing");
  check(await log.getByText("群山回响",{exact:true}).count()===2,"missing cuts");
  await play(log.locator("button").filter({hasText:"院线版"}),"院线版",22);
  check((await recent.first().innerText()).includes("院线版"),"new latest version");
  await click(page.locator("#profileMenu summary"));await click(id("logout"));
  check(!await log.locator("button").count() && !await recent.count(),"leaked session history");
  check(!errors.length,errors.join(","));
  return "resumeLogOK";
}
