async page=>{
  const base=new URL(page.url()).origin,id=s=>page.locator("#"+s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async el=>{await idle();await el.click({timeout:5500});await idle();};
  const press=s=>click(id(s));
  const check=(v,msg)=>{if(!v)throw Error(msg);};
  const ready=()=>page.waitForFunction(()=>document.getElementById("titlePicker")?.open &&
    !document.getElementById("titlePicker").hasAttribute("aria-busy"),null,{timeout:7000});
  const find=async q=>{await id("titleQuery").fill(q);await ready();};
  const results=id("titleResults").locator("button"),last="合成藏书 009999";
  const errors=[],unbounded=[];
  let stage="login",checking=false;
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",req=>{
    const u=new URL(req.url());
    if(checking && ["/api/v1/books","/api/v1/me/notebook/books"].includes(u.pathname) &&
      !u.searchParams.has("pick") && !u.searchParams.has("only") && u.searchParams.get("view")!=="home")
      unbounded.push(u.pathname);
  });
  try{
    await page.setViewportSize({width:390,height:844});
    await id("name").fill("sample");await id("password").fill(FIXTURE_PASSWORD);
    await press("enter");await id("collection").waitFor();await idle();
    stage="notebook";
    checking=true;
    const start=Date.now();
    await press("showNotes");
    const openNotes=Date.now()-start;
    check(await id("noteBook").locator("option").count()===41,"full list mounted");
    await click(id("personalNotes").locator(".entryBook"));
    check(await id("reviewExcerpt").innerText()==="最后一本的书评","selected row outside first page");
    await press("noteScope");await press("noteTitleOpen");await ready();
    check((await id("titleMatches").textContent()).includes("9999 本") && await results.count()===40,"first batch");
    for(const [width,height] of [[320,568],[844,390],[1250,820]]){
      await page.setViewportSize({width,height});
      check(await page.evaluate(()=>{
        const d=document.getElementById("titlePicker");
        return d.scrollWidth<=d.clientWidth && d.scrollHeight<=d.clientHeight+1 &&
          document.getElementById("titleResults").clientHeight>=96 &&
          document.getElementById("titleNav").getBoundingClientRect().bottom<=innerHeight;
      }),"overflow "+width);
    }
    stage="jump";
    await id("titleNumber").fill("250");
    await click(id("titleNav").getByRole("button",{name:"跳转"}));await ready();
    check(await results.count()===39 && (await results.last().innerText()).includes(last),"last page");
    await press("titlePrev");await ready();
    check(await results.count()===40,"previous page");
    await press("titleNext");await ready();
    await press("titleAll");
    await id("noteSpace").selectOption({label:"文件夹 · 随身"});await idle();
    await press("noteTitleOpen");await ready();
    check((await id("titleMatches").textContent()).includes("80 本"),"folder");
    await find("000072");
    check(!await results.count(),"hidden item");
    await find("私人副本");
    check(!await results.count(),"someone else's copy");
    stage="retry";
    await page.route(url=>url.pathname==="/api/v1/me/notebook/books" &&
      url.searchParams.get("q")==="晚风",route=>route.abort(),{times:1});
    await find("晚风");await press("titleRetry");await ready();
    check(await results.count()===1,"retry");
    stage="stale search";
    let release,hit;
    const gate=new Promise(resolve=>{release=resolve;});
    const first=new Promise(resolve=>{hit=resolve;});
    await page.route(url=>url.searchParams.get("q")==="合成",async route=>{
      const response=await route.fetch();hit();await gate;
      await route.fulfill({response}).catch(()=>{});
    },{times:1});
    await id("titleQuery").fill("合成");
    await first;
    await find("Ｅ́ＣＯＬＥ 远方 长篇");
    release();
    check(await results.count()===1 && (await results.innerText()).includes(last),"late result");
    await click(results.first());
    check(await id("reviewExcerpt").innerText()==="最后一本的书评","wrong review");
    const book=await id("noteBook").inputValue();
    check(!!book && (await id("noteTitleOpen").textContent()).includes(last),"lost selection");
    stage="scope changed elsewhere";
    await press("noteTitleOpen");await ready();
    await page.evaluate(async book=>{
      const path="/me/organizer";
      const {owner,revision}=await api(path+"?page=0");
      await api(path,"PUT",{owner,revision,change:{op:"hide",files:[{id:book,kind:"books"}],hidden:true}});
    },book);
    await id("titleQuery").fill("晚风");
    await id("titlePicker").waitFor({state:"hidden",timeout:6000});await idle();
    check(!await id("bookReview").isVisible() && !(await id("noteBook").textContent()).includes(last) &&
      !await id("titleResults").textContent(),"stale group leaked");
    await page.evaluate(async book=>{
      const path="/me/organizer";
      const {owner,revision}=await api(path+"?page=0");
      await api(path,"PUT",{owner,revision,change:{op:"hide",files:[{id:book,kind:"books"}],hidden:false}});
    },book);
    stage="download";
    await page.setViewportSize({width:390,height:844});
    await page.goto(base+"/offline/");await idle();
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    const timer=Date.now();
    await press("catalog");
    const catalog=Date.now()-timer;
    check(await id("catalogBook").locator("option").count()===40,"download list mounted");
    await press("pickBook");await ready();
    await find("000072");check(!await results.count(),"hidden download");
    await find("长篇 远方 晚风");
    check(await results.count()===1 && (await results.innerText()).includes(last),"metadata");
    await click(results.first());
    check((await id("chosenDownload").innerText())===last && await id("catalogBook").inputValue()===book,"selection");
    await press("chooseBack");
    await page.goto(base+"/offline/?book="+book);await idle();
    check(await id("catalogBook").inputValue()===book,"direct selection lost");
    await press("download");
    const open=id("books").getByRole("button",{name:"打开《"+last+"》",exact:true});
    await open.waitFor({timeout:9000});
    await page.context().setOffline(true);await page.reload();await idle();
    await click(open);await id("reader").waitFor({timeout:6000});
    check((await id("reader").textContent()).includes("晚风吹过高山"),"downloaded content");
    check(!errors.length && !unbounded.length,errors.concat(unbounded).join(", "));
    return {pickerOK:true,openNotes,catalog};
  }catch(e){
    const error=await page.evaluate(()=>["notice","message","titleMatches","noteCount"].map(k=>
      document.getElementById(k)?.textContent.slice(0,90)).join(" ")).catch(()=>"");
    throw Error(stage+" "+error+" "+errors.join(", ").slice(0,100)+" "+e.message.slice(0,330));
  }finally{await page.context().setOffline(false);}
}
