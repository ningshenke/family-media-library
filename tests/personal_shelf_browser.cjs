async page=>{
  const $=s=>page.locator(s);
  const check=(ok,why)=>{if(!ok)throw Error(why);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await idle();await $(s).click({timeout:5000});await idle();};
  const login=async user=>{
    await $("#name").fill(user);await $("#password").fill(FIXTURE_PASSWORD);
    await click("#enter");await $("#jumpShelf").waitFor({timeout:4500});
  };
  const rows=$("#books .volume");
  const checkShelf=async count=>{
    await idle();
    check(await $("#home").isHidden() && await $("#arrivals").isHidden() &&
      await $("#jumpShelf").isHidden() && await $("#closeShelfSearch").isVisible() &&
      await $("#search").isVisible() && await rows.count()===count,
      "shelf expected "+count+" got "+await rows.count());
  };
  await page.setViewportSize({width:390,height:844});
  await login("馆员");
  check(!await $("#resumeStrip:visible").count() && await rows.count()===6 && !(await rows.allInnerTexts()).join().includes("旅途手记 23"),
    "expected two rows without a repeated lead");
  const pct=await $("#lastReading .homeProgress span").first().innerText();
  check(pct==="<1%","incorrect early reading progress");
  check(await page.evaluate(()=>[0,0.007,0.2752,0.999,1].map(personalShelf.percent).join()==="0%,<1%,28%,99%,100%"),
    "rounded progress implied completion");
  await click("#jumpShelf");await checkShelf(24);
  check(await rows.filter({hasText:"旅途手记 23"}).locator(".volumeStat").innerText()===pct,
    "inconsistent early reading progress");
  check(await $("#collectionTitle").evaluate(n=>document.activeElement===n),"unwanted keyboard focus");
  for(const [width,height] of [[320,568],[390,844],[568,320],[1280,800],[390,844]]){
    await page.setViewportSize({width,height});
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    check(await page.evaluate(()=>{
      const nodes=["closeShelfSearch","search","findFamily","profileMenu"].map(id=>document.getElementById(id).getBoundingClientRect());
      return nodes[1].width>=90 && nodes.every((r,i)=>r.left>=0 && r.right<=innerWidth+1 &&
        r.height>=38 && (!i || nodes[i-1].right<=r.left+1)) && document.documentElement.scrollWidth<=innerWidth+1;
    }),"search overflow at "+width);
    check(await rows.evaluateAll(cards=>cards.every(card=>{
      const box=s=>card.querySelector(s).getBoundingClientRect();
      const cover=box(".jacket"),menu=box(".volumeMenu"),title=box(".volumeName"),resume=box(".bookPlace");
      return menu.top>=cover.bottom && menu.top>=title.bottom-4 && menu.right<=innerWidth &&
        menu.width>=40 && menu.height>=40 && menu.left>=resume.right-1 && resume.height>=40;
    })),"menu obstructs reading at "+width);
  }
  await click('#shelfFilter [data-status="reading"]');await checkShelf(1);
  await click('#shelfFilter [data-status=""]');await checkShelf(24);
  await page.keyboard.press("Control+k");
  check(await $("#search").evaluate(n=>n===document.activeElement),"search shortcut not scoped");
  await $("#search").fill("待入架");await checkShelf(0);
  await click("#findFamily");
  await $("#familyGroups").getByText("待入架",{exact:true}).first().waitFor({timeout:5500});
  await click("#backFamilySearch");await checkShelf(0);
  check(await $("#search").inputValue()==="待入架","missing search after widening");
  await $("#search").fill("");
  await click("#shelfView");await checkShelf(24);
  check(await $("#books.compactShelf").count(),"list switch");
  await click("#shelfView");
  const deep=rows.nth(15);
  await deep.evaluate(n=>n.scrollIntoView({block:"center"}));
  const pos=await deep.boundingBox(),name=await deep.locator(".bookTitle").innerText();
  check(await $("#search").evaluate(n=>n.getBoundingClientRect().top>=0),"search scrolled off");
  await deep.locator(".volumeName").click();await idle();
  await $("#text").waitFor({timeout:6000});
  check((await $("#text").innerText()).includes(name) && (await $("#back").innerText()).includes("书架"),"wrong book");
  if(await $("#nextScreen").isHidden())await click("#moreReading");
  await click("#nextScreen");
  await click("#back");await checkShelf(24);
  const after=await deep.boundingBox();
  check(Math.abs(pos.y-after.y)<4,"lost cover on return "+JSON.stringify({pos,after}));
  await click("#pickMore");await click("#pickCancel");await checkShelf(24);
  await click("#pickMore");
  await $("#search").fill("待入架");
  await click("#books .pickTile");
  await click("#pickApply");await checkShelf(25);
  await click('#shelfFilter [data-status="reading"]');
  await checkShelf(2);
  await page.keyboard.press("Escape");await idle();
  check(await $("#home").isVisible() && await $("#jumpShelf").evaluate(n=>n===document.activeElement) &&
    await $("#shelfCount").innerText()==="25 部","home not restored");
  await click("#jumpShelf");
  await $("#search").fill("手记 18");
  await page.setViewportSize({width:1200,height:800});
  await click("#profileMenu summary");await click("#logout");
  await login("家人");await click("#jumpShelf");await checkShelf(0);
  check(!await $("#search").inputValue() && await $("#books .firstPicks").isVisible(),"other member inherited shelf");
  await click("#closeShelfSearch");
  check(await $("#jumpShelf").isVisible() && await $("#search").isHidden() &&
    await $("#books .startShelf").isVisible(),"no history member lost the home shortcut");
  check(!errors.length,errors.join(", "));
  return "shelfDeskOK";
}