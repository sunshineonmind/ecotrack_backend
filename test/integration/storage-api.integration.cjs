/** Run only against the isolated CI MySQL database, never against production. */
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {spawn,execFileSync}=require("node:child_process");
const {setTimeout:delay}=require("node:timers/promises");

test("storage API persists rules and stacks, audits existing violations, and rejects unsafe changes",async()=>{
  assert.equal(process.env.DB_NAME,"travelwaste_ci","Use only the dedicated CI DB.");
  assert.equal(process.env.DB_HOST,"127.0.0.1","Use only the local CI DB.");
  const password="ci-test-password-2026";
  execFileSync(process.execPath,["dist/scripts/bootstrapAdmin.js"],{env:{...process.env,BOOTSTRAP_ADMIN_FIRST_NAME:"CI",BOOTSTRAP_ADMIN_LAST_NAME:"Admin",BOOTSTRAP_ADMIN_EMAIL:"admin@example.test",BOOTSTRAP_ADMIN_PHONE:"000",BOOTSTRAP_ADMIN_USERNAME:"ci-admin",BOOTSTRAP_ADMIN_PASSWORD:password},stdio:"inherit"});
  const service=spawn(process.execPath,["dist/server.js"],{env:{...process.env,PORT:"3101",NODE_ENV:"test",SESSION_COOKIE_SECURE:"false"},stdio:"inherit"});
  let cookie="";
  async function req(path,method="GET",body,auth=true,expected=200){
    const headers={"Content-Type":"application/json","X-TravelWaste-Request":"1"};
    if(auth)headers.Cookie=typeof auth==="string"?auth:cookie;
    const r=await fetch("http://127.0.0.1:3101/api"+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
    const data=await r.json();
    assert.equal(r.status,expected,JSON.stringify(data));
    if(r.headers.get("set-cookie")&&path==="/auth/login")cookie=r.headers.get("set-cookie").split(";")[0];
    return data;
  }
  try{
    let ready=false;
    for(let i=0;i<50;i++){
      try {await req("/health/db");ready=true;break;}catch{await delay(200);}
    }
    assert.ok(ready,"Server and database not available");
    await req("/storage/config","GET",undefined,false,401);
    await req("/maps","GET",undefined,false,401);
    await req("/auth/login","POST",{username:"ci-admin",password:"incorrect"},false,401);
    const admin=await req("/auth/login","POST",{username:"ci-admin",password},false);
    assert.equal(admin.roleCode,"ADMIN"); assert.equal((await req("/auth/me")).username,"ci-admin");
    const adminCookie=cookie;
    const actorFields={firstName:"CI",lastName:"Operator",email:"operator@example.test",phone:"000",username:"ci-operator",password,roleId:113,active:true};
    await req("/users","POST",actorFields,true,201);
    const op=await req("/auth/login","POST",{username:"ci-operator",password},false);
    assert.deepEqual(op.permissions,{read:false,write:false,update:false,delete:false});
    const operatorCookie=cookie;cookie=adminCookie;
    await req("/maps","GET",undefined,operatorCookie,403);
    await req("/users","POST",{...actorFields,roleId:111},operatorCookie,403);
    await req("/users/roles/113","PUT",{canRead:true,canWrite:false,canUpdate:false,canDelete:false});
    await req("/maps","GET",undefined,operatorCookie);
    await req("/storage/config","GET",undefined,operatorCookie,403);
    const suffix=Date.now().toString(36).toUpperCase();
    const codeA="A-"+suffix,codeB="B-"+suffix;
    await req("/storage/catalog","PUT",{mode:"create",code:codeA,description:"Synthetic A",color:"#008844",wasteGroup:"Synthetic"});
    await req("/storage/catalog","PUT",{mode:"create",code:codeB,description:"Synthetic B",color:"#aa7744",wasteGroup:null});
    const config=await req("/storage/rules","POST",{name:"Synthetic same cell "+suffix,description:"Test only",sourceType:"code",sourceValue:codeA,targetType:"code",targetValue:codeB,kind:"same_cell",distanceCells:null,severity:"block",active:false},true,201);
    const rule=config.rules.find(r=>r.sourceValue===codeA);
    assert.ok(rule);
    const practice=await req("/practices","POST",{code:"CI-"+suffix,title:"Test",customer:"Test"},true,201);
    const map=await req("/maps","POST",{practiceId:practice.id,name:"CI map",location:"CI",responsible:"CI"},true,201);
    await req("/maps/"+map.id,"PATCH",{name:"CI map updated",location:"CI",responsible:"CI",notes:"Updated"},operatorCookie,403);
    await req("/maps/"+map.id,"PATCH",{name:"CI map updated",location:"CI",responsible:"CI",notes:"Updated"});
    await req("/practices/"+practice.id,"PUT",{code:practice.code,title:"Test update",customer:"Customer updated"});
    assert.equal((await req("/maps/"+map.id)).customer,"Customer updated");
    assert.equal((await req("/maps/"+map.id)).name,"CI map updated");
    assert.ok((await req("/maps")).some(m=>m.id===map.id&&m.customer==="Customer updated"));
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
    state=await req(path+"/grid","PATCH",{revision:state.revision,cols:12,rows:8});
    assert.equal(state.grid.cols,12);
    state=await req(path+"/batch","POST",{revision:state.revision,items:[{...add("BAG-5",codeA,1),positionX:1},{...add("BAG-6",codeA,1),positionX:2}]});
    assert.equal(state.bags.length,3);
    const photo={mime:"image/png",base64:"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII="};
    state=await req(path+"/photos","POST",{image:photo,description:"Synthetic"},true,201);
    assert.equal(state.images.length,1);
    state=await req(path+"/snapshots","POST",{revision:state.revision},true,201);
    assert.equal(state.snapshots.length,1);
    assert.equal(state.status,"ACTIVE");
    assert.ok((await req(path+"/history")).every(e=>e.actor==="ci-admin"));
    await req("/resources/OPERATOR","POST",{kind:"OPERATOR",name:"Synthetic operator",active:true},true,201);
    const invoice=await req("/invoices","POST",{practiceId:practice.id,number:"CI-"+suffix,invoiceDate:"2026-01-01",total:"100.00",status:"DRAFT"},true,201);
    await req("/invoices/"+invoice.id+"/status","PATCH",{status:"REGISTERED"});
    await req("/invoices/"+invoice.id,"DELETE",undefined,true,409);
    await req("/auth/logout","POST",{},operatorCookie);
    await req("/auth/me","GET",undefined,operatorCookie,401);
  }finally{service.kill();}
});
