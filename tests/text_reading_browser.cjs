async page=>{
  const $=selector=>page.locator(selector);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  async function click(selector){await $(selector).first().click();await idle();}
  function check(ok,message){if(!ok)throw Error(message);}
  async function visible(){
    return page.evaluate(()=>{
      const text=document.querySelector("#text");
      const bottom=document.querySelector("#readingDock").getBoundingClientRect().top;
      const caret=document.createRange(), chars=[];
      const node=text.firstChild;
      for(let n=0;n<node.length;n++){
        caret.setStart(node,n);caret.setEnd(node,n+1);
        const rect=caret.getBoundingClientRect();
        if(rect.top>=0 && rect.bottom<=bottom && rect.width>0)chars.push(n);
      }
      return [chars[0],chars.at(-1)];
    });
  }
  await page.setViewportSize({width:360,height:650});
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await click("#enter");
  await $("#books .book").getByRole("button",{name:"阅读",exact:true}).first().click();
  await $("#text").waitFor();await idle();
  check(!await $("#chapter").isVisible(),"duplicate title above text");
  const [,last]=await visible();
  await click("#nextScreen");
  const [start,end]=await visible();
  check(start>0 && start<last && end>last,"first screen skipped or repeated");
  const saved=await page.evaluate(()=>api("/books/"+reading.book.id));
  check(saved.page===0 && saved.offset>0 && saved.offset<=start,"lost the first visible line");
  await click("#openTypeset");
  await click("[data-paper=night]");await click("#fontMore");
  await click("[data-face=sans]");await click('[data-inset="7"]');await click('[data-leading="2.2"]');
  await click("#closeTypeset");
  const [from,to]=await visible();
  check(from<=start+13 && to>start,"lost anchor after reflow");
  check(await page.evaluate(()=>reading.offset)===saved.offset,"settings overwrote the saved position");
  await page.keyboard.press("PageDown");await idle();
  check(await page.evaluate(()=>reading.page===0 && reading.offset)>saved.offset,"keyboard skipped an entire page");
  await click("#openChapters");
  await $("#filterChapter").fill("渡月");await click("#chapterRows button");
  check((await $("#text").innerText()).includes("渡月"),"incorrect chapter");
  await click("#openChapters");await $("#filterChapter").fill("归来");
  await click("#lookInBook");
  check(await $("#queryText").inputValue()==="归来","lost query");
  await click("#textQuery button");await click("#matches button");
  await page.waitForFunction(()=>document.querySelector("#text mark")?.textContent.includes("归来"));
  await page.setViewportSize({width:320,height:568});
  await click("#openProgress");
  check(await page.evaluate(()=>document.querySelector("#readingSheet").scrollWidth<=innerWidth),"dialog overflow");
  await $(".journeyMode").selectOption("percent");await $(".journeyNumber").fill("40");
  await click(".journeyForm button");
  check(Math.abs(parseFloat(await $("#openProgress").innerText())-40)<.2,"inexact percentage");
  await click("#openProgress");await $(".journeyMode").selectOption("page");
  await $(".journeyNumber").fill("1");await click(".journeyForm button");
  check(await page.evaluate(()=>reading.page===0 && reading.offset===0),"page number jump");
  await click("#downloadBook");await click("#download");
  const offline=$("#books").getByRole("button",{name:"离线阅读",exact:true});
  await offline.waitFor();
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await page.context().setOffline(true);
  try{
    await page.reload();await offline.click();await idle();
    await $("#readingDock").waitFor();
    check(await page.evaluate(()=>document.documentElement.dataset.readingTheme==="night" &&
      document.querySelector("#text").dataset.face==="sans" &&
      getComputedStyle(document.querySelector("#text")).fontSize==="20px"),"layout not restored offline");
    await click("#nextScreen");
    check(await page.evaluate(async()=>{
      const p=await one("positions",owner,current.id);
      return p.page===0 && p.offset>0 && p.dirty;
    }),"offline screen turn missing from device database");
    await click("#openChapters");await $("#filterChapter").fill("3");await click("#chapterRows button");
    check((await $("#text").innerText()).includes("归来"),"offline chapter lookup");
    await click("#openTypeset");await click("#resetType");await click("#switchFocus");
    check(await page.evaluate(()=>document.documentElement.dataset.readingFocus==="page"),"focus shortcut");
    await page.keyboard.press("Escape");await click("#back");
    check(!await $("#readingDock").isVisible(),"reading toolbar leaked onto the shelf");
  }finally{await page.context().setOffline(false);}
  await page.waitForFunction(async()=>(await list("positions",owner)).some(p=>p.page>0 && !p.dirty && !p.conflict));
  return {layoutRestored:true};
}
