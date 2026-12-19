async page=>{
  page.setDefaultTimeout(14000);
  const $=s=>page.locator(s);
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy],#books[aria-busy],#authorNames[aria-busy]"));
  const click=async s=>{await idle();await $(s).click();await idle();};
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const term=async value=>{await $("#authorTerm").fill(value);await idle();};
  const title=async value=>{
    check(await $("#books .volume").count()===1 && (await $("#books .volumeName").innerText()).includes(value),"work "+value);
  };
  const fit=async()=>check(await page.evaluate(()=>{
    const box=document.querySelector("#libraryAuthors");
    return box.scrollWidth<=box.clientWidth && box.scrollHeight<=box.clientHeight+1 &&
      document.querySelector("#authorNames").clientHeight>=44 && document.documentElement.scrollWidth<=innerWidth;
  }),"clipped controls");
  const errors=[];
  let full=0,menus=0,stage="login";
  page.on("pageerror",err=>errors.push(err.message));
  page.on("request",req=>{
    const url=new URL(req.url()),p=url.searchParams;
    if(!url.pathname.endsWith("/api/v1/books") || p.has("only"))return;
    if(p.has("facets")){if(p.get("facet")==="menu")menus++;}
    else if(!p.has("volume") && !p.has("preview"))full++;
  });
  try{
    await page.setViewportSize({width:320,height:568});
    await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);
    await click("#enter");await $("#shelfCount").waitFor();
    check(await page.evaluate(()=>shelfPreview.partial()),"missing preview");
    stage="preview menu";
    await click("#shelfOptions summary");
    check(await $("#shelfAuthor option").count()===1 && menus===1 && !full,"eager fetch");
    await click("#shelfAuthorLaunch");
    check(await $("#authorPage").innerText()==="1 / 250" && await $("#authorNames button").count()===40,"authors");
    await fit();
    stage="retry";
    await page.route(u=>u.searchParams.get("facet")==="author" && u.searchParams.get("facetPage")==="1",
      r=>r.abort(),{times:1});
    await click("#authorNext");
    check((await $("#authorSummary").innerText()).includes("失败"),"no error");
    await click("#authorNames button");
    check(await $("#authorPage").innerText()==="2 / 250","retry wrong page");
    await page.keyboard.press("Escape");
    await $("#shelfOptions[open]").waitFor();
    stage="group tabs";
    await click("#shelfGroupLaunch");
    await fit();
    await page.setViewportSize({width:640,height:320});await fit();
    check(await $("#authorPage").innerText()==="1 / 500","group count");
    await click("#authorNext");
    await page.setViewportSize({width:390,height:844});
    await term("不存在");
    check(await $("#authorNames button").count()===0 && await $("#authorPages").isHidden(),"stale results");
    await term("主题 ９９９９");
    check(await $("#authorNames button").count()===2,"same-name groups");
    await click('#facetKinds [value="tag"]');
    check(await $("#authorNames small").innerText()==="标签","wrong tag");
    await click('#facetKinds [value="series"]');
    check(await $("#authorNames small").innerText()==="系列","wrong series");
    stage="series from preview";
    await click("#authorNames button");await title("000061");
    check(await $("#shelfGroup").inputValue()==="series:主题 9999" && !full,"series filter");
    stage="combined filters";
    await click("#shelfOptions summary");await click("#shelfAuthorLaunch");
    await term("作者 9999");
    await click("#authorNames button");await title("000061");
    check(await $(".filterChip").count()===2,"chips");
    await click("#books .jacket");await $("#reader").waitFor();
    check((await $("#text").innerText()).includes("林间来信"),"wrong book");
    await click("#back");await title("000061");
    stage="failed filter";
    await page.route(u=>u.searchParams.has("volume") && u.searchParams.get("author")==="作者 42",r=>r.abort(),{times:1});
    await click("#shelfOptions summary");await click("#shelfAuthorLaunch");
    await term("作者 42");
    await click("#authorNames button:first-child");
    check(await $("#shelfAuthor").inputValue()==="作者 9999","rollback");
    await title("000061");
    await click("#shelfOptions summary");await click("#shelfAuthorLaunch");
    await click("#authorClear");
    check(await $(".filterChip").count()===1,"clear author");
    stage="legacy names";
    await page.route(u=>u.searchParams.get("facet")==="menu",r=>{
      const url=new URL(r.request().url());url.searchParams.delete("facet");
      return r.continue({url:url.href});
    },{times:1});
    await click("#shelfOptions summary");await click("#shelfGroupLaunch");
    await term("主 题9999");
    check(await $("#authorNames [aria-pressed=true] small").innerText()==="系列","selected series");
    await click('#facetKinds [value="tag"]');
    await click("#authorNames button");await title("009999");
    check(await $("#shelfGroup").inputValue()==="tag:主题 9999","tag filter");
    await click(".filterChip");
    check(await $("#books .volume").count()===72 && !full && !errors.length,"full="+full+" "+errors.join(","));
    return {facetsOK:true,menus,full};
  }catch(e){throw Error(stage+": "+e.message+" "+errors.join(","));}
}
