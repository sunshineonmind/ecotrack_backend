import {Router,type Request,type Response} from "express";
import type {RowDataPacket,ResultSetHeader} from "mysql2/promise";
import {currentUser,requireAdmin,passwordHash,identity,userSelect} from "../auth/identity";
import {AuthInputError,userFields} from "../auth/validation";
import {transaction} from "../storage/repository";
import {db} from "../config/database";
const router=Router();
router.use(requireAdmin);
const run=(fn:(req:Request,res:Response)=>Promise<void>)=>(req:Request,res:Response)=>{fn(req,res).catch(e=>{
  if(e instanceof AuthInputError)res.status(400).json({message:e.message});
  else if(e?.code==="ER_DUP_ENTRY")res.status(409).json({message:"Username o email già presenti."});
  else{console.error("User administration failed",e);res.status(500).json({message:"Operazione utenti non riuscita."});}
});};
const id=(req:Request)=>{const n=Number(req.params.id);if(!Number.isSafeInteger(n)||n<=0)throw new AuthInputError("Identificativo non valido.");return n;};
router.get("/roles",run(async(_req,res)=>{
  const [rows]=await db.query<RowDataPacket[]>("SELECT id,code,label,can_read AS canRead,can_write AS canWrite,can_update AS canUpdate,can_delete AS canDelete FROM web_roles ORDER BY id");
  res.json(rows.map(r=>({...r,canRead:Boolean(r.canRead),canWrite:Boolean(r.canWrite),canUpdate:Boolean(r.canUpdate),canDelete:Boolean(r.canDelete)})));
}));
router.put("/roles/:id",run(async(req,res)=>{
  const n=id(req);if(n===111)throw new AuthInputError("I permessi dell'Admin non sono modificabili.");
  const {canRead,canWrite,canUpdate,canDelete}=req.body;
  if(![canRead,canWrite,canUpdate,canDelete].every(x=>typeof x==="boolean"))throw new AuthInputError("Permessi non validi.");
  const [r]=await db.execute<ResultSetHeader>("UPDATE web_roles SET can_read=?,can_write=?,can_update=?,can_delete=? WHERE id=?",[canRead,canWrite,canUpdate,canDelete,n]);
  if(!r.affectedRows){res.status(404).json({message:"Ruolo non trovato."});return;}res.json({ok:true});
}));
router.get("/",run(async(_req,res)=>{
  const [rows]=await db.query<RowDataPacket[]>(userSelect+" ORDER BY u.username");
  res.json(rows.map(r=>({...identity(r),active:Boolean(r.active),createdAt:r.createdAt,lastAccess:r.lastAccess})));
}));
router.post("/",run(async(req,res)=>{
  const u=userFields(req.body,true),hash=await passwordHash(u.password!);
  const [r]=await db.execute<ResultSetHeader>("INSERT INTO app_users(first_name,last_name,email,phone,username,password_hash,role_id,active) VALUES(?,?,?,?,?,?,?,?)",[u.firstName,u.lastName,u.email,u.phone,u.username,hash,u.roleId,u.active]);
  res.status(201).json({id:r.insertId});
}));
router.put("/:id",run(async(req,res)=>{
  const n=id(req),u=userFields(req.body,false),hash=u.password?await passwordHash(u.password):null;
  await transaction(async conn=>{
    await conn.query("SELECT id FROM auth_admin_lock WHERE id=1 FOR UPDATE");
    const [rows]=await conn.execute<RowDataPacket[]>("SELECT role_id,active FROM app_users WHERE id=? FOR UPDATE",[n]);
    if(!rows.length)throw new AuthInputError("Utente non trovato.");
    if(n===currentUser(res).id&&(u.roleId!==111||!u.active))throw new AuthInputError("Non puoi disattivare o rimuovere i tuoi privilegi Admin.");
    if(rows[0].role_id===111&&rows[0].active&&(u.roleId!==111||!u.active)){
      const [admins]=await conn.query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM app_users WHERE role_id=111 AND active=TRUE");
      if(Number(admins[0].n)<=1)throw new AuthInputError("Deve rimanere almeno un Admin attivo.");
    }
    await conn.execute("UPDATE app_users SET first_name=?,last_name=?,email=?,phone=?,username=?,role_id=?,active=?,password_hash=COALESCE(?,password_hash) WHERE id=?",[u.firstName,u.lastName,u.email,u.phone,u.username,u.roleId,u.active,hash,n]);
    if(hash||!u.active)await conn.execute("DELETE FROM auth_sessions WHERE user_id=?",[n]);
  });res.json({ok:true});
}));
router.delete("/:id",run(async(req,res)=>{
  const n=id(req);if(n===currentUser(res).id)throw new AuthInputError("Non puoi cancellare il tuo account attivo.");
  await transaction(async conn=>{
    await conn.query("SELECT id FROM auth_admin_lock WHERE id=1 FOR UPDATE");
    const [rows]=await conn.execute<RowDataPacket[]>("SELECT role_id,active FROM app_users WHERE id=? FOR UPDATE",[n]);if(!rows.length)throw new AuthInputError("Utente non trovato.");
    if(rows[0].role_id===111&&rows[0].active){const [admins]=await conn.query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM app_users WHERE role_id=111 AND active=TRUE");if(Number(admins[0].n)<=1)throw new AuthInputError("Deve rimanere almeno un Admin attivo.");}
    await conn.execute("DELETE FROM app_users WHERE id=?",[n]);
  });res.json({ok:true});
}));
export default router;
