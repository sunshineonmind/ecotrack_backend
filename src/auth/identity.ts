import {createHash,randomBytes} from "node:crypto";
import bcrypt from "bcrypt";
import type {Request,Response,NextFunction} from "express";
import type {RowDataPacket} from "mysql2/promise";
import {db} from "../config/database";
export type Permission="read"|"write"|"update"|"delete";
export interface Identity {
  id:number;firstName:string;lastName:string;email:string;phone:string;username:string;
  roleId:number;roleCode:string;roleLabel:string;permissions:Record<Permission,boolean>;
}
export const userSelect = `SELECT u.id,u.first_name AS firstName,u.last_name AS lastName,u.email,u.phone,u.username,u.role_id AS roleId,r.code AS roleCode,r.label AS roleLabel,r.can_read AS canRead,r.can_write AS canWrite,r.can_update AS canUpdate,r.can_delete AS canDelete,u.active,u.created_at AS createdAt,u.last_access AS lastAccess FROM app_users u JOIN web_roles r ON r.id=u.role_id`;
export function identity(row:RowDataPacket):Identity {
  const admin=row.roleCode==="ADMIN";
  return {id:Number(row.id),firstName:row.firstName,lastName:row.lastName,email:row.email,phone:row.phone,username:row.username,roleId:Number(row.roleId),roleCode:row.roleCode,roleLabel:row.roleLabel,permissions:{read:admin||Boolean(row.canRead),write:admin||Boolean(row.canWrite),update:admin||Boolean(row.canUpdate),delete:admin||Boolean(row.canDelete)}};
}
export function hasPermission(user:Identity|undefined,p:Permission) {return Boolean(user&&(user.roleCode==="ADMIN"||user.permissions[p]));}
export const currentUser=(res:Response)=>res.locals.user as Identity;
export const actor=(res:Response)=>currentUser(res).username;
export const hashToken=(token:string)=>createHash("sha256").update(token).digest("hex");
export const randomToken=()=>randomBytes(32).toString("base64url");
export const SESSION_COOKIE="tw_session";
export function cookieToken(req:Request) {
  const value=(req.headers.cookie??"").split(";").map(s=>s.trim()).find(s=>s.startsWith(SESSION_COOKIE+"="))?.slice(SESSION_COOKIE.length+1);
  return value&&/^[A-Za-z0-9_-]{43}$/.test(value)?value:null;
}
export function sessionCookieOptions() {
  return {httpOnly:true,secure:!(process.env.NODE_ENV==="test"||process.env.NODE_ENV==="development")||process.env.SESSION_COOKIE_SECURE!=="false",sameSite:"strict" as const,path:"/api"};
}
export async function authenticate(req:Request,res:Response,next:NextFunction) {
  res.setHeader("Cache-Control","no-store");
  const token=cookieToken(req);
  if(!token){res.status(401).json({message:"Accedi per continuare."});return;}
  try{
    const [rows]=await db.execute<RowDataPacket[]>(userSelect+" JOIN auth_sessions s ON s.user_id=u.id WHERE s.token_hash=? AND s.expires_at>UTC_TIMESTAMP() AND u.active=TRUE",[hashToken(token)]);
    if(!rows.length){res.status(401).json({message:"Sessione scaduta. Accedi nuovamente."});return;}
    res.locals.user=identity(rows[0]);next();
  }catch(error){console.error("Session lookup failed",error);res.status(503).json({message:"Servizio di autenticazione non disponibile."});}
}
export const requirePermission=(p:Permission)=>(_req:Request,res:Response,next:NextFunction)=>{
  if(!hasPermission(res.locals.user,p)){res.status(403).json({message:"Non disponi dell'autorizzazione richiesta."});return;}next();
};
export function authorizeMethod(req:Request,res:Response,next:NextFunction){
  const method=req.method;
  const p:Permission=method==="GET"||method==="HEAD"?"read":method==="DELETE"?"delete":method==="POST"?"write":"update";
  requirePermission(p)(req,res,next);
}
export function requireAdmin(_req:Request,res:Response,next:NextFunction){
  if(currentUser(res)?.roleCode!=="ADMIN"){res.status(403).json({message:"Operazione riservata all'Admin."});return;}next();
}
export function protectMutation(req:Request,res:Response,next:NextFunction){
  if(["GET","HEAD","OPTIONS"].includes(req.method)){next();return;}
  // Cookie sessions require a non-simple request header. Browser cross-origin requests cannot
  // include it without the explicitly configured CORS origin.
  if(req.get("X-TravelWaste-Request")!=="1"||req.get("Sec-Fetch-Site")==="cross-site"){
    res.status(403).json({message:"Richiesta non autorizzata."});return;
  }
  next();
}
export function validPassword(password:unknown):password is string {
  return typeof password==="string"&&password.length>=12&&Buffer.byteLength(password,"utf8")<=72;
}
export async function passwordHash(password:string){return bcrypt.hash(password,12);}
export async function passwordMatches(password:string,hash:string){return bcrypt.compare(password,hash);}
