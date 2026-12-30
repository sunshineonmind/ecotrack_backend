import {Router,type Request,type Response} from "express";
import type {RowDataPacket,ResultSetHeader} from "mysql2/promise";
import {authenticate,requireAdmin,passwordHash} from "../auth/identity";
import {AuthInputError,userFields} from "../auth/validation";
import {transaction} from "../storage/repository";
import {db} from "../config/database";

const router=Router();
const allowedRoles=new Set([112,113,114,115,116]);
const roleLabels:Record<number,string>={112:"Produttore / Impresa",113:"Operatore / Facchino",114:"Chimico / Laboratorio",115:"Trasportatore",116:"Discarica / Impianto di smaltimento"};
const attempts=new Map<string,{count:number;until:number}>();
function registrationAllowed(key:string){
  const now=Date.now();
  for(const [k,v] of attempts)if(v.until<=now)attempts.delete(k);
  if(attempts.size>=1000&&!attempts.has(key))return false;
  const entry=attempts.get(key);
  if(!entry){attempts.set(key,{count:1,until:now+15*60*1000});return true;}
  if(entry.count>=60)return false;
  entry.count++;return true;
}
class RegistrationConflict extends Error {}
class RegistrationNotFound extends Error {}
const run=(fn:(req:Request,res:Response)=>Promise<void>)=>(req:Request,res:Response)=>{fn(req,res).catch(e=>{
  if(e instanceof AuthInputError)res.status(400).json({message:e.message});
  else if(e instanceof RegistrationConflict||e?.code==="ER_DUP_ENTRY")res.status(409).json({message:"Username o email già utilizzati oppure in attesa di conferma."});
  else if(e instanceof RegistrationNotFound)res.status(404).json({message:"Richiesta non più disponibile. Aggiorna l’elenco."});
  else{
    // Do not log request data, SQL parameters, email addresses or password hashes.
    console.error("Registration operation failed",String(e?.code??"unexpected"));
    res.status(503).json({message:"Servizio di registrazione temporaneamente non disponibile. Riprova."});
  }
});};
const id=(req:Request)=>{const n=Number(req.params.id);if(!Number.isSafeInteger(n)||n<=0)throw new AuthInputError("Identificativo non valido.");return n;};

router.get("/options",run(async(_req,res)=>{
  // Check that the migration is in place before showing the public registration form.
  await db.query("SELECT id FROM registration_requests LIMIT 0");
  const [rows]=await db.query<RowDataPacket[]>("SELECT id FROM web_roles WHERE id IN (112,113,114,115,116) ORDER BY id");
  res.json(rows.map(r=>({id:Number(r.id),label:roleLabels[Number(r.id)]})));
}));

router.post("/",run(async(req,res)=>{
  if(!registrationAllowed(req.ip??"unknown")){res.status(429).json({message:"Troppe richieste. Riprova tra alcuni minuti."});return;}
  // The client cannot choose activation, privileges or review status.
  if(!allowedRoles.has(req.body?.roleId))throw new AuthInputError("Seleziona un ruolo non amministrativo.");
  const u=userFields({...req.body,active:false},true);
  if(u.username==="admin")throw new AuthInputError("Username riservato.");
  const hash=await passwordHash(u.password!);
  await transaction(async conn=>{
    const [existing]=await conn.execute<RowDataPacket[]>("SELECT id FROM app_users WHERE username=? OR email=? LIMIT 1",[u.username,u.email]);
    if(existing.length)throw new RegistrationConflict();
    await conn.execute("INSERT INTO registration_requests(first_name,last_name,email,phone,username,password_hash,role_id) VALUES(?,?,?,?,?,?,?)",[u.firstName,u.lastName,u.email,u.phone,u.username,hash,u.roleId]);
  });
  // Pending applicants do not exist in app_users and receive no session cookie.
  res.status(202).json({message:"Richiesta inviata. L’account sarà utilizzabile dopo la conferma dell’amministratore."});
}));

router.get("/pending",authenticate,requireAdmin,run(async(_req,res)=>{
  const [rows]=await db.query<RowDataPacket[]>("SELECT id,first_name AS firstName,last_name AS lastName,email,phone,username,role_id AS roleId,created_at AS createdAt FROM registration_requests ORDER BY created_at,id");
  res.json(rows.map(r=>({...r,id:Number(r.id),roleId:Number(r.roleId),roleLabel:roleLabels[Number(r.roleId)]})));
}));

router.post("/:id/approve",authenticate,requireAdmin,run(async(req,res)=>{
  const n=id(req);
  await transaction(async conn=>{
    const [rows]=await conn.execute<RowDataPacket[]>("SELECT first_name,last_name,email,phone,username,password_hash,role_id FROM registration_requests WHERE id=? FOR UPDATE",[n]);
    const r=rows[0];if(!r)throw new RegistrationNotFound();
    if(!allowedRoles.has(Number(r.role_id)))throw new AuthInputError("Ruolo non autorizzato.");
    // Unique app_users constraints also protect against an admin-created duplicate.
    await conn.execute("INSERT INTO app_users(first_name,last_name,email,phone,username,password_hash,role_id,active) VALUES(?,?,?,?,?,?,?,TRUE)",[r.first_name,r.last_name,r.email,r.phone,r.username,r.password_hash,r.role_id]);
    await conn.execute("DELETE FROM registration_requests WHERE id=?",[n]);
  });
  res.json({ok:true});
}));

router.delete("/:id",authenticate,requireAdmin,run(async(req,res)=>{
  // Rejecting deletes only the pending request, never an existing account.
  const [result]=await db.execute<ResultSetHeader>("DELETE FROM registration_requests WHERE id=?",[id(req)]);
  if(!result.affectedRows)throw new RegistrationNotFound();
  res.json({ok:true});
}));
export default router;
