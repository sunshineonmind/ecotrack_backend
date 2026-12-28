import {Router,type Request,type Response} from "express";
import type {RowDataPacket,ResultSetHeader} from "mysql2/promise";
import {requirePermission,actor} from "../auth/identity";
import {transaction,lockConfig,readState,readBags,readConfig,revision,readJsonObject,type Connection} from "../storage/repository";
import {parseGrid,parsePosition,parseBag,parseImage,InputError,integer} from "../storage/validation";
import {evaluate,newBlockingViolations,normalizeCode,type Bag} from "../storage/engine";
import {db} from "../config/database";
class HttpError extends Error{constructor(public status:number,message:string,public violations?:unknown){super(message);}}
const run=(fn:(req:Request,res:Response)=>Promise<void>)=>(req:Request,res:Response)=>{fn(req,res).catch(e=>{
  if(e instanceof InputError)res.status(400).json({message:e.message});
  else if(e instanceof HttpError)res.status(e.status).json({message:e.message,violations:e.violations});
  else if(e?.code==="ER_DUP_ENTRY")res.status(409).json({message:"Codice già presente."});
  else{console.error("Map extension failed",e);res.status(500).json({message:"Operazione mappa non riuscita."});}
});};
const mapId=(r:Request)=>integer(Number(r.params.id),"Mappa");
async function lockMap(conn:Connection,id:number){
  await lockConfig(conn);
  const [rows]=await conn.execute<RowDataPacket[]>("SELECT status,grid_cols AS cols,grid_rows AS gridRows FROM maps WHERE id=? FOR UPDATE",[id]);
  if(!rows.length)throw new HttpError(404,"Mappa non trovata.");
  if(rows[0].status==="CLOSED")throw new HttpError(409,"La mappa è chiusa.");
  return {cols:Number(rows[0].cols),rows:Number(rows[0].gridRows)};
}
async function assertRevision(conn:Connection,id:number,grid:{cols:number;rows:number},value:unknown){
  const bags=await readBags(conn,id);
  if(value!==revision(bags,grid))throw new HttpError(409,"La mappa è cambiata. Ricaricala prima di modificare.");
  return bags;
}
const router=Router();
router.patch("/:id/storage/grid",requirePermission("update"),run(async(req,res)=>{
  const id=mapId(req),grid=parseGrid(req.body);
  res.json(await transaction(async conn=>{
    const previous=await lockMap(conn,id),bags=await assertRevision(conn,id,previous,req.body.revision);
    if(bags.some(b=>b.positionX>=grid.cols||b.positionY>=grid.rows))throw new HttpError(409,"La nuova griglia escluderebbe sacchi presenti.");
    await conn.execute("UPDATE maps SET grid_cols=?,grid_rows=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",[grid.cols,grid.rows,id]);
    return readState(conn,id);
  }));
}));
router.post("/:id/storage/batch",requirePermission("write"),run(async(req,res)=>{
  const id=mapId(req),items=req.body?.items;
  if(!Array.isArray(items)||items.length<1||items.length>60)throw new InputError("Seleziona da 1 a 60 celle.");
  res.json(await transaction(async conn=>{
    const grid=await lockMap(conn,id),before=await assertRevision(conn,id,grid,req.body.revision),{catalog,rules}=await readConfig(conn);
    const proposed=[...before],newBags:Bag[]=[];
    for(const [i,item] of items.entries()){
      const fields=parseBag(item),position=parsePosition(item,grid),entry=catalog.find(c=>normalizeCode(c.code)===fields.eerCode);
      if(!entry)throw new InputError("Seleziona un codice rifiuto censito.");
      if(proposed.some(b=>normalizeCode(b.code)===normalizeCode(fields.code)))throw new HttpError(409,"Codice sacco duplicato: "+fields.code);
      const b:Bag={id:-1-i,...fields,...position,color:entry.color,operatorName:actor(res)};proposed.push(b);newBags.push(b);
    }
    const conflicts=newBlockingViolations(evaluate(before,catalog,rules,grid),evaluate(proposed,catalog,rules,grid));
    if(conflicts.length)throw new HttpError(409,"Posizionamento multiplo non consentito.",conflicts);
    for(const b of newBags){
      const [r]=await conn.execute<ResultSetHeader>("INSERT INTO map_bags(map_id,code,description,eer_code,color,position_x,position_y,position_z,operator_name,size_class,weight_kg,packaging_date,notes) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",[id,b.code,b.description,b.eerCode,b.color,b.positionX,b.positionY,b.positionZ,actor(res),b.sizeClass??null,b.weightKg??null,b.packagingDate??null,b.notes??null]);
      b.id=r.insertId;
      await conn.execute("INSERT INTO storage_layout_events(map_id,action,after_bag,actor) VALUES(?,'add',?,?)",[id,JSON.stringify(b),actor(res)]);
    }
    await conn.execute("UPDATE maps SET updated_at=CURRENT_TIMESTAMP WHERE id=?",[id]);
    return readState(conn,id);
  }));
}));
router.post("/:id/storage/photos",requirePermission("write"),run(async(req,res)=>{
  const id=mapId(req),image=parseImage(req.body?.image),desc=typeof req.body.description==="string"?req.body.description.trim().slice(0,500):null;
  const bagCode=typeof req.body.bagCode==="string"?req.body.bagCode.trim():null;
  res.status(201).json(await transaction(async conn=>{
    await lockMap(conn,id);
    if(bagCode&&!(await readBags(conn,id)).some(b=>b.code===bagCode))throw new InputError("Sacco non trovato.");
    await conn.execute("INSERT INTO storage_map_images(map_id,bag_code,mime,image_bytes,description,created_by) VALUES(?,?,?,?,?,?)",[id,bagCode,image.mime,image.bytes,desc,actor(res)]);
    await conn.execute("UPDATE maps SET updated_at=CURRENT_TIMESTAMP WHERE id=?",[id]);
    return readState(conn,id);
  }));
}));
router.get("/:id/storage/photos/:photoId",requirePermission("read"),run(async(req,res)=>{
  const [rows]=await db.execute<RowDataPacket[]>("SELECT mime,image_bytes FROM storage_map_images WHERE map_id=? AND id=?",[mapId(req),integer(Number(req.params.photoId),"Foto")]);
  if(!rows.length)throw new HttpError(404,"Foto non trovata.");res.type(rows[0].mime).send(rows[0].image_bytes);
}));
router.get("/:id/storage/history",requirePermission("read"),run(async(req,res)=>{
  const [rows]=await db.execute<RowDataPacket[]>("SELECT id,action,before_bag AS beforeBag,after_bag AS afterBag,actor,created_at AS createdAt FROM storage_layout_events WHERE map_id=? ORDER BY id DESC LIMIT 200",[mapId(req)]);
  res.json(rows.map(row=>({...row,beforeBag:readJsonObject(row.beforeBag),afterBag:readJsonObject(row.afterBag)})));
}));
router.post("/:id/storage/snapshots",requirePermission("update"),run(async(req,res)=>{
  const id=mapId(req);
  res.status(201).json(await transaction(async conn=>{
    const grid=await lockMap(conn,id);await assertRevision(conn,id,grid,req.body?.revision);
    const state=await readState(conn,id);if(!state)throw new HttpError(404,"Mappa non trovata.");
    const conflicts=state.violations.filter(v=>v.severity==="block");
    if(conflicts.length)throw new HttpError(409,"Risolvi le violazioni bloccanti prima di confermare.",conflicts);
    await conn.execute("INSERT INTO storage_map_snapshots(map_id,revision,snapshot,confirmed_by) VALUES(?,?,?,?)",[id,state.revision,JSON.stringify({grid:state.grid,bags:state.bags,catalog:state.catalog,images:state.images,violations:state.violations}),actor(res)]);
    await conn.execute("UPDATE maps SET status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE id=?",[id]);
    return readState(conn,id);
  }));
}));
router.get("/:id/storage/snapshots/:snapshotId",requirePermission("read"),run(async(req,res)=>{
  const [rows]=await db.execute<RowDataPacket[]>("SELECT id,snapshot,revision,confirmed_by AS confirmedBy,confirmed_at AS confirmedAt FROM storage_map_snapshots WHERE map_id=? AND id=?",[mapId(req),integer(Number(req.params.snapshotId),"Snapshot")]);
  if(!rows.length)throw new HttpError(404,"Snapshot non trovato.");res.json({...rows[0],snapshot:readJsonObject(rows[0].snapshot)});
}));
export default router;
export const catalogImages=Router();
catalogImages.get("/:code/image",requirePermission("read"),run(async(req,res)=>{
  const [rows]=await db.execute<RowDataPacket[]>("SELECT image_mime,image_bytes FROM storage_catalog WHERE code=? AND image_bytes IS NOT NULL",[String(req.params.code)]);
  if(!rows.length)throw new HttpError(404,"Immagine non trovata.");res.type(rows[0].image_mime).send(rows[0].image_bytes);
}));
