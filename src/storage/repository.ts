import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { db } from "../config/database";
import { createHash } from "node:crypto";
import { evaluate, type Bag, type CatalogEntry, type Rule } from "./engine";

export type Connection = PoolConnection;
export async function transaction<T>(work:(conn:Connection)=>Promise<T>):Promise<T> {
  const conn=await db.getConnection();
  try {
    await conn.beginTransaction();
    const result=await work(conn);
    await conn.commit();
    return result;
  } catch(error) {
    await conn.rollback();
    throw error;
  } finally { conn.release(); }
}
export async function lockConfig(conn:Connection) {
  await conn.query("SELECT id FROM storage_config_lock WHERE id=1 FOR UPDATE");
}
export async function readConfig(conn:Connection) {
  const [catalogRows]=await conn.query<RowDataPacket[]>("SELECT code,description,color,waste_group AS wasteGroup FROM storage_catalog ORDER BY code");
  const [ruleRows]=await conn.query<RowDataPacket[]>("SELECT id,name,description,source_type AS sourceType,source_value AS sourceValue,target_type AS targetType,target_value AS targetValue,kind,distance_cells AS distanceCells,severity,active,version,updated_at AS updatedAt FROM storage_rules ORDER BY id");
  const catalog=catalogRows as unknown as CatalogEntry[];
  const rules=ruleRows.map(row=>({...row,id:Number(row.id),version:Number(row.version),distanceCells:row.distanceCells===null?null:Number(row.distanceCells),active:Boolean(row.active)})) as Rule[];
  return {catalog,rules};
}
export async function readBags(conn:Connection,mapId:number) {
  const [rows]=await conn.query<RowDataPacket[]>("SELECT id,code,description,eer_code AS eerCode,color,position_x AS positionX,position_y AS positionY,position_z AS positionZ FROM map_bags WHERE map_id=? ORDER BY id",[mapId]);
  return rows.map(row=>({...row,id:Number(row.id)})) as Bag[];
}
export function revision(bags:Bag[]) {
  return createHash("sha256").update(JSON.stringify(bags.map(b=>[b.id,b.code,b.description,b.eerCode,b.color,b.positionX,b.positionY,b.positionZ]))).digest("hex");
}
export async function readState(conn:Connection,mapId:number) {
  const [maps]=await conn.query<RowDataPacket[]>("SELECT id,status FROM maps WHERE id=?",[mapId]);
  if(!maps.length)return null;
  const {catalog,rules}=await readConfig(conn);
  const bags=await readBags(conn,mapId);
  const colors=new Map(catalog.map(c=>[c.code.toUpperCase(),c.color]));
  return {bags:bags.map(b=>({...b,color:colors.get(b.eerCode?.trim().toUpperCase()??"")??b.color})),catalog,rulesCount:rules.filter(r=>r.active).length,violations:evaluate(bags,catalog,rules),revision:revision(bags),status:maps[0].status};
}
