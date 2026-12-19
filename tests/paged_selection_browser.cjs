async page=>{
  page.setDefaultTimeout(14000);
  const $=s=>page.locator(s);
  const check=(ok,why)=>{if(!ok)throw Error(why);};
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy],#books[aria-busy],.chosenList[aria-busy]"));
  const click=async s=>{await idle();await (typeof s==="string"?$(s):s).click();await idle();};
  const search=async term=>{await $("#search").fill(term);await idle();};
  const count=async n=>check((await $("#pickSummary").innerText()).startsWith("已选 "+n+" 项"),"count "+n+" "+await $("#pickSummary").innerText());
  const menu=async s=>{if(!await $(s).isVisible())await click("#bookActions summary");await click(s);};
  const errors=[];
  let full=0,pages=0,commits=0,reviews=0,stage="login";
  page.on("pageerror",error=>errors.push(error.message));
  page.on("request",req=>{
    const url=new URL(req.url()),p=url.searchParams;
    if(url.pathname.endsWith("/api/v1/books") && !p.has("only") && !p.has("preview")){
      if(p.get("picking")==="1")pages++;
      else if(!p.has("volume") && !p.has("facets"))full++;
    }
    if(url.pathname.endsWith("/browse/commit"))commits++;
    if(url.pathname.endsWith("/browse/review"))reviews++;
  });
  try {
    await page.setViewportSize({width:390,height:844});
    await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);
    await click("#enter");await click("#jumpShelf");
    stage="selection";
    await menu("#pickStart");
    check(await page.evaluate(()=>library.length<100),"loaded whole library");
    await click($(".pickTile").first());
    await click("#volumesTop > button:last-child");
    await click($(".pickTile").first());
    await count(2);
    check(!await $(".otherCount").count(),"different page counted as other filter");
    await click("#pickAll");await count(10001);
    stage="review";
    const dialog=$("#chosenBooks"), rows=dialog.locator("label"), field=dialog.getByRole("searchbox");
    await page.route("**/api/v1/library/browse/review",r=>r.abort(),{times:1});
    await click("#pickReview");
    await click("#chosenBooks .loadVolumes");
    check(await rows.count()===60,"first review page");
    await click("#chosenBooks .loadVolumes");
    check(await rows.count()===120,"second review page");
    await field.fill("000061");await idle();
    check(await rows.count()===1 && (await rows.innerText()).includes("000061"),"review outside loaded pages");
    await click(rows.first());await page.keyboard.press("Escape");await count(10001);
    await search("000090");await count(10001);
    check((await $(".otherCount").innerText()).includes("10000"),"other scope");
    await click("#pickReview");
    await click(dialog.getByRole("button",{name:"其他结果"}));
    await click(dialog.getByRole("button",{name:"取消勾选"}));
    await click(dialog.getByRole("button",{name:"确定"}));await count(1);
    await search("000061");await click("#pickAll");await count(2);
    stage="concurrent edit";
    await page.evaluate(async()=>{
      window.confirm=()=>true;
      const b=library.find(row=>row.title.endsWith("000061"));
      await api("/books/"+b.id+"/shelf","PUT",{on:false});
    });
    await click("#pickApply");
    check(await $("#pickApply").isDisabled() && (await $("#status").textContent()).includes("重新选择"),"stale draft allowed");
    await click("#pickCancel");await search("000090");
    check(await $("#books .volume").count()===1,"failed commit removed other book");
    await search("");
    stage="comic picker";
    await menu("#pickMore");
    await search("第9话");await click("#pickAll");await count(1);
    await search("第12话");await click("#pickAll");await count(2);
    await click("#pickReview");
    await field.fill("第 ９ 话");await idle();
    check(await rows.count()===1 && (await rows.innerText()).includes("第9话"),"comic search");
    await click(rows.first());await click(dialog.getByRole("button",{name:"确定"}));
    await count(1);
    await page.route("**/api/v1/library/browse/commit",r=>r.abort(),{times:1});
    await click("#pickApply");await count(1);
    await click("#pickApply");
    check(await $("#pickBar").isHidden() && await $("#personalBooks").getAttribute("aria-pressed")==="true","picker return");
    await search("第12话");
    check(await $("#books .volume").count()===1,"missing selected issue");
    await search("第9话");
    check(!await $("#books .volume").count(),"unexpected issue selected");
    check(!full && commits===3 && !errors.length,"full "+full+" commits "+commits+" errors "+errors.join(","));
    return {selectionPagesOK:true,full,pages,commits,reviews};
  }catch(error){
    throw Error(stage+" / "+error.message+" / "+errors.join(",")+" / "+await $("#status").textContent());
  }
}
