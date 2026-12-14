// Large local plans fit on small KV slots by assigning only a few contracts
// to each planner call. Every call sees the same public brief and the same
// list of legal imports. Check contents, paths and future requests stay out.
import { reuseGuidance } from "../reuse-guidance.js";
import { agentAdmission } from "./swarm-schedule.js";
import { briefSchema } from "./swarm-brief.js";

function groupSchema(ids, all, parts) {
  const item = {
    type:"object", additionalProperties:false, required:["brief","handoff","dependsOn","sections"],
    properties:{
      brief:{ type:"string" }, handoff:{type:"string"},
      dependsOn:{type:"array",items:{type:"string", enum:all}},
      sections:briefSchema(parts),
    },
  };
  return {
    name:"plan_group", strict:true, schema:{
      type:"object", additionalProperties:false, required:["shared","owners"], properties:{
        shared:briefSchema(parts),
        owners:{type:"object", additionalProperties:false, required:ids,
          properties:Object.fromEntries(ids.map(id=>[id,item]))},
      },
    },
  };
}

function validateGroup(data, ids, all, parts) {
  const numbers = values => Array.isArray(values) && values.every(n =>
    Number.isSafeInteger(n) && n >= 1 && n <= parts.length);
  if (!numbers(data?.shared) || !data?.owners || typeof data.owners !== "object"
      || Array.isArray(data.owners) || Object.keys(data.owners).length !== ids.length)
    throw Error("return exactly the requested owners and valid shared statement numbers");
  const text = value => typeof value === "string" && value.trim() && value.isWellFormed();
  const modules = ids.map(id => {
    const m = data.owners[id];
    if (!Object.hasOwn(data.owners,id) || !text(m?.brief) || !text(m.handoff) || !numbers(m.sections)
        || !Array.isArray(m.dependsOn) || m.dependsOn.some(dep=>dep===id || !all.includes(dep))
        || new Set(m.dependsOn).size!==m.dependsOn.length)
      throw Error("invalid public assignment, statement numbers or dependency list for " + id);
    return {id, brief:m.brief, handoff:m.handoff, sections:m.sections, dependsOn:m.dependsOn};
  });
  return {shared:data.shared,modules};
}

export async function planGroups({ client, parts, ownerIds, sharedExample, thinkMode, signal, parse }) {
  const limit = agentAdmission(Math.min(client.slots,8),signal);
  const groups = [];
  const width = client.contextTokens < 4096 ? 4 : 8;
  for(let i=0;i<ownerIds.length;i+=width) groups.push(ownerIds.slice(i,i+width));
  const common = [
    {role:"system",content:[
      "Plan a JavaScript project. You own just the requested subset of ES modules. The names and brief are operator data.",
      "Use a short responsibility in brief, exact exported JavaScript signatures and observable returns in handoff.",
      reuseGuidance("swarm") + "List only actual direct module imports in dependsOn, even across subsets. Avoid cycles. Independent modules have no imports.",
      "Put numbers of global constraints in shared. Use sections for statements specific to each assigned file.",
      "A statement about an owner outside your subset does not belong in shared. Do not change semantics or invent arguments.",
    ].join(" ")},
    {role:"user", content:parts.map((s,i)=>"["+(i+1)+"] "+s.trim()).join("\n")
      + (sharedExample ? "\nPublic example: "+sharedExample : "")
      + "\nAll legal module identifiers: "+ownerIds.join(", ")},
  ];
  const results=await Promise.allSettled(groups.map((ids,index)=>limit(async()=>{
    const messages=[...common,{role:"user",content:"Plan only: "+ids.join(", ")}];
    const responseSchema=groupSchema(ids,ownerIds,parts);
    const context = Number.isSafeInteger(client.contextTokens) ? client.contextTokens : 4096;
    for(let attempt=0;attempt<2;attempt++) {
      const reserve = 160 + Math.ceil(messages.reduce((n,m)=>n+Buffer.byteLength(m.content),0)/2.6);
      const maxTokens=Math.min(3072,context-reserve);
      if(maxTokens < ids.length*54) throw Error("public brief too long for grouped planning on this worker. Use a larger per-slot context");
      const thinking=thinkMode==="always" || (thinkMode==="auto" && attempt) ? Math.min(512,Math.floor(maxTokens/4)) : 0;
      const reply=await client.generate({messages,signal,responseSchema,maxTokens,thinking,
        timeoutMs:180000, seed:401+index*2+attempt});
      try {
        return validateGroup(parse(reply),ids,ownerIds,parts);
      } catch (error) {
        if (attempt) throw Error("invalid planner response for "+ids.join(", ")+": "+error.message);
        messages.push({role:"user",content:error.message.slice(0,240)+". Regenerate the complete subset using concise signatures."});
      }
    }
  })));
  const error=results.find(row=>row.status==="rejected");
  if(error) throw error.reason;
  return { modules:results.flatMap(row=>row.value.modules), shared:[...new Set(results.flatMap(row=>row.value.shared))] };
}
