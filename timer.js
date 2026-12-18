"use strict";
const timerTrace = (() => {
  const payloads = tracePayloads.payloads;
  for (const [name, payload] of Object.entries(payloads)) {
    el("timerPayload").add(
      new Option(name + " · " + payload.length + " B", name),
    );
  }
  function showPayload() {
    const payload = payloads[el("timerPayload").value];
    el("timerObjectSave").disabled = !payload.relocatable;
    set(
      "timerPayloadInfo",
      payload.endianness +
        " endian · RAM 0x" +
        fmt(payload.loadAddress) +
        " · Entry 0x" +
        fmt(payload.entryPoint),
    );
  }
  function refreshUpload(){
    el("branchGo").disabled=busy || !hardwareSession();
    for(const button of el("opGrid").querySelectorAll(".probeOne"))
      button.disabled=busy;
    el("profGo").disabled = busy || !hardwareSession();
    el("opGo").disabled = busy || !hardwareSession();
    el("calibHardware").disabled = busy || !hardwareSession();
    el("markerHardware").disabled = busy || !hardwareSession();
  }
  function hardwareSession() {
    return device?.opened && loader?.io === io &&
      loader?.asic === 0x1120 && loader.liveShell === "u_shell_v5.fia" ? loader : null;
  }
  const profiles=new WeakMap();
  let latestProfile=0;
  function displayProfile(cell,registers,result) {
    const {opcode,confidence=0,text}=result;
    const stars=document.createElement("span");
    stars.className="profileStars";
    stars.textContent="★".repeat(Math.floor(confidence));
    if(confidence%1){
      const half=document.createElement("span");
      half.className="halfStar";
      half.textContent="☆";
      stars.append(half);
    }
    stars.append("☆".repeat(5-Math.ceil(confidence)));
    stars.title="Behavioral confidence "+confidence+"/5 · "+result.reason;
    stars.setAttribute("aria-label",stars.title);
    cell.replaceChildren(opcode," ",stars);
    cell.title=stars.title;
    if(result.llm?.instruction){
      cell.append(" · LLM: "+result.llm.instruction+" ("+result.llm.confidence+"%)");
    }
    if(result.candidate && result.candidate!==opcode && result.candidate!==result.llm?.instruction)
      cell.append(" · Candidate: "+result.candidate);
    if(result.agentStatus)cell.append(" · "+result.agentStatus);
    let log=registers.querySelector(".traceAnalysisReport");
    if(!log){
      log=document.createElement("details");
      log.className="traceAnalysisReport";
      log.dataset.hit="log:"+registers.querySelector("details").dataset.hit;
      const title=document.createElement("summary");
      title.textContent="Profile log";
      log.append(title,document.createElement("pre"));
      registers.append(log);
    }
    log.querySelector("pre").textContent=text+(result.llm?.instruction?
      "\n\nLM Studio guess ("+result.llm.model+"): "+result.llm.instruction+
        " · "+result.llm.confidence+"%\n"+result.llm.reason:"")+
      (result.agentStatus?"\n\n"+result.agentStatus:"")+
      (result.agentNotes?.length?"\n\n"+result.agentNotes.join("\n"):"")+
      (result.probes??[]).map(({label,plan,measurement,checks})=>
        "\n\n"+label+" · "+plan.reason+"\nRegisters: "+plan.registers.map(({register,value})=>
          "R"+register+"=0x"+fmt(value)).join(", ")+"\nWatch words: "+
        plan.words.map(address=>"0x"+fmt(address)).join(", ")+
        (measurement?"\n"+measurement.after.flatMap((value,i)=>
          value===measurement.before[i]?[]:[names[i]+": "+fmt(measurement.before[i])+
            " → "+fmt(value)]).join(", ")+"\n"+measurement.memory.map(({address,before,after})=>
          "0x"+fmt(address)+": "+fmt(before)+" → "+fmt(after)).join("\n"):"")+
        (checks?"\n"+checks.filter(c=>c.explicit || c.expected!==c.actual).map(({name,expected,actual})=>name+" expected "+fmt(expected)+
          ", observed "+(actual===undefined?"unavailable":fmt(actual))).join("\n"):"")
      ).join("");
  }
  const timeline=replayFlow.attach(el("flowOrder"),el("opGrid"),(hits,cell,registers)=>{
    const hit=hits.findLast(f=>profiles.has(f));
    if(hit)displayProfile(cell,registers,profiles.get(hit));
  });
  function resetListing(observed=false) {
    el("singleProfile").hidden=true;
    if(!observed)timeline.reset();
    el("opBody").replaceChildren();
    const headings=el("opAddressHeading").parentElement.cells;
    headings[1].hidden=observed;
    headings[2].textContent=observed?"Opcode":"Instruction";
    headings[2].title=observed?"Inferred instruction from the transition starting at this address":"";
    headings[0].title=observed?"Instruction address inferred from the before-capture PC":"";
    set("opAddressHeading","Address");
    el("opGrid").scrollTop=0;
  }
  function registerDetails(row,render) {
    const details=document.createElement("details");
    const summary=document.createElement("summary");
    summary.textContent="Registers";
    const pre=document.createElement("pre");
    details.append(summary,pre);
    row.insertCell().append(details);
    const refresh=()=>{
      if(details.open)pre.replaceChildren(render());
    };
    details.ontoggle=refresh;
    return {details,refresh};
  }
  function listingRow(address,hex,initial,describe) {
    const tr=el("opBody").insertRow();
    for(const text of [fmt(address),hex,"unk",initial]) tr.insertCell().textContent=text;
    const probe=Loader.probeForHex(hex);
    const branch=Loader.ramBranchProbes.find(op=>fmt(op,4)===hex);
    const supported=probe!==null || branch!==undefined;
    const play=document.createElement("button");
    play.className="probeOne";
    play.textContent="▶";
    play.title=supported?"Profile in test RAM":"Analyze logged opcode in test RAM";
    play.setAttribute("aria-label","Profile "+fmt(address)+" · "+hex);
    play.disabled=busy;
    tr.cells[0].append(play);
    let evidence=null;
    const failures=[];
    const {details,refresh}=registerDetails(tr,()=>{
      const block=document.createDocumentFragment();
      if(evidence)block.append("RAM replay · "+hex+"\n",
        !supported?loggedOpcodeDetails(evidence):
          branch===undefined?probeDetails(evidence,probe):branchDetails(evidence),"Original frames\n");
      block.append(describe());
      if(failures.length)block.append("\nRecovery history\n"+failures.join("\n"));
      return block;
    });
    if(supported)
      play.title="Profile "+hex+" in test RAM · "+(branch===undefined?"four input vectors":"16 NZCV combinations");
    play.onclick=()=>{
        if(busy)return;
        details.open=true;
        refresh();
        const current=hardwareSession();
        if(!current){
          set("opStatus","Log analysis only · connect the UPP 1120 shell to replay");
          return;
        }
        const stop=el("profStop"), frames=[], completed=new Set();
        failures.length=0;
        evidence=null;
        let stopped=false;
        const status=msg=>set("opStatus",fmt(address)+" · "+hex+" · RAM replay · "+msg);
        stop.hidden=stop.disabled=false;
        stop.onclick=()=>{stopped=true;stop.disabled=true;status("Stopping after current call…")};
        return phoneAction("Profile "+hex,async(current,attempt)=>{
          if(stopped)return;
          let result=null;
          const attemptFrames=[];
          const cancelled=()=>stopped || hardwareSession()!==current;
          status("Attempt "+(attempt+1)+"/6 · calibrating…");
          play.textContent="…";
          details.open=true;
          try{
            if(!supported){
              await current.profileLoggedOpcode(payloads["asic2-be"],hex,cancelled,f=>{
                frames.push({...f,attempt:attempt+1});
                evidence=frames;
                status(frames.length+"/9 input pairs");
                refresh();
              },completed);
              status((stopped?"Stopped":"Complete")+" · "+frames.length+"/9 input pairs · see Registers");
            } else if(branch!==undefined){
              let valid=0;
              await current.profileRamBranches(payloads["asic2-be"],cancelled,f=>{
                frames.push({...f,attempt:attempt+1});
                attemptFrames.push(f);
                evidence=frames;
                if(f.valid)valid++;
                tr.cells[2].textContent=instructionProfile.branchLabel(attemptFrames,address+4);
                tr.cells[2].title="RAM · measured NZCV and successor PC in test RAM";
                status(valid+"/"+frames.length+" valid · "+tr.cells[2].textContent);
                refresh();
              },branch);
              status((stopped?"Stopped":"Complete")+" · "+valid+"/16 valid · "+tr.cells[2].textContent);
            } else {
              await current.profileInstructions(payloads["asic2-be"],cancelled,f=>{
                frames.push({...f,attempt:attempt+1});
                attemptFrames.push(f);
                if(f.name!==probe)return;
                evidence=frames;
                result=instructionProfile.analyze(attemptFrames).find(p=>p.name===probe);
                tr.cells[2].textContent=instructionProfile.label(result);
                tr.cells[2].title="RAM · "+result.status+" · "+result.candidates.join(" / ");
                status(result.valid+"/"+result.total+" valid · "+tr.cells[2].textContent);
                refresh();
              },probe);
              status((stopped?"Stopped":"Complete")+" · "+(result?result.valid+"/4 valid · "+result.status:"no new frames"));
            }
          }catch(e){
            failures.push("Attempt "+(attempt+1)+" failed · "+e.message);
            status(failures[failures.length-1]);
            refresh();
            throw e;
          }
        },{retryLimit:5,stopped:()=>stopped,onRecovery:status}).finally(()=>{
          stop.disabled=stop.hidden=true;stop.onclick=null;play.textContent="▶";
          refresh();
        });
    };
    const update=(label,hits,title)=>{
      tr.cells[2].textContent=label;
      tr.cells[2].title=title;
      tr.cells[3].textContent=hits;
      tr.classList.toggle("sampled",!!hits && hits!=="\u2014");
      refresh();
    };
    return update;
  }
  function loggedOpcodeDetails(frames) {
    const block=document.createDocumentFragment();
    const changedRegisters=new Set(), capturedPCs=new Set();
    let ramChanged=false;
    const passes=document.createDocumentFragment();
    for(const {changed,inputs,memory,data,fallthrough,control,measured,attempt} of frames){
      const observed=measured.r && control.atFallthrough &&
        inputs.every((value,i)=>value===control.r[i]);
      const writes=measured.after.flatMap((value,i)=>value===memory[i]?[]:
        ["0x"+fmt(data+4*i)+": "+fmt(memory[i])+" → "+fmt(value)]);
      if(measured.pc!==null)capturedPCs.add("0x"+fmt(measured.pc));
      if(writes.length)ramChanged=true;
      if(observed && measured.atFallthrough)
        measured.r.forEach((value,i)=>{
          if(i!==15 && value!==control.r[i])changedRegisters.add(names[i]);
        });
      passes.append("Attempt "+attempt+" · ",changed<0?"Baseline inputs":"Varied R"+changed,"\nInput: ",registers(inputs),"\n",
        measured.returned?"Returned before capture":measured.atFallthrough?"Captured at fall-through":
          "Captured elsewhere; immediate jump target and effects not established",
        " (test fall-through 0x"+fmt(fallthrough)+")\n");
      if(measured.r)passes.append(registers([...measured.r.slice(0,15),measured.pc,measured.r[16]],
        observed?[...control.r.slice(0,15),control.pc,control.r[16]]:null),"\n");
      if(!observed)passes.append("No usable register comparison\n");
      passes.append(writes.length?"Test RAM changed: "+writes.join(", "):
        "No net change in test RAM (reads and same-value writes are not ruled out)","\n\n");
    }
    block.append("Observed · changed registers/flags at fall-through: ",
      [...changedRegisters].join(", ")||"none confirmed",
      " · sampled PC: ",[...capturedPCs].join(", ")||"not captured",
      " · test RAM: ",ramChanged?"changed":"no net change","\n\n",passes);
    return block;
  }
  function branchDetails(frames) {
    return frames.map(x=>"NZCV="+x.flags.toString(2).padStart(4,"0")+" → "+fmt(x.pc)+" · "+
      (!x.valid?"rejected":x.pc===0x3410?"taken":"fall-through")).join("\n")+"\n";
  }
  function registers(values,previous,highlightPC=true) {
    const block=document.createDocumentFragment();
    values.forEach((v,i)=>{
      if(i)block.append(i%4===0?"\n":"  ");
      const field=document.createElement("span");
      field.textContent=names[i]+"="+fmt(v);
      if(previous && previous[i]!==v && (highlightPC || i!==15)){
        field.className="regChanged";
        field.title=names[i]+": "+fmt(previous[i])+" → "+fmt(v);
      }
      block.append(field);
    });
    return block;
  }
  function probeDetails(frames,name) {
    const block=document.createDocumentFragment();
    const stack=name==="PUSH" || name==="POP";
    for(const x of frames.filter(x=>x.name===name)){
      const base=frames.find(y=>y.name==="NOP" && y.index===x.index && y.attempt===x.attempt && y.valid);
      const before=x.valid && base ? [...base.r.slice(0,15),stack?0x3402:0x3400,base.r[16]] : null;
      if(before && stack)before[13]=x.inputs[4];
      block.append("Pass "+(x.index+1)+(x.valid?"":" | rejected"),
        before?" | vs input + NOP control":" | no reference",
        "\nInput: ",registers(x.inputs),"\n",
        registers([...x.r.slice(0,15),x.pc,x.r[16]],before),
        "\nRAM 3500: "+x.memory.map((v,i)=>fmt(v)+(v===x.after[i]?"":" -> "+fmt(x.after[i]))).join(" "),"\n\n");
    }
    return block;
  }
  function profileListing(frames,rows,f) {
    const p=instructionProfile.analyze(frames).find(x=>x.name===f.name);
    if(!rows.has(f.name)){
      // Stack snippets set SP first; BX switches to the ARM wait loop.
      const stack=f.ops[0]===0x46a5;
      const ops=stack?f.ops.slice(1):f.ops[0]===0x4778?[f.ops[0]]:f.ops;
      rows.set(f.name,listingRow(stack?0x3402:0x3400,ops.map(x=>fmt(x,4)).join(" "),"\u2014",
        ()=>probeDetails(frames,f.name)));
    }
    rows.get(f.name)(instructionProfile.label(p),p.valid+"/"+p.total,p.status+" | "+p.candidates.join(" / "));
  }
  el("branchGo").onclick=()=>{
    const current=hardwareSession();
    if(busy||!current)return;
    return phoneAction("RAM branch test",async()=>{
      const groups=new Map(), stop=el("profStop");
      resetListing();
      el("profExport").hidden=true;
      let stopped=false,count=0,valid=0;
      stop.disabled=stop.hidden=false;
      stop.onclick=()=>{stopped=true;stop.disabled=true};
      set("opStatus","Calibrating RAM branch test…");
      try{
        await current.profileRamBranches(payloads["asic2-be"],()=>stopped || hardwareSession()!==current,f=>{
          if(!groups.has(f.op)){
            const frames=[];
            const update=listingRow(0x340c,fmt(f.op,4),"—",()=>branchDetails(frames));
            groups.set(f.op,{frames,update});
          }
          const {frames,update}=groups.get(f.op);
          frames.push(f);count++;if(f.valid)valid++;
          update(instructionProfile.branchLabel(frames),frames.filter(x=>x.valid).length+"/"+frames.length,"Measured NZCV truth table");
          set("opStatus","RAM branch test · "+count+"/48");
        });
        set("opStatus",(stopped?"Stopped":"Complete")+" · "+valid+"/"+count+" valid · expand Registers for NZCV and successor PC");
      }finally{stop.hidden=stop.disabled=true;stop.onclick=null}
    });
  };
  el("profGo").onclick = () => {
    const current=hardwareSession();
    if(busy||!current)return;
    return phoneAction("RAM instruction profiling", async()=>{
      const frames=[],stop=el("profStop"),save=el("profExport");
      let stopped=false;
      stop.disabled=false;
      stop.onclick=()=>{stopped=true;stop.disabled=true;set("opStatus","Stopping…")};
      save.disabled=true;
      save.onclick=()=>download("ram-profile.json",JSON.stringify({frames,results:instructionProfile.analyze(frames)}),"application/json");
      resetListing();
      const rows=new Map();
      stop.hidden=save.hidden=false;
      set("opStatus","Calibrating…");
      try {
        await current.profileInstructions(payloads["asic2-be"],()=>stopped||current!==hardwareSession(),f=>{
          frames.push(f);
          save.disabled=false;
          profileListing(frames,rows,f);
          set("opStatus",(f.index?"2 · Refining":"1 · Measuring effects")+" · "+frames.length+"/64");
        });
        set("opStatus",(stopped?"Stopped":"Complete")+" · "+frames.filter(f=>f.valid).length+"/"+frames.length+" valid frames");
      }catch(e){set("opStatus","Failed · "+e.message);throw e}
      finally{stop.hidden=stop.disabled=true;stop.onclick=null}
    });
  };
  function insertTraceRow(address, row, ordered) {
    let lo=0, hi=ordered.length;
    while(lo<hi){
      const mid=(lo+hi)>>>1;
      if(ordered[mid].address<address)lo=mid+1;
      else hi=mid;
    }
    const next=ordered[lo], previous=ordered[lo-1];
    if(next)(next.heading || next.tr).before(row.tr);
    else el("opBody").append(row.tr);
    if(previous?.stride!==row.stride || previous.address+previous.stride!==address){
      const heading=document.createElement("tr");
      heading.className="traceBlock";
      const cell=heading.insertCell();
      cell.colSpan=4;
      cell.textContent="Block · "+fmt(address);
      row.tr.before(heading);
      row.heading=heading;
    }
    if(next?.stride===row.stride && next.address===address+row.stride && next.heading){
      next.heading.remove();
      next.heading=null;
    }
    ordered.splice(lo,0,row);
  }
  function traceAnalysis(outgoing) {
    if(!outgoing.size)return {
      opcode:"unk",
      summary:"No comparable captures",
      text:"Analyze: no comparable successor capture yet."
    };
    const byTarget=new Map();
    for(const hit of outgoing){
      const pc=hit.values[15];
      if(!byTarget.has(pc))byTarget.set(pc,[]);
      byTarget.get(pc).push({before:hit.ref.values,after:hit.values});
    }
    const results=[...byTarget].flatMap(([pc,pairs])=>
      instructionProfile.analyzeTrace(pairs).map(result=>{
        const [registers]=instructionProfile.analyzeTrace(pairs,{registersOnly:true});
        const registerOnly=registers.candidates.filter(candidate=>!result.candidates.includes(candidate));
        const changes=[...new Set(pairs.map(({before,after})=>before.flatMap((value,i)=>
          i===15 || value===after[i] ? [] : [names[i]+": "+fmt(value)+" → "+fmt(after[i])]
        ).join(", ")))].filter(Boolean);
        const sequential=pairs.every(({before,after})=>replayFlow.thumb(before[16])===replayFlow.thumb(after[16]) &&
          ((before[15]+replayFlow.stride(before[16]))>>>0)===after[15]);
        return {...result,pc,registerOnly,changes,sequential,candidates:result.candidates.length ?
          result.candidates : registerOnly};
      }));
    const candidates=[...new Set(results.flatMap(result=>result.candidates))];
    const mnemonics=new Set(candidates.map(candidate=>candidate.split(" ")[0]));
    const opcode=results.every(result=>result.candidates.length) && mnemonics.size===1
      ? candidates.length===1?candidates[0]:[...mnemonics][0]
      : "unk";
    const summary=candidates.length===1?"Candidate: "+candidates[0]:
      candidates.length>1?candidates.length+" candidates":"No instruction identified";
    const text="Analyze · "+outgoing.size+" comparable successor captures\n"+
      "Thumb reference model, not a decoded opcode or a target architecture claim. No bytes read. Separate replays may span multiple instructions; memory effects are not measured.\n"+
      results.map(({from,pc,count,changed,candidates,registerOnly,changes,sequential})=>{
        const effects=changed.map(i=>names[i]).join(", ") || "none";
        const match=candidates.slice(0,8).join(" / ");
        const missing=sequential && !changed.length ?
          "No observable effect; cannot distinguish a no-op from a store or unchanged result." :
          "No match in the modeled Thumb instructions.";
        return fmt(from)+" → "+fmt(pc)+" · "+count+" pairs · register/flag changes: "+effects+
          "\n"+(match?"Candidates: "+match+(candidates.length>8?" / +"+(candidates.length-8)+" more":""):missing)+
          (registerOnly.length?"\nMatches without assuming Thumb flags or PC stride: "+registerOnly.join(" / "):"")+
          (changes.length?"\nObserved: "+changes.slice(0,8).join(" | ")+(changes.length>8?" | …":""):"");
      }).join("\n\n");
    return {opcode,summary,text,unique:candidates.length===1 && results.length===1,
      strict:results.every(r=>r.candidates.length && !r.registerOnly.includes(r.candidates[0]))};
  }
  async function agentProfile(pc, frame, analysis, samples, context, resolved, publish, stopped, signal) {
    const session=hardwareSession();
    const {start,end,markerBase}=Loader.guidedProbe;
    const probes=analysis.probes=[];
    const notes=analysis.agentNotes=[];
    const valid=samples.filter(s=>s.valid);
    const base=valid[0].before;
    const state=(values,ref)=>Object.fromEntries(values.flatMap((value,i)=>
      value===ref?.[i]?[]:[[names[i],"0x"+fmt(value)]]));
    const evidence={
      sourcePC:"0x"+fmt(pc),normalFlow:state([...frame.r.slice(0,15),pc,frame.r[16]]),
      baselineBefore:state(base),context:context(valid),testRAM:{start,endExclusive:end,markerBase},
      observations:samples.map(({label,before,after,valid})=>
        ({label,beforeOverrides:state(before,base),afterChanges:state(after,before),valid}))
    };
    const update=status=>{
      analysis.agentStatus=status;
      return publish(analysis) && !stopped();
    };
    let phase="LM Studio";
    const ask=traceAgents.connect({signal,stopped,onRetry:({attempt,total,reason})=>{
      notes.push(phase+" · "+reason+" · retry "+attempt+"/"+total);
      update(phase+" · retry "+attempt+"/"+total+"…");
    }});
    const replay=async(label,plan)=>{
      if(busy || !session || hardwareSession()!==session)throw Error("Hardware session changed or is busy");
      const step={label,plan};
      probes.push(step);
      if(!update(label+" · measuring…"))return;
      await phoneAction(label+" · "+fmt(pc),async(current)=>{
        step.measurement=await current.profileTracePC(payloads["asic2-be"],frame,{
          guided:plan,stopped:()=>stopped() || hardwareSession()!==current,
          progress:message=>set("singleTiming",label+" · "+message)
        });
      });
      if(stopped())return;
      if(!step.measurement?.valid)throw Error("No verified replay result; see the hardware log");
      return step;
    };
    const requestEvidence=(localEvidence,localAnalysis)=>({...evidence,localEvidence,localAnalysis,
      probes:probes.flatMap(({label,plan,measurement})=>measurement?[{
        label,plan,beforeOverrides:state(measurement.before,base),
        afterChanges:state(measurement.after,measurement.before),
        memory:measurement.memory.map(({address,before,after})=>
          ({address:"0x"+fmt(address),before:"0x"+fmt(before),after:"0x"+fmt(after)}))
      }]:[])});
    try {
      for(let attempt=0;attempt<=traceAgents.maxProbes;attempt++){
        if(stopped())break;
        const all=[...valid,...probes.flatMap(step=>step.measurement?[step.measurement]:[])];
        const local=attempt?traceAnalysis(new Set(all.map(({before,after})=>({ref:{values:before},values:after})))):analysis;
        const branch=attempt && instructionProfile.profileBranch(all);
        const exact=attempt?branch?branch.confidence===5:local.unique && local.strict:resolved;
        let candidate=exact?(branch?.opcode ?? local.opcode):null;
        const input=requestEvidence(local.localEvidence ?? local.text,local.summary);
        let guess, analysisFailure;
        if(!candidate){
          phase="LM Studio analysis";
          if(!update(phase+" · "+(attempt+1)+"/"+(traceAgents.maxProbes+1)+"…"))break;
          try {
            guess=await ask("analysis",input);
          } catch(e) {
            if(!e.retryable)throw e;
            analysisFailure="Analysis returned no candidate · "+e.message;
            notes.push("Attempt "+(attempt+1)+" · "+analysisFailure);
          }
          if(stopped())break;
          if(guess){
            analysis.llm=guess;
            if(!guess.needsGuidedProbe && !/^unk$/i.test(guess.instruction.trim()))candidate=guess.instruction;
          }
        }
        if(candidate){
          analysis.candidate=candidate;
          phase="Validator";
          if(!update("Validator · planning counterprobe…"))break;
          let plan=await ask("validator",{...input,candidate});
          const ineffectiveWrite=plan=>{
            const overrides=new Map(plan.registers.map(({register,value})=>[register,value]));
            const unchanged=plan.expectedRegisters.filter(({register,value})=>
              register<15 && (overrides.get(register)??base[register])===value);
            return unchanged.length?"Expected write already equals the input: "+unchanged.map(({register,value})=>
              names[register]+"=0x"+fmt(value)).join(", ")+". Choose a different input for written registers; omit unchanged registers.":null;
          };
          if(stopped())break;
          const planFeedback=ineffectiveWrite(plan);
          if(planFeedback){
            notes.push("Validator rejected plan · "+planFeedback);
            if(!update("Validator · replanning counterprobe…"))break;
            plan=await ask("validator",{...input,candidate,rejectedPlan:plan,planFeedback});
          }
          if(stopped())break;
          const rejected=ineffectiveWrite(plan);
          if(rejected){update("Counterprobe inconclusive · "+rejected);return;}
          const step=await replay("Validator",plan);
          if(!step || stopped())break;
          const {before,after,memory}=step.measurement;
          const fallthrough=(pc+replayFlow.stride(before[16]))>>>0;
          const registers=new Map(plan.expectedRegisters.map(({register,value})=>[register,value]));
          const words=new Map(plan.expectedWords.map(({address,value})=>[address,value]));
          const checks=step.checks=[
            ...before.map((value,register)=>{
              const reference=register===15?fallthrough:value;
              return {name:names[register],expected:registers.get(register)??reference,
                actual:after[register],reference,explicit:registers.has(register)};
            }),
            ...plan.words.map(address=>{
              const word=memory.find(x=>x.address===address);
              return {name:"0x"+fmt(address),expected:words.get(address)??word?.before,
                actual:word?.after,reference:word?.before,explicit:words.has(address)};
            })
          ];
          update(checks.some(check=>check.actual===undefined || check.actual!==check.expected)?"Counterprobe did not match":
            checks.some(check=>check.expected!==check.reference)?"Counterprobe matched":
            "Counterprobe inconclusive · no distinguishing effect");
          return;
        }
        if(attempt===traceAgents.maxProbes){update("No candidate after "+attempt+" guided probes");return;}
        phase="Guided probe "+(attempt+1)+"/"+traceAgents.maxProbes;
        if(!update(phase+(analysisFailure?" · planning after analysis failure…":" · planning…")))break;
        const plan=await ask("probing",{...input,guess,analysisFailure});
        if(stopped() || !await replay(phase,plan))break;
      }
      update("Agent profiling stopped");
    } catch(e) {
      update(stopped()?"Agent profiling stopped":phase+" · "+(e.name==="TimeoutError"?"request timed out":e.message));
    }
  }
  function showSingleProfile(pc, frame, analysis, context, publish) {
    if (busy) return;
    const profileId=++latestProfile;
    const panel=el("singleProfile"), stop=el("singleStop"), current=hardwareSession();
    const samples=[], completed=new Set();
    const requests=new AbortController();
    let cancelled=false;
    panel.hidden=false;
    set("singleTitle","Active profile · 0x"+fmt(pc));
    set("singleTiming","Trace: DMA "+frame.c[4]+" · delay "+frame.delay+" · "+analysis.summary);
    // The full measurement log belongs to the selected trace row.
    el("singleClose").onclick=()=>{panel.hidden=true;};
    el("singleSave").onclick=()=>download("trace-behavior-"+fmt(pc)+".json",
      JSON.stringify({source:{pc,frame},analysis,samples}),"application/json");
    panel.setAttribute("role","status");
    if(!current){set("singleTiming","Connect the UPP shell for active profiling");return;}
    stop.hidden=false;
    stop.onclick=()=>{cancelled=true;requests.abort();};
    const progress=message=>set("singleTiming","Direct entry · "+message);
    progress("Calibrating SPI/FIQ…");
    let status="Complete";
    return phoneAction("Active profile "+fmt(pc),async(current)=>{
      if(cancelled)return;
      try {
        await current.profileTracePC(payloads["asic2-be"],frame,{
          stopped:()=>cancelled || hardwareSession()!==current,progress,
          sample:s=>samples.push(s),completed
        });
        status=cancelled?"Stopped":"Complete";
      } catch(e) {
        status=e.message;
        if(e.name==="TimeoutError" || /RAM verification|transfer|execute|write/i.test(status))throw e;
      }
    },{retryLimit:5,stopped:()=>cancelled,onRecovery:message=>{
      status=message;
      progress(message);
    }}).finally(async()=>{
        const valid=samples.filter(s=>s.valid);
        progress(status+" · "+valid.length+"/"+samples.length+" usable · R12 = entry, SP = harness");
        if(valid.length){
          analysis=traceAnalysis(new Set(valid.map(s=>({ref:{values:s.before},values:s.after}))));
          const effects=[];
          let literal;
          for(let i=0;i<17;i++){
            if(i===15 || !valid.some(s=>s.after[i]!==s.before[i]))continue;
            const outputs=new Set(valid.map(s=>s.after[i]));
            const depends=[];
            const base=valid.find(s=>s.label==="Trace");
            if(base)for(let j=0;j<8;j++){
              if(valid.some(s=>s.before[j]!==base.before[j] &&
                s.before.every((v,k)=>k===j || v===base.before[k]) &&
                s.after[i]!==base.after[i]))depends.push(names[j]);
            }
            const fixed=outputs.size===1 && new Set(valid.map(s=>s.before[i])).size>1;
            if(fixed && i<8 && valid[0].after[i]>255)
              literal="LDR "+names[i]+", =0x"+fmt(valid[0].after[i]);
            const effect=fixed?"constant 0x"+fmt(valid[0].after[i])+
              (i<8 && valid[0].after[i]>255?" · Thumb equivalent: LDR "+names[i]+", =0x"+fmt(valid[0].after[i])+" (pseudo, source unknown)":""):
              outputs.size+" output values"+(depends.length?" · sensitive to "+depends.join(", "):"");
            effects.push(names[i]+": "+effect);
          }
          const pseudo=analysis.opcode==="unk" && literal && effects.length===1 &&
            valid.every(s=>(s.before[16]&s.after[16]&32) && s.after[15]===pc+2);
          if(pseudo)analysis.opcode=literal;
          const distinct=new Set(valid.map(s=>s.before.join(","))).size;
          const complete=status==="Complete" && valid.length===samples.length;
          const coverage=distinct>=33?5:distinct>=17?4:distinct>=9?3:distinct>=3?2:1;
          const limit=analysis.opcode==="unk"?0:pseudo?3:!analysis.unique?2:!analysis.strict?3:5;
          analysis.confidence=Math.min(coverage,limit,complete?5:2);
          analysis.reason=distinct+" distinct inputs · "+(pseudo?"constant result, source unknown":
            !limit?"no match":!analysis.unique?"ambiguous match":!analysis.strict?"register-only match":
            "unique model match")+(complete?"":" · incomplete");
          const linkHalf=valid.some(s=>s.before[14]!==s.after[14]) &&
             valid.every(s=>(s.before[16]&32) && s.after[15]===pc+2 &&
               s.before.every((v,i)=>i===14 || i===15 || v===s.after[i]));
          if(linkHalf){
            analysis.opcode="BL (1/2)";
            analysis.confidence=2.5;
            analysis.reason="50% heuristic · only R14 changed, PC advanced by 2";
          }
          const branch=instructionProfile.profileBranch(samples);
          if(branch){
            Object.assign(analysis,branch);
            if(!complete)analysis.confidence=Math.min(2,analysis.confidence);
          }
          analysis.summary=analysis.opcode+" · "+analysis.confidence+"/5 · "+analysis.reason;
          analysis.text=analysis.summary+"\nActive SPI/FIQ · "+valid.length+" pairs · delay "+valid[0].entryDelay+
            " → "+valid[0].delay+"\n"+effects.join("\n")+"\n"+analysis.text;
          const lines=samples.map(({label,before,after,valid})=>label+" → "+fmt(after[15])+
            (valid?" · "+(after.flatMap((v,i)=>i===15 || v===before[i]?[]:
              [names[i]+": "+fmt(before[i])+" → "+fmt(v)]).join(", ")||"unchanged"):" · rejected"));
          analysis={...analysis,localEvidence:analysis.text,text:analysis.text+"\n\n"+lines.join("\n")};
          const resolved=branch?branch.confidence===5:
            analysis.unique && analysis.strict && !pseudo && !linkHalf;
          if(publish(analysis) && complete)
            await agentProfile(pc,frame,analysis,samples,context,resolved,publish,
              ()=>cancelled || profileId!==latestProfile,requests.signal);
        }
    }).finally(()=>{if(profileId===latestProfile)stop.hidden=true;});
  }
  el("opGo").onclick = () => {
    const current = hardwareSession();
    if (busy || !current) return;
    let start;
    const runs = Number(el("opRuns").value);
    try {
      const value=el("opStart").value.trim();
      if(!/^(?:0x)?[0-9a-f]{1,8}$/i.test(value))throw Error("Enter a hexadecimal start address.");
      start=parseInt(value,16);
      validateTraceStart(start,runs);
    } catch (e) { set("opStatus",e.message); return; }
    return phoneAction("Opcode trace", async () => {
      let stopped=false, idle=0, sweep, reason="Sweep finished";
      const raw=[], attempts=[], ordered=[], stop=el("opStop");
      const byAddress=new Map(), windows=new Map();
      el("opGrid").onclick=event=>{
        const button=event.target.closest("[data-trace-pc]");
        if (!button || busy) return;
        const pc=Number(button.dataset.tracePc);
        const frame=raw.find(f=>f.pc===pc && f.delay===Number(button.dataset.traceDelay) &&
          f.delta===Number(button.dataset.traceCount));
        if (frame && byAddress.has(pc)) byAddress.get(pc).profile(frame);
      };
      const windowKey=(delta,delay)=>delta+":"+delay;
      const reference=hit=>{
        const pc=hit.values[15], cpsr=hit.values[16];
        const predecessor=(pc-replayFlow.stride(cpsr))>>>0;
        const same=windows.get(windowKey(hit.delta,hit.delay))?.states;
        const earlier=windows.get(windowKey(hit.delta,hit.delay+1))?.states;
        const sameMode=state=>replayFlow.thumb(state.first.values[16])===replayFlow.thumb(cpsr);
        for(const state of [same?.get(predecessor),earlier?.get(predecessor)])
          if(state && !state.mixed && sameMode(state))return state.first;
        if(earlier?.size!==1)return null;
        const [state]=earlier.values();
        return state.mixed || state.first.values[15]===pc?null:state.first;
      };
      const relation=(before,after)=>{
        const thumb=replayFlow.thumb(before[16]);
        if(thumb!==replayFlow.thumb(after[16]))return thumb?"Thumb → ARM (CPSR.T)":"ARM → Thumb (CPSR.T)";
        return ((before[15]+replayFlow.stride(before[16]))>>>0)===after[15]?
          "fall-through candidate":"non-sequential PC";
      };
      const linkHit=(hit,affected)=>{
        const ref=reference(hit);
        if(ref===hit.ref)return;
        if(hit.ref){
          const before=byAddress.get(hit.ref.values[15]);
          before.outgoing.delete(hit);
          affected.add(before);
        }
        hit.ref=ref;
        if(ref){
          const before=byAddress.get(ref.values[15]);
          before.outgoing.add(hit);
          affected.add(before);
        }
      };
      const fields=["opStart","opRuns"];
      fields.forEach(id=>el(id).disabled=true);
      stop.disabled=false;
      stop.onclick=()=>{stopped=true;stop.disabled=true;set("opStatus","Stopping after current call…")};
      el("opSave").disabled=true;
      el("opSave").onclick=()=>download("opcode-trace.json",JSON.stringify({start,runs,frames:raw,attempts}),"application/json");
      resetListing(true);
      timeline.reset(raw);
      const summary=()=>byAddress.size+" observed PCs · "+(attempts.length || raw.length)+" attempts";
      set("opStatus","Calibrating…");
      try {
        await current.traceFrom(payloads["asic2-be"],start,runs,{
          stopped:()=>stopped || hardwareSession()!==current,
          onAttempt(frame) { attempts.push(frame); },
          onSample(frame) {
            const {r,c,pc,delay,delta,coarse,nops,referenceInstructions}=frame;
            const timing = coarse === undefined ? String(delay) :
              referenceInstructions + " RAM instruction budget · " + coarse + " loops + " + nops + " NOP";
            if(sweep!==delta){sweep=delta;idle=0;}
            raw.push(frame);
            el("opSave").disabled=false;
            idle++;
            if(c[1]===3) frame.status="returned";
            else if(!(r[16]&32) && pc%4) frame.status="unaligned 32-bit-mode PC";
            else if(c[4] !== (frame.nopScan?.count ?? delta)) frame.status="wrong transfer length";
            else if(pc>=0x4000 && pc<0x5000) frame.status="before entry";
            else if(pc%2) frame.status="unaligned PC";
            else {
              frame.status="observed";
              if(!byAddress.has(pc)){
                const tr=document.createElement("tr");
                for(const text of [fmt(pc),"","",""])tr.insertCell().textContent=text;
                tr.cells[1].hidden=true;
                tr.classList.add("sampled");
                const hits=[], outgoing=new Set();
                const {details,refresh:refreshDetails}=registerDetails(tr,()=>{
                  const block=document.createDocumentFragment();
                  for(const hit of outgoing){
                    const to=hit.values[15];
                    block.append("After "+fmt(pc)+" → "+fmt(to)+" | delay "+hit.delay+
                      " ("+relation(hit.ref.values,hit.values)+"; separate replay)\n",
                      registers(hit.values,hit.ref.values,false),"\n\n");
                  }
                  hits.forEach((hit,i)=>{
                    block.append("Capture at "+fmt(pc)+" · hit "+(i+1)+" | delay "+hit.delay+
                      "\n",registers(hit.values),"\n\n");
                  });
                  return block;
                });
                details.parentElement.classList.add("traceRegisters");
                const changes=document.createElement("div");
                changes.className="traceRegisterDelta";
                details.before(changes);
                const refresh=()=>{
                  let hit;
                  for(const sample of outgoing)if(!hit || sample.index>hit.index)hit=sample;
                  const previous=hit?.ref.values;
                  const delta=hit ? hit.values.flatMap((value,i)=>i===15 || value===previous[i]?[]:
                    [names[i]+": "+fmt(previous[i])+" → "+fmt(value)]) : [];
                  changes.textContent=delta.join(", ") || (hit?"No register changes":"No comparable capture");
                  changes.classList.toggle("hasChanges",delta.length>0);
                  changes.title=hit?fmt(pc)+" → "+fmt(hit.values[15])+
                    " · "+relation(hit.ref.values,hit.values)+" · delay "+hit.delay:
                    "No comparable successor capture";
                  refreshDetails();
                };
                const analyze=document.createElement("button");
                analyze.type="button";
                analyze.className="probeOne";
                analyze.textContent="▶";
                analyze.setAttribute("aria-label","Profile instruction at "+fmt(pc));
                const opcodeCell=tr.cells[2];
                opcodeCell.textContent="unk";
                opcodeCell.title="Not analyzed yet";
                let revision=0;
                const profile=frame=>{
                  const run=++revision;
                  const successor=[...outgoing].find(hit=>hit.ref.values.every((v,i)=>
                    i===15 || v===frame.r[i]))?.values[15];
                  const context=valid=>{
                    const describe=addresses=>[...new Set(addresses)].filter(address=>address!==pc).map(address=>{
                      const row=byAddress.get(address);
                      const profiled=row?.hits.map(hit=>profiles.get(raw[hit.index-1])).findLast(Boolean);
                      const local=profiled ?? (row && traceAnalysis(row.outgoing));
                      return {pc:"0x"+fmt(address),opcode:local?.opcode ?? "unk",
                        evidence:profiled?.summary ?? local?.summary ?? "No trace row"};
                    });
                    return {predecessors:describe(hits.flatMap(hit=>hit.ref?[hit.ref.values[15]]:[])),
                      successors:describe([...outgoing].map(hit=>hit.values[15]).concat(valid.map(s=>s.after[15])))};
                  };
                  return showSingleProfile(pc,{...frame,successor},traceAnalysis(outgoing),context,result=>{
                    if(run!==revision || !tr.isConnected)return false;
                    profiles.set(frame,result);
                    displayProfile(opcodeCell,details.parentElement,result);
                    timeline.update();
                    return true;
                  });
                };
                analyze.onclick=()=>profile(raw[hits.at(-1).index-1]);
                tr.cells[0].append(analyze);
                const row={address:pc,stride:replayFlow.stride(r[16]),tr,hits,outgoing,profile,refresh,heading:null};
                byAddress.set(pc,row);
                insertTraceRow(pc,row,ordered);
                idle=0;
              }
              const row=byAddress.get(pc);
              const hit={delta,delay,index:raw.length,ref:null,values:[...r.slice(0,15),pc,r[16]]};
              const key=windowKey(delta,delay);
              if(!windows.has(key))windows.set(key,{states:new Map(),hits:[]});
              const window=windows.get(key);
              const state=window.states.get(pc);
              const conflict=state && !state.mixed && hit.values.some((value,i)=>value!==state.first.values[i]);
              if(!state)window.states.set(pc,{first:hit,mixed:false});
              else if(conflict)state.mixed=true;
              window.hits.push(hit);
              row.hits.push(hit);
              row.tr.cells[3].textContent=row.hits.length;
              const affected=new Set([row]);
              if(!state || conflict){
                for(const neighbor of [window,windows.get(windowKey(delta,delay-1))])
                  for(const sample of neighbor?.hits || [])linkHit(sample,affected);
              }else linkHit(hit,affected);
              for(const updated of affected)updated.refresh();
            }
            if(raw.length===1 || raw.length%runs===0)timeline.update();
            set("opStatus",summary()+" · "+timing+" · resume 0x"+fmt(pc)+" · "+frame.status);
            if (idle >= runs * 128) { reason = "No new address in recent captures"; return false; }
            return !stopped;
          }
        });
        set("opStatus",(stopped?"Stopped":reason)+" · "+summary()+" · expand registers for all hits");
      } catch(e) {
        set("opStatus","Trace failed · "+e.message+" · "+raw.length+" attempts retained");
        throw e;
      } finally {
        timeline.update();
        fields.forEach(id=>el(id).disabled=false);
        stop.disabled=true;stop.onclick=null;
      }
    });
  };
  el("markerHardware").onclick = () => {
    const current = hardwareSession();
    if (busy || !current) return;
    const runs = Number(el("calibRuns").value) || 1;
    return phoneAction("RAM marker test", async () => {
      const stop = el("calibStop"), frames = [];
      let stopped = false;
      stop.disabled = false;
      stop.onclick = () => { stopped = stop.disabled = true; };
      el("calibMeasurements").hidden = true;
      set("timerCalibResult", "");
      set("calibHardwareState", "Verifying RAM marker and calibrating…");
      try {
        await current.markerTest(payloads["asic2-be"], runs, sample => {
          frames.push(sample);
          const {ref,r} = sample;
          const hist = new Map();
          for (const f of frames) {
            const key = f.nops + " NOP · " + (f.ok ? f.k + " executed" : "invalid / outside marker");
            hist.set(key, (hist.get(key) || 0) + 1);
          }
          set("calibHardwareState", "Marker " + frames.length + "/" + runs);
          set("timerCalibResult", [
            "Reference " + ref[1] + " loops · direct selection of the marker instruction",
            "R0–R7 + Thumb/PC consistent: " + frames.filter(f => f.ok).length + "/" + frames.length,
            "Expected marker: " + frames.filter(f => f.ok && f.k === f.expected).length + "/" + frames.length,
            ...Array.from(hist, ([key,n]) => key + ": " + n),
            "Last resume PC 0x" + fmt(r[15]-4) + " · CPSR 0x" + fmt(r[16]),
            "R0–R7 " + r.slice(0,8).map(x => fmt(x)).join(" ")
          ].join("\n"));
          return !stopped;
        });
        set("calibHardwareState", stopped ? "Stopped" : "Complete");
      } catch (e) {
        set("calibHardwareState", "Marker test failed · " + e.message);
        throw e;
      } finally {
        stop.disabled = true;
        stop.onclick = null;
      }
    });
  };
  el("calibHardware").onclick = () => {
    const current = hardwareSession();
    if (busy || !current) return;
    const runs = Number(el("calibRuns").value);
    return phoneAction("Calibrate Timer Trace on UPP 1120", async () => {
      const profile = payloads["asic2-be"];
      const bytes = Uint8Array.from(atob(profile.data), c => c.charCodeAt(0));
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      const hash = Array.from(digest, b => fmt(b, 2)).join("").toLowerCase();
      if (bytes.length !== profile.length || hash !== profile.sha256 ||
          profile.ramBase !== 0 || profile.loadAddress !== 0x4000 ||
          profile.controlAddress !== 0x2000 || profile.endianness !== "big")
        throw Error("Timer Trace image or profile does not match UPP 1120");
      if (current !== hardwareSession()) throw Error("Shell session changed");
      set("timerCalibResult", "");
      const state = (message) => {
        set("calibHardwareState", message);
      };
      const rows = el("calibRows"), measurements = el("calibMeasurements"), stop = el("calibStop");
      const series = [];
      let stopped = false;
      rows.replaceChildren();
      measurements.hidden = true;
      el("calibRuns").disabled = true;
      stop.disabled = !runs;
      stop.onclick = () => {
        stopped = stop.disabled = true;
        set("calibHardwareState", "Stopping after current sample…");
      };
      try {
        const reference = await current.calibrateTimer(profile.entryPoint, bytes, state, {
          profile,
          runs,
          onSample(sample, i) {
            series.push(sample);
            const { count, units, completed, status: flags } = sample;
            const mismatch = count !== series[0].count;
            const status = !i ? "Reference" : mismatch ? "Loop deviation" : "OK";
            const follow = measurements.scrollHeight - measurements.scrollTop <= measurements.clientHeight + 2;
            const row = rows.insertRow();
            if (mismatch) row.className = "mismatch";
            for (const value of [i, count, count - series[0].count, completed + '/' + units, '0x' + fmt(flags, 4), status])
              row.insertCell().textContent = value;
            measurements.hidden = false;
            if (follow) measurements.scrollTop = measurements.scrollHeight;
            showCalibration(series);
            set("calibHardwareState", `Jitter runs ${i}/${runs}`);
            return !stopped;
          },
        });
        if (reference?.timing) showCalibration(series);
        state(`Calibration ${stopped ? "stopped" : "complete"} · ${series.length - 1}/${runs} jitter runs`);
      } catch (e) {
        set("calibHardwareState", "Calibration failed · restart the phone before retrying");
        throw e;
      } finally {
        el("calibRuns").disabled = false;
        stop.disabled = true;
        stop.onclick = null;
      }
    });
  };
  el("timerPayload").onchange = () => {
    showPayload();
    refreshUpload();
  };

  function saveBuild(relocatable) {
    const name = el("timerPayload").value;
    const profile = payloads[name];
    const artifact = relocatable ? profile.relocatable : profile;
    if (!artifact) return;
    const bytes = Uint8Array.from(atob(artifact.data), (c) => c.charCodeAt(0));
    if (bytes.length !== artifact.length) {
      error(Error("Trace artifact length does not match the manifest"));
      return;
    }
    const extension = relocatable ? ".rel.o" : ".bin";
    download("timer-trace-" + name + extension, bytes);
  }
  el("timerObjectSave").onclick = () => saveBuild(true);
  el("timerPayloadSave").onclick = () => saveBuild(false);
  showPayload();
  const names = [
    ...Array.from({ length: 16 }, (_, i) => "R" + i),
    "CPSR",
    "Calib",
  ];
  function showCalibration([ref, ...runs]) {
    const lines = [
      "Reference      " + ref.count + " loops",
    ];
    if (ref.timing) {
      lines.push("RAM markers    Loops + NOPs → executed instructions",
        ...ref.timing.samples.map(({ coarse, nops, instructions }) =>
          "               " + coarse + " + " + nops + " → " + instructions));
    }
    if (runs.length) {
      const counts = runs.map(s => s.count).sort((a,b) => a-b);
      const n = counts.length;
      const matches = counts.filter(value => value === ref.count).length;
      lines.push("", "Exact match    " + matches + "/" + runs.length + " (" +
        (100*matches/runs.length).toFixed(1) + "%)");
      if (n) {
        const mean = counts.reduce((a,b) => a+b, 0) / n;
        const median = (counts[Math.floor((n-1)/2)] + counts[Math.floor(n/2)]) / 2;
        const sigma = Math.sqrt(counts.reduce((sum,c) => sum + (c-mean)**2, 0) / n);
        lines.push("Loop count     min " + counts[0] + "   max " + counts[n-1] +
          "   mean " + mean.toFixed(2) + "   median " + median,
          n < 2 ? "Jitter         need two runs" :
          "Jitter         peak-to-peak " + (counts[n-1]-counts[0]) +
          "   σ " + sigma.toFixed(3) + " loops");
      } else lines.push("No runs · loop statistics unavailable");
    }
    set("timerCalibResult", lines.join("\n"));
  }
  const stride = 72;
  let samples = [],
    order = [],
    generation = 0;

  function parse(buffer, binary) {
    const bytes = new Uint8Array(buffer);
    if (!bytes.length) throw Error("Empty trace");
    if (
      !binary &&
      bytes.every(
        (b) => b === 9 || b === 10 || b === 13 || (b >= 32 && b <= 126),
      )
    ) {
      const rows = [];
      for (const line of new TextDecoder().decode(bytes).split(/\r?\n/)) {
        const words = line.trim().split(/\s+/);
        if (!/^0x[0-9a-f]{8}$/i.test(words[0])) continue;
        if (
          words.length !== 18 ||
          !words.every((w) => /^0x[0-9a-f]{8}$/i.test(w))
        )
          throw Error("Expected 18 hex words per register row.");
        rows.push(Uint32Array.from(words, (w) => Number(w)));
      }
      if (rows.length) return rows;
      throw Error("No register rows found.");
    }
    if (bytes.length % stride)
      throw Error("Incomplete RBUF sample. Expected multiples of 72 bytes.");
    const view = new DataView(buffer);
    return Array.from({ length: bytes.length / stride }, (_, i) =>
      Uint32Array.from(names, (_, j) =>
        view.getUint32(i * stride + j * 4, false),
      ),
    );
  }

  function show() {
    const pos = Number(el("timerIndex").value);
    const index = order[pos];
    const row = samples[index],
      prev = samples[index - 1];
    const changes = [];
    const cells = names.map((name, i) => {
      const cell = document.createElement("div");
      const label = document.createElement("span");
      label.textContent = name;
      cell.append(label, fmt(row[i]));
      if (prev && i < 17 && prev[i] !== row[i]) {
        cell.className = "changed";
        changes.push(name + " " + fmt(prev[i]) + " → " + fmt(row[i]));
      }
      return cell;
    });
    el("timerRegs").replaceChildren(...cells);
    set(
      "timerDelta",
      prev ? changes.join("\n") || "No register changes" : "First sample",
    );
    set(
      "timerCount",
      pos + 1 + " / " + order.length + " · Source #" + (index + 1),
    );
    el("timerPrev").disabled = pos === 0;
    el("timerNext").disabled = pos === order.length - 1;
  }
  function reorder() {
    if (!samples.length) return;
    const seen = new Set();
    order = [];
    samples.forEach((row, i) => {
      if (el("timerUnique").checked) {
        const key = row.subarray(0, 17).join(",");
        if (seen.has(key)) return;
        seen.add(key);
      }
      order.push(i);
    });
    const sort = el("timerSort").value;
    if (sort !== "source")
      order.sort((a, b) => samples[a][sort] - samples[b][sort]);
    el("timerIndex").max = order.length - 1;
    el("timerIndex").value = 0;
    show();
  }
  function display(rows, source) {
    samples = rows;
    set("timerSource", source);
    set(
      "timerMessage",
      rows.length + " samples · Changes relative to previous source row",
    );
    el("timerViewer").hidden =
      el("timerSave").disabled =
      el("timerCSV").disabled =
        false;
    reorder();
  }
  async function open(file) {
    if (!file) return;
    const token = ++generation;
    try {
      if (file.size > 8 * 1024 * 1024) throw Error("Trace exceeds 8 MiB.");
      const buffer = await file.arrayBuffer();
      if (token === generation)
        display(parse(buffer, /\.rbuf$/i.test(file.name)), file.name);
    } catch (e) {
      if (token === generation) set("timerMessage", e.message);
    }
  }
  el("timerOpen").onclick = () => el("timerFile").click();
  el("timerFile").onchange = (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    return open(file);
  };
  el("timerSort").onchange = el("timerUnique").onchange = reorder;
  el("timerIndex").oninput = show;
  el("timerPrev").onclick = () => {
    el("timerIndex").stepDown();
    show();
  };
  el("timerNext").onclick = () => {
    el("timerIndex").stepUp();
    show();
  };
  el("timerSave").onclick = () => {
    const view = new DataView(new ArrayBuffer(order.length * stride));
    order.forEach((index, i) =>
      samples[index].forEach((value, j) =>
        view.setUint32(i * stride + j * 4, value, false),
      ),
    );
    download("timer-trace.rbuf", view.buffer);
  };
  el("timerCSV").onclick = () => {
    const lines = order.map((index) =>
      Array.from(samples[index], (v) => "0x" + fmt(v)).join(","),
    );
    download(
      "timer-trace.csv",
      [names.join(","), ...lines].join("\r\n"),
      "text/csv",
    );
  };
  return { open, refreshUpload };
})();
