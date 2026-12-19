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
    let full=0;
    page.on("request",req=>{
      const url=new URL(req.url());
      if(url.pathname.endsWith("/api/v1/books") && !url.searchParams.has("volume") && !url.searchParams.has("authors") &&
         !url.searchParams.has("only") && url.searchParams.get("view")!=="home")full++;
    });
    const start=Date.now();
    stage="open";await navigate();
    const openMs=Date.now()-start;
    check(await cards.count()===72 && await id("libraryCount").innerText()==="10000 部","first page");
    await page.setViewportSize({width:320,height:568});
    const bar=id("volumesTop"),field=bar.locator("input"),next=bar.locator("> button").last();
    const jump=async n=>{await field.fill(String(n));await click(bar.locator("form button"));};
    stage="retry";
    await page.route(u=>u.pathname.endsWith("/books") && u.searchParams.get("volume")==="1",r=>r.abort(),{times:1});
    await click(next);
    check(await field.inputValue()==="1" && (await id("status").innerText()).includes("失败"),"lost page");
    await click(next);
    check(await field.inputValue()==="2" && (await titles.first().innerText()).includes("000072"),"retry");
    stage="last";await jump(139);
    check(await cards.count()===64 && await next.isDisabled(),"last count");
    check(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth &&
      document.activeElement===document.getElementById("volumesTop")),"overflow or focus");
    const last=cards.filter({hasText:"009999"});
    await click(last.locator(".jacket"));await id("reader").waitFor({timeout:5000});
    check((await id("text").innerText()).includes("晚风吹过高山"),"wrong last title");
    await click(id("back"));await idle();
    check(await field.inputValue()==="139" && await last.count()===1,"lost last page");
    stage="order";
    await id("libraryOrder").selectOption("read");await idle();
    check((await titles.first().innerText()).includes("009999"),"latest reading");
    await id("libraryOrder").selectOption("author");await idle();
    check(await cards.count()===72,"author");
    await page.setViewportSize({width:844,height:390});
    stage="search race";
    let release;
    const delayed=new Promise(resolve=>{release=resolve;});
    await page.route(u=>u.searchParams.get("query")==="000061",async r=>{
      const answer=await r.fetch();await delayed;await r.fulfill({response:answer}).catch(()=>{});
    },{times:1});
    const pending=page.waitForRequest(r=>new URL(r.url()).searchParams.get("query")==="000061");
    await id("search").fill("000061");await pending;
    await find("晚风");release();
    check(await cards.count()===1 && await last.count()===1,"wrong hit");
    await click(page.locator('#libraryKinds [data-kind="comic"]'));
    check(!await cards.count() && (await id("books").innerText()).includes("找到了 1 部"),"filtered count");
    await click(id("books").getByRole("button",{name:"清除筛选并查看"}));
    check(await last.count()===1,"clear conditions");
    await find("");
    await click(page.locator('#libraryKinds [data-kind="reading"]'));
    check(await cards.count()===1 && await last.count()===1,"reading scope");
    await click(page.locator('#libraryKinds [data-kind="all"]'));
    check(full===0,"unexpected full catalogue request");
    stage="advanced";
    await page.setViewportSize({width:1240,height:820});
    await click(id("refineBooks"));
    await id("libraryAuthor").selectOption("École");
    await page.waitForFunction(()=>!document.getElementById("applyFilters").hasAttribute("aria-busy"));
    check((await id("applyFilters").innerText()).includes("2 部") && full===0,"advanced count");
    await click(id("cancelFilters"));
    stage="selection";
    await click(id("pickStart"));
    await click(page.locator(".pickTile").first());
    await click(next);await click(page.locator(".pickTile").first());
    check((await id("pickSummary").innerText()).includes("2 项"),"selection across pages");
    await click(id("pickAll"));
    check((await id("pickSummary").innerText()).includes("10000 项"),"select all");
    await click(id("pickCancel"));
    check(!errors.length,errors.join(","));
    return {volumesOK:true,openMs};
  }catch(e){
    throw Error(stage+": "+e.message+" / "+errors.join(",")+" / "+
      (await id("status").textContent())+" / "+(await id("libraryCount").textContent()));
  }
}
