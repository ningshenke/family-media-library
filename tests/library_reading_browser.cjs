async page=>{
  const el=n=>page.locator("#"+n);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async target=>{await idle();await target.click({timeout:5000});await idle();};
  const check=(ok,why)=>{if(!ok)throw Error(why);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const home=el("lastReading");
  const filter=kind=>page.locator('#libraryKinds [data-kind="'+kind+'"]');
  const library=()=>click(page.locator('#navigation [data-view="library"]'));
  const mode=async name=>{
    await click(home.locator(".homePick"));
    await el("issueBrowser").getByRole("radio",{name,exact:true}).check();
    await click(el("issueBrowser").getByRole("button",{name:name+"打开",exact:true}));
  };
  const card=title=>page.locator("#books .volume").filter({has:page.getByRole("heading",{name:title,exact:true})});
  await page.setViewportSize({width:390,height:844});
  await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);
  await click(el("enter"));
  await home.locator(".homePick").waitFor({timeout:5000});
  check(await home.locator(".primary").count()===1,"duplicate resume");
  const paths=await page.evaluate(async()=>{
    const group=(await api("/comic-series")).find(g=>g.folder==="云海行舟");
    const text=(await api("/books")).find(b=>b.title==="夜航手札");
    return {fifth:"/books/"+group.chapters[5].book,seventh:"/books/"+group.chapters[7].book,text:"/books/"+text.id};
  });
  const read=path=>page.evaluate(path=>api(path),path);
  const update=(path,y)=>page.evaluate(async([path,y])=>{
    const revision=(await api(path)).revision;
    return api(path+"/progress","PUT",{revision,page:1,offset:0,...(y==null?{}:{imageY:y})});
  },[path,y]);
  await update(paths.fifth,5800);
  await mode("单页");
  check((await read(paths.fifth)).imageY===5800 && (await el("status").innerText()).includes("另一客户端"),"overwrote a newer position");
  await mode("单页");
  await el("readStrip").waitFor({timeout:5000});
  const paged=await read(paths.fifth);
  check(paged.page===1 && paged.imageY==null,"failed to switch to single page");
  await click(el("back"));
  await mode("连读");
  await page.locator('#stripPages [data-page="2"][data-issue="5"]').waitFor({timeout:5000});
  await click(el("stripBack"));
  await library();await click(filter("reading"));
  const ranges=page.locator(".quickRanges button");
  await page.setViewportSize({width:320,height:680});
  check((await ranges.allTextContents()).join()==="1–24,25–48,49–72,73–96,97–120,121–136","unexpected range boundaries");
  check(await ranges.evaluateAll(nodes=>nodes.every(n=>n.clientWidth>=n.scrollWidth &&
    n.getBoundingClientRect().right<=innerWidth && n.offsetHeight>=44)),"range text clipped");
  await click(ranges.last());
  const end=page.locator(".quickGrid button").last();
  check((await end.innerText()).trim()==="136" && await ranges.last().getAttribute("aria-pressed")==="true",
    "jump to end failed");
  check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),"range overflow");
  await click(page.locator(".quickHeading").getByRole("button",{name:"定位上次"}));
  check(await page.locator(".quickGrid [aria-current]").evaluate(b=>b===document.activeElement &&
    b.textContent.startsWith("5")),"did not locate last read chapter");
  await update(paths.fifth,6400);
  await update(paths.seventh,3300);
  await update(paths.text,null);
  await page.reload();
  await library();await click(filter("reading"));
  const work=card("云海行舟");
  check(await page.locator("#books .volume").count()===2,"ungrouped or missing books");
  check(await work.locator(".volumeResume").innerText().then(t=>t.includes("7 话")),"wrong resume issue");
  for(const width of [320,360,390,525,526,768,1280]){
    await page.setViewportSize({width,height:824});
    check(await page.evaluate(()=>{
      const view=document.querySelector("#libraryView").getBoundingClientRect();
      return document.documentElement.scrollWidth<=innerWidth &&
        [...document.querySelectorAll("#libraryKinds button")].every(n=>{
          const b=n.getBoundingClientRect();
          return b.width>=36 && b.height>=40 && b.right<=view.left+1 && Math.abs(b.y-view.y)<4;
        });
    }),"filter overflow at "+width);
  }
  await page.setViewportSize({width:390,height:844});
  await work.locator(".jacket").click({button:"right"});
  await el("bookPanel").waitFor({timeout:4500});
  check(await el("bookPanel").getByRole("button",{name:"切到单页"}).count()===1,"wrong detail action");
  await click(el("closeBookPanel"));
  await click(work.locator(".volumeResume"));
  await page.locator('#stripPages [data-issue="7"][data-page="2"]').waitFor({timeout:5000});
  await click(el("stripBack"));await library();
  check(await filter("reading").getAttribute("aria-pressed")==="true","lost reading filter on return");
  await el("search").fill("第008话");
  check(await el("books").locator(".empty").count()===1,"unread search match");
  await el("search").fill("第007话");
  check(await el("books").locator(".quickGrid button").count()===1,"search widened");
  await el("search").fill("");
  await click(el("bookActions").locator("summary"));
  await click(el("pickStart"));
  check(await page.locator("#books .quickRanges").count()===0,"selection exposed other issues");
  await click(el("pickAll"));
  check((await el("pickSummary").innerText()).includes("已选 2 项"),"selected unfiltered or already shelved files");
  await click(el("pickCancel"));
  await click(card("夜航手札").locator(".volumeResume"));
  await el("reader").waitFor({timeout:5500});
  await click(el("back"));
  check(!errors.length,errors.join(", "));
  return "readingOK";
}
