async page=>{
  page.setDefaultTimeout(14000);
  const $=s=>page.locator(s);
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy],#books[aria-busy]"));
  const click=async s=>{await idle();await (typeof s==="string"?$(s):s).click();await idle();};
  const menu=async open=>{
    if(await $("#shelfOptions").evaluate(n=>n.open)!==open)await click("#shelfOptions summary");
  };
  const choose=async (id,value)=>{await menu(true);await $(id).selectOption(value);await idle();};
  const jump=async n=>{
    await $("#volumesTop input").fill(String(n));await click("#volumesTop form button");
  };
  const rows=$("#books .volume"),names=$("#books .bookTitle");
  const first=async()=>names.first().innerText();
  const bounded=()=>page.evaluate(()=>library.length<=110 && shelfPreview.partial() &&
    document.documentElement.scrollWidth<=innerWidth && !document.getElementById("home").hidden);
  const fail=fn=>page.route(url=>url.pathname.endsWith("/books") && fn(url.searchParams),r=>r.abort(),{times:1});
  let full=0,list=0,covers=0,stage="login";
  const errors=[];
  page.on("pageerror",err=>errors.push(err.message));
  page.on("request",req=>{
    const url=new URL(req.url()),p=url.searchParams;
    if(!url.pathname.endsWith("/api/v1/books") || p.has("only") || p.has("facets"))return;
    if(p.get("shelfMode")==="list")list++;
    if(p.get("shelfMode")==="covers")covers++;
    if(!p.has("volume") && !p.has("preview"))full++;
  });
  try{
    await page.setViewportSize({width:390,height:844});
    await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);
    await click("#enter");await $("#shelfCount").waitFor();
    check(await bounded() && await $("#shelfCount").innerText()==="9999 部","initial shelf");
    const recent=await $("#lastReading").getAttribute("data-book");
    stage="cover sort";
    await choose("#shelfSort","title");await menu(false);
    check((await first()).endsWith("000000") && await bounded(),"title order "+await first());
    await click("#shelfPrevious");
    check((await names.last().innerText()).endsWith("009998"),"sorted last row");
    await click("#shelfNext");
    check((await first()).endsWith("000000"),"sorted wrap");
    await fail(p=>p.get("order")==="author");
    await choose("#shelfSort","author");
    check(await $("#shelfSort").inputValue()==="title" && (await first()).endsWith("000000"),"restore title");
    stage="list toggle";
    await fail(p=>p.get("shelfMode")==="list");
    await click("#shelfView");
    check(await $("#shelfDensity").inputValue()==="normal" && await $("#shelfPages").isVisible(),"failed list toggle");
    await menu(true);await click("#shelfView");
    check(await rows.count()===72 && await bounded() && await $("#volumesTop input").inputValue()==="1","list first");
    check(await $("#lastReading").getAttribute("data-book")===recent && !!recent,"recent disappeared");
    stage="page failure";
    await fail(p=>p.get("shelfMode")==="list" && p.get("preview")==="1");
    await click("#volumesTop > button:last-child");
    check(await $("#volumesTop input").inputValue()==="1" && (await first()).endsWith("000000"),"failed page");
    await click("#volumesTop > button:last-child");
    check((await first()).endsWith("000072") && await bounded(),"list second");
    await page.setViewportSize({width:320,height:568});
    await jump(139);
    check(await rows.count()===63 && (await names.last().innerText()).endsWith("009998") && await bounded(),"last page");
    stage="sort and read";
    await choose("#shelfSort","added");await menu(false);
    check(await $("#volumesTop input").inputValue()==="1","new sort did not reset");
    await jump(139);
    const tile=rows.filter({hasText:"000061"});
    await click(tile.locator(".bookTitle button"));await $("#reader").waitFor();
    check((await $("#text").innerText()).includes("林间来信"),"read work");
    await click("#back");await tile.waitFor();
    check(await $("#volumesTop input").inputValue()==="139" && await bounded(),"reader returned to wrong page");
    check(await tile.evaluate(el=>el.getBoundingClientRect().bottom>0 && el.getBoundingClientRect().top<innerHeight),"lost row");
    stage="search from list";
    await $("#familyQuery").fill("000090");await click("#findOnShelf");
    check(await rows.count()===1 && (await first()).endsWith("000090"),"partial search");
    await click("#closeShelfSearch");
    check(await rows.count()===72 && await bounded(),"return from search");
    stage="saved list";
    await page.reload();await $("#shelfCount").waitFor();await idle();
    check(await $("#books.compactShelf").isVisible() && await rows.count()===72 && await bounded(),"list after restart");
    await choose("#shelfSort","read");
    await choose("#shelfOrder","asc");
    check((await first()).endsWith("000005"),"oldest read first");
    await choose("#shelfSort","author");
    await menu(false);await menu(true);await click("#shelfView");
    check(await $("#shelfPages").isVisible() && await bounded(),"cover return");
    check(!errors.length && full===0 && list>=8 && covers>=4,"full="+full+" "+errors.join(","));
    const report={homeOrderOK:true,full,list,covers};
    // Earlier servers ignored the new mode and always returned gaps in
    // added order. Reusing those gaps would skip or misorder titles.
    stage="legacy fallback";
    await page.route(u=>u.pathname.endsWith("/books") && u.searchParams.has("shelfMode"),r=>{
      const url=new URL(r.request().url());url.searchParams.delete("shelfMode");
      return r.continue({url:url.href});
    },{times:1});
    await choose("#shelfSort","title");await menu(false);
    check(full===1 && !await page.evaluate(()=>shelfPreview.partial()) &&
      (await first()).endsWith("000000") && !errors.length,"mixed partial and legacy ordering");
    return {...report,legacyFull:full};
  }catch(e){throw Error(stage+": "+e.message+" "+errors.join(","));}
}
