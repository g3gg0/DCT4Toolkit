"use strict";
// Replay order is not instruction order. Keep different timer sweeps separate
// and use addresses only to order nearby observations within a visit.
const replayFlow = (() => {
  const hex = n => (n >>> 0).toString(16).toUpperCase().padStart(8, "0");
  const radius = 16; // bytes: allow local gaps and backward jitter, not arbitrary jumps
  const thumb = cpsr => !!(cpsr & 32);
  const stride = cpsr => thumb(cpsr) ? 2 : 4;

  function visits(frames) {
    const windows = [];
    for (const f of frames) {
      if (f.status !== "observed") continue;
      let w = windows.at(-1);
      if (!w || w.delta !== f.delta || w.delay !== f.delay) {
        w = {delta:f.delta, delay:f.delay, samples:[]};
        windows.push(w);
      }
      w.samples.push(f);
    }
    const result = [];
    let last, sweep = 0;
    for (const w of windows) {
      if (!last || last.delta !== w.delta || w.delay > last.end) {
        last = null;
        sweep++;
      }
      const groups = [];
      for (const f of w.samples.sort((a,b)=>a.pc-b.pc)) {
        const group = groups.at(-1);
        if (!group || f.pc-group.at(-1).pc > radius) groups.push([f]);
        else group.push(f);
      }
      // When both sides of a transfer occur in one window, prefer the
      // cluster continuing the preceding window, even for a backward jump.
      if (last && last.end-w.delay===1) {
        const continuation = groups.findIndex(g=>g[0].pc<=last.high+radius && g.at(-1).pc>=last.low-radius);
        if (continuation>0) groups.unshift(...groups.splice(continuation,1));
      }
      for (const group of groups) {
        const low=group[0].pc, high=group.at(-1).pc;
        const gap=last && last.end-w.delay>1;
        // The adaptive search also emits the last matching sample before a
        // change. Keep that endpoint with its previous state, not a new visit.
        const previous = last?.rows.get(low);
        const sameEndpoint = gap && groups.length === 1 && low === high &&
          last.low === low && last.high === high && previous &&
          previous.concat(group).every(f => f.r.every((value,i) => value === group[0].r[i]));
        const revisit = previous && low < last.low && last.end > w.delay && !last.mixed;
        if (!last || (gap && !sameEndpoint) || revisit || low>last.high+radius || high<last.low-radius) {
          last={sweep,delta:w.delta,start:w.delay,end:w.delay,low,high,gap,rows:new Map(),mixed:false};
          result.push(last);
        }
        last.mixed ||= groups.length>1;
        last.end=w.delay;
        last.low=low;
        last.high=high;
        for (const f of group) {
          if (!last.rows.has(f.pc)) last.rows.set(f.pc,[]);
          last.rows.get(f.pc).push(f);
        }
      }
    }
    for (const visit of result) visit.rows=[...visit.rows].sort(([a],[b])=>a-b);
    return result;
  }

  function stable(samples,index) {
    const value=samples[0].r[index];
    return samples.every(f=>f.r[index]===value) ? value : null;
  }
  function mode(samples) {
    const first=thumb(samples[0].r[16]);
    return samples.every(f=>thumb(f.r[16])===first)?first:null;
  }
  function sequential([pc,a],[next,b]) {
    const state=mode(a);
    return state!==null && state===mode(b) && next===((pc+(state?2:4))>>>0);
  }

  function hint([pc,a],[next,b],transfer) {
    const notes=[];
    const modeA=mode(a), modeB=mode(b);
    if(modeA!==null && modeB!==null && modeA!==modeB)
      return "Mode switch? "+(modeA?"Thumb → ARM":"ARM → Thumb")+" · CPSR.T changed → ~"+hex(next);
    if (transfer) {
      const lr=stable(a,14), after=stable(b,14);
      const target=" → ~"+hex(next);
      if (lr!==null && after!==null && lr!==after) {
        // A Thumb BL may have been sampled between its two halfwords.
        const distance=(after-1)-pc;
        const near=(after&1) && (distance===2 || distance===4);
        notes.push((near?"BL?":"Call?")+target+" · LR "+hex(lr)+" → "+hex(after));
      } else if (lr!==null && (lr&1) && lr-1===next) {
        notes.push("Return?"+target+" · matches LR");
      } else {
        notes.push("Branch?"+target+" · condition unknown");
      }
    } else if (sequential([pc,a],[next,b]) && a.at(-1).delay-b[0].delay<=1 && a[0].delay>=b.at(-1).delay) {
      const sp=stable(a,13), after=stable(b,13);
      if (sp!==null && after!==null && sp!==after) {
        const diff=after-sp;
        notes.push("SP "+(diff>0?"+":"")+diff);
        if (Math.abs(diff)<=36 && diff%4===0)
          notes.push((diff<0?"PUSH?":"POP?")+" ("+Math.abs(diff)/4+" words) / SP adjustment");
      }
    }
    return notes.join(" · ");
  }

  function registerDelta(cell,entry,successor) {
    cell.className="traceRegisters";
    const delta=document.createElement("div");
    delta.className="traceRegisterDelta";
    cell.append(delta);
    const [pc,hits]=entry;
    if(!successor){
      delta.textContent="No comparable successor capture";
      return;
    }
    const [target,after]=successor;
    const changes=[], mixed=[];
    for(let i=0;i<=16;i++){
      if(i===15)continue; // LR_irq is the resume address plus four.
      const name=i===16?"CPSR":"R"+i;
      const a=stable(hits,i), b=stable(after,i);
      if(a===null || b===null){
        mixed.push(name);
      }else if(a!==b){
        changes.push(name+": "+hex(a)+" → "+hex(b));
      }
    }
    delta.title=hex(pc)+" → "+hex(target)+" · separate replays";
    if(changes.length){
      const changed=document.createElement("span");
      changed.className="regChanged";
      changed.textContent=changes.join(", ");
      delta.append(changed);
    }
    if(mixed.length)delta.append((changes.length?" · ":"")+"Varies: "+mixed.join(", "));
    if(!changes.length && !mixed.length)delta.textContent="No register changes";
    if(!sequential(entry,successor))delta.prepend("~ → "+hex(target)+" · ");
  }

  function render(body,frames,decorate) {
    const blocks=visits(frames);
    const fragment=document.createDocumentFragment();
    blocks.forEach((v,i)=>{
      const following=blocks[i+1];
      const heading=document.createElement("tr");
      heading.className="traceBlock";
      const title=heading.insertCell();
      title.colSpan=4;
      title.textContent="Window "+v.sweep+" · DMA count "+v.delta+" · delay "+v.start+" → "+v.end+
        " · ~"+hex(v.rows[0][0])+"–"+hex(v.rows.at(-1)[0])+
        (v.gap?" · sampling gap":"")+(v.mixed?" · overlapping window":"");
      fragment.append(heading);
      v.rows.forEach((entry,j)=>{
        const [pc,hits]=entry;
        const row=document.createElement("tr");
        const next=v.rows[j+1];
        const transition=!next && following && following.sweep===v.sweep && !following.gap;
        const evidence=next?hint(entry,next,false):transition?hint(entry,following.rows[0],true):"";
        const addressCell=row.insertCell();
        addressCell.textContent=hex(pc);
        const profile=document.createElement("button");
        profile.type="button";
        profile.className="probeOne";
        profile.textContent="▶";
        profile.setAttribute("aria-label","Profile "+hex(pc));
        profile.dataset.tracePc=String(pc);
        profile.dataset.traceDelay=String(hits.at(-1).delay);
        profile.dataset.traceCount=String(v.delta);
        addressCell.append(profile);
        const opcode=row.insertCell();
        opcode.textContent=evidence || "—";
        row.insertCell().textContent=hits.length;
        const details=document.createElement("details");
        details.dataset.hit=v.sweep+":"+v.start+":"+pc;
        const summary=document.createElement("summary");
        const delays = [...new Set(hits.map(hit => hit.delay))];
        summary.textContent="Registers · delay "+delays.join(", ");
        const pre=document.createElement("pre");
        details.append(summary,pre);
        details.ontoggle=()=>{
          if (!details.open) return;
          pre.textContent=hits.map(f=>"Delay "+f.delay+
            (f.nopScan ? " · NOP scan: DMA "+f.nopScan.count+", actual delay "+f.nopScan.actualDelay : "")+
            " · resume "+hex(pc)+"\n"+
            f.r.map((x,k)=>(k===16?"CPSR":k===15?"LR_irq":"R"+k)+"="+hex(x)).join("  ")).join("\n\n");
        };
        const timeAdjacent=next && hits.at(-1).delay-next[1][0].delay<=1 && hits[0].delay>=next[1].at(-1).delay;
        const fromMode=mode(hits), toMode=next?mode(next[1]):null;
        const exchange=fromMode!==null && toMode!==null && fromMode!==toMode;
        const adjacent=timeAdjacent && (sequential(entry,next) || exchange);
        const cell=row.insertCell();
        registerDelta(cell,entry,adjacent?next:transition?following.rows[0]:null);
        cell.append(details);
        decorate?.(hits,opcode,cell);
        fragment.append(row);
      });
    });
    body.replaceChildren(fragment);
  }
  function attach(select,grid,decorate) {
    const listing=grid.querySelector("table");
    const timeline=document.createElement("table");
    const caption=timeline.createCaption();
    caption.textContent="Estimated block order across replays · PCs sorted locally · ? = hypothesis, not a decoded instruction";
    const header=timeline.createTHead().insertRow();
    for (const text of ["Resume PC","Evidence / hypothesis","Hits","Registers"]) {
      const th=document.createElement("th");
      th.textContent=text;
      header.append(th);
    }
    const body=timeline.createTBody();
    timeline.hidden=true;
    grid.append(timeline);
    let frames=[];
    function update() {
      if (timeline.hidden) return;
      const opened=new Set([...body.querySelectorAll("details[open]")].map(d=>d.dataset.hit));
      render(body,frames,decorate);
      for (const d of body.querySelectorAll("details")) {
        if (opened.has(d.dataset.hit)) d.open=true;
      }
    }
    select.onchange=()=>{
      const time=select.value==="time";
      timeline.hidden=!time;
      listing.hidden=time;
      update();
      grid.scrollTop=0;
    };
    function reset(source) {
      frames=source||[];
      select.disabled=!source;
      if(!source)select.value="address";
      body.replaceChildren();
      select.onchange();
    }
    return {reset,update};
  }
  return {visits,hint,render,attach,thumb,stride};
})();
if(typeof module!=="undefined") module.exports=replayFlow;
