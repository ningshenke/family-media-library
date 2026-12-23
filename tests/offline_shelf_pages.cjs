async page=>{
  const base=new URL(page.url()).origin,errors=[];
  const $=s=>page.locator(s),check=(ok,msg)=>{if(!ok)throw Error(msg);};
  page.on("pageerror",e=>errors.push(e.message));
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy],#organizer[aria-busy]"));
  const click=async l=>{await idle();await l.click();await idle();};
  const press=s=>click($(s));
  const scope=$("#copyScope"),query=$("#localQuery"),cards=$("#books > .localBook"),jump=$("#shelfPage");
  const layout=value=>press('#localViews [data-layout="'+value+'"]');
  async function select(name){
    const value=await scope.evaluate((e,t)=>Array.from(e.options).find(o=>o.text.startsWith(t))?.value,name);
    check(value!==undefined,"scope "+name);
    await scope.selectOption(value);await idle();
  }
  async function count(n){
    check(await cards.count()===n,"wanted "+n+" cards, got "+await cards.count());
  }
  let stage="login";
  page.setDefaultTimeout(10500);
  try{
    await page.setViewportSize({width:390,height:844});
    await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);await press("#enter");
    await $("#collection").waitFor();await press("#moreViews");await press("#openOrganizer");
    await press('[data-space="folder"]');await click($(".orgFolder").filter({hasText:"旅行箱"}));
    await press("#orgGroup .orgDownload");
    stage="download";
    await $("#groupDownload[open]").getByRole("button",{name:"开始下载"}).click();
    await page.waitForFunction(()=>document.querySelector("#groupTask")?.hidden &&
      document.querySelector("#message")?.textContent.includes("分组下载完成"),null,{timeout:70000});
    await idle();
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    await page.evaluate(async()=>{
      const path="/me/organizer",data=await call(path);
      const group=data.groups.find(g=>g.name==="暂存").id;
      await call(path,"PUT",{owner,revision:data.revision,change:{op:"hideTag",group,hidden:true}});
    });
    stage="hidden sync";
    await page.reload();await scope.locator('option[value="hidden"]').waitFor({state:"attached"});await idle();
    await page.context().setOffline(true);await page.reload();await jump.waitFor();await idle();
    await $("#localOrder").selectOption("name");
    check(await jump.locator("option").count()===3 && await $("#shelfPrev").isDisabled(),"range count");
    stage="three pages";
    const titles=()=>cards.locator("h2").allTextContents();
    const seen=await titles();await count(24);
    await press("#shelfForward");await count(24);
    check(await jump.inputValue()==="1" && await jump.evaluate(el=>el.getBoundingClientRect().top<innerHeight/2),"footer navigation");
    seen.push(...await titles());
    await layout("grid");await layout("list");
    check(await jump.inputValue()==="1","layout changed range");
    await press("#shelfNext");await count(2);seen.push(...await titles());
    check(new Set(seen).size===50 && !seen.includes("青山02") && seen.includes("远行") &&
      await $("#shelfNext").isDisabled(),"missing, duplicated or hidden entry");
    await press("#shelfBack");check(await jump.inputValue()==="1","previous range");
    for(const [width,height] of [[320,568],[844,390],[390,844],[1200,800]]){
      await page.setViewportSize({width,height});
      for(const mode of ["details","grid","list"]){
        await layout(mode);
        check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
          ["shelfPager","shelfFoot"].every(k=>$(k).scrollWidth<=$(k).clientWidth+1)),mode+" overflow "+width);
      }
    }
    await page.setViewportSize({width:390,height:844});
    stage="refresh";
    await jump.selectOption("2");
    const last=cards.filter({hasText:"青山50"});
    await click(last.locator(".compactMore"));
    await page.evaluate(()=>renderShelf());
    check(await jump.inputValue()==="2" && await last.locator(".compactMore").evaluate(el=>
      el.getAttribute("aria-expanded")==="true" && el===document.activeElement),"lost focus or details");
    stage="track";
    await query.fill("珍藏");await count(3);
    check(!await jump.isVisible(),"pager shown for three");
    const playable=$("#books .mediaSet .compactOpen");
    check((await playable.getAttribute("aria-label")).includes("春雨"),"wrong track");
    await click(playable);
    await page.waitForFunction(()=>document.querySelector("#mediaNow audio")?.currentTime>.1);
    check(await $("#mediaNow").getByRole("heading",{name:"春雨",exact:true}).isVisible(),"played other track");
    await press("#mediaBack");await query.fill("青山02");await count(0);
    check(await $("#localEmpty").isVisible(),"missing empty state");
    await query.fill("");await press('#localTypes [data-type="book"]');
    await jump.selectOption("2");await count(1);
    stage="reader";
    await click(last.locator(".compactOpen"));
    await page.waitForFunction(()=>document.getElementById("reader").innerText.replace(/\s/g,"").includes("远望青山50"));
    check(await page.evaluate(()=>current.title==="青山50"),"wrong book identity");
    await press("#openChapters");await press("#leaveBook");await last.waitFor();await idle();
    check(await jump.inputValue()==="2","lost range after reading");
    await select("后半程");await count(24);
    check(await jump.inputValue()==="0","new folder kept old page");
    await press("#shelfNext");await count(2);
    await select("隐藏区");await count(1);
    check((await $("#books").innerText()).includes("青山02"),"hidden scope");
    await select("全部可见");await count(24);
    check(!errors.length,errors.join(" "));
    return "shelfPagesOK";
  }catch(e){throw Error(stage+" "+e.message+" "+errors.join(" ")+" "+e.stack.split("\n").slice(0,4));}
}
