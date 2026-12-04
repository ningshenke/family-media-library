"use strict";

const downloadSpeech = (() => {
  let port, supported=false, available=[];
  function show(){
    $("downloadSpeech").hidden=!(supported && current && !current.imagePublication &&
      ["txt","epub","kindle","network","pdf"].includes(current.format));
  }
  function choices(){
    const select=$("downloadVoice");
    const preferred=(owner && localStorage.getItem("reader.downloadVoice."+owner)) || select.value;
    select.replaceChildren(...available.map(v=>new Option([v.name,v.lang].join(" · "),v.id)));
    if(available.some(v=>v.id===preferred)) select.value=preferred;
    $("downloadSpeak").disabled=!available.length;
    $("downloadVoiceHint").textContent=available.length?"":"请在 Android 文字转语音设置中安装可离线使用的中文音色。";
  }
  window.addEventListener("message",event=>{
    if(event.data!=="reader-rs-speech-v1" || event.source || !event.ports[0])return;
    port?.close();
    port=event.ports[0];
    port.onmessage=event=>{
      const msg=JSON.parse(event.data);
      if(msg.type==="returned"){
        if(current?.id===msg.book && viewName==="reader" && sameLogin())run(()=>openBook(current));
      }else if(msg.type==="voices" || msg.type==="unavailable"){
        available=(msg.voices||[]).filter(v=>!v.remote);
        supported=msg.downloads===true;
        choices();
        show();
      }
    };
    port.postMessage('{"type":"voices"}');
  });
  $("downloadSpeech").ontoggle=()=>{
    if($("downloadSpeech").open)port?.postMessage('{"type":"voices"}');
  };
  $("downloadVoice").onchange=()=>{
    if(owner)localStorage.setItem("reader.downloadVoice."+owner,$("downloadVoice").value);
  };
  $("downloadSpeak").onclick=()=>run(async()=>{
    const book=current, page=activePage, voice=$("downloadVoice").value;
    if(!book || !page || !voice || !sameLogin())return;
    const pos=await one("positions",owner,book.id);
    if(book!==current || page!==activePage || !sameLogin())return;
    if(pos.conflict || pos.page!==page.number || pos.offset!==offlineOffset)throw Error("请先核对当前阅读位置");
    const projection=textProjection(page.text,book.corrections?.items,page.number);
    const selected=$("downloadTimer").value;
    const chapter=chapterAt(book.toc,book.format==="network",page.number,pos.offset,book.imagePublication);
    const until=selected==="chapter" && chapter ? book.toc[book.toc.indexOf(chapter)+1] : null;
    port.postMessage(JSON.stringify({type:"download",book:book.id,title:book.title,voice,
      rate:Number($("downloadRate").value),minutes:selected==="chapter"?0:Number(selected),
      cursor:{page:page.number,viewOffset:projection.view(pos.offset)},
      scope:{owner,id:book.id,tag:sha256(sessionToken),gen:book.gen,corrections:book.corrections?.revision??0,
        position:{page:pos.page,offset:pos.offset},until:until?{page:until.page,offset:until.offset||0}:null}}));
  });
  return {show,logout(){port?.postMessage('{"type":"logout"}');}};
})();
