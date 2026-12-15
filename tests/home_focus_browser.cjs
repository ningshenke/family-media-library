async page=>{
  page.setDefaultTimeout(5500);
  const failures=[];
  page.on("pageerror",e=>failures.push(e.message));
  const check=(ok,why)=>{if(!ok)throw Error(why);};
  const find=s=>page.locator(s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await idle();await find(s).click();await idle();};
  const size=async(width,height=844)=>{
    await page.setViewportSize({width,height});
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  };
  const login=async name=>{
    await find("#name").fill(name);await find("#password").fill(FIXTURE_PASSWORD);
    await click("#enter");await find(".resumeLayout summary").waitFor();
  };
  await size(390);
  await login("馆员");
  const main=find("#homeResume");
  const mode=async name=>{
    await click(".resumeLayout summary");
    await click('.resumeLayout [data-mode="'+name+'"]');
  };
  // The switcher sits over the cover on tall phones. Check the click
  // targets beneath it as well, including the tighter second-book layout.
  const checkCard=async(width,kind)=>{
    const issue=await page.evaluate(kind=>{
      const strip=document.getElementById("resumeStrip");
      const panel=document.querySelector(kind==="books"?"#lastReading":".spotlight");
      const top=strip.getBoundingClientRect(), frame=panel.getBoundingClientRect();
      if(Math.abs(top.top-frame.top)>1 || Math.abs(top.left-frame.left)>1 ||
          Math.abs(top.right-frame.right)>1)return "picker outside hero";
      const active=document.querySelector('#navigation [aria-current="page"]');
      if(active?.dataset.view!=="shelf")return "page changed";
      for(const icon of strip.querySelectorAll(".resumeJump:not([hidden])")){
        const work=document.getElementById(icon.getAttribute("aria-describedby"));
        if(!icon.querySelector("svg path") || !icon.getAttribute("aria-label") ||
           !work?.textContent || !icon.title.includes(work.textContent))return "unnamed shortcut";
      }
      for(const n of panel.querySelectorAll(".readingSwitch button,.homeSeriesTitle,.mediaInfo,.resumeAction,.resumeChoice,.mediaArt:not(.homePoster)")){
        if(!n.offsetWidth)continue;
        const r=n.getBoundingClientRect();
        if(r.top<top.bottom-1 || r.bottom>frame.bottom+1)return n.className+" overlaps picker or clipped";
        if(n.matches("button") && !n.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)))
          return "cannot tap "+n.className;
      }
    },kind);
    check(!issue,width+" "+kind+" "+issue);
  };
  for(const [width,height] of [[320,568],[390,844],[610,830]]){
    await size(width,height);
    for(const kind of ["books","videos","headset","music"]){
      await click('[data-jump="'+kind+'"]');
      await checkCard(width,kind);
      if(kind==="books"){
        const name=await find("#lastReading h2").innerText();
        await click('.readingSwitch [data-direction="right"]');
        check(await find("#lastReading h2").innerText()!==name,"next book did not change");
        await checkCard(width,kind);
        await click('.readingSwitch [data-direction="left"]');
      }
    }
  }
  for(const width of [320,360,375,376,390,430,446,500,620,719,721,760,960,1280]){
    await size(width);
    for(const menu of ["shelfOptions","bookActions"]){
      await click("#"+menu+" summary");
      await page.waitForFunction(name=>document.querySelector("#"+name+" > div").style.maxHeight,menu);
      const problem=await page.evaluate(name=>{
        const box=s=>document.querySelector(s).getBoundingClientRect();
        const title=box("#browseShelf"),actions=box("#collectionActions"),panel=box("#"+name+" > div");
        if(Math.abs(actions.y-title.y)>4 || actions.height>54 || title.right>actions.left+1)return "wrapped title";
        if(panel.left<0 || panel.right>innerWidth+1 || document.documentElement.scrollWidth>innerWidth+1)return "overflow";
        if(panel.top<0 || panel.bottom>innerHeight || panel.height<60)return "obscured";
        if(name==="shelfOptions"){
          const view=document.querySelector("#shelfView"),r=view.getBoundingClientRect();
          if(r.top<panel.top || r.bottom>panel.bottom || !view.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)))
            return "list toggle occluded";
        }
      },menu);
      check(!problem,width+" "+menu+" "+problem);
      await page.keyboard.press("Escape");
    }
  }
  await size(390);await click("#browseShelf");
  check(await find("#books .volume").count()===8 && await find("#shelfControls").isVisible(),"incomplete shelf");
  await click("#closeShelfSearch");
  await mode("single");await page.reload();
  await find("#homeResume.singleResume").waitFor();
  for(const width of [390,320,365,710,765,970,1366,390]){
    await size(width);
    if(width===970){
      check(!await find("#homeResume.singleResume").count(),"narrow mode changed wide mode");
      await mode("single");
    }
    for(const kind of ["videos","books","headset","music"]){
      if(await find(".resumePicker summary").isVisible())await click(".resumePicker summary");
      await click('[data-resume="'+kind+'"]');
      const expected=kind==="books"?"#lastReading":'.mediaResume[data-kind="'+kind+'"]';
      check(await main.locator(":is(#lastReading,.mediaResume):visible").count()===1 &&
        await main.locator(expected).isVisible(),"wrong focus "+width+" "+kind);
      if(width<=720)await checkCard(width,kind);
      check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),"scroll "+width);
    }
  }
  await size(844,390);
  check(await find(".resumeLayout summary").isHidden() && await find("#lastReading").isVisible(),"landscape");
  await size(390);await mode("compact");
  check(await find("#homeResume.quickResume").count()===1,"did not restore multi-card choice");
  await mode("single");await click("#profileMenu summary");await click("#memberSecurity");await click("#logout");
  await login("家人");
  check(await find('.resumeLayout [data-mode="single"]').getAttribute("aria-pressed")==="false" &&
    await find("#lastReading").isVisible() && await find(".mediaResume").isVisible(),"another member inherited mode");
  check(!failures.length,failures.join("\n"));
  return "focusedOK";
}
