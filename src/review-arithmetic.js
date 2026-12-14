// Check only explicit, closed numeric equations in reviewer prose. This is not
// a solver for a task's business rules and never executes supplied code.
import {parseExpressionAt} from 'acorn';

function numeric(node, depth=0) {
  if(depth>24) return NaN;
  if(node.type==='Literal'&&typeof node.value==='number')return node.value;
  if(node.type==='UnaryExpression'&&['+','-'].includes(node.operator)){
    const value=numeric(node.argument,depth+1);return node.operator==='-'?-value:value;
  }
  if(node.type!=='BinaryExpression')return NaN;
  const a=numeric(node.left,depth+1),b=numeric(node.right,depth+1);
  switch(node.operator){case '+':return a+b;case '-':return a-b;case '*':return a*b;
    case '/':return a/b;case '%':return a%b;case '**':return a**b;default:return NaN;}
}

// Consume each numeric token just once. A repeated alternation containing
// \\d+ can otherwise retry every partition of a pair of long integers before
// discovering there is no equals sign. Long identifiers are routine in logs.
function* equations(text) {
  if(!text.includes('='))return;
  const number=String.raw`(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?`;
  const token=new RegExp(number+'|[+*/%()\\s-]', 'iy');
  const rhs=new RegExp('={1,3}\\s*([+-]?'+number+')','iy');
  let start=0;
  for(let i=0;i<text.length;){
    token.lastIndex=i;
    if(token.test(text)){i=token.lastIndex;continue;}
    if(text[i]==='='&&i>start){
      rhs.lastIndex=i;
      const match=rhs.exec(text);
      if(match){
        const lhs=text.slice(start,i);
        yield {lhs,claimed:Number(match[1]),index:start,end:rhs.lastIndex};
        start=i=rhs.lastIndex;
        continue;
      }
    }
    start=++i;
  }
}

export function contradictoryReviewArithmetic(text) {
  if(typeof text!=='string'||text.length>16000)return [];
  const found=[];
  for(const {lhs,claimed,index,end} of equations(text)){
    if(found.length===4)break;
    const expression=lhs.trim();
    if(expression.length>300||!expression||/^[+*/%]/.test(expression))continue;
    // Do not interpret a numeric suffix of an identifier, function call, or
    // exponent as a complete expression.
    const start=index+lhs.indexOf(expression);
    if(start>0&&/[\w.$]/.test(text[start-1]))continue;
    if(/[\w.]/.test(text[end]??''))continue;
    try{
      // Wrapping allows complete consumption of parenthesized expressions.
      const wrapped='('+expression+')';
      const ast=parseExpressionAt(wrapped,0,{ecmaVersion:'latest',preserveParens:true});
      const unwrap=node=>node.type==='ParenthesizedExpression'?unwrap(node.expression):node;
      const clean=node=>{
        node=unwrap(node);
        if(node.type==='BinaryExpression')return {...node,left:clean(node.left),right:clean(node.right)};
        if(node.type==='UnaryExpression')return {...node,argument:clean(node.argument)};
        return node;
      };
      const root=clean(ast);
      if(ast.end!==wrapped.length||root.type!=='BinaryExpression')continue;
      const actual=numeric(root);
      if(!Number.isFinite(actual)||!Number.isFinite(claimed))continue;
      const tolerance=1e-12*Math.max(1,Math.abs(actual),Math.abs(claimed));
      if(Math.abs(actual-claimed)>tolerance)found.push({expression,claimed,actual});
    }catch{/* Unsupported notation supplies no arithmetic finding. */}
  }
  return found;
}
