async page=>{
  const id=name=>page.locator("#"+name);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async element=>{await idle();await element.click({timeout:5000});};
  const check=(ok,message)=>{if(!ok)throw Error(message);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const position=n=>page.waitForFunction(n=>document.getElementById("position").textContent.startsWith(n+" / "),n);
  // Generated PDF pages have the aspect ratio 2:3. Wait for the actual
  // raster, including a resize that does not change the browser viewport.
  const fit=async focus=>{
    await page.waitForFunction(focus=>{
      const surface=document.getElementById("pdfScroll");
      const page=surface.querySelector("canvas");
      if(!page || !page.width || !page.height)return false;
      const rect=page.getBoundingClientRect();
      const expected=Math.min((surface.clientWidth-4)*1.5,surface.clientHeight-4);
      return Math.abs(rect.height-expected)<2 && surface.clientHeight>=innerHeight-(focus?1:112)
        && page.getContext("2d").getImageData(page.width/2,page.height/2,1,1).data[3]===255;
    },focus,{timeout:5000});
    check(await id("pdfScroll").evaluate((el,focus)=>{
      const rect=name=>document.getElementById(name).getBoundingClientRect();
      const bounds=el.querySelector("canvas").getBoundingClientRect();
      return bounds.top>=(focus?0:rect("back").bottom) && bounds.bottom<=(focus?innerHeight:rect("next").top)
        && el.scrollWidth===el.clientWidth && el.scrollHeight===el.clientHeight
        && el.scrollLeft===0 && el.scrollTop===0 && rect("reader").right<=innerWidth;
    },focus),"Clipped PDF");
  };
  await page.setViewportSize({width:360,height:650});
  await id("name").fill("馆员");
  await id("password").fill(FIXTURE_PASSWORD);
  await id("enter").click();
  await id("home").locator(".homePick").waitFor();
  await click(id("lastReading").getByRole("button",{name:"继续阅读",exact:true}));
  await id("comicSurface").locator("img").waitFor();
  check(await id("comicSurface").evaluate(el=>{
    const rect=el.querySelector("img").getBoundingClientRect();
    return rect.top<=56 && rect.bottom<=innerHeight-56 && rect.height>=innerHeight-112;
  }),"Image hidden behind actions");
  await click(id("comicSeek"));
  check(!await id("readingOptions").isVisible(),"Page picker opened settings");
  await id("stripNumber").fill("３");
  await page.keyboard.press("Enter");
  await position(3);
  await click(id("toggleTools"));
  await id("comicDirection").selectOption("rtl");
  await click(id("comicZoom"));
  await click(id("comicLarger"));
  check(await id("comicScale").innerText()==="150%","Image zoom");
  await click(id("comicClose"));
  await page.keyboard.press("Escape");
  check(!await id("readingOptions").isVisible(),"Escape left tools open");
  await id("comicSurface").click({position:{x:310,y:250}});
  await position(2);
  await click(id("comicIssue"));
  await click(page.locator('.issueTiles [data-number="2"]'));
  await fit(false);
  await click(id("enterReadingFocus"));
  await fit(true);
  await page.keyboard.press("Escape");
  await fit(false);
  for(const [width,height] of [[650,360],[320,568],[1280,820],[360,560]]){
    await page.setViewportSize({width,height});
    await fit(false);
  }
  await click(id("toggleTools"));
  await id("pdfZoom").selectOption("1");
  await click(id("toggleTools"));
  const cdp=await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:2});
  const touch=(type,x)=>cdp.send("Input.dispatchTouchEvent",{type,touchPoints:x==null?[]:[{x,y:260}]});
  const swipe=async()=>{
    await touch("touchStart",300);
    for(let x=260;x>=60;x-=40)await touch("touchMove",x);
    await touch("touchEnd");
    await idle();
  };
  await swipe();
  check(await id("pdfScroll").evaluate(el=>el.scrollTop>0 && el.scrollHeight===el.clientHeight+el.scrollTop)
    && await id("pdfPage").inputValue()==="1","Swipe skipped the bottom of the current page");
  await swipe();
  await position(2);
  await cdp.detach();
  await click(id("prev"));
  await position(1);
  await click(id("toggleTools"));
  await id("pdfZoom").selectOption("1.5");
  await idle();
  await id("comicDismiss").click({position:{x:4,y:100}});
  check(await id("pdfScroll").evaluate(el=>{
    el.scrollTo(67,99);
    return el.scrollLeft>0 && el.scrollTop>0;
  }),"Magnified page cannot pan");
  await click(id("comicSeek"));
  const chosen=id("stripPageDialog").getByRole("button",{name:"第 2 页",exact:true});
  await chosen.locator("canvas").waitFor({timeout:6000});
  check(await chosen.locator("canvas").evaluate(c=>c.getContext("2d").getImageData(c.width/2,c.height/2,1,1).data[3]===255),
    "Empty PDF preview");
  await click(chosen);
  await position(2);
  await idle();
  check(await id("pdfScroll").evaluate(el=>!el.scrollTop && !el.scrollLeft),"New page still panned");
  await click(id("toggleTools"));
  await id("pdfZoom").selectOption("page");
  await click(id("toggleTools"));
  await fit(false);
  await click(id("back"));
  await click(page.locator('button[data-view="library"]').first());
  await click(page.locator("#books .book").filter({hasText:"单行本"}).locator("button.volumeName"));
  await id("pdfScroll").locator("canvas").waitFor({timeout:5000});
  check(!await id("comicSeek").count() && await id("pdfZoom").inputValue()==="1" &&
    !await id("pdfZoom").locator('[value="page"]').count(),"Comic mode leaked into a regular PDF");
  await click(id("back"));
  await click(page.locator("#books .book").filter({hasText:"山海夜航"}).locator("button.volumeName"));
  await id("text").waitFor();
  check(await id("reader").evaluate(el=>!el.classList.contains("comicPage") &&
    document.querySelector("#readingSheet .turn > #position") && el.querySelector(".pageControl > #pdfJump") &&
    el.querySelector("#pdfControls > #pdfOriginalTools") && !!el.querySelector("#comicReader > .comicTools")),
    "Text sheet or original controls not restored");
  await idle();
  check(await page.evaluate(()=>reading.book.title==="山海夜航" && !!document.documentElement.dataset.readingTheme),
    "Expected text reader after opening the novel");
  await click(id("moreReading"));
  await click(id("nextScreen"));
  await idle();
  const anchor=await page.evaluate(()=>reading.offset);
  check(anchor>0,"Missing text position before format switch");
  await click(id("back"));
  await click(page.locator("#books .book").filter({hasText:"单行本"}).locator("button.volumeName"));
  await id("pdfScroll").locator("canvas").waitFor({timeout:5000});
  await click(id("back"));
  await click(page.locator("#books .book").filter({hasText:"山海夜航"}).locator("button.volumeName"));
  await idle();
  check(await page.evaluate(at=>{
    const rect=document.querySelector("#text .resumePoint")?.getBoundingClientRect();
    return reading.offset===at && rect && rect.top>=-1 && rect.top<52;
  },anchor),"Reopening text after PDF lost the saved line");
  check(!errors.length,errors.join(" / "));
  return {wholePage:true};
}
