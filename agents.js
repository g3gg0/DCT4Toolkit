"use strict";
const traceAgents = (() => {
  const endpoint = "http://192.168.1.48:1234";
  const maxProbes = 10;

  const evidenceFormat = `You are analyzing one selected ARM/Thumb instruction on a Nokia DCT4 UPP 1120.
No opcode bytes are supplied. All sample inputs override baselineBefore with beforeOverrides;
outputs override that input with afterChanges. Values in the evidence are hexadecimal.
Use valid samples only, including PC, CPSR.T and NZCV. Neighbor labels are context, not ground truth.
R12 and SP are set by the replay harness. Timing can skip instructions. Unchanged registers do not
rule out stores, and unchanged watched words do not rule out an unobserved or same-value store.`;

  const probeRules = `Return decimal integers. Set only R0–R7, using values 0–255 or pointers in testRAM.
Watch at most eight distinct aligned test RAM words. Use normalFlow to see original register values.
The host initializes each word to testRAM.markerBase + (address - testRAM.start).
For memory instructions, keep the full access in testRAM and use distinctive data.
Do not propose code, MMIO or accesses outside testRAM.`;

  const prompts = {
    analysis: `${evidenceFormat}
Use the static evidence and all prior probes. Return a single candidate mnemonic with operands and
confidence (0–100), or unk if the evidence cannot distinguish the leading hypotheses.
Set needsGuidedProbe=true when inconclusive. Explain what remains uncertain.`,
    probing: `${evidenceFormat}
${probeRules}
Design one new diagnostic replay that distinguishes the remaining hypotheses. Use the accumulated
probes to avoid repeating an experiment. Return registers, words and a reason describing which
outcomes would distinguish the hypotheses.`,
    validator: `${evidenceFormat}
${probeRules}
Independently design one counterprobe for candidate, not another guess. Pick inputs that make the
candidate's effect distinguishable. Predict exact after-values in expectedRegisters and expectedWords.
Use register indexes R0–R15=0–15, CPSR=16. Check a meaningful effect, not merely sequential PC.
The host expects unlisted registers and watched words to stay unchanged, except for the normal
fall-through PC. List every predicted change, including flags or a nonsequential PC.
For LDR R0, [R1, #4], set R0 to a different small sentinel, set R1 to test RAM, watch R1+4 and
predict that R0 becomes the marker at R1+4. For a store, predict the changed word.
Only predict words also listed in words. Return only shapes like {"registers":[{"register":0,"value":165},{"register":1,"value":13568}],"words":[13572],"reason":"Load the marker at base plus four","expectedRegisters":[{"register":0,"value":2780889092}],"expectedWords":[]}. Use actual candidate, not the example.`,
  };

  const integer = {type:"integer"}, string = {type:"string"};
  const list = items=>({type:"array",items});
  const object = properties=>({
    type:"object",properties,required:Object.keys(properties),additionalProperties:false
  });
  const registerValue = object({register:integer,value:integer});
  const probe = {registers:list(registerValue),words:list(integer),reason:string};
  const schemas = {
    analysis: ["instruction_guess",object({instruction:string,confidence:integer,reason:string,needsGuidedProbe:{type:"boolean"}})],
    probing: ["guided_probe",object(probe)],
    validator: ["instruction_validator",object({...probe,expectedRegisters:list(registerValue),
      expectedWords:list(object({address:integer,value:integer}))})],
  };

  function connect() {
    let model;
    async function request(path,options,timeout=5000) {
      const controller=new AbortController();
      const deadline=setTimeout(()=>controller.abort(new DOMException("Request timed out","TimeoutError")),timeout);
      try {
        const response=await fetch(endpoint+path,{...options,signal:controller.signal,redirect:"error"});
        if(!response.ok)throw Error(path+" · HTTP "+response.status);
        return await response.json();
      } finally {
        clearTimeout(deadline);
      }
    }
    return async (role,evidence)=>{
      if(!model){
        const {models}=await request("/api/v1/models");
        model=models?.find(m=>m.type==="llm" && m.loaded_instances?.length)?.loaded_instances[0].id;
        if(!model)throw Error("No loaded chat model");
      }
      const [name,schema]=schemas[role];
      const {choices}=await request("/v1/chat/completions",{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({model,temperature:0,max_tokens:role==="validator"?8192:4096,reasoning_effort:"low",messages:[
          {role:"system",content:prompts[role]},
          {role:"user",content:JSON.stringify(evidence)}
        ],response_format:{type:"json_schema",json_schema:{name,strict:true,schema}}})
      },role==="validator"?90000:60000);
      const choice=choices?.[0];
      if(!choice?.message?.content)
        throw Error(choice?.finish_reason==="length"?"Model reached its output limit":"Model returned no answer");
      const answer=JSON.parse(choice.message.content);
      if(typeof answer?.reason!=="string" || !answer.reason.trim() || answer.reason.length>1000)
        throw Error("Invalid agent reason");
      if(role==="analysis"){
        if(typeof answer.instruction!=="string" || !answer.instruction.trim() || answer.instruction.length>120 ||
           !Number.isInteger(answer.confidence) || answer.confidence<0 || answer.confidence>100 ||
           typeof answer.needsGuidedProbe!=="boolean")throw Error("Invalid instruction guess");
        return {...answer,model};
      }
      Loader.validateGuidedProbe(answer);
      if(role==="validator"){
        const uint=value=>Number.isInteger(value) && value>=0 && value<=0xffffffff;
        const {expectedRegisters:r,expectedWords:w}=answer;
        if(!Array.isArray(r) || !Array.isArray(w) || !r.length && !w.length ||
           r.some(x=>!Number.isInteger(x?.register) || x.register<0 || x.register>16 || !uint(x.value)) ||
           w.some(x=>!answer.words.includes(x?.address) || !uint(x.value)) ||
           new Set(r.map(x=>x.register)).size!==r.length || new Set(w.map(x=>x.address)).size!==w.length)
          throw Error("Invalid validator predictions");
      }
      return answer;
    };
  }
  return {endpoint,maxProbes,prompts,connect};
})();
