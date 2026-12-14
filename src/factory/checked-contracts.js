// Local evidence for calls whose result is itself callable. This is a
// narrow syntactic check, not a type inference pass. No program is evaluated.
import fs from "node:fs";
import { parse } from "acorn";
import { recursive } from "acorn-walk";

function factoryCalls(id, source) {
  const imports=new Map(), bindings=new Map(), calls=new Set();
  let tree;
  try { tree=parse(source,{ecmaVersion:"latest",sourceType:"module"}); }
  catch { return calls; }
  for (const node of tree.body) {
    if (node.type!=="ImportDeclaration" || node.source.value!=="./"+id+".mjs") continue;
    for(const s of node.specifiers) if (s.type==="ImportSpecifier" && s.imported.type==="Identifier")
      imports.set(s.local.name,s.imported.name);
  }
  const skip=()=>{};
  const visitors={
    FunctionDeclaration:skip,FunctionExpression:skip,ArrowFunctionExpression:skip,ClassExpression:skip,
    CallExpression(node,state,walk) {
      if (node.callee.type==="Identifier" && bindings.has(node.callee.name))
        calls.add(bindings.get(node.callee.name));
      for(const arg of node.arguments) walk(arg,state);
    },
  };
  for(const node of tree.body) {
    if (node.type==="ExpressionStatement") recursive(node.expression,null,visitors);
    if (node.type!=="VariableDeclaration" || node.kind!=="const") continue;
    for(const d of node.declarations) {
      if (d.init) recursive(d.init,null,visitors);
      if (d.id.type==="Identifier" && d.init?.type==="CallExpression"
          && d.init.callee.type==="Identifier" && imports.has(d.init.callee.name))
        bindings.set(d.id.name,imports.get(d.init.callee.name));
    }
  }
  return calls;
}

// Only original operator words can replace a planner's handoff. Require both
// an explicit statement and a matching call site in that owner's public test.
// No check contents, fixture values or variable names are copied into a plan.
export function alignCallableHandoffs(plan) {
  const pattern=/\b([A-Za-z_]\w*)\(\s*[\w, ]*\)\s+returns?\s+([A-Za-z_]\w*)\(\s*[\w, ]*\)/g;
  const statements=[...plan.requirements.matchAll(pattern)];
  if(!statements.length) return [];
  const final=fs.readFileSync(plan.releaseTest,"utf8");
  const acceptance=plan.acceptanceTest ? fs.readFileSync(plan.acceptanceTest,"utf8") : null;
  const fixed=[];
  for (const m of plan.modules) {
    const code=fs.readFileSync(m.test,"utf8");
    if (code===final || code===acceptance) continue;
    const calls=factoryCalls(m.id,code);
    const matches=statements.filter(match=>calls.has(match[1]));
    if (matches.length!==1) continue;
    const [fact,name]=matches[0];
    const handoff=fact+". The returned value is invoked directly as a function.";
    const marker="\nPublic interface: ";
    const index=m.brief.lastIndexOf(marker);
    const description=index<0 ? m.brief : m.brief.slice(0,index);
    m.handoff=handoff;
    m.brief=description+marker+handoff;
    fixed.push({id:m.id,export:name});
  }
  return fixed;
}
