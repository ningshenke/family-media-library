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
  const picture=async n=>{
    const canvas=button("第 "+n+" 页").locator("canvas");
    await canvas.waitFor({timeout:6500});
    return canvas.evaluate(el=>{
      const [r,g,b,a]=el.getContext("2d").getImageData(5,5,1,1).data;
      return {r,g,b,a,w:el.width,h:el.height};
    });
  };
  await click($("#toggleTools"));
  const entries=await $(".comicRecords").locator("a, summary").evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().top));
  check(entries.length===3 && Math.max(...entries)-Math.min(...entries)<1,"Tools not aligned");
  await click($("#bookMarks summary"));
  check(await $("#saveBookmark").isVisible(),"Bookmark action lost");
  await click($("#history summary"));
  await $("#visits button").first().waitFor({timeout:5000});
  check(!await $("#saveBookmark").isVisible(),"Two panels opened simultaneously");
  await click($("#history summary"));
  await click($("#comicPick"));
  check(!await $("#readingOptions").isVisible(),"Picker must close options");
  const image=await picture(15);
  check(image.h<=320 && image.w<=240 && image.a===255 && image.b>image.r+30,"Wrong thumbnail for #15");
  await picture(24);
  check(await pop.locator("[aria-current=page]").innerText()==="15","missing current page");
  for(const [width,height] of [[320,568],[568,320],[1280,800],[390,844]]){
    await page.setViewportSize({width,height});
    check(await pop.evaluate(p=>{
      const rect=p.getBoundingClientRect();
      const tiles=[...p.querySelectorAll(".pagePickerGrid button")];
      const columns=tiles.filter(b=>b.offsetTop===tiles[0].offsetTop).length;
      return columns===(innerWidth<510?4:6) && p.scrollWidth<=p.clientWidth && tiles.every(b=>{
        const r=b.getBoundingClientRect();
        return r.top>=rect.top && r.bottom<=rect.bottom && r.width>=38 && r.height>=38 &&
          b===document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
      });
    }),"unreachable page targets "+width);
  }
  await click(button("下一组页码"));
  check(await button("下一组页码").isDisabled() &&
    (await pop.locator(".pagePickerGrid button").allTextContents()).join()==="25,26,27,28,29","tail group");
  await picture(29);
  await click($("#pageArtToggle"));
  check(!await pop.locator("canvas").count() && await $("#pageArtToggle").getAttribute("aria-pressed")==="false",
    "Artwork did not switch off");
  await click($("#pagePickerHere"));await click(button("上一组页码"));
  await click($("#pageArtToggle"));
  const first=await picture(1),second=await picture(2);
  check(first.g>first.r+20 && second.r>second.g+25,"Wrong page order after browsing");
  await click(button("下一组页码"));await click(button("下一组页码"));
  await click($("#pagePickerHere"));await click(button("上一组页码"));
  await picture(12);
  check((await picture(2)).r===second.r,"Stale artwork from a different group");
  check(await button("上一组页码").isDisabled() && await button("第 1 页").isVisible(),"first group");
  await page.keyboard.press("Escape");
  check(await saved()==="14,1" && !await pop.isVisible(),"browsing created history");
  await page.route("**/comic/14/thumbnail",route=>route.fulfill({status:404,body:"missing"}));
  await click($("#comicSeek"));
  await pop.locator("[data-page='14'][data-unavailable]").waitFor({timeout:6000});
  check(await button("第 15 页").isEnabled(),"Failure disabled the page");
  await picture(16);
  await $("#stripNumber").fill("1e1");await $("#stripNumber").press("Enter");
  check(await $("#stripPageError").isVisible() && await saved()==="14,1","non-integer notation accepted");
  await click(button("下一组页码"));await click(button("第 29 页"));
  check(await saved()==="28,2","wrong single-page commit");
  await click($("#readStrip"));
  await page.waitForFunction(()=>document.querySelector("#stripRange").value==="29");
  await click($("#stripCount"));
  await click(button("上一组页码"));await picture(18);
  await click(button("第 18 页"));
  await page.waitForFunction(()=>document.querySelector("#stripRange").value==="18");
  await click($("#stripBack"));
  check(!errors.length,errors.join(" / "));
  return "pagePickerOK";
}
