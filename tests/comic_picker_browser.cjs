async page=>{
  const $=s=>page.locator(s);
  const check=(pass,why)=>{if(!pass)throw Error(why);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async locator=>{await idle();await locator.click({timeout:5000});await idle();};
  const pop=$("#stripPageDialog");
  const button=name=>pop.getByRole("button",{name,exact:true});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.setViewportSize({width:320,height:568});
  await page.waitForFunction(()=>!document.getElementById("enter").disabled);
  await $("#name").fill("家人");await $("#password").fill(FIXTURE_PASSWORD);
  await click($("#enter"));
  await click($("#lastReading").getByRole("button",{name:"继续阅读",exact:true}));
  await $("#comicSurface img").waitFor({timeout:6500});
  const saved=()=>page.evaluate(async()=> {
    const {page,revision}=await api("/books/"+reading.book.id);
    return [page,revision].join();
  });
  check(await saved()==="14,1","expected stored page 15");
  await click($("#comicSeek"));
  check(await pop.locator("[aria-current=page]").innerText()==="15","missing current page");
  for(const [width,height] of [[320,568],[568,320],[1280,800],[390,844]]){
    await page.setViewportSize({width,height});
    check(await pop.evaluate(p=>{
      const rect=p.getBoundingClientRect();
      return p.scrollWidth<=p.clientWidth && [...p.querySelectorAll(".pagePickerGrid button")].every(b=>{
        const r=b.getBoundingClientRect();
        return r.top>=rect.top && r.bottom<=rect.bottom && r.width>=38 && r.height>=38 &&
          b===document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
      });
    }),"unreachable page targets "+width);
  }
  await click(button("下一组页码"));
  check(await button("下一组页码").isDisabled() &&
    (await pop.locator(".pagePickerGrid button").allTextContents()).join()==="25,26,27,28,29","tail group");
  await click($("#pagePickerHere"));await click(button("上一组页码"));
  check(await button("上一组页码").isDisabled() && await button("第 1 页").isVisible(),"first group");
  await page.keyboard.press("Escape");
  check(await saved()==="14,1" && !await pop.isVisible(),"browsing created history");
  await click($("#comicSeek"));
  await $("#stripNumber").fill("1e1");await $("#stripNumber").press("Enter");
  check(await $("#stripPageError").isVisible() && await saved()==="14,1","non-integer notation accepted");
  await click(button("下一组页码"));await click(button("第 29 页"));
  check(await saved()==="28,2","wrong single-page commit");
  await click($("#readStrip"));
  await page.waitForFunction(()=>document.querySelector("#stripRange").value==="29");
  await click($("#stripCount"));
  await click(button("上一组页码"));await click(button("第 18 页"));
  await page.waitForFunction(()=>document.querySelector("#stripRange").value==="18");
  await click($("#stripBack"));
  check(!errors.length,errors.join(" / "));
  return "pagePickerOK";
}
