"use strict";
const memoryView=(()=>{
  const refs=Object.values(stockImages).map(obj=>Object.fromEntries(
    Object.entries(obj).map(([k,v])=>[k,Uint8Array.from(atob(v),c=>c.charCodeAt(0))])));
  const live={};
  let files={}, revision=0;
  const offline=()=>el("memSource").value==="files";
  const ranges=[
    [0,64,"1780","Flash · Konstanten","V2.6 enthält eine 10-Byte-Kennung, gefolgt von 54 × FF."],
    [64,128,"17C0","Flash · Personalisierung","Separat erzeugte Flashseite. Bedeutung einzelner Bytes offen."],
    [128,148,"01C0","EEPROM · 20 B","Berechneter Teilblock. Hashverfahren nicht belegt."],
    [148,160,"01D4","EEPROM · 12 B","Separat kopierter Teil desselben Puffers."],
    [160,192,"01E0","EEPROM · 32 B","Die PC-Tools ordnen die Bytes über eine Tabelle um."]
  ];
  el("memLegend").innerHTML=ranges.map(([,,addr,name,tip],i)=>
    '<span class="mc'+i+'" title="'+tip+'">'+addr+' · '+name+'</span>').join("");
  const word=(bytes,i)=>bytes?.[i]==null?null:bytes[i]*256+bytes[i+1];
  const val=n=>n==null?"—":fmt(n,4);
  const cell=(s,cls="")=>'<td class="'+cls+'">'+s+'</td>';
  const diff=(a,b,start,end,offset=0)=>{
    let n=0;
    for(let i=start;i<end;i++) if(a[i]!==b[i-offset]) n++;
    return n;
  };
  function render(){
    const viewing=active==="memory", file=viewing&&offline();
    el("avrActions").hidden=file&&!flashRead;
    el("memSource").disabled=busy;
    el("memOpen").disabled=busy;
    el("readWords").disabled=busy||!flashAvailable();
    el("readWords").title=mode==="UART"?"Startet die Box im Bootloader neu. Beim Start können Lockbits gesetzt werden.":"Liest die EEPROM-Wörter 00–1F";
    if(!viewing) return;
    const src=file?files:live, {flash,window39:w,ee:full}=src;
    const ee=Array(512).fill(null);
    if(full) ee.splice(0,512,...full);
    if(w) ee.splice(448,64,...w.slice(128));
    const put=(addr,n)=>{if(Number.isInteger(n)){ee[addr]=n>>8;ee[addr+1]=n&255}};
    if(!file){
      src.words?.forEach((n,i)=>put(272+2*i,n));
      put(2,details.snBase);
      put(328,details.snExtension);
      put(330,Number(details.features));
      put(334,Number(details.section1f));
    }
    const app=refs.map(r=>flash?diff(flash,r.flash,0,6080):null);
    const match=app.indexOf(0);
    set("memVersion",flash?(match<0?"Anwendung unbekannt":"Anwendung V2."+(5+match)):(file?"Dateien":"Box"));
    el("memCompare").innerHTML=[["Anwendung",0,6080],["Flashseite",6080,6144],["Bootloader",6144,8192]].map(([label,a,b])=>{
      const data=flash||((a===6080&&w)?w:null);
      return "<tr>"+cell(label)+cell(val(a)+"–"+val(b-1))+refs.map(r=>{
        if(!data) return cell("—");
        const n=flash?diff(flash,r.flash,a,b):diff(r.flash,w,a,b,6016);
        return n?cell(n+" B abweichend","memDiff"):cell("Identisch","memOk");
      }).join("")+"</tr>";
    }).join("");
    const check=el("memCheck");
    const count=flash&&w?diff(flash,w,6016,6144,6016):null;
    check.className=count==null?"":count?"memDiff":"memOk";
    check.textContent=count==null?"Abgleich 1780–17FF · Flash und 0x39 erforderlich":(128-count)+" / 128 Flashbytes stimmen mit 0x39 überein";
    if(full&&w){
      const n=diff(full,w,448,512,320);
      check.textContent+=" · "+(64-n)+" / 64 EEPROM-Bytes stimmen überein";
      if(n) check.className="memDiff";
    }
    set("memCount",w?"0x39 · 192 B":"Aus Einzelabbildern · — fehlt");
    const lines=[];
    for(let i=0;i<192;i+=16){
      const addr=i<128?6016+i:320+i;
      let line=(i<128?"FLASH ":"EEP   ")+val(addr)+"  ";
      for(let j=i;j<i+16;j++){
        const k=ranges.findIndex(([a,b])=>j>=a&&j<b);
        const byte=w?w[j]:j<128?flash?.[6016+j]:ee[320+j];
        const other=j<128?flash?.[6016+j]:full?.[320+j];
        const mismatch=w&&other!=null&&byte!==other;
        line+='<span class="'+(byte==null?'missing':'mc'+k)+(mismatch?' conflict':'')+'" title="'+ranges[k][4]+
          (mismatch?' Abbild weicht ab ('+fmt(other,2)+').':'')+'">'+(byte==null?"——":fmt(byte,2))+'</span> ';
      }
      lines.push(line.trimEnd());
    }
    el("memHex").innerHTML=lines.join("\n");
    const map=[[0,2,"Offen"],[2,4,"SN-Basis · "+val(word(ee,2))],[4,16,"Offen"],[16,256,"8-Byte-Einträge · teilweise belegt"],[256,272,"Konstanten der Vorlagen"],[272,336,"Konfigurationswörter"],[336,448,"Offen"],[448,468,"Berechneter Teilblock"],[468,480,"Teilblock"],[480,512,"Umgeordnete Bytes"]];
    el("memMap").innerHTML=map.map(([a,b,label])=>"<tr>"+cell(val(a)+"–"+val(b-1))+cell(label)+cell(ee.slice(a,b).filter(x=>x!=null).length+" / "+(b-a)+" B")+"</tr>").join("");
    const labels={28:"SN-Erweiterung",29:"Features",31:"Section 1F"};
    let total=0;
    set("memValue",file?"BIN":"Box");
    el("memWords").innerHTML=Array.from({length:32},(_,i)=>{
      const a=272+2*i,n=word(ee,a);
      if(n!=null) total++;
      return "<tr>"+cell(fmt(i,2))+cell(val(a))+cell(labels[i]||"offen")+cell(val(n))+
        refs.map(r=>{const v=word(r.ee,a);return cell(val(v)+(n!=null&&n!==v?" ≠":""),n!=null&&n!==v?"memDiff":"")}).join("")+"</tr>";
    }).join("");
    set("memTotal",total+" / 32 · ≠ Abweichung zur Vorlage");
  }
  el("memSource").onchange=render;
  el("memOpen").onclick=()=>el("memFiles").click();
  async function loadFiles(list){
    if(busy) throw Error("Bitte laufende Aktion abwarten");
    const token=++revision,next={};
    for(const f of list){
      const key={8192:"flash",192:"window39",512:"ee"}[f.size];
      if(!key||next[key]) throw Error("Je eine BIN mit 8192, 192 oder 512 Bytes gemeinsam auswählen.");
      next[key]=new Uint8Array(await f.arrayBuffer());
    }
    if(token!==revision||busy) return;
    files=next;
    set("memHint",list.map(f=>f.name).join(" · ")+" · Neue Auswahl ersetzt alle Dateien.");
    el("memSource").value="files";
    tab("memory");
  }
  el("memFiles").onchange=async e=>{
    const list=Array.from(e.target.files);
    e.target.value="";
    if(list.length) await loadFiles(list).catch(error);
  };
  el("readWords").onclick=()=>run("32 EEPROM-Wörter lesen",async()=>{
    if(!flashAvailable()) throw Error("Zuerst Boxdaten lesen");
    const current=io;
    if(mode==="UART") await initialize(true);
    if(current!==io||mode!=="Bootloader") throw Error("Bootloader nicht bereit");
    const words=[];
    for(let i=0;i<32;i++){
      if(current!==io) throw Error("USB-Verbindung gewechselt");
      words.push(await current.word([0x55,i],"EEPROM "+fmt(i,2)));
    }
    if(current!==io) throw Error("USB-Verbindung gewechselt");
    live.words=words;
    update({snExtension:words[28],snBase:details.snBase,sn:65000*words[28]+details.snBase,
      features:"0x"+val(words[29]),section1f:"0x"+val(words[31])});
    log("32 EEPROM-Wörter · Prüfsummen gültig","OK");
  });
  return {live,render,loadFiles,reset(){for(const k of Object.keys(live)) delete live[k]}};
})();
