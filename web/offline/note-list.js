"use strict";

// Web and downloaded books use the same controls and quoted text. Each
// caller owns its access checks, persistence and navigation back to a book.
const emptyNoteFilter=()=>({q:"",tag:"",kind:"",book:"",space:""});
const foldNoteText=s=>s.replace(/[A-Z]/g,c=>c.toLowerCase());
function createNotebookView({element,icon,button,run,getScope,applyNoteScope,keyOf,locationOf,visit,decorate}){
  const noteSidebar=matchMedia("(min-width:1101px) and (min-height:540px)");
  const noteLabels={bookmark:"书签",highlight:"高亮",note:"批注",review:"书评"};
  function showNoteFields(open){
    $("noteFields").hidden=!open && !noteSidebar.matches;
    $("noteScope").setAttribute("aria-expanded",String(open));
  }
  // The file's labels and the tags on an individual annotation are
  // independent. Keep the file scope visible while refining the text query.
  function spaces(groups=[],hidden=false){
    const select=$("noteSpace"),current=getScope().space;
    select.replaceChildren(new Option("全部可见书籍",""));
    for(const [kind,label] of [["folder","虚拟文件夹"],["tag","文件标签"]]){
      const section=document.createElement("optgroup");
      section.label=label;
      const ordered=groups.filter(g=>g.category===kind).sort((a,b)=>
        a.name.localeCompare(b.name,"zh-CN",{numeric:true}));
      for(const group of ordered){
        const prefix=kind==="folder"?"文件夹":"标签";
        section.append(new Option(prefix+" · "+group.name,String(group.id)));
      }
      if(section.childElementCount)select.append(section);
    }
    if(hidden || current==="hidden")select.add(new Option("隐藏区","hidden"));
    // Never widen the scope after a group disappears on another device.
    if(current && ![...select.options].some(o=>o.value===current))
      select.add(new Option("原分组暂无可用书籍",current));
    select.value=current;
    select.parentElement.hidden=select.options.length<2;
  }
  function renderNoteScope(){
    $("noteSpace").value=getScope().space;
    const {q,kind,book,tag}=getScope();
    $("noteBook").value=book;
    $("noteTag").value=tag;
    $("noteTerm").value=q;
    $("noteTag").parentElement.hidden=kind==="bookmark" || kind==="review";
    $("noteTerm").placeholder=kind==="bookmark"?"搜书名或摘录":kind==="review"?"搜书名或书评":"搜书名、摘录、批注";
    for(const btn of $("noteKind").children)btn.setAttribute("aria-pressed",String(btn.dataset.kind===kind));
    const criteria=$("noteCriteria");
    criteria.replaceChildren();
    function chip(field,title){
      const clear=button("",()=>applyNoteScope({...getScope(),[field]:""}));
      clear.type="button";
      clear.title="移除筛选 · "+title;
      clear.setAttribute("aria-label",clear.title);
      clear.append(element("span",title),icon("close"));
      criteria.append(clear);
    }
    if(book)chip("book",$("noteBook").selectedOptions[0]?.dataset.title || "此书");
    if(tag)chip("tag","#"+tag);
    if(q)chip("q","“"+q+"”");
    criteria.hidden=!criteria.childElementCount;
  }
  function markQuery(host,value){
    const q=getScope().q;
    if(!q){host.textContent=value;return;}
    // Match the server's ASCII case folding without changing original offsets.
    const text=foldNoteText(value),needle=foldNoteText(q);
    let at=0,start;
    while((start=text.indexOf(needle,at))!==-1){
      host.append(value.slice(at,start),element("mark",value.slice(start,start+q.length)));
      at=start+q.length;
    }
    host.append(value.slice(at));
  }
  function notebookEntry(item){
    const row=element("article","","entry");
    row.dataset.key=keyOf(item);
    row.dataset.kind=item.kind;
    const head=element("div","","entryHead");
    const label=noteLabels[item.kind];
    const badge=element("span",label,"entryKind");
    badge.prepend(icon(item.kind==="bookmark"?"bookmark":item.kind==="note"?"note":"highlight"));
    const scope=button("",()=>applyNoteScope({...getScope(),book:item.book}),"entryBook");
    scope.title="查看《"+item.title+"》的笔记";
    markQuery(scope,item.title);
    head.append(badge,scope);
    decorate(head,item,label);
    const open=button("",()=>visit(item,row),"resultButton");
    const quote=element("span","","entryQuote");
    quote.dataset.color=item.color || "";
    if(item.kind==="review"){
      const term=foldNoteText(getScope().q);
      const at=Math.max(0,foldNoteText(item.quote).indexOf(term)-48);
      const end=at+260;
      markQuery(quote,(at?"…":"")+item.quote.slice(at,end)+(end<item.quote.length?"…":""));
    }else markQuery(quote,item.quote || "空白页");
    open.append(quote);
    if(item.note){
      const thought=element("span","","entryThought");
      markQuery(thought,item.note);
      open.append(thought);
    }
    const place=element("span","","entryLocation");
    const location=locationOf(item);
    if(item.anchor==="matched"){
      place.textContent=[item.chapter,location].filter(Boolean).join(" · ");
      place.append(icon("right"));
    }else{
      open.disabled=true;
      place.textContent=location+" · "+(item.reason || (item.anchor==="changed"?"此处正文已变化":"原书暂不可用"));
    }
    open.append(place);
    row.append(head,open);
    if(item.tags.length){
      const tags=element("div","","entryTags");
      for(const tag of item.tags){
        const chip=button("",()=>applyNoteScope({...getScope(),tag}));
        markQuery(chip,"#"+tag);
        tags.append(chip);
      }
      row.append(tags);
    }
    return row;
  }
  noteSidebar.addEventListener("change",()=>showNoteFields(false));
  $("noteScope").onclick=()=>{
    const show=$("noteFields").hidden;
    showNoteFields(show);
    if(show)$("noteBook").focus({preventScroll:true});
    else renderNoteScope();
  };
  const apply=(kind=getScope().kind)=>applyNoteScope({q:$("noteTerm").value.trim(),
    tag:$("noteTag").value.trim(),kind,book:$("noteBook").value,space:getScope().space});
  $("noteSpace").onchange=()=>run(()=>applyNoteScope({...getScope(),book:"",space:$("noteSpace").value,
    q:$("noteTerm").value.trim(),tag:$("noteTag").value.trim()}));
  $("noteFilter").onsubmit=e=>{e.preventDefault();run(()=>apply());};
  $("noteBook").onchange=()=>run(()=>apply());
  for(const btn of $("noteKind").children)btn.onclick=()=>run(()=>apply(btn.dataset.kind));
  return {spaces,fields:showNoteFields,scope:renderNoteScope,entry:notebookEntry};
}
