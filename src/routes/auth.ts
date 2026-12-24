import {Router,type Request,type Response} from "express";
import type {RowDataPacket} from "mysql2/promise";
import {db} from "../config/database";
import {transaction} from "../storage/repository";
import {authenticate,currentUser,cookieToken,hashToken,identity,passwordMatches,passwordHash,randomToken,SESSION_COOKIE,sessionCookieOptions,userSelect} from "../auth/identity";
import {AuthInputError,field} from "../auth/validation";
const router=Router();
const attempts=new Map<string,{count:number;until:number}>();
function limit(key:string,max:number){
  const now=Date.now();if(attempts.size>5000) for(const [k,v] of attempts) if(v.until<=now)attempts.delete(k);
  if(attempts.size>10000&&!attempts.has(key))return false;
  const item=attempts.get(key);
  if(!item||item.until<=now){attempts.set(key,{count:1,until:now+15*60*1000});return true;}
  if(item.count>=max)return false;item.count++;return true;
}
router.post("/login",async(req:Request,res:Response)=>{
  try{
    const username=field(req.body?.username,"Username",80).toLowerCase();
    const password=field(req.body?.password,"Password",300);
    // Never log a submitted password; use uniform invalid-credential responses.
    if(!limit("user:"+username,10)||!limit("ip:"+(req.ip??"unknown"),100)){res.status(429).json({message:"Troppi tentativi. Riprova tra alcuni minuti."});return;}
    const [rows]=await db.execute<RowDataPacket[]>(userSelect.replace("SELECT ","SELECT u.password_hash AS passwordHash,")+" WHERE u.username=? AND u.active=TRUE",[username]);
    const row=rows[0];
    // Always perform bcrypt work even if account is unknown, reducing enumeration by timing.
    const dummy="$2b$12$C6UzMDM.H6dfI/f/IKcEe.9i5B7XwE8f8gH/0bAT67eRo9P1xdC4K";
    const raw=typeof req.body?.password==="string"?req.body.password:password;
    const valid=Buffer.byteLength(raw,"utf8")<=72&&await passwordMatches(raw,row?.passwordHash??dummy);
    if(!row||!valid){res.status(401).json({message:"Username o password non validi."});return;}
    const token=randomToken();
    const previous=cookieToken(req);
    await transaction(async conn=>{
      // Prevent a concurrent deactivation/password reset from issuing a stale session.
      const [locked]=await conn.execute<RowDataPacket[]>("SELECT password_hash,active FROM app_users WHERE id=? FOR UPDATE",[row.id]);
      if(!locked.length||!locked[0].active||locked[0].password_hash!==row.passwordHash)throw new AuthInputError("Credenziali modificate. Riprova.");
      if(previous)await conn.execute("DELETE FROM auth_sessions WHERE token_hash=?",[hashToken(previous)]);
      await conn.execute("DELETE FROM auth_sessions WHERE expires_at<=UTC_TIMESTAMP()");
      await conn.execute("INSERT INTO auth_sessions(token_hash,user_id,expires_at) VALUES(?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 8 HOUR))",[hashToken(token),row.id]);
      await conn.execute("UPDATE app_users SET last_access=UTC_TIMESTAMP() WHERE id=?",[row.id]);
    });
    attempts.delete("user:"+username);
    res.cookie(SESSION_COOKIE,token,{...sessionCookieOptions(),maxAge:8*60*60*1000});
    res.json(identity(row));
  }catch(error){
    if(error instanceof AuthInputError){res.status(400).json({message:error.message});return;}
    console.error("Login failed",error);res.status(500).json({message:"Impossibile effettuare l'accesso."});
  }
});
router.get("/me",authenticate,(_req,res)=>{res.json(currentUser(res));});
router.post("/logout",async(req,res)=>{
  try{const t=cookieToken(req);if(t)await db.execute("DELETE FROM auth_sessions WHERE token_hash=?",[hashToken(t)]);res.clearCookie(SESSION_COOKIE,sessionCookieOptions());res.json({ok:true});}
  catch{res.status(503).json({message:"Logout non completato, riprova."});}
});
router.put("/password",authenticate,async(req,res)=>{
  try{
    const {oldPassword,newPassword}=req.body;
    if(typeof oldPassword!=="string"||Buffer.byteLength(oldPassword,"utf8")>72||typeof newPassword!=="string"||newPassword.length<12||Buffer.byteLength(newPassword,"utf8")>72)throw new AuthInputError("Password non valida.");
    const u=currentUser(res),hash=await passwordHash(newPassword);
    await transaction(async conn=>{
      const [rows]=await conn.execute<RowDataPacket[]>("SELECT password_hash FROM app_users WHERE id=? FOR UPDATE",[u.id]);
      if(!rows.length||!await passwordMatches(oldPassword,rows[0].password_hash))throw new AuthInputError("Password corrente non valida.");
      await conn.execute("UPDATE app_users SET password_hash=? WHERE id=?",[hash,u.id]);
      await conn.execute("DELETE FROM auth_sessions WHERE user_id=?",[u.id]);
    });
    res.clearCookie(SESSION_COOKIE,sessionCookieOptions());res.json({ok:true});
  }catch(e){if(e instanceof AuthInputError)res.status(400).json({message:e.message});else{console.error("Password update failed",e);res.status(500).json({message:"Modifica password non riuscita."});}}
});
export default router;
