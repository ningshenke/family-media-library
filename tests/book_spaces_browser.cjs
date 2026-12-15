async page=>{
  page.setDefaultTimeout(6000);
  const $=s=>page.locator(s);
  const check=(ok,why)=>{if(!ok)throw Error(why);};
  const errors=[],writes=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{
    if(r.method()!=="GET" && /\/(progress|reading-status|shelf|opened)$/.test(r.url()))writes.push(r.url());
  });
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await idle();await $(s).click();await idle();};
  const login=async user=>{
    await $("#name").fill(user);await $("#password").fill(FIXTURE_PASSWORD);
    await click("#enter");await $("#jumpShelf").waitFor();
  };
  const rows=$("#books .volume"),query=$("#search");
  const space=async (id,n)=>{
    await idle();
    check(await $("#bookSpaces").isVisible() && await $("#"+id).getAttribute("aria-pressed")==="true" &&
      await $("#navigation [aria-current=page]").getAttribute("data-view")==="library" &&
      await rows.count()===n,"unexpected "+id+" count "+await rows.count());
  };
  async function sizes(){
    for(const [width,height] of [[320,568],[340,740],[360,740],[375,667],[390,844],[415,860],[428,900],
                                [450,900],[480,900],[481,900],[550,920],[551,920],[568,320],[721,800],[1024,768],[1280,800],[390,844]]){
      await page.setViewportSize({width,height});
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      check(await page.evaluate(()=>{
        const tabs=document.querySelector("#bookSpaces").getBoundingClientRect();
        const actions=document.querySelector("#collectionActions").getBoundingClientRect();
        return document.documentElement.scrollWidth<=innerWidth+1 && tabs.right<=actions.left+1 &&
          Math.abs(tabs.y+tabs.height/2-actions.y-actions.height/2)<4 &&
          [...document.querySelectorAll("#bookSpaces button,#bookUploadEntry,#bookActions>summary,#pickMore,#collectionActions>#showNotes")].every(n=>{
            const r=n.getBoundingClientRect();
            return !r.width || (r.height>=38 && n.scrollWidth<=r.width+1 &&
              n.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)));
          });
      }),"unusable book header at "+width);
    }
  }
  await page.setViewportSize({width:390,height:844});
  await login("馆员");await click("#jumpShelf");await space("personalBooks",1);await sizes();
  await click('#shelfFilter [data-status="reading"]');
  await query.fill("待入架");await space("personalBooks",0);
  await click("#books .noWorks .primary");await space("sharedBooks",1);
  check(await query.inputValue()==="待入架" && !writes.length,"changed query or reading record");
  await click("#books .saveOnShelf");
  check(await $("#books .onMyShelf").isVisible() && writes.length===1,"missing shelf badge");
  await click("#personalBooks");await space("personalBooks",0);
  check(await query.inputValue()==="待入架" && await $('#shelfFilter [aria-pressed=true]').innerText()==="在读",
    "lost shelf filters");
  await click('#shelfFilter [data-status=""]');await space("personalBooks",1);
  await query.fill("");await click("#sharedBooks");await space("sharedBooks",26);
  await sizes();
  await click('#libraryKinds [data-kind="comic"]');await space("sharedBooks",1);
  await click("#books .saveOnShelf");await $("#readingMenu").waitFor();
  await page.keyboard.press("Escape");await $("#readingMenu").waitFor({state:"hidden"});
  check(writes.length===1,"dismissing choices added issues");
  await click("#books .saveOnShelf");await $("#readingMenu").getByText("挑选分话",{exact:true}).click();
  await click('#pickIssues [aria-label="第003话"]');await click("#pickIssues .primary");
  await click("#personalBooks");await space("personalBooks",3);
  await click("#sharedBooks");await space("sharedBooks",1);
  check(await $("#books .onMyShelf").getAttribute("title")==="部分已在书架","lost shared filter or wrong issue");
  await click('#libraryKinds [data-kind="all"]');
  const deep=rows.nth(15);
  await deep.evaluate(n=>n.scrollIntoView({block:"center"}));
  const pos=await deep.boundingBox();
  await deep.locator(".volumeName").click();await $("#text").waitFor();
  await click("#back");await space("sharedBooks",26);
  check(Math.abs((await deep.boundingBox()).y-pos.y)<5,"lost family book position");
  await click("#closeShelfSearch");
  check(await $("#jumpShelf").isVisible() && await $("#bookSpaces").isHidden(),"did not return home");
  await click("[data-view=library]");await space("sharedBooks",26);
  await click("#bookActions>summary");await click("#folderToggle");
  check(await $("#bookSpaces").isHidden(),"folder selection exposed book tabs");
  await click("#folderToggle");await space("sharedBooks",26);
  await click("#bookActions>summary");await click("#pickStart");
  check(await $("#bookSpaces").isHidden(),"picker exposed book tabs");
  await click("#pickCancel");await space("sharedBooks",26);
  await query.fill("旅途");await click("#findFamily");await $("#familyGroups button").first().waitFor();
  await click("#backFamilySearch");await space("sharedBooks",24);
  await page.setViewportSize({width:1100,height:780});
  await click("#profileMenu summary");await click("#logout");await login("家人");
  await click("[data-view=library]");await space("sharedBooks",26);
  check(!await query.inputValue() && !await $("#books .onMyShelf").count(),"shared account data");
  await click("#personalBooks");await space("personalBooks",0);
  check(await $("#books .firstPicks").isVisible() && !errors.length,errors.join(", "));
  return "spacesOK";
}
