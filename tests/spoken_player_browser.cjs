async page=>{
  page.setDefaultTimeout(6000);
  const id=n=>page.locator("#"+n), player=id("audioPlayer"),picker=id("chapterPicker");
  const audio=page.locator("#audioSurface audio"),input=picker.locator("input");
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async node=>{await idle();await node.click();await idle();};
  const check=(ok,hint)=>{if(!ok)throw Error(hint);};
  const errors=[];
  let grants=0;
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{if(/audiobooks\/[^/]+\/play$/.test(r.url()))grants++;});
  const at=t=>page.waitForFunction(s=>{
    const a=document.querySelector("#audioSurface audio");
    return a?.paused && !a.seeking && Math.abs(a.currentTime-s)<.15;
  },t);
  const section=mode=>page.locator("#listenSwitch [data-mode="+mode+"]");
  await page.setViewportSize({width:390,height:844});
  await id("name").fill("馆员");await id("password").fill(FIXTURE_PASSWORD);
  await click(id("enter"));await click(page.locator("#navigation > .listenNav"));
  await click(section("audioBooks"));await click(id("soundRecent").locator("button").first());
  await page.waitForFunction(()=>document.querySelector("#audioSurface audio")?.paused===false);
  await click(id("audioToggle"));
  const paused=await audio.evaluate(a=>{a.dataset.held="yes";return a.currentTime;});
  check(paused>=9 && paused<15 && await id("audioJump").isHidden(),"resume");
  await click(id("musicForward"));await at(paused+15);
  await click(id("musicBack"));await at(paused);
  await click(id("listenChapters"));
  const rows=picker.locator(".chapterPickRows button");
  check(await rows.count()===50 && await picker.locator("[aria-current]").getAttribute("data-at")==="2","current chapter");
  await click(picker.getByRole("button",{name:"下一组"}));
  check(await rows.count()===5,"last group");
  await input.fill("没有这章");await input.press("Enter");
  check(await rows.count()===0 && await picker.isVisible(),"absent chapter");
  await input.fill("第0");await input.press("Enter");
  check(await picker.isVisible(),"ambiguous title");
  await input.fill("归途");
  check(await rows.count()===1 && await rows.first().getAttribute("data-at")==="54","name match");
  await click(picker.getByRole("button",{name:"当前播放"}));
  check(await rows.count()===50 && await picker.locator("[aria-current]").isVisible(),"locate");
  await page.keyboard.press("Escape");
  check(await picker.isHidden() && await player.isVisible(),"nested escape");
  await at(paused);await click(id("audioClose"));
  for(const [width,height] of [[320,568],[390,844],[568,320],[844,390],[1280,800]]){
    await page.setViewportSize({width,height});
    check(await id("miniPlayer").evaluate(el=>el.scrollWidth<=el.clientWidth+1 &&
      [...el.querySelectorAll("button")].every(b=>{
        const r=b.getBoundingClientRect();
        return r.left>=0 && r.width>=34 && r.right<=innerWidth+1 &&
          document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)?.closest("button")===b;
      })),"mini targets "+width);
    await click(id("miniExpand"));
    check(await player.evaluate(p=>{
      const outer=p.getBoundingClientRect();
      return p.scrollWidth<=p.clientWidth+1 && ["musicBack","musicForward","audioToggle","listenChapters","audioOptions","audioStop"].every(id=>{
        const b=document.getElementById(id),r=b.getBoundingClientRect();
        return r.top>=outer.top && r.bottom<=outer.bottom+1 && b.scrollWidth<=b.clientWidth+1 &&
          r.left>=outer.left && r.right<=outer.right+1;
      });
    }),"player layout "+width);
    await click(id("audioClose"));await click(id("miniQueue"));
    check(await picker.isVisible() && await player.isHidden() && await picker.evaluate(el=>{
      const r=el.querySelector(".chapterPickRows").getBoundingClientRect();
      return r.height>=44 && el.scrollHeight<=el.clientHeight+1 && r.bottom<=innerHeight;
    }),"picker layout "+width);
    await click(picker.getByRole("button",{name:"关闭目录"}));
  }
  await at(paused);
  check(grants===1 && await audio.evaluate(a=>a.dataset.held==="yes"),"catalog restarted player");
  await click(id("miniQueue"));await input.fill("５５");await input.press("Enter");
  await page.waitForFunction(()=>{
    const a=document.querySelector("#audioSurface audio");
    return a && !a.paused && a.getAttribute("aria-label").includes("第055章");
  });
  await click(id("miniToggle"));await click(id("miniExpand"));
  await click(id("audioOptions"));
  await id("audioJump").locator("input").fill("0:12");
  await click(id("audioJump").locator("button"));await at(12);
  await id("audioVolume").fill("57");
  check(await audio.evaluate(a=>Math.abs(a.volume-.57)<.001),"volume");
  await click(id("listenChapters"));
  check(await rows.count()===5 && await picker.locator("[aria-current]").getAttribute("data-at")==="54","reopen at last chapter");
  await click(picker.locator("[aria-current]"));await at(12);
  await click(id("audioStop"));
  check(grants===1 && !await rows.count() && !await audio.count() && !errors.length,errors.join(",") || "release");
  return "spokenPlayerOK";
}