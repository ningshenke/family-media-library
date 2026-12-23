async page=>{
  const $=s=>page.locator(s),errors=[];
  const check=(ok,why)=>{if(!ok)throw Error(why);};
  page.on("pageerror",e=>errors.push(e.message));
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await idle();await $(s).click();await idle();};
  const settle=async()=>{await idle();await page.waitForTimeout(210);};
  const size=async(width,height)=>{await page.setViewportSize({width,height});await settle();};
  const touch=await page.context().newCDPSession(page);
  await touch.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:5});
  const send=(type,...touchPoints)=>touch.send("Input.dispatchTouchEvent",{type,touchPoints});
  async function slide(start,end){
    const [x,y]=start;
    await send("touchStart",{x,y});
    for(let i=1;i<=5;i++)await send("touchMove",{x:x+(end[0]-x)*i/5,y:y+(end[1]-y)*i/5});
    await send("touchEnd");
    await settle();
  }
  const data=async offline=>page.evaluate(async local=>{
    const here=local?await one("positions",owner,current.id):await api("/books/"+reading.book.id);
    const dock=document.getElementById("readingDock"),text=document.getElementById("text");
    const edge=dock.offsetHeight?dock.getBoundingClientRect().top:innerHeight;
    const limit=edge-(parseFloat(text.style.getPropertyValue("--partial-line"))||0);
    const caret=document.createRange(),clips=[];
    let at=0,first,last;
    for(const el of [text,document.getElementById("flowText")]){
      if(!el.offsetWidth)continue;
      const tree=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
      while(tree.nextNode()){
        const node=tree.currentNode;
        let i=0;
        for(const c of node.data){
          caret.setStart(node,i);i+=c.length;caret.setEnd(node,i);
          const r=caret.getBoundingClientRect();
          if(r.width && r.bottom>0 && r.top<limit){
            if(r.top<0 || r.bottom>limit)clips.push(at);
            else{first??=at;last=at;}
          }
          at++;
        }
      }
    }
    return {page:here.page,offset:here.offset,first,last,clips,y:scrollY,edge,
      action:getComputedStyle(text).touchAction,revision:here.revision};
  },offline);
  page.setDefaultTimeout(7500);
  await size(390,844);
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await click("#enter");
  await click("#lastReading .primary");await $("#flowText").waitFor();
  const units=await page.evaluate(async()=>(await api("/books/"+reading.book.id)).pageUnits);
  const prefix=[0];
  for(const n of units)prefix.push(prefix.at(-1)+n);
  async function read(local=false){
    const p=await data(local);
    check(!p.clips.length && p.first!=null,"clipped or empty "+JSON.stringify(p));
    return {...p,first:p.first+prefix[p.page],last:p.last+prefix[p.page]};
  }
  const settings=async()=>{await click("#openTypeset");await click('[data-pane="turns"]');};
  const dismiss=async()=>{await click("#closeTypeset");await settle();};
  const enabled=()=>$("#verticalScreens").isChecked();
  const previous=async(local=false)=>{
    await slide([175,180],[175,485]);return read(local);
  };
  async function forward(local=false){
    const a=await read(local);
    const x=Math.round(page.viewportSize().width*.49),y=Math.round(a.edge*.7);
    await slide([x,y],[x,Math.round(a.edge*.25)]);
    const b=await read(local);
    check(b.first===a.last+1 && b.first===prefix[b.page]+b.offset,
      "missed or repeated text "+JSON.stringify([local,a,b]));
    return b;
  }
  await settings();
  check(!await enabled(),"changed default");
  await click("#scrollReading");await click("#verticalScreens");
  check(await enabled() && !await $("#scrollReading").isChecked() && await $("#joinChapters").isEnabled(),"exclusive modes");
  await dismiss();
  const start=await read();
  check(start.action==="pinch-zoom","native scroll still on");
  await page.evaluate(()=>{
    const span=document.createRange();
    span.selectNodeContents(document.querySelector("#text"));
    const selection=getSelection();
    selection.removeAllRanges();
    selection.addRange(span);
  });
  await page.waitForFunction(()=>getComputedStyle(document.querySelector("#text")).touchAction.includes("pan-y"));
  await page.evaluate(()=>getSelection().removeAllRanges());
  await page.waitForFunction(()=>getComputedStyle(document.querySelector("#text")).touchAction==="pinch-zoom");
  await send("touchStart",{x:180,y:380});
  await send("touchMove",{x:180,y:240});
  await send("touchCancel");
  await slide([180,321],[180,289]);
  await slide([180,385],[264,301]);
  check(JSON.stringify(start)===JSON.stringify(await read()),"short or diagonal drag moved text");
  for(let i=0;i<4;i++)await forward();
  for(let i=0;i<4;i++)await previous();
  check((await read()).first===start.first,"reverse");
  await slide([286,359],[83,359]);
  check((await read()).first===start.last+1,"horizontal gesture");
  await previous();
  await page.reload();await click("#lastReading .primary");await $("#flowText").waitFor();await settle();
  check((await read()).action==="pinch-zoom","preference lost");
  await click("#openTypeset");
  await $("#fontSizeRange").evaluate(e=>{e.value=34;e.dispatchEvent(new Event("input"));});
  await click("#switchFocus");await settle();
  const first=await forward();
  await size(740,320);
  const rotated=await read();
  check(rotated.first<=first.first && first.first<=rotated.last,"rotation lost position");
  await forward();
  await size(390,844);await forward();
  await page.keyboard.press("Escape");await settle();
  await settings();await click("#scrollReading");
  check(!await enabled(),"scroll mode should release vertical gestures");
  await dismiss();
  check((await read()).action.includes("pan-y"),"native scrolling blocked");
  await settings();await click("#verticalScreens");await dismiss();
  await click("#toggleTools");await click("#downloadBook");await click("#download");
  const open=$("#books").getByRole("button",{name:"离线阅读",exact:true});
  await open.waitFor({timeout:15000});
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await page.context().setOffline(true);
  try{
    await page.reload();await open.click();await $("#text").waitFor();await settle();
    check((await read(true)).action==="pinch-zoom","offline preference");
    const before=await read(true);
    await forward(true);
    check((await previous(true)).first===before.first,"offline reverse");
    const saved=await forward(true);
    await page.reload();await open.click();await $("#text").waitFor();await settle();
    check((await read(true)).first===saved.first,"offline restore");
  }finally{await page.context().setOffline(false);}
  await page.goto(new URL("/",page.url()).href);
  await click("#profileMenu summary");await click("#memberSecurity");await click("#logout");
  await $("#name").fill("读者");await $("#password").fill(FIXTURE_PASSWORD);await click("#enter");
  await click("#lastReading .primary");await $("#flowText").waitFor();await settle();
  check((await read()).action.includes("pan-y") && !await enabled(),"another member inherited swipe settings");
  check(!errors.length,errors.join(", "));
  return "verticalOK";
}
