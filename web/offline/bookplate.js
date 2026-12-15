"use strict";

// Static artwork only. User-provided titles are assigned via textContent below.
document.body.insertAdjacentHTML("afterbegin", `<svg id="bookLandscapes" width="0" height="0" aria-hidden="true">
  <defs>
    <g id="inkBirds" fill="none" stroke="var(--pine)" stroke-width="1.3" stroke-linecap="round">
      <path d="M0 4Q5 2 9 7Q11 1 17 0M19 10Q22 9 25 12Q26 8 30 7M-9 13Q-6 12 -4 15Q-2 12 1 12"/>
    </g>
    <path id="inkPine" d="M0 0l-4 13 2-1-5 9 4-2-6 10 7-3-1 7h6l-1-7 7 3-6-10 4 2-5-9 2 1Z"/>
    <g id="inkFerry">
      <circle cx="122" cy="37" r="22" fill="var(--sun)"/>
      <use href="#inkBirds" x="52" y="19"/>
      <path fill="var(--mist)" d="M0 31L24 39 31 38 57 55 72 50 80 51 107 37 124 45 136 43 159 52 180 39V130H0Z"/>
      <path fill="var(--hill)" d="M0 45L15 48 44 61 69 66 98 60 132 48 144 49 166 35 180 34V130H0Z"/>
      <path fill="var(--pine)" opacity=".7" d="M0 55L33 60 40 66 68 70 86 79 119 73 133 65 142 66 180 51V130H0Z"/>
      <path fill="var(--lake)" d="M0 75H180V130H0Z"/>
      <path fill="var(--sun)" opacity=".75" d="M86 77H156L102 80 137 82 114 85 131 86 112 88 125 90 103 92 113 88 101 87 116 84 98 83 119 80Z"/>
      <path fill="var(--pine)" d="M0 65L34 74 58 76 74 80 0 82ZM180 68L149 79 120 80 134 84 180 85ZM66 99Q86 101 103 98L97 103H72Z"/>
      <path fill="var(--paper)" d="M85 62Q81 87 71 95L85 94ZM87 76L87 94 98 95Z"/>
      <path stroke="var(--pine)" d="M86 61V101"/>
      <path fill="var(--pine)" d="M0 91Q29 93 63 109T180 94V130H0Z"/>
    </g>
    <g id="inkSummit">
      <circle cx="54" cy="47" r="29" fill="var(--sun)"/>
      <path fill="var(--mist)" d="M0 73L13 51 37 38 68 57 78 51 108 69 144 34 180 58V130H0Z"/>
      <path fill="var(--hill)" d="M0 40L18 62 24 61 40 74 63 57 78 61 99 36 106 36 124 13 145 39 152 38 180 62V130H0Z"/>
      <path fill="var(--paper)" opacity=".8" d="M78 61L99 36 106 36 124 13 145 39 127 27 131 41 120 32 104 55 109 39 97 47 101 40Z"/>
      <path fill="var(--pine)" opacity=".65" d="M0 56L43 78 67 82 80 72 101 68 128 47 147 51 180 37V130H0Z"/>
      <path fill="var(--lake)" d="M0 84L60 93 131 77 109 84 180 76V130H0Z"/>
      <g fill="var(--pine)">
        <path d="M0 73L95 113 142 91 180 86V130H0Z"/>
        <use href="#inkPine" transform="translate(11 33) scale(1.55)"/>
        <use href="#inkPine" x="30" y="61"/><use href="#inkPine" x="43" y="66"/>
        <use href="#inkPine" x="153" y="66"/><use href="#inkPine" transform="translate(168 45) scale(1.5)"/>
      </g>
    </g>
    <g id="inkPagoda">
      <circle cx="64" cy="35" r="21" fill="var(--sun)"/>
      <use href="#inkBirds" x="95" y="6"/>
      <path fill="var(--mist)" d="M0 40Q40 24 82 53T180 50V130H0Z"/>
      <path fill="var(--hill)" d="M0 61Q57 42 110 75L180 48V130H0Z"/>
      <path fill="var(--lake)" d="M0 68Q41 90 127 82L180 69V130H0Z"/>
      <path fill="var(--pine)" d="M0 94Q58 90 88 78T180 59V130H0Z"/>
      <path fill="var(--pine)" d="M128 19L130 33Q135 38 142 37L135 41V45Q142 49 146 48L136 53V57Q144 63 149 61L138 67V76H118V67L107 61Q112 63 120 57V53L110 48Q114 49 121 45V41L114 37Q121 38 126 33Z"/>
      <path stroke="var(--sun)" stroke-width="2" stroke-dasharray="2 3" d="M123 43H134M123 55H134M123 68H134"/>
      <g fill="var(--pine)">
        <use href="#inkPine" x="94" y="49"/><use href="#inkPine" x="81" y="59"/>
        <use href="#inkPine" x="155" y="35"/><use href="#inkPine" transform="translate(171 16) scale(1.65)"/>
        <use href="#inkPine" transform="translate(17 49) scale(1.55)"/><use href="#inkPine" x="33" y="67"/>
      </g>
      <path fill="var(--lake)" opacity=".65" d="M122 74Q84 83 107 90T79 130H22Q108 102 92 93T122 74Z"/>
    </g>
    <g id="inkBeacon">
      <circle cx="54" cy="58" r="34" fill="var(--sun)"/>
      <path fill="var(--mist)" d="M0 56 35 75 64 70 99 80 180 47V130H0Z"/>
      <path fill="var(--lake)" d="M0 84H180V130H0Z"/>
      <path fill="var(--sun)" d="M24 84H83L53 87 73 90 44 94 68 97 49 99 61 102 54 109 29 96 49 93 32 90 55 88Z"/>
      <path fill="var(--hill)" d="M180 61 140 71 132 82 88 86 112 90 180 89Z"/>
      <path fill="var(--pine)" d="M180 69 139 81 101 79 77 91 85 99 45 110 0 106V130H180Z"/>
      <path fill="var(--paper)" d="m117 38-7 45 23-3-6-42Z"/>
      <path fill="var(--hill)" d="m123 40 3 41 7-1-6-42Zm-10 21 16-5 1 8-18 5Z"/>
      <path fill="var(--pine)" d="M112 36h20l-3 5h-14Zm2-9 8-8 8 8v10h-16ZM118 71h4v13h-4Z"/>
      <path fill="var(--sun)" d="M117 28h10v7h-10Z"/>
      <path fill="var(--sun)" opacity=".38" d="M120 30 0 6v30l120-3Z"/>
      <use href="#inkBirds" x="36" y="22"/>
      <path d="M89 108h28l-10 3h30M6 94h18" stroke="var(--lake)" stroke-width="1.6" fill="none"/>
    </g>
    <g id="inkBridge">
      <circle cx="123" cy="46" r="25" fill="var(--sun)"/>
      <path fill="var(--mist)" d="M0 39Q15 48 41 56L78 43 145 68 180 54V130H0Z"/>
      <path fill="var(--paper)" d="M9 53h32v27H9Zm31 3h23v22H40Zm86 6h31v23h-31Zm31-10h23v32h-23Z"/>
      <path fill="var(--hill)" d="M0 56 21 36 43 51 55 43 71 59H39v-3Zm119 7 19-15 14 8 16-19 12 13v5h-20v8ZM23 60h5v14h-5ZM148 67h4v8h-4Z"/>
      <path fill="var(--lake)" d="M0 78H180V130H0Z"/>
      <path fill="var(--sun)" d="M76 87h43l-22 4 10 3-26 1 12-5Zm-4 15h29l-17 4Z"/>
      <path fill="var(--pine)" d="M0 75C52 77 56 58 90 58s43 19 90 17v14h-66c-3-30-45-30-48 0H0Z"/>
      <path stroke="var(--pine)" d="M0 71C52 73 56 54 90 54s43 19 90 17M55 63v8m70-8v8M90 54v7" stroke-width="2" fill="none"/>
      <path fill="var(--hill)" opacity=".62" d="M0 94h64l-33 7 28 5-59 10Zm180-2h-66l19 6-10 5 57 15Z"/>
      <path fill="var(--pine)" d="M0 112Q33 97 64 122L108 130H0Zm111-1q26 6 47-1l-10 9h-27Z"/>
      <use href="#inkBirds" x="65" y="22"/>
    </g>
    <g id="inkOrbit">
      <circle cx="87" cy="75" r="50" fill="var(--pine)"/>
      <circle cx="87" cy="75" r="44" fill="none" stroke="var(--lake)" stroke-width="1"/>
      <g transform="rotate(-27 87 75)">
        <ellipse cx="87" cy="75" rx="85" ry="20" fill="none" stroke="var(--hill)" stroke-width="3"/>
        <circle cx="87" cy="75" r="29" fill="var(--sun)"/>
        <path d="M85 46A29 29 0 1 1 59 82Q100 90 85 46Z" fill="var(--hill)"/>
        <path d="M2 75a85 20 0 0 0 170 0" fill="none" stroke="var(--paper)" stroke-width="2"/>
        <circle cx="146" cy="89" r="5" fill="var(--sun)"/>
      </g>
      <path fill="var(--sun)" d="m35 20 2 9 8 2-8 2-2 9-2-9-8-2 8-2Zm108 64 2 8 8 2-8 2-2 8-2-8-8-2 8-2ZM93 6l1 5 5 1-5 1-1 5-1-5-5-1 5-1Z"/>
      <path fill="var(--pine)" d="M0 115 57 127 133 121 180 101V130H0Z"/>
    </g>
    <g id="inkLeaf">
      <path fill="var(--hill)" d="M0 98Q35 60 92 84T180 64V130H0Z"/>
      <circle cx="108" cy="55" r="37" fill="var(--sun)"/>
      <path fill="var(--mist)" d="M0 78Q22 77 69 96T180 62V130H0Z"/>
      <path fill="var(--lake)" d="M66 87q21-2 59-2l-19 3 18 3-37 1Z"/>
      <g stroke="var(--pine)" fill="none">
        <path d="M8 130Q28 56 65 11M34 130Q40 69 91 49M156 130q-10-54 24-87" stroke-width="4"/>
        <path d="M29 72Q54 46 100 41M44 41Q28 23 5 27M153 104Q135 75 120 72" stroke-width="1.6"/>
      </g>
      <path fill="var(--pine)" d="M44 40Q16 64 0 56Q23 42 44 40Q24 40 6 19Q28 20 44 40ZM60 53Q86 29 119 41Q95 46 72 48Q99 52 107 70Q92 68 60 53ZM47 84Q68 70 98 80Q72 90 47 84Q77 90 80 112Q64 105 47 84ZM155 103Q151 70 128 60Q128 79 155 103Q129 86 107 94Q132 108 155 103ZM0 105Q59 130 104 115T180 95V130H0Z"/>
      <use href="#inkBirds" x="132" y="15"/>
    </g>
  </defs>
</svg>`);

