async page=>{
  const id=name=>page.locator("#"+name);
  const check=(ok,reason)=>{if(!ok)throw Error(reason);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy") &&
    !document.getElementById("books").hasAttribute("aria-busy"),null,{timeout:10000});
  const click=async target=>{await idle();await target.click({timeout:6000});await idle();};
  const navigate=()=>click(page.locator('#navigation [data-view="library"]'));
  const find=async text=>{await id("search").fill(text);await idle();};
  const errors=[],cards=page.locator("#books .volume"),titles=page.locator("#books .volumeName");
  page.on("pageerror",e=>errors.push(e.message));
  let stage="login";
  try{
    await page.setViewportSize({width:1240,height:820});
    await id("name").fill("sample");await id("password").fill(FIXTURE_PASSWORD);
    await click(id("enter"));await id("collection").waitFor();await idle();
    const dialog=id("bookFilters"), authors=id("libraryAuthors"), apply=id("applyFilters");
    const options=id("authorNames").locator("button");
    const countReady=()=>page.waitForFunction(()=>!document.getElementById("applyFilters").hasAttribute("aria-busy"));
    const namesReady=()=>page.waitForFunction(()=>!document.getElementById("authorNames").hasAttribute("aria-busy"));
    const title=async label=>click(id("authorNames").getByRole("button",{name:label,exact:true}));
    const filter=async (key,value)=>click(page.locator('#filterChoices button[name="'+key+'"][value="'+value+'"]'));
    const author=async()=>{
      await click(id("authorLaunch"));await namesReady();
    };
    const choose=async term=>{
      await author();await id("authorTerm").fill(term);await namesReady();await title(term);await countReady();
    };
    const expect=async n=>{
      await countReady();
      check((await apply.innerText())==="查看 "+n+" 部作品","expected "+n+" / "+await apply.innerText());
    };
    const full=[];
    let count=0;
    page.on("request",req=>{
      const u=new URL(req.url());
      if(!u.pathname.endsWith("/api/v1/books"))return;
      if(!["volume","authors","only"].some(k=>u.searchParams.has(k)))full.push(u.search);
      if(u.searchParams.has("inspect"))count++;
    });
    stage="open";await navigate();
    await page.setViewportSize({width:320,height:568});
    await click(id("refineBooks"));await author();
    check(await options.count()===40 && (await id("authorSummary").innerText()).includes("9841"),"first names");
    check(await page.evaluate(()=>document.getElementById("libraryAuthors").scrollWidth<=innerWidth &&
      document.getElementById("authorNext").getBoundingClientRect().bottom<=innerHeight),"phone overflow");
    const name1=await options.first().innerText();
    await click(id("authorNext"));await namesReady();
    check(await options.first().innerText()!==name1 && await id("authorPage").innerText()==="2 / 247","page 2");
    await click(id("authorPrev"));await namesReady();
    check(await options.first().innerText()===name1,"previous page");
    await page.setViewportSize({width:640,height:320});
    check(await page.evaluate(()=>document.getElementById("authorNames").clientHeight>=44 &&
      document.getElementById("authorNext").getBoundingClientRect().bottom<=innerHeight),"landscape overflow");
    stage="failed search";
    const term=id("authorTerm");
    await page.route(u=>u.searchParams.has("authors") && u.searchParams.get("query")==="9999",r=>r.abort(),{times:1});
    await term.fill("9999");await namesReady();
    await title("重新加载");await namesReady();
    check(await options.count()===1,"retry");
    await term.fill("隐身作者");await namesReady();
    check(await options.count()===0,"hidden name");
    stage="stale names";
    let release;
    const delayed=new Promise(resolve=>{release=resolve;});
    await page.route(u=>u.searchParams.has("authors") && u.searchParams.get("query")==="画师",async r=>{
      const answer=await r.fetch();await delayed;await r.fulfill({response:answer}).catch(()=>{});
    },{times:1});
    const started=page.waitForRequest(r=>new URL(r.url()).searchParams.get("query")==="画师");
    await term.fill("画师");await started;
    await term.fill("作者 ９９９９");await namesReady();release();
    await title("作者 9999");await expect(1);
    await click(apply);
    check(await cards.count()===1 && (await titles.first().innerText()).includes("009999"),"author outside first page");
    await click(cards.first().locator(".jacket"));await id("reader").waitFor();
    await click(id("back"));
    check(await cards.count()===1 && (await id("appliedFilters").innerText()).includes("作者 9999"),"return from reader");
    stage="retry count";
    await page.setViewportSize({width:1240,height:820});
    await click(id("refineBooks"));await choose("河岸");await expect(160);
    await page.route(u=>u.searchParams.get("member")==="on" && u.searchParams.has("inspect"),r=>r.abort(),{times:1});
    await filter("member","on");await countReady();
    check(await apply.isDisabled(),"failed preview enabled apply");
    await click(id("filterHint").getByRole("button",{name:"重试"}));await expect(99);
    await filter("status","finished");await expect(2);
    await filter("status","reading");await filter("status","want");await expect(1);
    await filter("member","off");await countReady();
    check(await apply.isDisabled(),"off-shelf wanted count");
    await filter("member","on");await filter("status","");await expect(99);
    await click(apply);
    check(await cards.count()===72,"filtered page one");
    await click(id("volumesTop").locator("> button").last());
    check(await cards.count()===27,"filtered page two");
    stage="cancel";
    await click(id("refineBooks"));await click(id("resetFilters"));await countReady();
    await author();await page.keyboard.press("Escape");await authors.waitFor({state:"hidden"});
    check(await dialog.isVisible(),"lost filter dialog");
    await click(id("cancelFilters"));
    check(await cards.count()===27 && await id("volumesTop").locator("input").inputValue()==="2","cancel lost page");
    await click(id("appliedFilters").locator(".clearConditions"));
    await find("000061");await click(id("refineBooks"));await filter("member","on");await countReady();
    check(await apply.isDisabled() && (await id("filterHint").innerText()).includes("1 部"),"hint count");
    await click(id("filterKeyword"));await expect(100);
    await click(id("resetFilters"));await choose("画师甲");await filter("member","on");await expect(1);
    await click(apply);
    check(await cards.count()===1 && await page.locator("#books .quickGrid button").count()===2,"series count and matching issues");
    check(!full.length && count>=10,"unexpected requests "+JSON.stringify(full));
    check(!errors.length,errors.join(","));
    return {filtersOK:true,count,full:full.length};
  }catch(e){
    throw Error(stage+": "+e.message+" / "+errors.join(",")+" / "+
      (await id("status").textContent())+" / "+(await id("libraryCount").textContent()));
  }
}
