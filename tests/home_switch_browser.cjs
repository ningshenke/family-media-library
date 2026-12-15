async page=>{
  const $=s=>page.locator(s);
  const check=(ok,why)=>{if(!ok)throw Error(why);};
  const errors=[],writes=[],grants=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{
    if(r.url().endsWith("/music/queue/play"))grants.push(r.url());
    if(r.method()!=="GET" && /\/(progress|home-layout|play|player|listen)(\?|$)/.test(r.url()))writes.push(r.method());
  });
  await page.setViewportSize({width:390,height:844});
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await idle();await $(s).click({timeout:5000});await idle();};
  const tab=kind=>'[data-resume="'+kind+'"]';
  const strip=$("#resumeStrip"),selector=".resumePicker summary";
  const switchTo=async kind=>{
    if(await $(selector).isVisible())await click(selector);
    await click(tab(kind));
    check(!await $(".resumePicker[open]").count(),"picker left open");
  };
  const history=()=>page.evaluate(async()=>JSON.stringify(await Promise.all([
    api("/me/home-layout"),api("/home?extended=true&works=true&chapters=true")
  ])));
  async function selected(kind){
    const current=strip.locator('[data-resume][aria-pressed=true]');
    check(await current.count()===1 && await current.getAttribute("data-resume")===kind,"wrong selection "+kind);
    const main=kind==="books"?"#homeReading":"#watchShelf";
    check(await $("#homeResume > :first-child").evaluate((n,id)=>n.matches(id),main),"wrong first panel");
    if(kind!=="books")check(await $('.spotlight [data-kind="'+kind+'"]').isVisible(),"wrong media "+kind);
    else check(!await $(".spotlight").count(),"reading did not lead");
  }
  const cdp=await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:5});
  const touch=(type,x,y)=>cdp.send("Input.dispatchTouchEvent",{type,touchPoints:x==null?[]:[{x,y}]});
  async function swipe(selector,dir){
    const r=await $(selector).boundingBox();
    for(let i=0;i<=6;i++)await touch(i?"touchMove":"touchStart",r.x+r.width*(.5+dir*(3-i)*.09),r.y+r.height*.45);
    await touch("touchEnd");await idle();
  }
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await click("#enter");
  await strip.waitFor({timeout:6000});await selected("music");
  const before=await history();
  await page.emulateMedia({colorScheme:"dark"});
  await swipe("#watchShelfCards .spotlight",1);await selected("headset");
  check(await $("#lastReading .nearbyIssues button").first().evaluate(b=>{
    const light=css=>css.match(/\d+/g).slice(0,3).reduce((sum,n,i)=>{
      const v=n/255;
      return sum+[.2126,.7152,.0722][i]*(v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
    },0);
    return (light(getComputedStyle(b).color)+.05) /
      (light(getComputedStyle(b.closest("#lastReading")).backgroundColor)+.05) >=4.5;
  }),"low contrast on previous issue in dark mode");
  await page.emulateMedia({colorScheme:"light"});
  await swipe(".resumeKinds",1);await selected("books");
  await swipe("#lastReading",1);await selected("books");
  check((await $("#lastReading h2").innerText()).includes("青鸟"),"book swipe displaced by category swipe");
  await $(selector).press("ArrowDown");
  check(await $(tab("books")).evaluate(n=>n===document.activeElement) &&
    (await $(tab("books")+" small").innerText())==="青鸟","stale menu after reading swipe");
  await page.keyboard.press("ArrowDown");
  check(await $(tab("videos")).evaluate(n=>n===document.activeElement),"no keyboard choice");
  await selected("books");
  await page.keyboard.press("Escape");
  await $(selector).press("ArrowRight");await selected("videos");
  check(await $(selector).evaluate(b=>b===document.activeElement),"lost focus after keyboard switch");
  await click("#watchShelfCards .spotlight .resumeChoice");
  await $("#filmWork").waitFor();await page.keyboard.press("Escape");await selected("videos");
  await click(".recentListLink");await $("#recentActivity").waitFor();await page.keyboard.press("Escape");
  check(await $(".recentListLink").evaluate(b=>b===document.activeElement),"history did not return focus");
  // Moving the history link between the cover and the desktop heading
  // must keep both keyboard focus and the chosen work.
  for(const width of [1120,390]){
    await page.setViewportSize({width,height:844});
    await page.waitForFunction(()=>matchMedia("(max-width:720px)").matches===
      !!document.querySelector(".resumePicker"));
    check(await $(".recentListLink").evaluate(b=>document.activeElement===b &&
      (innerWidth>720?b===b.parentElement.firstElementChild:b===b.parentElement.lastElementChild)),
      "history lost focus or order at "+width);
    await selected("videos");
    if(width>900){
      const current=$('#navigation [data-view="shelf"][aria-current="page"]');
      for(const scheme of ["dark","light"]){
        await page.emulateMedia({colorScheme:scheme});
        await current.hover();
        check(await current.evaluate(n=>{
          const style=getComputedStyle(n);
          const light=css=>css.match(/\d+/g).slice(0,3).reduce((sum,channel,i)=>{
            const v=channel/255;
            return sum+[.2126,.7152,.0722][i]*(v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
          },0);
          const fg=light(style.color),bg=light(style.backgroundColor);
          return n.matches(":hover") && (Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05)>=4.5;
        }),"current page unreadable on hover in "+scheme);
      }
    }
  }
  for(const [width,height] of [[320,568],[380,710],[568,320],[844,390],[1120,800],[390,844]]){
    await page.setViewportSize({width,height});
    if(width<=720){
      for(const kind of ["music","headset","videos","books"]){
        await click('[data-jump="'+kind+'"]');
        await selected(kind);
        check(await $(".resumeJump:visible").count()===3 && !await $(".resumePicker[open]").count(),
          "direct switch lost neighbours or opened a menu");
        check(await $(selector).evaluate(n=>n===document.activeElement),"direct switch lost focus");
      }
    }
    for(const kind of ["music","headset","videos","books"]){
      await switchTo(kind);await selected(kind);
      if(width<=720)await click(selector);
      check(await strip.evaluate(s=>{
        const rail=document.getElementById("rail").getBoundingClientRect();
        return document.documentElement.scrollWidth<=innerWidth && s.scrollWidth<=s.clientWidth+1 &&
          [...s.querySelectorAll(".resumeKinds button:not([hidden]),.resumePicker summary,.resumeLayout:not([hidden]) summary,.recentListLink")].every(b=>{
            const r=b.getBoundingClientRect();
            return r.width>=43 && r.height>=40 && r.left>=0 && r.right<=innerWidth+1 &&
              (innerWidth>900 || r.bottom<=rail.top) && b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
          });
      }),"unreachable switch "+kind+" at "+width);
      if(width<=720){
        await page.keyboard.press("Escape");
        check(await $(selector).evaluate(n=>document.activeElement===n && !n.parentElement.open),"no focus on close");
      }
    }
  }
  check((await $("#lastReading h2").innerText()).includes("青鸟"),"selected book lost");
  await click("#jumpShelf");
  check(await $("#collectionTitle").evaluate(t=>document.activeElement===t && t.getBoundingClientRect().top>=0 &&
    t.getBoundingClientRect().bottom<document.getElementById("rail").getBoundingClientRect().top),"failed to reach shelf");
  await page.evaluate(()=>scrollTo(0,0));await idle();
  check(before===await history() && !writes.length,"switch wrote progress or layout");
  await page.reload();await strip.waitFor();await selected("music");
  await click(".spotlight .mediaResume");await $("#audioPlayer").waitFor();
  await page.waitForFunction(()=>{const a=document.querySelector("#audioSurface audio");return a && !a.paused && a.currentTime>9;});
  const audio=await $("#audioSurface audio").elementHandle();
  const start=await audio.evaluate(a=>a.currentTime);
  await click("#audioClose");await $("#miniPlayer").waitFor();
  await switchTo("videos");await switchTo("books");await switchTo("music");
  await selected("music");
  check((await $(".spotlight .resumeAction").innerText()).includes("打开播放器"),"live queue action lost");
  await click(".spotlight .resumeAction");await $("#audioPlayer").waitFor();
  check(grants.length===1 && await audio.evaluate((a,t)=>a.isConnected && !a.paused && a.currentTime>t,start),"queue restarted");
  await click("#audioClose");await click("#miniStop");await click("#profileMenu summary");await click("#memberSecurity");await click("#logout");
  await $("#enter").waitFor();
  check(!await strip.count() && !await $("#watchShelfCards").innerText() && !await $(".recentListLink").count(),"stale user on sign-out");
  await $("#name").fill("家人");await $("#password").fill(FIXTURE_PASSWORD);await click("#enter");
  await $("#arrivals").waitFor();await idle();
  check(await strip.isHidden() && await $("#watchShelf").isHidden() && await $("#lastReading").isHidden(),
    "second member inherited history");
  check(!errors.length,errors.join(", "));
  return {switchOK:true};
}
