/** Run only against the isolated CI MySQL database, never against production. */
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {spawn}=require("node:child_process");
const {setTimeout:delay}=require("node:timers/promises");

test("storage API persists rules and stacks, audits existing violations, and rejects unsafe changes",async()=>{
  assert.equal(process.env.DB_NAME,"travelwaste_ci","Use only the dedicated CI DB.");
  assert.equal(process.env.DB_HOST,"127.0.0.1","Use only the local CI DB.");
  const token="test-only-ci-admin-credential-123456789012345";
  const service=spawn(process.execPath,["dist/server.js"],{env:{...process.env,PORT:"3101",STORAGE_ADMIN_TOKEN:token},stdio:"inherit"});
  async function req(path,method="GET",body,auth=true,expected=200){
    const headers={"Content-Type":"application/json"};
    if(auth)headers.Authorization="Bearer "+token;
    const r=await fetch("http://127.0.0.1:3101/api"+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
    const data=await r.json();
    assert.equal(r.status,expected,JSON.stringify(data));
    return data;
  }
  try{
    let ready=false;
    for(let i=0;i<50;i++){
      try {await req("/health/db");ready=true;break;}catch{await delay(200);}
    }
    assert.ok(ready,"Server and database not available");
    await req("/storage/config","GET",undefined,false,401);
    const suffix=Date.now().toString(36);
    const codeA="A-"+suffix,codeB="B-"+suffix;
    await req("/storage/catalog","PUT",{mode:"create",code:codeA,description:"Synthetic A",color:"#008844",wasteGroup:"Synthetic"});
    await req("/storage/catalog","PUT",{mode:"create",code:codeB,description:"Synthetic B",color:"#aa7744",wasteGroup:null});
    const config=await req("/storage/rules","POST",{name:"Synthetic same cell "+suffix,description:"Test only",sourceType:"code",sourceValue:codeA,targetType:"code",targetValue:codeB,kind:"same_cell",distanceCells:null,severity:"block",active:false},true,201);
    const rule=config.rules.find(r=>r.sourceValue===codeA);
    assert.ok(rule);
    const practice=await req("/practices","POST",{code:"CI-"+suffix,title:"Test",customer:"Test"},false,201);
    const map=await req("/maps","POST",{practiceId:practice.id,name:"CI map",location:"CI",responsible:"CI"},false,201);
    const path="/maps/"+map.id+"/storage";
    let state=await req(path);
    const emptyRevision=state.revision;
    const add=(code,eerCode,z)=>({action:"add",revision:state.revision,code,description:"Test",eerCode,positionX:0,positionY:0,positionZ:z});
    await req(path,"POST",add("BAG-1",codeA,1),false,401);
    state=await req(path,"POST",add("BAG-1",codeA,1));
    state=await req(path,"POST",add("BAG-2",codeB,2));
    assert.equal(state.bags.length,2);
    assert.equal((await req(path)).bags.length,2,"Bags persist in database");
    await req(path,"POST",{...add("STALE",codeA,3),revision:emptyRevision},true,409);
    await req(path,"POST",{action:"remove",revision:state.revision,id:state.bags[0].id},true,409);
    await req("/storage/rules/"+rule.id,"PUT",{...rule,active:true});
    const history=await req("/storage/rules/"+rule.id+"/history");
    assert.equal(history.length,2);
    state=await req(path);
    assert.equal(state.violations.filter(v=>v.severity==="block").length,1);
    assert.ok((await req("/storage/audit")).some(m=>m.id===map.id));
    assert.equal(state.bags.length,2,"Configuration did not change actual positions");
    await req(path,"POST",add("BAG-3",codeA,3),true,409);
    const top=state.bags.find(b=>b.positionZ===2);
    state=await req(path,"POST",{action:"remove",revision:state.revision,id:top.id});
    assert.equal(state.bags.length,1);
    assert.equal(state.violations.filter(v=>v.severity==="block").length,0);
    await req(path,"POST",add("BAG-4",codeB,2),true,409);
    assert.equal((await req(path)).bags.length,1);
  }finally{service.kill();}
});
