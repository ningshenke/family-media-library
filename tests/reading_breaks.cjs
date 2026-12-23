async page=>{
  const $=s=>page.locator(s),check=(ok,...why)=>{if(!ok)throw Error(JSON.stringify(why));};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(8500);
  const size=(width,height)=>page.setViewportSize({width,height});
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await idle();await $(s).click();await idle();};
  await size(390,844);
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await click("#enter");
  await click("#lastReading .primary");await $("#text").waitFor();
  const pages=await page.evaluate(async()=>{
    const path="/books/"+reading.book.id,info=await api(path),pages=[];
    for(let i=0;i<info.pages;i++)pages.push((await api(path+"/pages/"+i)).text);
    return pages;
  });
  const chars=Array.from(pages.join("")),prefix=[0];
  for(const p of pages)prefix.push(prefix.at(-1)+Array.from(p).length);
  const local=$("#books").getByRole("button",{name:"离线阅读",exact:true});
  let offline=false;
  async function reopen(){
    await page.reload();
    if(offline)await local.click();else await click("#lastReading .primary");
    await $("#text").waitFor();await idle();
  }
  async function jump(n){
    await click("#openProgress");await click('[data-unit="page"]');
    await $(".journeyNumber").fill(String(n));await click(".journeyForm button");
  }
  // Observe the actual characters above the mask and bottom controls,
  // independently of the reader's line grouping and position history.
  async function read(key){
    if(key)await page.keyboard.press(key);
    await idle();await page.waitForTimeout(190);
    const result=await page.evaluate(async({offline,prefix})=>{
      const saved=offline?await one("positions",owner,current.id):await api("/books/"+reading.book.id);
      const t=document.getElementById("text"),dock=document.getElementById("readingDock");
      const end=dock.getBoundingClientRect().top-(parseFloat(t.style.getPropertyValue("--partial-line"))||0);
      const range=document.createRange();
      let pos=prefix[saved.page],first,last,cut;
      for(const el of [t,document.getElementById("flowText")]){
        if(!el.offsetWidth)continue;
        const tree=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
        while(tree.nextNode()){
          let i=0;
          const node=tree.currentNode;
          for(const c of node.data){
            const at=pos++;
            range.setStart(node,i);i+=c.length;range.setEnd(node,i);
            if(/\s/u.test(c))continue;
            const r=range.getBoundingClientRect();
            if(!r.width || r.bottom<=0 || r.top>=end)continue;
            if(r.top<0 || r.bottom>end)cut??=[at,r.top,r.bottom,end];
            first??=at;last=at;
          }
        }
      }
      return {first,last,cut,position:prefix[saved.page]+saved.offset};
    },{offline,prefix});
    check(!result.cut && result.first!=null && result.last>=result.first,"clipped or empty",result);
    return result;
  }
  function adjacent(a,b){
    check(a.last<b.first && !chars.slice(a.last+1,b.first).join("").trim(),"overlap or gap",a,b);
  }
  function same(a,b){
    check(a.first===b.first && a.last===b.last && a.position===b.position,"different screen",a,b);
  }
  let turns=0;
  async function cycle(width,height,font,leading,face,indent,gap,tracking){
    await size(width,height);
    await page.evaluate(data=>{
      saveTextChoice("reader.text.layout",JSON.stringify(data));
      document.querySelector('#readingSheet [data-leading="'+data.leading+'"]').click();
    },{size:font,leading,face,indent,gap,tracking});
    await jump(1);
    let last=await read();
    for(let i=0;i<5;i++){
      const next=await read("PageDown");
      adjacent(last,next);last=next;
      if(i===3){
        await size(width,height-72);const resized=await read();
        check(resized.first===last.first && resized.position===last.position,"resize",last,resized);
        last=resized;
      }
    }
    await reopen();
    same(last,await read());
    const stack=[];
    for(let i=0;i<4 && last.first;i++){
      stack.push(last);
      const back=await read("PageUp");
      adjacent(back,last);last=back;turns++;
    }
    for(const expected of stack.reverse())same(expected,await read("PageDown"));
  }
  async function ending(n,kind){
    await size(390,840);
    await jump(n);
    let seen=await read();
    const badge=$("#openProgress span");
    for(let i=0;i<10 && seen.last<prefix[n]-1;i++){
      check((await badge.textContent())!=="末屏","premature end",seen);
      const next=await read("PageDown");adjacent(seen,next);seen=next;
    }
    check(seen.last===prefix[n]-1 && seen.position<seen.last,"missed end",seen);
    check(await badge.textContent()==="末屏" && await badge.getAttribute("data-range")===kind,"wrong end",kind);
    check((await $("#readingDock.lastReadingScreen").count()>0)===(kind==="全书"),"partial book marked complete");
    await click("#openProgress");
    check((await $(".journeyEnd").innerText()).includes(kind),"end explanation");
    await click("#closeTypeset");
    same(seen,await read());
    await read("PageUp");check((await badge.textContent())!=="末屏","stale end");
    same(seen,await read("PageDown"));
  }
  const landscape=[851,351,34,1.55,"serif",2,.4,0],portrait=[393,819,15,1.55,"serif",2,0,0];
  await cycle(...landscape);await cycle(...portrait);
  await cycle(320,548,34,1.55,"sans",2,.8,.1);
  await cycle(393,827,29,1.55,"sans",2,.4,.05);
  // A reverse turn can land in the middle of the next chapter's title.
  // Check the first title row survives on the screen immediately before it.
  const wrapped=[412,900,28,2.2,"serif",2,.8,.05];
  await cycle(...wrapped);
  await ending(pages.length,"全书");
  await jump(1);await click("#toggleTools");await click("#downloadBook");await click("#pickByPage");
  await $("#first").fill("1");await $("#last").fill("12");await click("#download");
  await local.waitFor({timeout:30000});await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await page.context().setOffline(true);offline=true;
  try{
    await reopen();await cycle(...landscape);await cycle(...portrait);
    await cycle(...wrapped);
    await ending(12,"下载");
  }finally{await page.context().setOffline(false);}
  check(!errors.length,errors.join(" / "));
  return {breaksOK:true,turns};
}
