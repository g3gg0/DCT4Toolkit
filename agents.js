"use strict";
const traceAgents = (() => {
  const endpoint = "http://192.168.1.48:1234";
  const maxProbes = 10;
  const requestAttempts = 2;

  const evidenceFormat = `You are analyzing one selected ARM/Thumb instruction on a target system.
No opcode bytes are supplied. All sample inputs override baselineBefore with beforeOverrides;
outputs override that input with afterChanges. Every numeric JSON field, including register
indexes, addresses, values and confidence, is a quoted 0x-prefixed hexadecimal string.
Keep booleans as booleans. Never return decimal JSON numbers.
Use valid samples only, including PC, CPSR.T and NZCV. Neighbor labels are context, not ground truth.
R12 and SP are set by the replay harness. Timing can skip instructions. Unchanged registers do not
rule out stores, and unchanged watched words do not rule out an unobserved or same-value store.`;

  const probeRules = `INPUTS: registers contains only overrides for R0–R7 (indexes 0x00–0x07).
Use values 0x00–0xFF or pointers in testRAM. Never put PC or CPSR in registers.
Watch at most eight distinct aligned test RAM words. Use normalFlow to see original register values.
The host initializes each word to testRAM.markerBase + (address - testRAM.start).
For memory instructions, keep the full access in testRAM and use distinctive data.
Do not propose code, MMIO or accesses outside testRAM.`;

  const prompts = {
    analysis: `${evidenceFormat}
Use the static evidence and all prior probes. Return a single candidate mnemonic with operands and
confidence (0x00–0x64), or unk if the evidence cannot distinguish the leading hypotheses.
Set needsGuidedProbe=true when inconclusive. Explain what remains uncertain.`,
    probing: `${evidenceFormat}
${probeRules}
Design one new diagnostic replay that distinguishes the remaining hypotheses. Use the accumulated
probes to avoid repeating an experiment. Return registers, words and a reason describing which
outcomes would distinguish the hypotheses.`,
    validator: `Test the supplied candidate with ONE independent counterprobe. Do not guess another instruction.
Return one JSON object only. Give one short reason. No drafts, repeated checks or restating the task.
${evidenceFormat}
${probeRules}
Start from baselineBefore. Make the destination differ from its predicted result.
If planFeedback exists, correct the rejected input; do not repeat the rejected plan.

OUTPUTS: predict the exact changes after executing candidate once with those inputs.
- expectedRegisters: changed R0–R15 (0x00–0x0F) and changed CPSR (0x10). Omit fall-through PC.
- CPSR: 0x10 is the index, not the value. Predict the FULL word, never just NZCV.
  Copy baselineBefore.CPSR and replace only bits affected by candidate. Omit CPSR if unchanged.
- expectedWords: changed watched words only, as {address,value}. For a load, watch the source
  and predict the loaded register. For a store, watch the destination and predict its full word.
Unlisted outputs must remain unchanged except fall-through PC. Predict at least one observable change.

Example only: Thumb MOVS R6, #0x80 with initial CPSR 0x700000BF clears N and Z,
preserves C and V and leaves all other bits intact. Use the actual candidate and initial state.
{"registers":[{"register":"0x06","value":"0x00"}],"words":[],"reason":"R6 changes to the immediate and Z clears.","expectedRegisters":[{"register":"0x06","value":"0x80"},{"register":"0x10","value":"0x300000BF"}],"expectedWords":[]}`,
  };

  const hexPattern = /^0x[0-9A-Fa-f]{1,8}$/;
  const hex = {type:"string",pattern:hexPattern.source}, string = {type:"string"};
  const list = items=>({type:"array",items});
  const object = properties=>({
    type:"object",properties,required:Object.keys(properties),additionalProperties:false
  });
  const registerValue = object({register:hex,value:hex});
  const probe = {registers:list(registerValue),words:list(hex),reason:string};
  const schemas = {
    analysis: ["instruction_guess",object({instruction:string,confidence:hex,reason:string,needsGuidedProbe:{type:"boolean"}})],
    probing: ["guided_probe",object(probe)],
    validator: ["instruction_validator",object({...probe,expectedRegisters:list(registerValue),
      expectedWords:list(object({address:hex,value:hex}))})],
  };

  class AgentRequestError extends Error {
    constructor(message,{retryable=true,cause}={}) {
      super(message,{cause});
      this.retryable=retryable;
    }
  }

  function readHex(value,field) {
    if(typeof value!=="string" || !hexPattern.test(value))
      throw new AgentRequestError("Invalid "+field+": expected a 0x-prefixed hex string");
    return parseInt(value.slice(2),16);
  }
  function readList(value,field,decode) {
    if(!Array.isArray(value))throw new AgentRequestError("Invalid "+field+": expected an array");
    return value.map(decode);
  }
  const readRegister=item=>({register:readHex(item?.register,"register index"),
    value:readHex(item?.value,"register value")});
  function serializeEvidence(_key,value) {
    if(typeof value!=="number")return value;
    if(!Number.isInteger(value) || value<0 || value>0xffffffff)throw Error("Invalid numeric agent evidence");
    return "0x"+value.toString(16).toUpperCase().padStart(8,"0");
  }

  function connect({signal,stopped=()=>false,onRetry=()=>{}}={}) {
    let model;
    async function request(path,options,timeout=5000) {
      const controller=new AbortController();
      const deadline=setTimeout(()=>controller.abort(new DOMException("Request timed out","TimeoutError")),timeout);
      try {
        const requestSignal=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
        const response=await fetch(endpoint+path,{...options,signal:requestSignal,redirect:"error"});
        if(!response.ok)throw new AgentRequestError(path+" · HTTP "+response.status,{
          retryable:[408,429].includes(response.status) || response.status>=500
        });
        return await response.json();
      } catch(e) {
        if(e.name==="TimeoutError" || e instanceof TypeError || e instanceof SyntaxError)
          throw new AgentRequestError(e.message,{cause:e});
        throw e;
      } finally {
        clearTimeout(deadline);
      }
    }
    async function ask(role,evidence,{attempt,retryFeedback}) {
      if(!model){
        const {models}=await request("/api/v1/models");
        model=models?.find(m=>m.type==="llm" && m.loaded_instances?.length)?.loaded_instances[0].id;
        if(!model)throw Error("No loaded chat model");
      }
      const [name,schema]=schemas[role];
      const {choices}=await request("/v1/chat/completions",{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({model,temperature:0,max_tokens:role==="validator" || attempt>1?8192:4096,reasoning_effort:"low",messages:[
          {role:"system",content:prompts[role]+(attempt>1?
            "\nThe previous request failed. Use brief reasoning and return one complete JSON object promptly.":"")},
          {role:"user",content:JSON.stringify(attempt>1?{...evidence,retryFeedback}:evidence,serializeEvidence)}
        ],response_format:{type:"json_schema",json_schema:{name,strict:true,schema}}})
      },role==="validator"?900000:600000);
      const choice=choices?.[0];
      if(choice?.finish_reason==="length")
        throw new AgentRequestError("Model reached its output limit");
      if(!choice?.message?.content)
        throw new AgentRequestError("Model returned no answer");
      let answer;
      try {
        answer=JSON.parse(choice.message.content);
      } catch(e) {
        throw new AgentRequestError("Invalid agent JSON",{cause:e});
      }
      if(typeof answer?.reason!=="string" || !answer.reason.trim() || answer.reason.length>1000)
        throw new AgentRequestError("Invalid agent reason");
      if(role==="analysis"){
        const confidence=readHex(answer.confidence,"confidence");
        if(typeof answer.instruction!=="string" || !answer.instruction.trim() || answer.instruction.length>120 ||
           confidence>100 ||
           typeof answer.needsGuidedProbe!=="boolean")throw new AgentRequestError("Invalid instruction guess");
        return {...answer,confidence,model};
      }
      const plan={reason:answer.reason,registers:readList(answer.registers,"registers",readRegister),
        words:readList(answer.words,"words",word=>readHex(word,"watch address"))};
      try {
        Loader.validateGuidedProbe(plan);
      } catch(e) {
        throw new AgentRequestError(e.message,{cause:e});
      }
      if(role==="validator"){
        const r=readList(answer.expectedRegisters,"expectedRegisters",readRegister);
        const w=readList(answer.expectedWords,"expectedWords",item=>({
          address:readHex(item?.address,"expected word address"),value:readHex(item?.value,"expected word value")}));
        if(!r.length && !w.length || r.some(x=>x.register>16) ||
           w.some(x=>!plan.words.includes(x.address)) ||
           new Set(r.map(x=>x.register)).size!==r.length || new Set(w.map(x=>x.address)).size!==w.length)
          throw new AgentRequestError("Invalid validator predictions");
        return {...plan,expectedRegisters:r,expectedWords:w};
      }
      return plan;
    }
    return async (role,evidence)=>{
      let retryFeedback;
      for(let attempt=1;;attempt++){
        if(stopped())throw new DOMException("Profiling stopped","AbortError");
        try {
          return await ask(role,evidence,{attempt,retryFeedback});
        } catch(e) {
          if(!e.retryable || attempt>=requestAttempts || stopped())throw e;
          retryFeedback=e.message;
          onRetry({role,attempt:attempt+1,reason:retryFeedback,total:requestAttempts});
        }
      }
    };
  }
  return {endpoint,maxProbes,prompts,connect};
})();
