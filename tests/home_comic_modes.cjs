async page=>{
  const $=s=>page.locator(s);
  const check=(ok,why)=>{if(!ok)throw Error(why);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await idle();await $(s).click({timeout:5000});await idle();};
  const settings="#lastReading .issueSettings",mode="#readingMenu .readingAlternate";
  const options=async name=>{
    await click(settings);
    check(await $(mode).innerText()===name,"Wrong alternate mode");
  };
  const single=async()=>{
    await click(mode);
    await page.waitForFunction(()=>document.querySelector("#comicSurface img")?.naturalWidth>0,null,{timeout:6000});
    check((await $("#comicIssue").innerText()).includes("006") && (await $("#position").innerText()).startsWith("2 / "),
      "Switched to another chapter or page");
    await click("#back");
  };
  if(await $("#account").isVisible()){
    await page.setViewportSize({width:390,height:844});
    await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);
    await click("#enter");await options("切到单页");
    return "optionsOpen";
  }
  await click(mode);
  check((await $("#status").innerText()).includes("另一客户端") &&
    await $("#reader").isHidden() && await $("#strip").isHidden() && await $("#readingMenu").isHidden(),
    "Old choice overwrote the newer device position");
  await options("切到单页");
  await single();
  await options("切到连读");
  await click(mode);
  await page.waitForFunction(()=>document.querySelector('#stripPages img[data-issue="6"][data-page="2"]')?.naturalWidth>0,
    null,{timeout:7000});
  check((await $("#stripCount").innerText()).startsWith("2 / "),"Continuous mode lost the page");
  await click("#stripBack");
  await options("切到单页");
  await single();
  return "comicModeOK";
}
