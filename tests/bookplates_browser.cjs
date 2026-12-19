async page=>{
  const id=s=>page.locator("#"+s),book=title=>id("books").locator(".volume").filter({
    has:page.getByRole("heading",{name:title,exact:true})
  });
  const check=(ok,message)=>{if(!ok)throw Error(message);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async b=>{await idle();await b.click({timeout:4500});await idle();};
  const details=async volume=>{
    const jacket=volume.locator(".jacket");
    await jacket.evaluate(n=>n.scrollIntoView({block:"center"}));
    await jacket.click({button:"right",timeout:4500});
    await id("bookPanel").waitFor({timeout:4000});
  };
  const settle=()=>page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));
  const screen=async (width,height=844)=>{await page.setViewportSize({width,height});await settle();};
  const count=()=>id("books").locator(".volume:visible").count();
  const label=()=>id("lastReading").locator("h2").innerText();
  const view=id("shelfView"),options=id("shelfOptions").locator("summary");
  const changeView=async()=>{
    await click(options);await click(view);
    check(await view.isHidden() && await options.evaluate(el=>el===document.activeElement),
      "view change did not return to the shelf toolbar");
  };
  const choose=async mode=>{
    await click(options);
    await id("shelfDensity").selectOption(mode);
    await page.keyboard.press("Escape");await settle();
  };
  let corrupt=true,requests=0;
  await page.route("**/books/*/cover?*",route=>{
    requests++;
    const version=decodeURIComponent(route.request().url().match(/[?&]version=([^&#]*)/)?.[1] || "");
    return corrupt ? route.fulfill({contentType:"image/png",body:"unreadable",
      headers:version ? {"x-reader-cover":version} : {}}) : route.continue();
  });
  await screen(390);
  await id("name").fill("馆员");await id("password").fill(FIXTURE_PASSWORD);await click(id("enter"));
  await options.waitFor({timeout:7000});
  await click(id("lastReading").getByRole("button",{name:"下一本"}));
  const chosen=await label();
  await choose("large");
  // The simple phone home shows two rows, with two large books per row.
  check(await count()===4 && await label()===chosen,"large covers changed the active work");
  await options.evaluate(el=>el.scrollIntoView({block:"center"}));
  const top=(await options.boundingBox()).y;
  await changeView();
  check(await count()===8 && await label()===chosen && Math.abs((await options.boundingBox()).y-top)<2,
    "layout switch reset shelf position");
  await changeView();await settle();
  check(await count()===4 && await id("shelfDensity").inputValue()==="large","lost preferred size");
  await click(id("expandShelf"));
  const card=book("青鸟");
  await card.scrollIntoViewIfNeeded();
  await page.waitForFunction(()=>[...document.querySelectorAll("#books img.bookCover")].some(
    img=>img.src && img.complete && img.hidden && !img.naturalWidth),null,{timeout:6000});
  check(requests>0 && await card.locator(".spineTitle").isVisible(),"missing fallback on decode error");
  corrupt=false;
  await changeView();await changeView();
  await card.scrollIntoViewIfNeeded();
  await card.locator("img.bookCover:visible").waitFor({timeout:5500});
  check(await card.locator("img").evaluate(n=>n.naturalWidth>0) &&
    await card.locator(".spineTitle").isHidden(),"cached corrupt thumbnail hid real cover");
  await details(card);
  await click(id("bookDetails").getByRole("button",{name:"编辑资料"}));
  await id("coverPreview").locator("img.coverThumbnail").waitFor({timeout:4800});
  corrupt=true;
  await click(id("coverFull"));
  await page.waitForFunction(()=>document.querySelector("#coverPreview").textContent.includes("无法显示"),
    null,{timeout:4800});
  corrupt=false;
  await click(id("coverFull"));
  await id("coverPreview").locator("img.coverOriginal").waitFor({timeout:4800});
  await click(id("metadataCancel"));
  if(await id("bookPanel").isVisible())await click(id("closeBookPanel"));
  await choose("normal");
  const title="从落雪的第一个清晨到海边的最后一座灯塔（第二卷）";
  const cover=book(title).locator(".jacket");
  const signature=target=>target.evaluate(el=>el.dataset.tint+"/"+el.querySelector("use").getAttribute("href"));
  const stamp=await signature(cover);
  await cover.hover();
  check(await cover.evaluate(n=>getComputedStyle(n).backgroundImage.includes("gradient")),"hover erased jacket");
  check((await cover.locator(".spineTitle").innerText()).includes("第二卷"),"volume suffix lost");
  check(await cover.locator(".spineTitle small").textContent()==="第二卷" &&
    (await cover.locator(".spineTitle").textContent()).length<18,"long title crowded out volume");
  check(await book("Far Beyond the Clouds • Vol. 3").locator(".spineTitle small").textContent()==="Vol. 3","Latin volume lost");
  for(const [width,height] of [[320,568],[320,844],[360,844],[376,844],[390,844],[500,600],[680,844],[742,844],[1280,844]]){
    await screen(width,height);
    const problem=await page.evaluate(()=>{
      const rect=n=>n.getBoundingClientRect();
      if(document.documentElement.scrollWidth>innerWidth)return "page overflow";
      const panel=document.querySelector("#shelfControls");
      if(rect(panel).height>53)return "wrapped filters";
      for(const n of document.querySelectorAll("#books .jacket:not(:has(img))")){
        const text=n.querySelector(".spineTitle"), landscape=n.querySelector(".bookLandscape use");
        if(!landscape || rect(landscape).width<35)return "blank artwork";
        if(text.scrollHeight>text.clientHeight+1 || text.scrollWidth>text.clientWidth+1)
          return "clipped "+text.textContent;
      }
      return "";
    });
    check(!problem,problem+" at "+width+"×"+height);
  }
  await screen(390);
  await details(book(title));
  check(await id("bookPanelTitle").innerText()===title &&
    await signature(id("bookOverview").locator(".jacket"))===stamp,"details lost identity");
  await click(id("closeBookPanel"));
  await choose("large");await changeView();
  await click(page.locator('#navigation [data-view="library"]'));
  check(await page.locator("#books.compactShelf").count()===0,"shelf changed shared library view");
  await click(id("bookDensity"));
  await page.reload();await options.waitFor({timeout:6000});await settle();
  check(await id("shelfDensity").inputValue()==="compact","list setting not retained");
  await changeView();await settle();
  check(await count()===4 && await id("shelfDensity").inputValue()==="large","large setting not retained");
  await click(page.locator('#navigation [data-view="library"]'));
  check(await page.locator("#books.compactShelf").count()===1,"library preference not retained");
  check(await signature(cover)===stamp,"identity changed with view or reload");
  check(!errors.length,errors.join(","));
  return "bookplatesOK";
}
