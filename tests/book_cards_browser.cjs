async page=>{
  const expected=FIXTURE_BOOK,errors=[],writes=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{
    if(r.method()!=="GET" && /\/(progress|opened|reading-status)$/.test(r.url()))writes.push(r.url());
  });
  const $=s=>page.locator(s),check=(ok,why)=>{if(!ok)throw Error(why);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const tap=async item=>{await idle();await item.click({timeout:4500});await idle();};
  const click=s=>tap($(s));
  const card=t=>$("#books .bookFace").filter({has:page.getByRole("heading",{name:t,exact:true})});
  const book=card(expected.title);
  const resize=async (width,height=820)=>{
    await page.setViewportSize({width,height});
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  };
  await resize(390);
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);
  await click("#enter");await click("#jumpShelf");
  for(const scope of ["shelf","shared"]){
    if(scope==="shared")await click("#sharedBooks");
    check(await $("#books .bookFace").count()===4,"missing cards "+scope);
    check(await book.locator(".meta").textContent()===expected.author,"missing author");
    check(await book.locator(".bookMark").innerText()==="已读" &&
      await book.locator(".placePage").innerText()==="第1024页" &&
      await book.locator(".volumeStat").innerText()===expected.percent,"manual mark changed position "+scope);
    check(await card("山间来信").locator(".volumeStat").innerText()==="<1%","early position");
    check(await card("早春").locator(".bookMark").innerText()==="想读" &&
      !await card("早春").locator(".volumeResume").count(),"unstarted status changed");
    for(const [width,height] of [[320,640],[360,740],[377,760],[390,844],[412,850],[550,810],[568,320],[720,740],[1280,860]]){
      await resize(width,height);
      check(await $("#books .bookFace").evaluateAll(cards=>cards.every(c=>{
        const b=s=>c.querySelector(s).getBoundingClientRect(),a=b(".bookPlace"),m=b(".volumeMenu");
        return document.documentElement.scrollWidth<=innerWidth+1 && m.width>=40 && m.height>=40 &&
          a.width>=40 && a.height>=40 && a.right<=m.left+1 && m.right<=innerWidth+1 &&
          b(".volumeName").bottom<=b(".meta").top+1 && b(".meta").bottom<=a.top+1 &&
          [...c.querySelectorAll(".placePage,.volumeStat")].every(n=>{
            const r=n.getBoundingClientRect();
            return r.left>=a.left-1 && r.right<=a.right+1 && r.top>=a.top-1 && r.bottom<=a.bottom+1 &&
              n.scrollWidth<=n.clientWidth+1;
          });
      })),scope+" clipped controls at "+width);
    }
    await resize(320,640);
    await book.locator(".volumeName").click({button:"right"});
    await $("#bookPanel").waitFor({timeout:4000});
    check(await $("#bookPanelTitle").innerText()===expected.title && (await $("#bookOverview").innerText()).includes(expected.author),
      "details lost identity");
    check(await $("#bookPanelTitle").evaluate(n=>n.scrollHeight<=n.clientHeight+1 &&
      n.scrollWidth<=n.clientWidth+1 && n.closest("dialog").scrollWidth<=innerWidth),"title still clamped");
    await click("#closeBookPanel");
    check(!writes.length,"inspecting details wrote progress");
  }
  const resume=async()=>{
    await tap(book.locator(".bookPlace"));await $("#text").waitFor({timeout:4500});
    check((await $("#text").textContent()).includes(expected.sample) &&
      (await $("#position").textContent()).includes("1024"),"reader did not restore expected page");
    await click("#back");await book.waitFor({timeout:5000});
  };
  await resume();await click("#personalBooks");await resume();
  check(!errors.length,errors.join(", "));
  return "cardsOK";
}
