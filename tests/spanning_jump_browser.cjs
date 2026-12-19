async page=>{
  const $=s=>page.locator(s);
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const press=async s=>{await idle();await $(s).click();await idle();};
  page.setDefaultTimeout(7000);
  await page.setViewportSize({width:390,height:784});
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await press("#enter");
  await press("#lastReading .primary");
  // Continue on the middle fragment on a second device.
  await page.evaluate(()=>turn(2));
  const ink="#text [data-reading-note]";
  check(await $(ink).textContent()==="风渡口🌙","middle run misaligned");
  await press(ink);
  check(await $("#noteQuote").textContent()==="062春风渡口🌙000","lost complete quote");
  await press("#cancelNote");
  await press("#toggleTools");
  await press("#pageNotes summary");
  await press("#pageNoteList .resultButton");
  check(await page.evaluate(()=>reading.page===1 && reading.offset===496),"wrong starting location");
  check(await $("#text .passageFocus").textContent()==="062春","incorrect focus");
  await $("#flowText .screenPart [data-reading-note]").nth(1).waitFor();
  const parts=await $("#flowText .screenPart [data-reading-note]").allTextContents();
  check(parts.slice(0,2).join("")==="风渡口🌙000","missing continuation after jump");
  await press("#toggleTools");await press("#pageNotes summary");
  await page.evaluate(()=>{window.confirm=message=>message.includes("删除这条笔记和高亮");});
  await $("#pageNoteList .noteRow").filter({hasText:"三页同步"}).getByRole("button",{name:"删除"}).click();
  await idle();
  check(!await $("#flowText .screenPart").first().locator("[data-reading-note]").count(),
    "deleted middle fragment still painted");
  return "spanJumpOK";
}
