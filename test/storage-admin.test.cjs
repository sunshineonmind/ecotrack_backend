const {test}=require("node:test");
const assert=require("node:assert/strict");
const {requireStorageAdmin}=require("../dist/storage/admin.js");
test("admin middleware fails closed, refuses fake roles and accepts only configured token",()=>{
  const previous=process.env.STORAGE_ADMIN_TOKEN;
  const token="test-only-credential-do-not-use-in-production-123";
  try{
    const call=(header)=>{
      const result={status:200,passed:false,headers:{}};
      const response={setHeader:(k,v)=>result.headers[k]=v,status:s=>{result.status=s;return response;},json:()=>{}};
      requireStorageAdmin({get:()=>header,body:{role:"Admin"}},response,()=>result.passed=true);
      return result;
    };
    delete process.env.STORAGE_ADMIN_TOKEN;
    assert.equal(call("Bearer "+token).status,503);
    process.env.STORAGE_ADMIN_TOKEN="short";
    assert.equal(call("Bearer short").status,503);
    process.env.STORAGE_ADMIN_TOKEN=token;
    assert.equal(call(undefined).status,401);
    assert.equal(call("Bearer wrong").status,401);
    const success=call("Bearer "+token);
    assert.equal(success.passed,true);
    assert.equal(success.headers["Cache-Control"],"no-store");
  }finally{if(previous===undefined)delete process.env.STORAGE_ADMIN_TOKEN;else process.env.STORAGE_ADMIN_TOKEN=previous;}
});
