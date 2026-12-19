async page=>{
  const $=s=>page.locator(s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await idle();await $(s).click();await idle();};
  const size=(width,height)=>page.setViewportSize({width,height});
  const check=(ok,...why)=>{if(!ok)throw Error(JSON.stringify(why));};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(6500);
  await size(390,844);
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await click("#enter");
  await click("#lastReading .primary");await idle();
  const options=async()=>{await click("#openTypeset");await click('[data-pane="turns"]');};
  const toggle=async()=>{await options();await click("#joinChapters");await click("#closeTypeset");};
  if(!await $("#joinChapters").isChecked())await toggle();
  await click("#openProgress");await click('[data-unit="page"]');
  await $(".journeyNumber").fill("1");await click(".journeyForm button");
  await $("#flowText .screenPart").nth(1).waitFor();
  for(const s of ["#toggleTools","#downloadBook","#pickByPage"])await click(s);
  await $("#first").fill("1");await $("#last").fill("2");await click("#download");
  const local=$("#books").getByRole("button",{name:"离线阅读",exact:true});
  await local.waitFor();await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await page.context().setOffline(true);
  try{
    await page.reload();await local.click();await idle();
    const parts=$("#flowText .screenPart");
    await parts.first().waitFor();
    await page.keyboard.press("PageDown");await idle();await page.waitForTimeout(300);
    check(await parts.count()===1 && (await parts.first().textContent()).startsWith("第2章") &&
      await page.evaluate(()=>activePage.number===0) && await $("#nextScreen").isDisabled(),"went past download");
  }finally{await page.context().setOffline(false);}
  check(!errors.length,errors);
  return "joinedOK";
}
