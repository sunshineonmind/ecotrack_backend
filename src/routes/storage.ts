import { Router } from "express";
import type { Request, Response, NextFunction } from "express";
import type { RowDataPacket, ResultSetHeader } from "mysql2/promise";
import { requireAdmin,requirePermission,actor } from "../auth/identity";
import { evaluate, newBlockingViolations, normalizeCode, type Bag, type RuleInput } from "../storage/engine";
import { parseBag, parseCatalog, parsePosition, parseRule, parseGrid, parseImage, integer, InputError } from "../storage/validation";
import { transaction, lockConfig, readConfig, readBags, readState, revision, readJsonObject, type Connection } from "../storage/repository";

class HttpError extends Error {
  constructor(public status:number,message:string,public details?:unknown) { super(message); }
}

const route=(handler:(req:Request,res:Response)=>Promise<void>)=>
  (req:Request,res:Response,next:NextFunction)=>{
    res.setHeader("Cache-Control","no-store");
    handler(req,res).catch(error=>{
      if(error instanceof InputError)res.status(400).json({message:error.message});
      else if(error instanceof HttpError)res.status(error.status).json({message:error.message,violations:error.details});
      else if(error?.code==="ER_DUP_ENTRY")res.status(409).json({message:"Il codice è già presente."});
      else {console.error("Storage operation failed",error);res.status(500).json({message:"Errore durante l'operazione di stoccaggio."});}
    });
  };
const paramId=(req:Request)=>integer(Number(req.params.id),"Identificativo");
const configRouter=Router();
configRouter.use(requireAdmin);
configRouter.get("/config",route(async(_req,res)=>{
  res.json(await transaction(readConfig));
}));
configRouter.put("/catalog",route(async(req,res)=>{
  const item=parseCatalog(req.body);
  const mode=req.body?.mode;
  if(mode!=="create"&&mode!=="update")throw new InputError("Modalità di salvataggio non valida.");
  const state=await transaction(async conn=>{
    await lockConfig(conn);
    const {catalog,rules}=await readConfig(conn);
    const old=catalog.find(c=>normalizeCode(c.code)===item.code);
    if(mode==="create"&&old)throw new HttpError(409,"Codice già censito. Usa Modifica per aggiornarlo.");
    if(mode==="update"&&!old)throw new HttpError(404,"Codice rifiuto non trovato.");
    const oldGroup=old?.wasteGroup?.toUpperCase();
    if(oldGroup && oldGroup!==item.wasteGroup?.toUpperCase() &&
      !catalog.some(c=>c.code!==old?.code&&c.wasteGroup?.toUpperCase()===oldGroup) &&
      rules.some(r=>(r.sourceType==="group"&&r.sourceValue.toUpperCase()===oldGroup)||(r.targetType==="group"&&r.targetValue.toUpperCase()===oldGroup)))
      throw new HttpError(409,"Questo gruppo è utilizzato da una regola. Modifica prima il riferimento nella regola.");
    await conn.execute("INSERT INTO storage_catalog (code,description,color,waste_group,name,hazard,disposal_days) VALUES (?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE description=VALUES(description),color=VALUES(color),waste_group=VALUES(waste_group),name=VALUES(name),hazard=VALUES(hazard),disposal_days=VALUES(disposal_days)",[item.code,item.description,item.color,item.wasteGroup,item.name??item.description,item.hazard??"UNCLASSIFIED",item.disposalDays??null]);
    if(req.body.image){const img=parseImage(req.body.image);await conn.execute("UPDATE storage_catalog SET image_mime=?,image_bytes=? WHERE code=?",[img.mime,img.bytes,item.code]);}
    if(req.body.removeImage===true)await conn.execute("UPDATE storage_catalog SET image_mime=NULL,image_bytes=NULL WHERE code=?",[item.code]);
    return readConfig(conn);
  });
  res.json(state);
}));
const values=(r:RuleInput)=>[r.name,r.description,r.sourceType,r.sourceValue,r.targetType,r.targetValue,r.kind,r.distanceCells,r.severity,r.active];
async function persistRule(conn:Connection,body:any,username:string,id?:number) {
  await lockConfig(conn);
  const {catalog,rules}=await readConfig(conn);
  const rule=parseRule(body,catalog);
  let version=1;
  if(id===undefined){
    const [result]=await conn.execute<ResultSetHeader>("INSERT INTO storage_rules (name,description,source_type,source_value,target_type,target_value,kind,distance_cells,severity,active) VALUES (?,?,?,?,?,?,?,?,?,?)",values(rule));
    id=result.insertId;
  }else{
    const previous=rules.find(r=>r.id===id);
    if(!previous)throw new HttpError(404,"Regola non trovata.");
    if(integer(body.version,"Versione")!==previous.version)throw new HttpError(409,"La regola è stata modificata. Ricarica la configurazione prima di riprovare.");
    version=previous.version+1;
    await conn.execute("UPDATE storage_rules SET name=?,description=?,source_type=?,source_value=?,target_type=?,target_value=?,kind=?,distance_cells=?,severity=?,active=?,version=? WHERE id=?",[...values(rule),version,id]);
  }
  await conn.execute("INSERT INTO storage_rule_versions(rule_id,version,snapshot,changed_by) VALUES(?,?,?,?)",[id,version,JSON.stringify({...rule,id,version}),username]);
  return readConfig(conn);
}
configRouter.post("/rules",route(async(req,res)=>{
  res.status(201).json(await transaction(conn=>persistRule(conn,req.body,actor(res))));
}));
configRouter.put("/rules/:id",route(async(req,res)=>{
  res.json(await transaction(conn=>persistRule(conn,req.body,actor(res),paramId(req))));
}));
configRouter.get("/rules/:id/history",route(async(req,res)=>{
  const id=paramId(req);
  res.json(await transaction(async conn=>{
    const [rows]=await conn.query<RowDataPacket[]>("SELECT version,snapshot,changed_by AS changedBy,changed_at AS changedAt FROM storage_rule_versions WHERE rule_id=? ORDER BY version DESC",[id]);
    return rows.map(row=>({...row,snapshot:readJsonObject(row.snapshot)}));
  }));
}));
configRouter.get("/audit",route(async(_req,res)=>{
  res.json(await transaction(async conn=>{
    const {catalog,rules}=await readConfig(conn);
    const [maps]=await conn.query<RowDataPacket[]>("SELECT id,name,grid_cols AS cols,grid_rows AS gridRows FROM maps ORDER BY id");
    const [rows]=await conn.query<RowDataPacket[]>("SELECT map_id AS mapId,id,code,description,eer_code AS eerCode,color,position_x AS positionX,position_y AS positionY,position_z AS positionZ FROM map_bags ORDER BY map_id,id");
    const grouped=new Map<number,Bag[]>();
    for(const row of rows) {
      const key=Number(row.mapId);
      const group=grouped.get(key)??[];
      group.push({...row,id:Number(row.id)} as Bag);
      grouped.set(key,group);
    }
    return maps.map(m=>({id:Number(m.id),name:m.name,violations:evaluate(grouped.get(Number(m.id))??[],catalog,rules,{cols:Number(m.cols),rows:Number(m.gridRows)})})).filter(m=>m.violations.length);
  }));
}));

