const {test}=require("node:test");
const assert=require("node:assert/strict");
const {evaluate,newBlockingViolations}=require("../dist/storage/engine.js");
const {parseRule,parseCatalog,parsePosition}=require("../dist/storage/validation.js");
const catalog=[
  {code:"TEST-A",description:"A",color:"#008844",wasteGroup:"Gruppo A"},
  {code:"TEST-B",description:"B",color:"#aa7744",wasteGroup:"Gruppo B"},
  {code:"TEST-C",description:"C",color:"#553399",wasteGroup:"Gruppo A"}
];
const bag=(id,eerCode,x,y,z=1)=>({id,code:"S-"+id,description:"",eerCode,color:null,positionX:x,positionY:y,positionZ:z});
const rule=(kind,extra={})=>({id:1,version:1,name:"Test",description:"",sourceType:"code",sourceValue:"TEST-A",targetType:"code",targetValue:"TEST-B",kind,distanceCells:null,severity:"block",active:true,...extra});
const ruleIssues=(bags,rules)=>evaluate(bags,catalog,rules).filter(v=>v.ruleId!==null);
test("different codes may share a cell at different supported layers",()=>{
  assert.equal(evaluate([bag(1,"TEST-A",0,0),bag(2,"TEST-B",0,0,2)],catalog,[]).length,0);
});
test("unsupported upper layer, overlaps, bounds are blocking",()=>{
  const results=evaluate([bag(1,"TEST-A",1,1,2),bag(2,"TEST-B",1,1,2),bag(3,"TEST-A",10,0)],catalog,[]);
  assert.deepEqual(new Set(results.map(r=>r.ruleName)),new Set(["Volume già occupato","Strato senza supporto","Posizione fuori griglia"]));
  assert.ok(results.every(r=>r.severity==="block"));
});
test("same-cell rule checks all physical levels and symmetric code placement",()=>{
  assert.equal(ruleIssues([bag(1,"TEST-B",0,0),bag(2,"TEST-A",0,0,2)],[rule("same_cell")]).length,1);
  assert.equal(ruleIssues([bag(1,"TEST-A",0,0),bag(2,"TEST-B",1,0)],[rule("same_cell")]).length,0);
});
test("adjacency includes diagonals and checks other levels",()=>{
  assert.equal(ruleIssues([bag(1,"TEST-A",0,0),bag(2,"TEST-B",1,1,2)],[rule("adjacent")]).length,1);
  assert.equal(ruleIssues([bag(1,"TEST-A",0,0),bag(2,"TEST-B",2,1)],[rule("adjacent")]).length,0);
});
test("stack rule applies to vertically contacting levels only",()=>{
  assert.equal(ruleIssues([bag(1,"TEST-A",0,0),bag(2,"TEST-B",0,0,2)],[rule("stack")]).length,1);
  assert.equal(ruleIssues([bag(1,"TEST-A",0,0),bag(2,"TEST-B",0,0,3)],[rule("stack")]).length,0);
});
test("distance uses horizontal Euclidean cell-centre distance",()=>{
  const r=rule("distance",{distanceCells:1.5});
  assert.equal(ruleIssues([bag(1,"TEST-A",0,0),bag(2,"TEST-B",1,1)],[r]).length,1);
  assert.equal(ruleIssues([bag(1,"TEST-A",0,0),bag(2,"TEST-B",2,0)],[r]).length,0);
  assert.equal(ruleIssues([bag(1,"TEST-A",0,0),bag(2,"TEST-B",1,1)],[rule("distance",{distanceCells:Math.SQRT2})]).length,0);
});
test("group rule is directional and permits first matching bag",()=>{
  const r=rule("group");
  assert.equal(ruleIssues([bag(1,"TEST-A",0,0)],[r]).length,0);
  assert.equal(ruleIssues([bag(1,"TEST-A",0,0),bag(2,"TEST-B",3,3)],[r]).length,1);
  assert.equal(ruleIssues([bag(1,"TEST-A",0,0),bag(2,"TEST-B",1,1),bag(3,"TEST-B",5,5)],[r]).length,0);
});
test("selectors use actual configured groups and ignore case; pair conflicts deduplicated",()=>{
  const r=rule("adjacent",{sourceType:"group",sourceValue:"gruppo a",targetType:"group",targetValue:"GRUPPO A"});
  assert.equal(ruleIssues([bag(1,"test-a",0,0),bag(2,"TEST-C",1,0)],[r]).length,1);
});
test("inactive rules ignored; warnings never block placement",()=>{
  const bags=[bag(1,"TEST-A",0,0),bag(2,"TEST-B",1,0)];
  assert.equal(ruleIssues(bags,[rule("adjacent",{active:false})]).length,0);
  const warnings=ruleIssues(bags,[rule("adjacent",{severity:"warning"})]);
  assert.equal(warnings.length,1);
  assert.deepEqual(newBlockingViolations([],warnings,2),[]);
});
test("existing incompatibility does not prevent unrelated corrections but cannot move offending bags into a conflict",()=>{
  const before=ruleIssues([bag(1,"TEST-A",0,0),bag(2,"TEST-B",1,0)],[rule("adjacent")]);
  assert.deepEqual(newBlockingViolations(before,before,3),[]);
  assert.equal(newBlockingViolations(before,before,1).length,1);
  assert.deepEqual(newBlockingViolations(before,[],1),[]);
  assert.equal(newBlockingViolations([],before,2).length,1);
});
test("unknown catalog code is visible as a warning",()=>{
  const issues=evaluate([bag(1,"UNLISTED",0,0)],catalog,[]);
  assert.equal(issues[0].ruleName,"Codice non censito");
  assert.equal(issues[0].severity,"warning");
});
test("configuration validation rejects invalid selectors, distances and states",()=>{
  assert.throws(()=>parseRule(rule("distance",{distanceCells:0}),catalog));
  assert.throws(()=>parseRule(rule("distance",{distanceCells:Infinity}),catalog));
  assert.throws(()=>parseRule(rule("adjacent",{sourceValue:"NOT-FOUND"}),catalog));
  assert.throws(()=>parseRule(rule("adjacent",{active:"true"}),catalog));
  assert.equal(parseRule(rule("distance",{distanceCells:1.25}),catalog).distanceCells,1.25);
  assert.equal(parseCatalog({code:" test-a ",description:"Example",color:"#443322"}).code,"TEST-A");
  assert.throws(()=>parseCatalog({code:"A",description:"Example",color:"red"}));
  assert.throws(()=>parsePosition({positionX:0,positionY:1,positionZ:0}));
});
