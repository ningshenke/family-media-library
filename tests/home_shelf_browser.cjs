async page=>{
  const id=s=>page.locator("#"+s);
  const check=(ok,reason)=>{if(!ok)throw Error(reason);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const shelf=id("books"),toggle=id("expandShelf"), search=id("search");
  const visible=shelf.locator(".volume:visible");
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async target=>{await idle();await target.click({timeout:4500});await idle();};
  await page.setViewportSize({width:390,height:844});
  await id("name").fill("馆员");
  await id("password").fill(FIXTURE_PASSWORD);
  await click(id("enter"));
  // Exercise the original one-row layout, including the direct upload action.
  await click(id("moreViews"));await click(id("memberLayout"));await click(page.locator('[data-home-style="classic"]'));
  await click(id("closeMember"));
  const tab=kind=>page.locator('.arrivalKinds [data-kind="'+kind+'"]');
  await tab("videos").waitFor({timeout:6000});
  check(await tab("videos").getAttribute("aria-pressed")==="true","Duplicated shelved arrivals");
  await click(tab("library"));
  check(await tab("library").getAttribute("aria-pressed")==="true","Ignored deliberate tab choice");
  const fold=page.locator("#arrivals .arrivalFold");
  const arrivals=page.locator(".arrivalName");
  const fresh=await arrivals.allTextContents();
  check(fresh.length===1 && fresh[0].includes("云海行舟") && (await fold.innerText()).includes("7 部"),
    "Shelved works repeated or unread comic chapters hidden");
  await click(fold);
  check(await arrivals.count()===3 && await fold.getAttribute("aria-pressed")==="true","Full arrival order missing");
  await click(fold);
  check((await arrivals.allTextContents()).join()===fresh.join(),"Filtered arrivals did not return");
  check(await id("shelfCount").innerText()==="8 部","Wrong grouping");
  check(await shelf.locator(".volume").count()===3,"Built the entire shelf before expansion");
  for(const width of [320,390,740,1180,390]){
    await page.setViewportSize({width,height:804});
    await page.waitForFunction(()=>[...document.querySelectorAll("#books .volume:not([hidden])")].length===
      Number(document.querySelector("#books").dataset.limit));
    await page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));
    const fits=await page.evaluate(()=>{
      const row=[...document.querySelectorAll("#books .volume:not([hidden])")].map(n=>n.getBoundingClientRect());
      const rect=s=>document.querySelector(s).getBoundingClientRect();
      const box=rect("#expandShelf");
      return row.length>=2 && row.every(b=>b.y===row[0].y && b.right<=innerWidth && b.bottom<=box.top) &&
        box.height>=40 && box.height<=52 && box.bottom<=rect("#arrivals").top &&
        document.documentElement.scrollWidth<=innerWidth;
    });
    check(fits,"Broken shelf layout at "+width);
  }
  check(await visible.count()===3 && await search.isHidden(),"Shelf preview or duplicate search");
  // In compact mode the reading carousel is on the main card.
  await click(page.locator(".resumePicker summary"));
  await click(page.locator('#resumeStrip [data-resume="books"]'));
  await click(id("lastReading").getByRole("button",{name:"下一本"}));
  const chosen=await id("lastReading").locator("h2").innerText();
  await click(toggle);
  check(await id("lastReading").locator("h2").innerText()===chosen,"Expansion reset the resume card");
  const titles=await shelf.locator(".bookTitle").allTextContents();
  check(await visible.count()===8 && await toggle.getAttribute("aria-expanded")==="true","Expansion failed");
  await click(toggle);
  const row=()=>shelf.locator(".bookTitle").allTextContents();
  const onRow=async number=>{
    const slice=titles.slice((number-1)*3,number*3);
    check(await id("shelfPage").innerText()===number+" / 3" &&
      (await row()).join()===slice.join(),"Missing or displaced work in row "+number);
  };
  const swipe=(dx,dy=0,cancel=false)=>shelf.locator(".jacket").first().evaluate((node,[dx,dy,cancel])=>{
    const fire=(name,x,y)=>{
      const t=new Touch({target:node,identifier:1,clientX:x,clientY:y});
      const e=new TouchEvent(name,{bubbles:true,cancelable:true,changedTouches:[t],touches:name==="touchstart"?[t]:[]});
      node.dispatchEvent(e);
      return e.defaultPrevented;
    };
    fire("touchstart",190,90);
    if(cancel)fire("touchcancel",190,90);
    return fire("touchend",190+dx,90+dy);
  },[dx,dy,cancel]);
  await onRow(1);
  check(!await swipe(-30,105) && !await swipe(-140,0,true),"Intercepted scrolling or cancelled gesture");
  await onRow(1);
  check(await swipe(-130),"Did not consume horizontal swipe");
  await onRow(2);
  await click(id("shelfNext"));
  await onRow(3);
  await page.keyboard.press("Enter");
  await onRow(1);
  await click(id("shelfPrevious"));
  await onRow(3);
  await swipe(115);
  await onRow(2);
  check(!await id("bookPanel").isVisible(),"Swipe opened the book");
  await page.setViewportSize({width:320,height:802});
  await page.waitForFunction(()=>document.querySelector("#books").dataset.limit==="2");
  check((await row()).includes(titles[3]),"Lost the first previously visible work on resize");
  await page.setViewportSize({width:390,height:844});
  await page.waitForFunction(()=>document.querySelector("#books").dataset.limit==="3");
  await onRow(2);
  await click(toggle);
  check((await row()).join()===titles.join() && await id("shelfPages").isHidden() && !await swipe(130),
    "Expanded shelf reorders titles or captures swipes");
  await click(toggle);
  await onRow(2);
  await id("familyQuery").click();
  await click(id("findOnShelf"));
  check(await search.evaluate(n=>document.activeElement===n) && await id("familyQuery").isHidden() &&
    await id("home").isHidden() && await id("arrivals").isHidden(),"Scoped search still shows feed");
  await search.fill(titles.at(-1));
  check(await visible.count()===1 && (await visible.innerText()).includes(titles.at(-1)),"Only searched preview");
  await click(id("closeShelfSearch"));
  check(await id("lastReading").locator("h2").innerText()===chosen,
    "Search cancellation reset the selected work");
  check(await id("familyQuery").isVisible() && await visible.count()===3 &&
    await tab("library").getAttribute("aria-pressed")==="true","Search did not restore home");
  await onRow(2);
  await click(id("shelfOptions").locator("summary"));
  await id("shelfDensity").selectOption("compact");
  check(await visible.count()===8 && await toggle.isHidden(),"Compact mode truncated");
  await id("shelfDensity").selectOption("normal");
  await onRow(2);
  await id("shelfSort").selectOption("title");
  check(await id("shelfPage").innerText()==="1 / 3" && await id("lastReading").locator("h2").innerText()===chosen,
    "Deliberate sort must reset the row but keep the selected book");
  await page.keyboard.press("Escape");
  await click(id("bookUploadEntry"));
  check(await id("libraryUploader").isVisible(),"Upload unreachable");
  await click(id("closeUploader"));
  await click(id("bookActions").locator("summary"));
  await click(id("pickStart"));
  check(await shelf.locator(".pickTile").count()===8 && await toggle.isHidden(),"Removal limited to preview");
  await click(id("pickCancel"));
  check(await visible.count()===3 && await id("bookActions").locator("summary").evaluate(n=>document.activeElement===n),
    "Cancel did not restore shelf and focus");
  check(!errors.length,errors.join(","));
  return "shelfPreviewOK";
}
