"use strict";
const instructionProfile = (() => {
  const ops = {
    ADD:(a,b)=>a+b, SUB:(a,b)=>a-b, MUL:Math.imul,
    AND:(a,b)=>a&b, ORR:(a,b)=>a|b, EOR:(a,b)=>a^b
  };
  function cmpFlags(a,b){
    const d=(a-b)>>>0;
    return (d>>>31)*8+(!d?4:0)+(a>=b?2:0)+(((a^b)&(a^d))>>>31);
  }
  function evaluate(f,base){
    const {inputs:[a,b,,offset],r,memory,after,pc}=f;
    const writes=memory.flatMap((v,i)=>v===after[i]?[]:[i]);
    const changes=r.slice(0,15).flatMap((v,i)=>v===base.r[i]?[]:[i]);
    const flags=r[16]>>>28;
    const effects=changes.map(i=>"R"+i);
    if(flags!==base.r[16]>>>28)effects.push("NZCV");
    if(writes.length)effects.push("RAM write");
    if(!(r[16]&32))effects.push("ARM");
    const choices=[];
    if(!(r[16]&32)) {
      if(pc===0x3404)choices.push("BX PC → ARM");
    } else if(r[13]!==base.r[13]){
      if(r[13]===0x3518 && writes.join()==="6,7" && after[6]===a && after[7]===b)
        choices.push("PUSH {R0,R1}");
      if(r[13]===0x3528 && !writes.length && r[0]===memory[8] && r[1]===memory[9])
        choices.push("POP {R0,R1}");
    } else if(changes.includes(14)){
      if(r[14]===0x3405 && pc===0x3404)choices.push("BL → 3404");
    } else if(!changes.some(i=>i!==0)){
      for(const [label,i] of [["#4",1],["R3",offset/4]]){
        if(writes.length===1 && writes[0]===i && after[i]===a && !changes.length)
          choices.push("STR R0,[R2,"+label+"]");
        if(!writes.length && r[0]===memory[i] && flags===base.r[16]>>>28)
          choices.push("LDR R0,[R2,"+label+"]");
      }
      if(!writes.length){
        if(!changes.length && flags===base.r[16]>>>28)choices.push("NOP / unchanged");
        if(!changes.length && flags===cmpFlags(a,b))choices.push("CMP R0,R1");
        for(const [name,fn] of Object.entries(ops)){
          const value=fn(a,b)>>>0;
          if(value===r[0] && (flags>>2)===((value>>>31)*2+Number(!value)))choices.push(name+" R0,R1");
        }
      }
    }
    return {effects,choices};
  }
  function analyze(frames){
    const controls=new Map(frames.filter(f=>f.name==="NOP"&&f.valid).map(f=>[f.index,f]));
    const groups=new Map();
    for(const f of frames){
      if(!groups.has(f.name))groups.set(f.name,[]);
      groups.get(f.name).push(f);
    }
    return Array.from(groups,([name,list])=>{
      const valid=list.filter(f=>f.valid&&controls.has(f.index));
      const evidence=valid.map(f=>evaluate(f,controls.get(f.index)));
      const candidates=(evidence[0]?.choices||[]).filter(c=>evidence.every(e=>e.choices.includes(c)));
      return {name,total:list.length,valid:valid.length,effects:[...new Set(evidence.flatMap(e=>e.effects))],candidates,
        status:!valid.length?"No valid pair":valid.length<2?"Preliminary":!candidates.length?"No match":candidates.length>1?"Ambiguous":"Unique in test set"};
    });
  }
  function label({valid,candidates}) {
    const types=new Set(candidates.map(s=>s.split(" ")[0]));
    if (!valid || types.size!==1) return "unk";
    return valid>1 && candidates.length===1 ? candidates[0] : [...types][0];
  }

  function traceCandidates(before, after, registersOnly = false) {
    const changed=before.slice(0,15).flatMap((value,i)=>value===after[i]?[]:[i]);
    const from=before[15], to=after[15];
    const flags=before[16]>>>28, nextFlags=after[16]>>>28;
    const candidates=new Set();
    const thumb=!!(before[16]&32), nextThumb=!!(after[16]&32);
    if(!registersOnly && thumb!==nextThumb){
      if(to%(nextThumb?2:4)===0)
        candidates.add(thumb?"Thumb → ARM":"ARM → Thumb");
      return candidates;
    }
    if(!registersOnly && !thumb)return candidates;
    if(!registersOnly && (before[16]&0x0fffffff)!==(after[16]&0x0fffffff))return candidates;
    if(!registersOnly && to!==((from+2)>>>0)){
      const offset=(to-from-4)|0;
      if(!changed.length && flags===nextFlags && offset>=-2048 && offset<=2046)
        candidates.add(offset>=-256 && offset<=254?"B / conditional branch":"B");
      if(changed.length===1 && changed[0]===14 && after[14]===(((from+4)|1)>>>0) &&
          flags===nextFlags && offset>=-0x400000 && offset<=0x3ffffe)candidates.add("BL");
      if(!changed.length && flags===nextFlags)
        for(let i=0;i<15;i++)if((before[i]&1) && ((before[i]-1)>>>0)===to)candidates.add("BX R"+i);
      return candidates;
    }
    const nz=value=>(value>>>31)*8+(!value?4:0);
    const addFlags=(a,b,value)=>nz(value)+(a+b>0xffffffff?2:0)+((~(a^b)&(a^value))>>>31);
    const destinations=changed.length===0?[0,1,2,3,4,5,6,7]:
      changed.length===1 && changed[0]<8?changed:[];
    for(const d of destinations){
      const value=after[d], dest="R"+d;
      const add=(text,result,f)=>{
        if((result>>>0)===value && (registersOnly || f===nextFlags))candidates.add(text);
      };
      if(value<=255)add("MOVS "+dest+", #"+value,value,nz(value)+(flags&3));
      for(let i=0;i<8;i++){
        const a=before[i];
        add("MOVS "+dest+", R"+i,a,nz(a)+(flags&3));
        for(let shift=1;shift<32;shift++){
          const result=(a<<shift)>>>0;
          const carry=(a>>>(32-shift))&1;
          add("LSLS "+dest+", R"+i+", #"+shift,result,nz(result)+(carry<<1)+(flags&1));
        }
        for(const [op,imm] of [["ADDS",(value-a)>>>0],["SUBS",(a-value)>>>0]]){
          if(imm<=(i===d?255:7)){
            const operands=i===d?dest:dest+", R"+i;
            add(op+" "+operands+", #"+imm,value,op==="ADDS"?addFlags(a,imm,value):cmpFlags(a,imm));
          }
        }
        for(let j=0;j<8;j++){
          const b=before[j], operands=dest+", R"+i+", R"+j;
          add("ADDS "+operands,a+b,addFlags(a,b,value));
          add("SUBS "+operands,a-b,cmpFlags(a,b));
        }
        for(const [name,op] of Object.entries(ops)){
          if(name==="ADD" || name==="SUB")continue;
          const result=op(before[d],a)>>>0;
          if(name==="MUL" && (registersOnly || (nextFlags&13)===nz(result)+(flags&1)) &&
              result===value)candidates.add("MULS "+dest+", R"+i);
          if(name!=="MUL")add(name+"S "+dest+", R"+i,result,nz(result)+(flags&3));
        }
      }
    }
    if(!changed.length && !registersOnly){
      for(let i=0;i<8;i++)for(let j=0;j<8;j++){
        const a=before[i], b=before[j], operands=" R"+i+", R"+j;
        if(cmpFlags(a,b)===nextFlags)candidates.add("CMP"+operands);
        if(addFlags(a,b,(a+b)>>>0)===nextFlags)candidates.add("CMN"+operands);
        if(nz((a&b)>>>0)+(flags&3)===nextFlags)candidates.add("TST"+operands);
      }
    }
    return candidates;
  }
  function analyzeTrace(pairs, { registersOnly = false } = {}) {
    const groups=new Map();
    for(const {before,after} of pairs){
      const from=before[15], matches=traceCandidates(before,after,registersOnly);
      if(!groups.has(from))groups.set(from,{from,count:0,changed:new Set(),matches});
      const group=groups.get(from);
      group.count++;
      before.forEach((value,i)=>{if(i!==15 && value!==after[i])group.changed.add(i);});
      for(const candidate of group.matches)if(!matches.has(candidate))group.matches.delete(candidate);
    }
    const to=pairs[0]?.after[15]; // All pairs for this resume row share the same destination.
    return [...groups.values()].map(({from,count,changed,matches})=>({
      from,count,changed:[...changed].sort((a,b)=>a-b),
      candidates:(registersOnly ? [...changed].some(i=>i<15) : changed.size || to!==((from+2)>>>0))
        ? [...matches] : []
    }));
  }

  // ARM7TDMI Thumb-1, using only the actual halfwords supplied by the trace.
  function decode({address,op,low}) {
    const reg=n=>["SP","LR","PC"][n-13] || "R"+n;
    const d=reg(op&7), b=reg((op>>3)&7), m=reg((op>>6)&7), h=reg((op>>8)&7);
    const imm=op&255, offset=(op>>6)&31;
    const target=n=>"0x"+((address+4+n)>>>0).toString(16).toUpperCase().padStart(8,"0");
    const list=extra=>"{"+[...Array.from({length:8},(_,i)=>imm&(1<<i)?reg(i):null),extra].filter(Boolean).join(", ")+"}";
    // This UPP's ROM window returned a repeating data page, not instructions.
    if (address>=0x800000 && address<=0x800800) return "unk";
    if (!op && address>=0x800000) return "unk";
    if (op===0x46c0) return "NOP";
    if (op<0x1800) return ["LSL","LSR","ASR"][op>>11]+" "+d+", "+b+", #"+(offset || (op<0x800?0:32));
    if (op<0x2000) return (op&512?"SUB ":"ADD ")+d+", "+b+", "+(op&1024?"#"+((op>>6)&7):m);
    if (op<0x4000) return ["MOV","CMP","ADD","SUB"][(op>>11)&3]+" "+h+", #"+imm;
    if (op<0x4400) return "AND EOR LSL LSR ASR ADC SBC ROR TST NEG CMP CMN ORR MUL BIC MVN".split(" ")[offset&15]+" "+d+", "+b;
    if (op<0x4800) {
      const src=reg((op>>3)&15);
      if(op>=0x4700)return op&0x87?"unk":"BX "+src;
      return ["ADD","CMP","MOV"][(op>>8)&3]+" "+reg((op&7)+((op>>4)&8))+", "+src;
    }
    if(op<0x5000)return "LDR "+h+", [PC, #"+imm*4+"]";
    if(op<0x6000)return "STR STRH STRB LDRSB LDR LDRH LDRB LDRSH".split(" ")[op>>9&7]+" "+d+", ["+b+", "+m+"]";
    if(op<0x9000)return ["STR","LDR","STRB","LDRB","STRH","LDRH"][(op-0x6000)>>11]+" "+d+", ["+b+", #"+offset*(op<0x7000?4:op<0x8000?1:2)+"]";
    if(op<0xa000)return (op&2048?"LDR ":"STR ")+h+", [SP, #"+imm*4+"]";
    if(op<0xb000)return "ADD "+h+", "+(op&2048?"SP":"PC")+", #"+imm*4;
    if(op<0xb100)return (op&128?"SUB":"ADD")+" SP, #"+(imm&127)*4;
    if((op&0xf600)===0xb400 && (op&511))return (op&2048?"POP ":"PUSH ")+list(op&256?(op&2048?"PC":"LR"):null);
    if(op>=0xc000 && op<0xd000 && imm)return (op&2048?"LDMIA ":"STMIA ")+h+"!, "+list();
    if(op>=0xd000 && op<0xde00)return "B"+"EQ NE CS CC MI PL VS VC HI LS GE LT GT LE".split(" ")[op>>8&15]+" "+target((op<<24)>>23);
    if((op>>8)===0xdf)return "SWI #"+imm;
    if((op>>11)===28)return "B "+target((op<<21)>>20);
    if(low!==undefined)return "BL "+target(((op<<21)>>9)+((low&2047)<<1));
    return "unk";
  }
  function branchLabel(frames,target=0x3410,takenPC=0x3410){
    const valid=frames.filter(f=>f.valid);
    if(!valid.length)return "unk";
    const names="BEQ BNE BCS BCC BMI BPL BVS BVC BHI BLS BGE BLT BGT BLE B".split(" ");
    const matches=names.filter((_,i)=>valid.every(({flags,pc})=>{
      const [n,z,c,v]=[8,4,2,1].map(bit=>!!(flags&bit));
      const taken=[z,!z,c,!c,n,!n,v,!v,c&&!z,!c||z,n===v,n!==v,!z&&n===v,z||n!==v,true];
      return taken[i]===(pc===takenPC);
    }));
    if(!matches.length)return "unk";
    return new Set(valid.map(f=>f.flags)).size===16 && matches.length===1
      ? matches[0]+" 0x"+(target>>>0).toString(16).toUpperCase() : "branch candidate";
  }
  function profileBranch(samples) {
    const valid=samples.filter(s=>s.valid);
    if(!valid.length)return null;
    const source=valid[0].before[15];
    const shortMode=!!(valid[0].before[16]&32);
    const fallthrough=(source+(shortMode?2:4))>>>0;
    const exchanges=valid.filter(s=>(s.before[16]^s.after[16])&32);
    if(exchanges.length){
      const mode=shortMode?"16→32":"32→16";
      const aligned=exchanges.every(s=>s.after[15]%(shortMode?4:2)===0);
      const all=exchanges.length===valid.length;
      const destinations=new Set(exchanges.map(s=>s.after[15]));
      const dest=destinations.size===1?" → 0x"+[...destinations][0].toString(16).toUpperCase():"";
      return {opcode:"Mode switch? "+mode+dest,confidence:aligned && all?4:2,
        reason:exchanges.length+"/"+valid.length+" CPSR.T transitions · "+(aligned?
          "aligned destination; BX-like behavior, encoding unknown":"destination alignment conflicts with Thumb/ARM model")};
    }
    const targets=new Set(valid.map(s=>s.after[15]).filter(pc=>pc!==fallthrough));
    if(!targets.size)return null;
    // A changed link register, mode or SP is evidence for a call, exchange
    // or return, not for a plain condition-code branch.
    if(valid.some(s=>s.before.some((v,i)=>i!==15 && v!==s.after[i])))return null;
    const [target]=targets;
    const flagRuns=valid.filter(s=>s.label?.startsWith("NZCV "));
    const covered=new Set(flagRuns.map(s=>s.before[16]>>>28)).size;
    const evidence=covered+"/16 NZCV combinations";
    if(targets.size!==1)return {opcode:"Bxx (variable target)",confidence:2,reason:evidence+" · no single target"};
    const fixedInputs=flagRuns.every(s=>s.before.slice(0,16).every((v,i)=>v===flagRuns[0].before[i]));
    const flagBitTable=valid.map(s=>({valid:true,flags:s.before[16]>>>28,pc:s.after[15]}));
    const label=branchLabel(flagBitTable,target,target);
    const resolved=covered===16 && fixedInputs && !["unk","branch candidate"].includes(label);
    const address="0x"+target.toString(16).toUpperCase();
    if(shortMode && target===((source+4)>>>0) && valid.every(s=>s.after[15]===target)){
      return {opcode:"B / 32-bit step? "+address,confidence:2,
        reason:evidence+" · PC +4, CPSR.T unchanged; branch, wider instruction or skipped boundary unresolved"};
    }
    return {opcode:resolved?label:"Bxx "+address,confidence:resolved?5:2,
      reason:evidence+(resolved?" · matches NZCV truth table":" · branch condition unresolved")};
  }
  function differentialProfile(frames) {
    const valid = frames.filter(f => f.control.atFallthrough && f.measured.atFallthrough &&
      f.inputs.every((v,i) => f.control.r[i] === v) &&
      f.memory.every((v,i) => f.control.after[i] === v) &&
      (f.control.r[16] & f.measured.r[16] & 32));
    const pairs = valid.map(f => ({
      before: [...f.control.r.slice(0,15), f.fallthrough-2, f.control.r[16]],
      after: [...f.measured.r.slice(0,15), f.measured.pc, f.measured.r[16]]
    }));
    const writes = valid.some(f => f.memory.some((v,i) => f.measured.after[i] !== v));
    const candidates = new Set(writes ? [] : analyzeTrace(pairs)[0]?.candidates);
    const accesses = [];
    if (new Set(valid.map(f => f.changed)).size !== 9)
      return {valid:valid.length, candidates:[], accesses};

    // Test effective addresses independently of the supplied encoding.
    // UPP 1120 stores the scratch words in big-endian byte order.
    const views = valid.map(f => {
      const bytes = new DataView(new ArrayBuffer(f.memory.length * 4));
      f.memory.forEach((v,i) => bytes.setUint32(i*4,v));
      return bytes;
    });
    for (const width of [1,2,4]) {
      const suffix = width === 4 ? "" : width === 2 ? "H" : "B";
      for (let base=0; base<8; base++) {
        for (let offset=0; offset<40; offset++) {
          const indexed = offset < 8, imm = (offset-8)*width;
          const offsets = valid.map(f => f.inputs[base] + (indexed ? f.inputs[offset] : imm) - f.data);
          if (offsets.some(n => n < 0 || n + width > views[0].byteLength || n % width)) continue;
          const operand = "[R"+base+", "+(indexed ? "R"+offset : "#"+imm)+"]";
          for (let reg=0; reg<8; reg++) {
            for (const signed of !writes && indexed && width<4 ? [false,true] : [false]) {
              const matches = valid.every((f,i) => {
                const pos = offsets[i], bytes = views[i];
                if (f.control.r[16] !== f.measured.r[16] ||
                    f.inputs.some((v,j) => (writes || reg!==j) && f.measured.r[j]!==v)) return false;
                if (!writes) {
                  const read = bytes[(signed ? "getInt" : "getUint") + width*8](pos);
                  return (read>>>0) === f.measured.r[reg];
                }
                const expected = new DataView(bytes.buffer.slice(0));
                expected["setUint"+width*8](pos,f.inputs[reg]);
                return f.measured.after.every((v,j) => v===expected.getUint32(j*4));
              });
              if (!matches) continue;
              const label = (writes ? "STR" : signed ? "LDRS" : "LDR")+suffix+" R"+reg+", "+operand;
              candidates.add(label);
              accesses.push({label, offsets, width, writes});
            }
          }
        }
      }
    }
    return {valid:valid.length, candidates:[...candidates], accesses};
  }
  return {analyze,label,decode,branchLabel,profileBranch,analyzeTrace,differentialProfile};
})();
if(typeof module!=="undefined")module.exports=instructionProfile;