export const mapStorageRouter=Router();
mapStorageRouter.get("/:id/storage",requirePermission("read"),route(async(req,res)=>{
  const state=await transaction(conn=>readState(conn,paramId(req)));
  if(!state)throw new HttpError(404,"Mappa non trovata.");
  res.json(state);
}));
mapStorageRouter.post("/:id/storage",(req,res,next)=>requirePermission(req.body?.action==="add"?"write":req.body?.action==="remove"?"delete":"update")(req,res,next),route(async(req,res)=>{
  const mapId=paramId(req), body=req.body;
  const action=body?.action;
  if(!["add","edit","move","remove"].includes(action))throw new InputError("Operazione non valida.");
  const state=await transaction(async conn=>{
    // Same lock order for config changes and placements, preventing rule/placement races.
    await lockConfig(conn);
    const [maps]=await conn.query<RowDataPacket[]>("SELECT id,status,grid_cols AS cols,grid_rows AS gridRows FROM maps WHERE id=? FOR UPDATE",[mapId]);
    if(!maps.length)throw new HttpError(404,"Mappa non trovata.");
    const grid={cols:Number(maps[0].cols),rows:Number(maps[0].gridRows)};
    if(maps[0].status==="CLOSED")throw new HttpError(409,"La mappa è chiusa.");
    const {catalog,rules}=await readConfig(conn);
    const before=await readBags(conn,mapId);
    if(body.revision!==revision(before,grid))throw new HttpError(409,"La mappa è cambiata. Ricaricala prima di modificare.");
    const old=action==="add"?null:before.find(b=>b.id===integer(body.id,"Sacco"));
    if(action!=="add"&&!old)throw new HttpError(404,"Sacco non trovato.");
    if(old&&(action==="move"||action==="remove")&&before.some(b=>b.positionX===old.positionX&&b.positionY===old.positionY&&b.positionZ>old.positionZ))
      throw new HttpError(409,"Rimuovi o sposta prima i sacchi sovrastanti.");
    let candidate:Bag|null=null;
    if(action==="add"||action==="edit"){
      const fields=parseBag(body);
      const entry=catalog.find(c=>normalizeCode(c.code)===fields.eerCode);
      if(!entry)throw new InputError("Seleziona un codice rifiuto censito nella legenda.");
      const existing=before.find(b=>b.id!==old?.id&&normalizeCode(b.code)===normalizeCode(fields.code));
      if(existing)throw new HttpError(409,"Codice sacco già utilizzato in questa mappa.");
      if(action==="add")candidate={id:-1,...fields,color:entry.color,...parsePosition(body,grid)};
      else candidate={...old!,...fields,color:entry.color};
    }else if(action==="move"){
      candidate={...old!,...parsePosition(body,grid)};
      if(!candidate.eerCode||!catalog.some(c=>normalizeCode(c.code)===normalizeCode(candidate!.eerCode!)))throw new InputError("Censisci il codice rifiuto nella legenda prima della movimentazione.");
    }
    const proposed=before.filter(b=>b.id!==old?.id);
    if(candidate){candidate.operatorName=actor(res);proposed.push(candidate);}
    const violations=newBlockingViolations(evaluate(before,catalog,rules,grid),evaluate(proposed,catalog,rules,grid),candidate?.id);
    if(violations.length)throw new HttpError(409,"Posizionamento non consentito dalle regole attive.",violations);
    if(candidate&&action==="add"){
      const [result]=await conn.execute<ResultSetHeader>("INSERT INTO map_bags(map_id,code,description,eer_code,color,position_x,position_y,position_z,operator_name,size_class,weight_kg,packaging_date,notes) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",[mapId,candidate.code,candidate.description,candidate.eerCode,candidate.color,candidate.positionX,candidate.positionY,candidate.positionZ,actor(res),candidate.sizeClass??null,candidate.weightKg??null,candidate.packagingDate??null,candidate.notes??null]);
      candidate.id=result.insertId;
    }else if(candidate&&old){
      await conn.execute("UPDATE map_bags SET code=?,description=?,eer_code=?,color=?,position_x=?,position_y=?,position_z=?,operator_name=?,size_class=?,weight_kg=?,packaging_date=?,notes=? WHERE map_id=? AND id=?",[candidate.code,candidate.description,candidate.eerCode,candidate.color,candidate.positionX,candidate.positionY,candidate.positionZ,actor(res),candidate.sizeClass??null,candidate.weightKg??null,candidate.packagingDate??null,candidate.notes??null,mapId,old.id]);
      if(action==="move")await conn.execute("INSERT INTO bag_movements(bag_id,from_x,from_y,from_z,to_x,to_y,to_z,operator_name) VALUES(?,?,?,?,?,?,?,?)",[old.id,old.positionX,old.positionY,old.positionZ,candidate.positionX,candidate.positionY,candidate.positionZ,actor(res)]);
    }
    let beforeSnapshot:unknown=old;
    if(action==="remove"&&old){
      const [legacyMovements]=await conn.query<RowDataPacket[]>("SELECT * FROM bag_movements WHERE bag_id=? ORDER BY id",[old.id]);
      beforeSnapshot={...old,movementHistory:legacyMovements};
      await conn.execute("DELETE FROM map_bags WHERE map_id=? AND id=?",[mapId,old.id]);
    }
    await conn.execute("INSERT INTO storage_layout_events(map_id,action,before_bag,after_bag,actor) VALUES(?,?,?,?,?)",[mapId,action,beforeSnapshot?JSON.stringify(beforeSnapshot):null,candidate?JSON.stringify(candidate):null,actor(res)]);
    await conn.execute("UPDATE maps SET updated_at=CURRENT_TIMESTAMP WHERE id=?",[mapId]);
    return readState(conn,mapId);
  });
  res.json(state);
}));

export default configRouter;
