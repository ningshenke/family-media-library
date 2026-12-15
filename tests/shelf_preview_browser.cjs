async page=>{
  const $=s=>page.locator(s);
  const check=(ok,reason)=>{if(!ok)throw Error(reason);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async node=>{await idle();await node.click({timeout:5000});await idle();};
  const settle=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const cards=$("#books .volume");
  await page.setViewportSize({width:390,height:844});
  await $("#name").fill("馆员");
  await $("#password").fill(FIXTURE_PASSWORD);
  await click($("#enter"));
  await cards.first().waitFor({timeout:5000});
  const returnFrom=async title=>{
    await $("#text").waitFor({timeout:5000});
    check((await $("#text").innerText()).includes(title),"wrong text "+title);
    await click($("#back"));
    await cards.first().waitFor({timeout:5000});
    await settle();
  };
  if(await cards.count()===1){
    await page.setViewportSize({width:340,height:694});
    const row=cards.first();
    await click(row.getByRole("button",{name:/阅读《山海夜航》/}));
    await returnFrom("灯影");
    const link=row.locator(".previewDownload");
    check(await link.isVisible() && await row.locator(".jacket").isVisible(),"no jacket or download");
    await click(row.locator(".jacket"));
    await returnFrom("灯影");
    await click(link);
    await $("#download").waitFor({timeout:5000});
    check(await page.evaluate(()=>new URL(location.href).searchParams.has("book")),"book not selected");
    check(!errors.length,errors.join());
    return "singleBookOK";
  }

  check(await cards.count()===6,"unexpected preview size");
  for(const width of [340,390,800,1366,390]){
    await page.setViewportSize({width,height:844});
    await settle();
    check(await cards.evaluateAll(tiles=>tiles.every(tile=>{
      const box=s=>tile.querySelector(s).getBoundingClientRect();
      const menu=box(".volumeMenu"),title=box(".volumeName"),resume=box(".volumeResume");
      return menu.top>=title.bottom-1 && menu.width>=39 && menu.height>=39 &&
        menu.right<=innerWidth+1 && menu.left>=resume.right-1;
    })),"inaccessible menu at "+width);
  }
  await click($("#shelfNext"));
  await click($("#shelfNext"));
  const pageThree=async()=>check(await $("#shelfPage").innerText()==="3 / 4","lost shelf page");
  await pageThree();
  const titleOf=card=>card.locator(".volumeName").innerText();
  const title=await titleOf(cards.first()),next=await titleOf(cards.nth(1));
  await click(cards.first().locator(".volumeMenu"));
  check(await $("#bookPanelTitle").innerText()===title,"wrong details");
  check(await $("#bookDetails .markControl select").isVisible(),"no mark control");
  await click($("#closeBookPanel"));
  check(await page.evaluate(async title=>(await api("/books")).find(b=>b.title===title).page==null,title),
    "details alone recorded a read");
  await click(cards.first().locator(".jacket"));
  await returnFrom(title);
  await pageThree();
  check((await $("#books .volumeName").allInnerTexts()).includes(next),"missing neighbor after reading");

  await click($("#expandShelf"));
  check(await cards.count()===24,"incomplete expanded shelf");
  const deep=cards.nth(14);
  await deep.evaluate(n=>n.scrollIntoView({block:"center"}));
  const before=await deep.boundingBox(),other=await titleOf(deep);
  await click(deep.locator(".volumeMenu"));
  await click($("#bookDetails .overviewActions .primary"));
  await returnFrom(other);
  const after=await cards.filter({hasText:other}).boundingBox();
  check(await cards.count()===24 && after && Math.abs(after.y-before.y)<60,
    "expanded shelf moved "+before.y+" to "+after?.y);
  check(!errors.length,errors.join());
  return "shelfPreviewOK";
}
