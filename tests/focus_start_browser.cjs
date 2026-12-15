async page=>{
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const $=s=>page.locator(s);
  const check=(ok,why)=>{if(!ok)throw Error(why);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"),null,{timeout:7000});
  const click=async s=>{
    await idle();
    await (typeof s==="string"?$(s):s).click({timeout:5000});
    await idle();
  };
  const resize=(width,height)=>page.setViewportSize({width,height});
  const focus=()=>page.evaluate(()=>document.documentElement.dataset.readingFocus==="page");
  const prefs=async()=>{await click("#openTypeset");await click("[data-pane=turns]");};
  const resume=async()=>{
    await click("#lastReading .primary");
    await $("#text").waitFor({timeout:4500});
  };
  const login=async name=>{
    await $("#name").fill(name);
    await $("#password").fill(FIXTURE_PASSWORD);
    await click("#enter");
    await resume();
  };
  const logout=async()=>{
    await click("#profileMenu summary");await click("#memberSecurity");await click("#logout");
  };
  const cdp=await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:5});
  const tap=async(x=195,y=362)=>{
    await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x,y}]});
    await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
    await page.waitForTimeout(420);await idle();
  };
  const clear=async()=>check(await focus() && !await $("#readingDock").isVisible(),"expected only text");
  const markVisible=()=>page.waitForFunction(()=>{
    const mark=document.querySelector("#text .passageFocus,#text .focus")?.getClientRects()[0];
    const bar=document.querySelector("#focusBar").getBoundingClientRect();
    const dock=document.querySelector("#readingDock").getBoundingClientRect();
    return mark && mark.top>=bar.bottom && mark.bottom<=dock.top &&
      document.elementFromPoint(mark.x+2,mark.y+2)?.closest("#text");
  },null,{timeout:3000});
  const search=async term=>{
    await click("#focusSearch");await $("#queryText").fill(term);
    await click("#textQuery button");
    await $("#findStop").waitFor({state:"hidden",timeout:7000});
    await click($("#matches button").first());
    check(await focus(),"search left focus");
    await markVisible();
  };
  const stored=()=>page.evaluate(()=>api("/books/"+reading.book.id));
  const originalLine=async()=>{
    const point=await $("#text .resumePoint").first().boundingBox({timeout:4000});
    check(point && point.y>=0 && point.y<40,"saved line not at the top");
  };
  await resize(390,844);await login("馆员");
  const start=await stored();
  await prefs();
  check(!await $("#startInFocus").isChecked(),"new member should opt in");
  await click("#startInFocus");await click("#scrollReading");await click("#closeTypeset");
  check(!await focus(),"preference interrupted current page");
  await click("#back");await logout();await login("读者");
  check(!await focus() && !await $("#scrollReading").isChecked(),"other account inherited choices");
  await click("#back");await logout();await login("馆员");
  await clear();await originalLine();
  await tap();
  check(await $("#focusTitle").innerText()==="山海夜航","wrong focus title");
  await click("#focusBack");
  check(await $("#home").isVisible() && !await focus(),"direct back to home");
  await page.reload();await resume();await clear();await originalLine();
  check((await stored()).revision===start.revision,"open/back changed progress");

  // Put the neighbouring page under the thumb without committing a turn.
  await $("#text").evaluate(n=>n.scrollIntoView({block:"end"}));
  await $("#flowText").waitFor({timeout:4000});
  await $("#flowText").evaluate(n=>window.scrollBy(0,n.getBoundingClientRect().top-180));
  check(await page.evaluate(()=>document.elementFromPoint(195,362)?.closest("#flowText")),"preview target");
  await tap();check(await $("#focusBar").isVisible(),"tap on next preview");
  check((await stored()).revision===start.revision,"preview tap changed progress");
  await tap();await clear();await tap(339);
  check((await stored()).page===1,"preview edge did not advance the active article");
  await $("#flowPrevious").waitFor({timeout:4000});
  await $("#flowPrevious").evaluate(n=>window.scrollBy(0,n.getBoundingClientRect().bottom-520));
  check(await page.evaluate(()=>document.elementFromPoint(195,362)?.closest("#flowPrevious")),"previous target");
  await tap();check(await $("#focusBar").isVisible(),"tap on previous preview");
  await search("潮生");
  await resize(568,320);await markVisible();await click("#hideMatches");
  await search("第27行");
  await resize(320,568);await markVisible();await resize(390,844);await markVisible();
  await click("#hideMatches");await click("#exitReadingFocus");
  check(!await focus(),"explicit exit failed");
  await click("#toggleTools");await click("#downloadBook");await click("#download");
  const offline=$("#books").getByRole("button",{name:"离线阅读",exact:true});
  await offline.waitFor();await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await page.context().setOffline(true);
  try{
    await page.reload();await click(offline);await clear();await originalLine();
    await tap();await search("第4行");await click("#restoreSearch");
    await click("#focusBack");await click(offline);await clear();await originalLine();
    await tap();await prefs();await click("#startInFocus");await click("#closeTypeset");
    await click("#focusBack");await page.reload();await click(offline);
    check(!await focus() && await $("#openTypeset").isVisible(),"offline opt-out lost");
  }finally{await page.context().setOffline(false);}
  check(!errors.length,errors.join(","));
  return "focusStartOK";
}
