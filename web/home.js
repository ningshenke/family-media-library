"use strict";

// The home page and the full media browsers have different lifetimes.
// Share thumbnail requests between visible home rows, never between accounts.
const homeShelf = (() => {
  const posters = mediaThumbnails(id=>"/videos/"+id+"/poster",".homePoster");
  const albums = mediaThumbnails(id=>"/audio-covers/"+id,".homeAlbum");
  const labels = {library:"书籍",videos:"影视",music:"音乐",audioBooks:"有声书"};
  const host = document.getElementById("arrivals");
  let active="library", preferred="library", page=0, columns=0, sections={}, request, unavailable=false;
  let releases=[],catalog,latest=[];

  function artwork(node,kind,id) {
    const film=kind==="videos";
    node.classList.add(film?"homePoster":"homeAlbum");
    node.setAttribute("aria-hidden","true");
    node.dataset.tone=parseInt(id.slice(0,4),16)%5;
    (film?posters:albums).observe(node,id);
  }

  function discardCards() {
    for(const release of releases) release?.();
    releases=[];
    posters.detach(host);
    albums.detach(host);
    host.replaceChildren();
  }

  function clear(signOut=false) {
    if(signOut)preferred="library";
    request?.abort();
    request=null;
    discardCards();
    posters.clear();
    albums.clear();
    sections={};
    catalog=null;
    latest=[];
    unavailable=false;
    host.hidden=true;
    active="library";
    page=0;
  }

  function prepareBooks(list) {
    catalog=list;
    // Rank a series by its newest file. Reopening a book and adding it to
    // the personal shelf must not change the shared arrival order.
    const works=comicSeries.works(list,"");
    const names=new Map();
    for(const w of works) {
      w.order=w.group ? w.group.chapters.reduce((n,c)=>Math.max(n,c.book.libraryOrder||0),0)
        : w.book.libraryOrder||0;
      names.set(w.title,(names.get(w.title)||0)+1);
    }
    for(const w of works) w.duplicate=w.group && names.get(w.title)>1;
    latest=works.sort((a,b)=>b.order-a.order).slice(0,12);
  }

  function books(list,selected) {
    if(catalog!==list) prepareBooks(list);
    const only=latest.length===1 ? latest[0] : null;
    // A first visit to a single series can start at the first numbered
    // issue, without inventing a reading position or adding it to the shelf.
    const first=only?.group && only.recent.number!=null &&
      !list.some(b=>b.onShelf || b.page!=null || b.shelf?.mark==="finished") ? only : null;
    const recent=room.recent(list,selected,first);
    sections.library=only && recent ? [] : latest;
    draw();
    return recent;
  }

  async function load() {
    request?.abort();
    const job=request=new AbortController(), account=token;
    try {
      const data=await api("/home/arrivals","GET",undefined,job.signal);
      if(job.signal.aborted || account!==token || collection!=="shelf")return;
      Object.assign(sections,{videos:data.videos,music:data.music,audioBooks:data.audioBooks});
      unavailable=false;
    } catch(e) {
      if(job.signal.aborted || account!==token || e.status===404)return;
      unavailable=true;
    } finally {
      if(request===job)request=null;
    }
    draw();
  }

  function entry(item) {
    const kind=active, book=kind==="library", film=kind==="videos", music=kind==="music";
    const card=element("div","","arrival");
    const title=item.title;
    let note;
    if(book) {
      const open=button(title,()=>bookGallery.details(item),"arrivalName");
      releases.push(bookCovers.mount(card,item.cover,title,open,!!item.group));
      card.append(open);
      const b=item.book;
      note=item.group ? item.group.chapters.filter(c=>c.number!==null).length+" 话" :
        b.metadata?.author || (item.kind==="comic"?"漫画":b.format.toUpperCase())+" · "+b.pages+" 页";
      if(item.duplicate)note=item.group.folder;
    } else {
      const play=()=>film ? filmLibrary.playFromHome(item) : listening.openHome({id:item.id,music});
      const cover=button("",play,"arrivalPlay");
      cover.setAttribute("aria-label","播放《"+title+"》");
      const picture=element("span","","arrivalArt");
      artwork(picture,kind,item.id);
      picture.append(room.icon(film?"film":music?"music":"headset"),element("strong",title));
      cover.append(picture,room.icon("play"));
      card.append(cover,button(title,play,"arrivalName"));
      note=film ? item.series ? "剧集 · "+item.count+" 个文件" : item.group ? item.count+" 个版本" : "电影"
        : item.count+(music?" 首歌":" 章");
    }
    card.title=title+" · "+note;
    card.append(element("span",note,"arrivalNote"));
    return card;
  }

  function capacity() {
    const width=host.clientWidth;
    return width>=1060?7:width>=870?6:width>=710?5:width>=485?4:width>=310?3:2;
  }
  function draw(focus) {
    discardCards();
    const kinds=Object.keys(labels).filter(k=>sections[k]?.length);
    host.hidden=!kinds.length && !unavailable;
    if(host.hidden || $("home").hidden)return;
    columns=capacity();
    if(kinds.length) {
      if(kinds.includes(preferred))active=preferred;
      if(!kinds.includes(active)){active=kinds[0];page=0;}
      const head=element("div","","arrivalsHead");
      head.append(element("h2","最近入库"));
      const tabs=element("div","","arrivalKinds");
      tabs.setAttribute("role","group");
      tabs.setAttribute("aria-label","入库分类");
      if(kinds.length>1)for(const key of kinds) {
        const tab=button(labels[key],()=>{
          preferred=active=key;
          page=0;
          draw(key);
        });
        tab.dataset.kind=key;
        tab.setAttribute("aria-pressed",String(active===key));
        tabs.append(tab);
      }
      const rows=sections[active], pages=Math.ceil(rows.length/columns);
      page=Math.min(page,pages-1);
      const tools=element("div","","arrivalsNav");
      if(pages>1) {
        const flip=button("换一组",()=>{page=(page+1)%pages;draw("flip");});
        flip.prepend(room.icon("refresh"));
        flip.dataset.kind="flip";
        tools.append(flip);
      }
      // Navigation delegates to the same handler as the side and bottom bars.
      const all=element("button","全部"+labels[active]);
      all.onclick=()=>document.querySelector('#navigation [data-view="'+active+'"]').click();
      all.append(room.icon("right"));
      tools.append(all);
      head.append(tabs,tools);
      const rail=element("div","","arrivalRail");
      rail.style.setProperty("--columns",columns);
      rail.dataset.kind=active;
      rail.setAttribute("aria-live","polite");
      for(const item of rows.slice(page*columns,(page+1)*columns))rail.append(entry(item));
      host.append(head,rail);
      if(focus)head.querySelector('[data-kind="'+focus+'"]')?.focus({preventScroll:true});
    }
    if(unavailable)host.append(button("影音入库记录未载入，点此重试",load,"quiet"));
  }

  new ResizeObserver(()=>{
    if(host.clientWidth && columns!==capacity()) {
      const index=columns*page;
      page=Math.floor(index/capacity());
      draw();
    }
  }).observe(host);
  return {clear,books,load,artwork,multipleBooks:()=>sections.library?.length>1,detach:parent=>{posters.detach(parent);albums.detach(parent);}};
})();
