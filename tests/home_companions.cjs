async page=>{
  page.setDefaultTimeout(6500);
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  const $=s=>page.locator(s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await idle();await $(s).click();await idle();};
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const titles=()=>$("#books .bookTitle").allTextContents();
  const extra=()=>$("#homeReading #otherReading button:visible strong").allTextContents();
  await page.setViewportSize({width:390,height:844});
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await click("#enter");
  await $("#lastReading .currentIssue").waitFor();
  const saved=()=>page.evaluate(()=>api("/me/home-layout"));
  const revision=(await saved()).revision;
  const second=$("#homeReading #otherReading button:visible").first();
  for(const width of [390,1366,1100,320,720,1366]){
    await page.setViewportSize({width,height:844});
    await page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));
    const names=await extra();
    check(names.length===(width>=1100?3:2) && names[0]==="青鸟" && !names.includes("冬日来信"),
      "pin, hidden or breakpoint at "+width+" "+names);
    check((await $("#lastReading h2").innerText()).includes("云海行舟"),"lost pinned comic");
    check(!(await titles()).some(n=>names.includes(n) || n==="云海行舟"),"duplicated in first row "+width);
    check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),"overflow "+width);
    if(width===390)check(await page.evaluate(()=>[...document.querySelectorAll("#books .volume")].every(
      n=>n.getBoundingClientRect().bottom<=document.getElementById("rail").getBoundingClientRect().top+1)),"covered second row");
  }
  const first=await titles();
  await click("#shelfNext");
  const rest=await titles(), all=[...first,...rest];
  check(all.length===11 && new Set(all).size===11 && rest.includes("青鸟"),"lost a shelved work");
  await click("#expandShelf");
  const full=await titles();
  check(full.length===12 && full[0]==="云海行舟" && full.includes("冬日来信"),"full shelf incomplete");
  await click("#expandShelf");await click("#shelfPrevious");
  await click("#browseShelf");
  check((await titles()).join()===full.join(),"preview reordered full shelf");
  await click('#navigation [data-view="shelf"]');
  await click("#profileMenu summary");await click("#deskHomeToggle");
  check(await $("#otherReading").isHidden(),"classic should not repeat shelved works");
  await click("#profileMenu summary");await click("#deskHomeToggle");
  check(await second.isVisible() && (await saved()).revision===revision,"layout change persisted as sorting");
  await click("#profileMenu summary");await click("#logout");
  check(await $("#otherReading").textContent()==="","signed out with private contents");
  check(!errors.length,errors.join(", "));
  return "companionsOK";
}
