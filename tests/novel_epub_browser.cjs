async page=>{
  const $=selector=>page.locator(selector);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  async function click(selector){await $(selector).click();await idle();}
  function check(ok,message){if(!ok)throw Error(message);}
  const checkpoint=()=>page.evaluate(()=>api("/books/"+reading.book.id));
  const range=$(".journeyChapterRange");
  await page.setViewportSize({width:390,height:844});
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await click("#enter");
  await $("#lastReading .currentChapter").waitFor({timeout:5500});
  check(await $("#lastReading .currentChapter").innerText()==="进港","current publication chapter");
  await click("#lastReading .primary");await $("#text").waitFor();await idle();
  const orig=await checkpoint(), [_,start,end,third]=orig.publicationToc;
  const pos=p=>orig.pageUnits.slice(0,p.page).reduce((a,b)=>a+b,0)+p.offset;
  const slide=async(v,label)=>{
    await click("#openProgress");await range.waitFor({timeout:3000});
    check(await $("#chapterPreview").textContent()===label,"expected "+label);
    await range.evaluate((n,value)=>{
      n.value=String(value);n.dispatchEvent(new Event("input"));n.dispatchEvent(new Event("change"));
    },v);
    await idle();return await checkpoint();
  };
  const half=await slide(50,"进港");
  check(half.page>0 && half.page<end.page && pos(half)===pos(start)+Math.round((pos(end)-1-pos(start))/2),"multi-page");
  const last=await slide(100,"进港");
  check(last.page===end.page && last.offset===end.offset-1,"last character before anchor");
  await click("#openProgress");await click("#nextChapter");
  const same=await slide(100,"清点");
  check(same.page===end.page && same.offset===third.offset-1,"same-page endpoints");
  await click("#undoJump");
  const returned=await checkpoint();
  check(returned.page===end.page && returned.offset===end.offset,"return within one page");
  await click("#undoJump");
  const past=await checkpoint();
  check(past.page===last.page && past.offset===last.offset,"return across adjacent chapter anchors");
  await click("#openChapters");await click('#chapterRows [data-index="2"]');
  await click("#toggleTools");await click("#downloadBook");
  await $("#last").fill("3");await click("#download");
  const offline=$("#books").getByRole("button",{name:"离线阅读",exact:true});
  await offline.waitFor();await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await page.context().setOffline(true);
  try{
    await page.reload();await offline.click();await idle();
    await click("#openProgress");
    check(await $("#chapterPreview").textContent()==="进港" && await range.isHidden() && await range.isDisabled(),"partial chapter");
    const original=await page.evaluate(()=>one("positions",owner,current.id));
    await $(".journeyNumber").fill("4");await click(".journeyForm button");
    check((await $("#jumpError").textContent()).includes("未下载") && await $(".journeyBack").isHidden(),"partial range");
    const unchanged=await page.evaluate(()=>one("positions",owner,current.id));
    check(unchanged.page===original.page && unchanged.offset===original.offset && unchanged.stamp===original.stamp,"missing page saved");
    await click("#previousChapter");await click("#openProgress");
    check(await range.isVisible() && await $("#chapterPreview").textContent()==="目录前正文","complete preface");
  }finally{await page.context().setOffline(false);}
  return "epubOK";
}
