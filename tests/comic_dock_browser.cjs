async page=>{
  const id=n=>page.locator("#"+n);
  const check=(ok,why)=>{if(!ok)throw Error(why);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async b=>{await idle();await b.click({timeout:5000});await idle();};
  const read=i=>page.evaluate(async i=>api("/books/"+(await api("/comic-series"))[0].chapters[i].book),i);
  const anchor=(index,number,fraction)=>page.waitForFunction(([i,p,y])=>{
    const r=document.querySelector('#stripPages [data-issue="'+i+'"][data-page="'+p+'"]')?.getBoundingClientRect();
    return r && r.height>0 && Math.abs(r.top+r.height*y-document.querySelector("#stripView").getBoundingClientRect().top)<2 &&
      document.querySelector("#stripRange").value===String(p);
  },[index,number,fraction],{timeout:5500});
  const size=async(width,height)=>{
    await page.setViewportSize({width,height});
    await page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));
  };
  const fit=async list=>{
    for(const [w,h] of [[320,568],[390,844],[568,320],[1240,800],[390,844]]){
      await size(w,h);
      const miss=await page.evaluate(names=>names.filter(name=>{
        const b=document.getElementById(name),r=b.getBoundingClientRect();
        return r.width<30 || r.left<0 || r.right>innerWidth+1 || r.bottom>innerHeight+1 ||
          !b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      }),list);
      check(!miss.length,"unreachable at "+w+": "+miss);
    }
  };
  await size(390,844);
  await id("name").fill("家人");await id("password").fill(FIXTURE_PASSWORD);await click(id("enter"));
  await click(id("lastReading").getByRole("button",{name:"继续阅读",exact:true}));
  await anchor(0,2,.3725);
  const issueX=async key=>(await id(key).boundingBox()).x;
  const startX=await issueX("stripPrevIssue");
  const backText=await id("stripBack").innerText();
  await fit(["stripIssue","stripNextIssue","stripRange","stripCount","stripPrevPage","stripNextPage"]);
  const strip=id("stripRange"), track=await strip.boundingBox();
  check(track.width>=360,"narrow strip track");
  await page.mouse.move(track.x+track.width/3,track.y+track.height/2);
  await page.mouse.down();await page.mouse.move(track.x+track.width-5,track.y+track.height/2,{steps:5});
  check(await id("stripPreview").innerText()==="第 4 页" && (await read(0)).revision===1,"strip drag saved too early");
  await page.keyboard.press("Escape");await page.mouse.up();
  check(await strip.inputValue()==="2" && !await id("stripPreview").isVisible(),"drag not cancelled");
  await anchor(0,2,.3725);
  check(await id("stripPrevIssue").isDisabled(),"before first issue");
  await click(id("stripCount"));
  await id("stripNumber").fill("5");await id("stripNumber").press("Enter");
  check(await id("stripPageError").isVisible(),"out-of-range jump accepted");
  await page.keyboard.press("Escape");
  await anchor(0,2,.3725);
  check((await read(0)).revision===1,"cancel or resize created history");
  await click(id("stripZoom"));await click(id("stripPlus"));await click(id("stripZoom"));
  await anchor(0,2,.3725);
  await click(id("stripPaged"));
  await id("comicSurface").locator("img").waitFor({timeout:5000});
  check((await read(0)).imageY==null,"single page not recorded");
  await fit(["prev","next","comicIssue","comicNextIssue","comicSeek","comicRange"]);
  check(Math.abs(startX-await issueX("comicPrevIssue"))<=1 && (await id("back").innerText())===backText,"issue navigation moved");
  check(await id("comicPrevIssue").isDisabled(),"single edge");
  await click(id("readStrip"));await anchor(0,2,.3725);
  check(await id("stripZoom").innerText()==="125%","same-panel zoom not restored");
  await click(id("stripPaged"));
  const single=await read(0);
  const range=id("comicRange"), bounds=await range.boundingBox();
  await page.mouse.move(bounds.x+bounds.width/3+2,bounds.y+bounds.height/2);
  await page.mouse.down();await page.mouse.move(bounds.x+bounds.width-5,bounds.y+bounds.height/2,{steps:6});
  check(await id("comicPreview").innerText()==="第 4 页" && (await read(0)).revision===single.revision,"drag persisted too early");
  await page.mouse.up();await idle();
  const moved=await read(0);
  check(moved.page===3 && moved.revision===single.revision+1,"drag did not commit once");
  await range.focus();await page.keyboard.press("ArrowLeft");await idle();
  check((await read(0)).page===2,"range key did not move one page");
  await click(id("comicNextIssue"));
  await id("pdfScroll").locator("canvas").waitFor({timeout:5000});
  check(await id("comicNextIssue").isDisabled() && (await read(1)).page===0,"missing final edge");
  await click(id("comicPrevIssue"));
  check(await range.inputValue()==="3","first issue position lost");
  await click(id("readStrip"));await anchor(0,3,0);
  check(await id("stripZoom").innerText()==="100%","new page inherited old crop");
  await click(id("stripCount"));await id("stripNumber").fill("1");await id("stripNumber").press("Enter");
  await anchor(0,1,0);await idle();
  check(await id("stripPrevPage").isDisabled(),"previous page crossed issue");
  await click(id("stripNextPage"));await anchor(0,2,0);
  check((await read(0)).page===1,"next page not saved");
  await click(id("stripPrevPage"));await anchor(0,1,0);
  await click(id("stripNextIssue"));await anchor(1,1,0);
  check(await id("stripNextIssue").isDisabled(),"last strip issue");
  await click(id("stripCount"));
  await id("stripPageDialog").locator("[data-page='1'] canvas").waitFor({timeout:6000});
  await id("stripNumber").fill("2");
  await click(id("stripPageDialog").getByRole("button",{name:"跳转"}));await anchor(1,2,0);
  check(await id("stripNextPage").isDisabled(),"crossed last page");
  await click(id("stripPrevIssue"));await anchor(0,1,0);
  await click(id("stripNextIssue"));await anchor(1,2,0);
  await click(id("stripBack"));await id("lastReading").waitFor();
  check(!errors.length,errors.join(" / "));
  return "pageDockOK";
}
