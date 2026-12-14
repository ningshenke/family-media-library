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
  const tab=kind=>page.locator('.arrivalKinds [data-kind="'+kind+'"]');
  await tab("videos").waitFor({timeout:6000});
  check(await tab("videos").getAttribute("aria-pressed")==="true","Duplicated shelved arrivals");
  await click(tab("library"));
  check(await tab("library").getAttribute("aria-pressed")==="true","Ignored deliberate tab choice");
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
  await click(id("lastReading").getByRole("button",{name:"下一本"}));
  const chosen=await id("lastReading").locator("h2").innerText();
  await click(toggle);
  check(await id("lastReading").locator("h2").innerText()===chosen,"Expansion reset the resume card");
  const titles=await shelf.locator(".bookTitle").allTextContents();
  check(await visible.count()===8 && await toggle.getAttribute("aria-expanded")==="true","Expansion failed");
  await click(toggle);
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
  await click(id("shelfOptions").locator("summary"));
  await id("shelfDensity").selectOption("compact");
  check(await visible.count()===8 && await toggle.isHidden(),"Compact mode truncated");
  await id("shelfDensity").selectOption("normal");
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
