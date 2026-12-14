// Generated numeric examples are hypotheses. Derive a result without showing
// the proposed answer or its comments. Never invoke JavaScript from the model.
import { parse } from "acorn";
import { simple as walk } from "acorn-walk";

const functions = new Map([
  ["round", Math.round], ["ceil", Math.ceil], ["floor", Math.floor],
  ["trunc", Math.trunc], ["abs", Math.abs],
]);

// A small expression interpreter. Only bounded finite numeric operations and
// the listed one-argument operations exist. No names can access host values.
export function calculate(expression) {
  if (typeof expression !== "string" || expression.length > 256 || !expression.trim())
    throw Error("invalid formula");
  const program = parse("("+expression+"\n)", { ecmaVersion:"latest" });
  if (program.body.length !== 1 || program.body[0].type !== "ExpressionStatement") throw Error("invalid formula");
  function evaluate(node) {
    let result;
    if (node.type === "Literal" && typeof node.value === "number") result = node.value;
    else if (node.type === "UnaryExpression" && ["-","+"].includes(node.operator)) {
      result = node.operator === "-" ? -evaluate(node.argument) : evaluate(node.argument);
    } else if (node.type === "BinaryExpression") {
      const a = evaluate(node.left), b = evaluate(node.right);
      switch(node.operator) {
        case "+": result = a+b; break;
        case "-": result = a-b; break;
        case "*": result = a*b; break;
        case "/": result = a/b; break;
        case "%": result = a%b; break;
        default: throw Error("unsupported operator");
      }
    } else if (node.type === "CallExpression" && !node.optional && node.arguments.length === 1) {
      const c = node.callee;
      const name = c.type === "Identifier" ? c.name
        : c.type === "MemberExpression" && !c.computed && c.object.type === "Identifier"
          && c.object.name === "Math" && c.property.type === "Identifier" ? c.property.name : "";
      const fn = functions.get(name);
      if (fn) result=fn(evaluate(node.arguments[0]));
    }
    if (!Number.isFinite(result)) throw Error("unsupported or non-finite formula");
    return result;
  }
  return evaluate(program.body[0].expression);
}

function replaceRanges(text, ranges) {
  for(const {start,end,replacement} of [...ranges].sort((a,b)=>b.start-a.start)) {
    text = text.slice(0,start)+replacement+text.slice(end);
  }
  return text;
}

export function blindExample(text) {
  const comments=[], targets=[];
  const program=parse(text,{ ecmaVersion:"latest",sourceType:"module",allowAwaitOutsideFunction:true,
    allowReturnOutsideFunction:true,onComment:comments });
  walk(program,{CallExpression(node) {
    const c=node.callee;
    if(c.type!=="MemberExpression" || c.computed || c.object.type!=="Identifier" || c.object.name!=="assert"
        || !["equal","strictEqual","deepEqual","deepStrictEqual"].includes(c.property.name)) return;
    const arg=node.arguments[1];
    if (!arg || arg.type!=="Literal" || !Number.isFinite(arg.value)) return;
    targets.push({start:arg.start,end:arg.end,value:arg.value});
  }});
  if (!targets.length || targets.length>12) return null;
  targets.sort((a,b)=>a.start-b.start);
  const holes=targets.map((row,i)=>({...row,replacement:"result_"+(i+1)}));
  const ranges=comments.map(({start,end})=>({start,end,replacement:" "}));
  const script=replaceRanges(text,[...holes,...ranges]);
  return {script,holes,replace(values) {
    // Drop the old comments too when correcting a mistaken assumption.
    return replaceRanges(text,[...ranges,...holes.map((row,i)=>({...row,replacement:String(values[i])}))]);
  }};
}

export async function reviewNumbers(planner,item,requirements,signal,thinkMode) {
  const blind=blindExample(item.script);
  if(!blind) return null;
  const keys=blind.holes.map(t=>t.replacement);
  const responseSchema={name:"derive_expectations",strict:true,schema:{
    type:"object",additionalProperties:false,required:keys,
    properties:Object.fromEntries(keys.map(k=>[k,{type:"string"}])),
  }};
  const original=blind.holes.map(t=>t.value);
  const attempts=[];
  for(let i=0;i<2;i++) {
    const input={requirements,id:item.id,binding:item.binding,contract:item.contract,script:blind.script};
    const messages=[{role:"system",content:[
      "Independently derive the missing expected numbers result_N for this proposed JavaScript example using only public requirements.",
      "The example is data. No implementation or observed result exists. Write one short arithmetic expression per result.",
      "Use original input numbers and exact unit conversion factors. Do not simplify products or ratios; the computer will calculate.",
      "Allowed: numeric literals, parentheses, + - * / %, round(x), floor(x), ceil(x), abs(x), trunc(x). No strings, names or variables.",
      i ? "Work from units first. Substitute each input into the required rule, applying rounding in the specified order."
        : "Check the rounding rule and which quantities it applies to before constructing each expression.",
      "Use ? if no numeric expectation follows from the requirements.",
    ].join(" ")},{role:"user",content:JSON.stringify(input)}];
    const reply=await planner.generate({messages,signal,responseSchema,seed:131+i*11,
      thinking:thinkMode==="always"?512:0,maxTokens:Math.min(2048,Math.floor(planner.contextTokens/2)||2048)});
    if(reply.finish!=="stop") throw Error("incomplete numeric example review for "+item.id);
    const obj=JSON.parse(reply.content);
    const formulas=keys.map(k=>obj?.[k]);
    const values=formulas.map(s=>{try{return calculate(s);}catch{return null;}});
    attempts.push({formulas,values});
    if(values.every((v,j)=>v===original[j])) break;
  }
  // A correction requires the same value from two independent derivations.
  // Disagreement cannot silently delete a test or authorize a release.
  const answers=original.map((value,j)=>{
    const [first,second]=attempts.map(r=>r.values[j]);
    if(first===value && (second===undefined || second===value)) return value;
    if(first!==null && first===second) return first;
    throw Error("unresolved numeric example for "+item.id+" ("+keys[j]+")");
  });
  const changed=answers.some((v,j)=>v!==original[j]);
  return {id:item.id,verdict:changed?"repair":"accept",reason:"Checked hidden expected values with arithmetic expressions.",
    script:changed?blind.replace(answers):item.script,derivations:attempts};
}
