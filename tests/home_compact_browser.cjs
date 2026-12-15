async page=>{
  page.setDefaultTimeout(7000);
  const $=s=>page.locator(s);
  const check=(ok,why)=>{if(!ok)throw Error(why);};
  const errors=[],writes=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{
    if(r.method()!=="GET" && /\/(progress|home-layout|play|player|listen|shelf|opened)(\?|$)/.test(r.url()))writes.push(r.url());
  });
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await idle();await $(s).click();await idle();};
  const toggle=".resumeLayout summary";
  const switchTo=async kind=>{
    if(await $(".resumePicker summary").isVisible())await click(".resumePicker summary");
    await click('[data-resume="'+kind+'"]');
  };
  const compact=async()=>await $("#homeResume.quickResume").count()===1;
  const setMode=async mode=>{
    await click(toggle);
    await click('.resumeLayout [data-mode="'+mode+'"]');
    check(await $(toggle).evaluate(n=>n===document.activeElement && !n.parentElement.open),"layout focus");
  };
  const size=async (width,height)=>{
    await page.setViewportSize({width,height});
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  };
  await size(390,844);
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);
  await click("#enter");await $(toggle).waitFor();
  check(await compact() && await $(".quickRead").isVisible(),"phone default");
  const top=async()=>(await $(".collectionHeading").boundingBox()).y;
  const small=await top();
  await setMode("full");
  check(await top()-small>135 && await $("#lastReading .primary").isVisible(),"no space saved or full controls lost");
  await page.reload();await $(toggle).waitFor();
  check(!await compact(),"lost full preference");
  await setMode("compact");
  await size(1366,890);
  check(!await compact(),"phone affected desktop");
  await setMode("compact");
  for(const [width,height] of [[320,568],[390,844],[600,920],[768,960],[960,800],[1120,800],[1366,890],[390,844]]){
    await size(width,height);
    check(await compact(),"wrong mode "+width);
    for(const kind of ["headset","videos","books","music"]){
      await switchTo(kind);
      const problem=await page.evaluate(()=>{
        const active=document.querySelector("#homeResume");
        if(document.documentElement.scrollWidth>innerWidth+1)return "page scrolls sideways";
        const items=[...active.querySelectorAll(".resumeLine,.quickRead")].filter(n=>n.offsetWidth);
        if(items.length!==3)return "tile count "+items.length;
        const boxes=items.map(n=>n.getBoundingClientRect());
        for(const [i,b] of boxes.entries()){
          if(b.width<75 || b.height<80 || b.right>innerWidth+1 ||
             b.bottom>document.querySelector(".collectionHeading").getBoundingClientRect().top)return "tile "+i+" clipped";
          if(i && b.left<boxes[i-1].right-1)return "overlap";
          const art=document.elementFromPoint(b.left+b.width*.35,b.top+34);
          if(!items[i].contains(art))return "art not clickable "+i;
        }
        for(const n of document.querySelectorAll("#resumeStrip button,#resumeStrip summary,.resumeVideoRow .resumeChoice")){
          if(!n.offsetWidth)continue;
          const r=n.getBoundingClientRect();
          if(r.width<42 || r.height<40 || !n.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)))
            return "missed "+n.outerHTML.slice(0,80);
        }
      });
      check(!problem,width+" "+kind+" "+problem);
    }
  }
  await size(844,390);
  check(await $(toggle).isHidden() && await $("#lastReading .primary").isVisible(),"landscape no dual view");
  await size(390,844);
  await click(".resumeVideoRow .resumeChoice");await $("#filmWork").waitFor();
  await page.keyboard.press("Escape");await $("#filmWork").waitFor({state:"hidden"});
  check(writes.length===0,"display or details wrote progress");
  await click(".quickRead");await $("#pdfScroll canvas").first().waitFor();
  check(await $("#comicIssue").evaluate(b=>b.value)==="2","wrong issue");
  await click("#back");await $(toggle).waitFor();
  await switchTo("books");
  await click('.resumeLine[data-kind="videos"]');
  await page.waitForFunction(()=>{const m=document.querySelector("#movie");return !m.paused && m.currentTime>7 && m.currentTime<11;});
  await click("#backVideo");await $(toggle).waitFor();
  await switchTo("music");
  await click('.resumeLine[data-kind="headset"]');
  await page.waitForFunction(()=>{const a=document.querySelector("#audioSurface audio");return a && !a.paused && a.currentTime>11 && a.currentTime<15;});
  await click("#audioClose");await $("#miniPlayer").waitFor();
  await switchTo("videos");
  const audio=await $("#audioSurface audio").elementHandle();
  await setMode("full");await setMode("compact");
  const status=$('.resumeLine[data-kind="headset"] .mediaContext');
  check(await status.isVisible() && (await status.innerText()).includes("正在播放"),"missing live status");
  await click('.resumeLine[data-kind="headset"]');await $("#audioPlayer").waitFor();
  check(await audio.evaluate(a=>a.isConnected && !a.paused && a.currentTime>11),"audio replaced");
  await click("#audioClose");await click("#miniStop");
  const restored=$('.resumeLine[data-kind="headset"]:not(.inPlayer) .mediaContext');
  await restored.waitFor();
  check((await restored.innerText()).includes("第二章"),"audiobook chapter missing after stop");
  check(!errors.length,errors.join("\n"));
  return "compactOK";
}