function drawBookplate(art, id, title) {
  const seed = parseInt(id.slice(0, 8), 16) || 0;
  art.dataset.tint = seed % 8;
  const ns = "http://www.w3.org/2000/svg";
  const scene = document.createElementNS(ns, "svg");
  scene.setAttribute("aria-hidden", "true");
  scene.setAttribute("viewBox", "0 0 180 130");
  scene.setAttribute("preserveAspectRatio", "none");
  scene.classList.add("bookLandscape");
  const drawing = document.createElementNS(ns, "use");
  const scenes = ["#inkFerry", "#inkSummit", "#inkPagoda", "#inkBeacon", "#inkBridge", "#inkOrbit", "#inkLeaf"];
  // Keep the established palette, but vary the scene independently. Never
  // derive it from a mutable filename, title or the order on this shelf.
  let pattern=2166136261;
  for(const ch of id)pattern=Math.imul(pattern^ch.charCodeAt(0),16777619)>>>0;
  drawing.setAttribute("href", scenes[(pattern >>> 16) % scenes.length]);
  if(pattern & 256)drawing.setAttribute("transform","translate(180 0) scale(-1 1)");
  scene.append(drawing);
  // The full title stays in the library and accessible name. Reserve a
  // separate line for the volume so neighboring books remain distinguishable.
  const width=text=>Array.from(text).reduce((n,c)=>n+(c.codePointAt(0)<128 ? .6 : 1),0);
  let label=title.trim(),volume="";
  if(width(label)>10){
    const suffix=label.match(/[\s·•（(【\[-]*(第?[零〇一二三四五六七八九十百千两0-9０-９]+[部册卷集篇]|[上下中终][部册卷篇]|(?:vol(?:ume)?\.?|book)\s*[\divxlc]+)[）)】\]]?$/iu);
    if(suffix && suffix.index>0 && width(suffix[1])<=7){
      volume=suffix[1];
      label=label.slice(0,suffix.index).trimEnd();
    }
    if(width(label)>10){
      let prefix="";
      for(const c of label){
        if(width(prefix+c)>8.5)break;
        prefix+=c;
      }
      if(/[a-z0-9]/i.test(label[prefix.length]||"") && /\s/.test(prefix))
        prefix=prefix.replace(/\s+[a-z0-9]+$/i,"");
      label=prefix.trimEnd()+"…";
    }
  }
  const size=width(label);
  art.dataset.length=volume ? "long" : size>8 ? "medium" : size>4 ? "short" : "mini";
  const name=document.createElement("span");
  name.className="spineTitle";
  name.textContent=label;
  if(label!==title)art.title=title;
  if(volume){
    const suffix=document.createElement("small");
    suffix.textContent=volume;
    name.append(suffix);
  }
  art.append(scene,name);
}
