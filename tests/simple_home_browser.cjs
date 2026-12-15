async page=>{
  page.setDefaultTimeout(8000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const $=s=>page.locator(s);
  const check=(ok,why)=>{if(!ok)throw Error(why);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await idle();await $(s).click();await idle();};
  const names=()=>$("#books .bookTitle").allTextContents();
  const login=async name=>{
    await $("#name").fill(name);
    await $("#password").fill(FIXTURE_PASSWORD);
    await click("#enter");await $("#collection").waitFor();
    if(name==="馆员")await $("#lastReading").waitFor();
  };
  const more="#bookActions summary";
  const expectStyle=async style=>{
    await click("#moreViews");
    check(await $('[data-home-style="'+style+'"]').getAttribute("aria-pressed")==="true","expected "+style);
  };
  const size=async(width,height=844)=>{
    await page.setViewportSize({width,height});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),"overflow "+width);
  };
  await size(390);await login("馆员");
  await $("#lastReading .currentIssue").waitFor();
  const first=await names();
  check(first.length===6 && !first.includes("云海行舟"),"unexpected preview "+first);
  check(await $("#shelfCount").innerText()==="12 部","count lost the featured series");
  check(await page.evaluate(()=>{
    const cards=[...document.querySelectorAll("#books .volume")].map(c=>c.getBoundingClientRect());
    return new Set(cards.map(c=>c.y)).size===2 &&
      cards.every(c=>c.bottom<=document.querySelector("#rail").getBoundingClientRect().top+1);
  }),"two complete rows");
  check(!await $("#homeIssues").isVisible(),"initially expanded");
  await click(".currentIssue");await $("#homeIssues .homeJump input").fill("23");
  await click(".currentIssue");check(await $("#homeIssues").isHidden(),"failed to fold");
  await click(".currentIssue");
  check(await $("#homeIssues .homeJump input").inputValue()==="23","typed issue lost");
  await click(".currentIssue");
  await click("#shelfNext");
  const next=await names();
  check(next.length===5 && new Set([...first,...next]).size===11,"duplicate or skipped work");
  await size(320,660);
  check((await names()).includes(next[0]),"lost first visible work on narrow phone");
  await size(390);check((await names()).join()===next.join(),"page changed on rotation");
  await click("#expandShelf");
  const full=await names();
  check(full[0]==="云海行舟" && full.slice(1).join()===[...first,...next].join(),"full order lost");
  await click("#expandShelf");await click("#shelfPrevious");
  check((await names()).join()===first.join(),"first page changed");
  await $("#books .jacket").first().click({button:"right"});
  await $("#bookPanel").waitFor();await click("#closeBookPanel");
  await click(more);await click("#bookUploadEntry");await $("#libraryUploader").waitFor();
  await click("#closeUploader");check(await $(more).evaluate(n=>n===document.activeElement),"upload focus");
  await click(more);await click("#pickMore");await $("#pickCancel").waitFor();
  await click("#pickCancel");await $("#lastReading").waitFor();
  await click("#browseShelf");
  check((await names()).join()===full.join(),"browse omitted work");
  await click('#navigation [data-view="shelf"]');
  await size(1366,900);check(await $("#bookUploadEntry").isVisible(),"desktop upload missing");
  await size(390);
  await expectStyle("simple");await click('[data-home-style="classic"]');await click("#closeMember");
  check(await $("#bookUploadEntry").isVisible() && await $("#homeIssues").isVisible(),"classic not restored");
  await page.reload();await $("#lastReading .currentIssue").waitFor();
  await expectStyle("classic");await click("#logout");await login("家人");
  await expectStyle("simple");
  check(await $("#lastReading").isHidden(),"other member's book visible");
  await click("#logout");await login("馆员");await expectStyle("classic");
  await click('[data-home-style="simple"]');await click("#closeMember");
  check((await names()).join()===first.join(),"unexpected books on sign in");
  check(!errors.length,errors.join(", "));
  return "simpleOK";
}