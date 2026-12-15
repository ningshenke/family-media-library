async page=>{
  const $=selector=>page.locator(selector);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"),null,{timeout:7000});
  const click=async selector=>{await idle();await $(selector).click({timeout:5500});await idle();};
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const saved=()=>page.evaluate(()=>api("/books/"+reading.book.id));
  const jump=async page=>{
    await click("#openProgress");await click('[data-unit="page"]');
    await $(".journeyNumber").fill(String(page));await click(".journeyForm button");
  };
  await page.setViewportSize({width:390,height:844});
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await click("#enter");
  await click("#lastReading .primary");
  await click("#openTypeset");await click('[data-pane="turns"]');
  if(!await $("#scrollReading").isChecked())await click("#scrollReading");
  await click("#closeTypeset");
  const info=await saved(),chapter=info.toc[1];
  await page.setViewportSize({width:1100,height:2700});
  await click("#openTypeset");await click("#switchFocus");
  await $("#flowText").waitFor({timeout:4000});
  check(await $("#text").evaluate(n=>{
    const range=document.createRange();range.selectNodeContents(n);
    const gap=document.getElementById("flowJump").getBoundingClientRect().top-range.getBoundingClientRect().bottom;
    return gap>=0 && gap<64;
  }),"empty space between short articles in focus");
  await page.keyboard.press("Escape");await idle();
  await page.setViewportSize({width:390,height:844});
  await jump(info.pages);
  check((await $("#flowJump").textContent()).includes("全书末尾") && await $("#flowJump").isDisabled(),"end of novel");
  await jump(chapter.page);
  await $("#text").evaluate(n=>n.scrollIntoView({block:"end"}));
  await $("#flowText").waitFor({timeout:5000});
  check((await $("#flowText").textContent()).includes("渡月"),"upcoming title");
  await page.mouse.move(141,333);await page.mouse.wheel(0,1200);await page.waitForTimeout(850);await idle();
  const entered=await saved();
  check(entered.page===chapter.page && (await $("#openProgress").textContent()).includes("渡月"),"chapter did not switch");
  await click("#toggleTools");await click("#downloadBook");await click("#pickByPage");
  const pageNo=String(chapter.page+1);
  await $("#first").fill(pageNo);await $("#last").fill(pageNo);await click("#download");
  await $("#books").getByRole("button",{name:"离线阅读",exact:true}).click({timeout:9000});await idle();
  check((await $("#flowJump").textContent()).includes("下载范围末尾") &&
    await $("#flowJump").isDisabled() && !await $("#flowText").isVisible(),"partial download overflow");
  check((await $("#flowReturn").textContent()).includes("下载范围开头") &&
    await $("#flowReturn").isDisabled() && !await $("#flowPrevious").isVisible(),"partial download underflow");
  check(await page.evaluate(n=>current.plan.count===1 && activePage.number===n,chapter.page),"wrong offline page");
  return "boundariesOK";
}