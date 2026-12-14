async page=>{
  page.setDefaultTimeout(7000);
  const el=s=>page.locator(s), field=el("#familyQuery"), scope=el("#mediaScope");
  const check=(ok,why)=>{if(!ok)throw Error(why);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async selector=>{await idle();await el(selector).click();await idle();};
  const view=name=>click('#navigation [data-view="'+name+'"]');
  const tab=name=>click('#soundTabs [data-pane="'+name+'"]');
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const submit=async term=>{
    await idle();await field.fill(term);await field.press("Enter");await idle();
  };
  const results=async (term,kind)=>{
    await el('#familyGroups [data-kind="'+kind+'"]').waitFor();
    check(await field.inputValue()===term && (await el("#familyHeading").innerText()).includes(term),"lost word "+term);
  };
  const layout=async name=>{
    for(const width of [320,390,760,1280,390]){
      await page.setViewportSize({width,height:660});
      check(await page.evaluate(()=>{
        const search=document.getElementById("familyQuery").getBoundingClientRect();
        const toggle=document.getElementById("mediaScope").getBoundingClientRect();
        return search.width>100 && search.right<=toggle.left+1 && toggle.width>=44 && toggle.height>=40 &&
          toggle.right<=innerWidth && document.documentElement.scrollWidth<=innerWidth+1 &&
          [...document.querySelectorAll('main input[type="search"]')].filter(i=>i.getClientRects().length).length===1;
      }),name+" search layout "+width);
    }
  };
  await el("#name").fill("馆员");await el("#password").fill(FIXTURE_PASSWORD);await click("#enter");
  await view("videos");await layout("film");
  await click('[data-filter="series"]');
  await field.fill("来信");
  check(await el("#filmCount").innerText()==="1 部","live filter");
  await click("#mediaScope");await results("来信","videos");await layout("results");
  check(await el("#familyGroups [data-kind=books]").isVisible() &&
    await el("#familyGroups [data-kind=music]").isVisible(),"mixed results");
  await submit("灯下客");await results("灯下客","books");
  await click("#backFamilySearch");
  check(await field.inputValue()==="来信" && await el('[data-filter="series"][aria-pressed=true]').isVisible(),
    "return changed film filter");
  await field.press("Escape");
  check(await field.inputValue()==="","escape did not clear");
  await click("#mediaScope");
  check(await scope.innerText()==="搜片库" && await el("#videos").isVisible(),"empty scope switch");
  await submit("来信");await results("来信","videos");
  await field.fill("S02E02");await click("#mediaScope");
  check(await field.inputValue()==="S02E02" && await el("#filmCount").innerText()==="1 部","narrow to episode");
  await view("music");await layout("music");
  check(await field.inputValue()==="","film filter leaked");
  await page.setViewportSize({width:320,height:500});
  const before=await page.evaluate(()=>{window.scrollTo(0,220);return window.scrollY;});
  await page.keyboard.press("Control+k");
  check(before>100 && await field.evaluate(n=>document.activeElement===n),"keyboard search");
  await field.fill("来信");await click("#mediaScope");await results("来信","music");
  await click("#backFamilySearch");
  check(await field.inputValue()==="" && Math.abs((await page.evaluate(()=>window.scrollY))-before)<3,
    "return should restore scroll and submitted filter");
  await submit("潮声");
  check(await el("#audioList .soundTile").count()===1 && (await el("#audioList").innerText()).includes("港湾"),"song to album");
  await tab("artists");await submit("来信");await click("#mediaScope");await results("来信","music");
  check(await scope.innerText()==="搜艺人","artist scope");
  await submit("群山");await results("群山","videos");await el("#familyQuery").press("Escape");await idle();
  check(await field.inputValue()==="来信" && await el('#soundTabs [data-pane="artists"][aria-pressed=true]').isVisible(),"artist restore");
  await tab("albums");check(await field.inputValue()==="潮声","lost album term");
  await click("#mediaScope");await results("潮声","music");
  await field.fill("山雀");await click("#mediaScope");
  check(await field.inputValue()==="山雀" && (await el("#audioList").innerText()).includes("清晨"),"narrow to other album");
  await tab("queue");check(await scope.isHidden(),"queue advertised unsupported filter");
  await submit("来信");await results("来信","books");await click("#backFamilySearch");
  check(await el('#soundTabs [data-pane="queue"][aria-pressed=true]').isVisible(),"lost queue");
  await click("#moreViews");await view("audioBooks");await layout("audiobook");
  await submit("古城记");await click("#mediaScope");await results("古城记","audiobooks");
  await field.fill("天边");await click("#mediaScope");
  check(await el("#audioList .soundTile").count()===1 && (await el("#audioList").innerText()).includes("天边的云"),"audiobook scope");
  await click("#mediaScope");await results("天边","audiobooks");
  await view("library");await view("shelf");
  check(await scope.isHidden() && await field.inputValue()==="","scope leaked to home");
  check(!errors.length,errors.join(","));
  return {mediaLookupOK:true};
}
