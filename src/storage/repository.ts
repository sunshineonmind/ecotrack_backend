import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { db } from "../config/database";
import { createHash } from "node:crypto";
import { evaluate, type Bag, type CatalogEntry, type Rule, type Grid, DEFAULT_GRID } from "./engine";

export type Connection = PoolConnection;

// MySQL decodes native JSON; MariaDB stores JSON as validated LONGTEXT.
// Keep the API shape identical across both engines.
export function readJsonObject(value:unknown):Record<string,unknown>|null {
  if(value===null)return null;
  const parsed=typeof value==="string"?JSON.parse(value):Buffer.isBuffer(value)?JSON.parse(value.toString("utf8")):value;
  if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw new Error("Invalid stored JSON object.");
  return parsed as Record<string,unknown>;
}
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
  const [catalogRows]=await conn.query<RowDataPacket[]>("SELECT code,description,color,waste_group AS wasteGroup,COALESCE(name,description) AS name,hazard,disposal_days AS disposalDays,(image_bytes IS NOT NULL) AS hasImage FROM storage_catalog ORDER BY code");
  const [ruleRows]=await conn.query<RowDataPacket[]>("SELECT id,name,description,source_type AS sourceType,source_value AS sourceValue,target_type AS targetType,target_value AS targetValue,kind,distance_cells AS distanceCells,severity,active,version,updated_at AS updatedAt FROM storage_rules ORDER BY id");
  const catalog=catalogRows.map(row=>({...row,hasImage:Boolean(row.hasImage),disposalDays:row.disposalDays===null?null:Number(row.disposalDays)})) as CatalogEntry[];
  const rules=ruleRows.map(row=>({...row,id:Number(row.id),version:Number(row.version),distanceCells:row.distanceCells===null?null:Number(row.distanceCells),active:Boolean(row.active)})) as Rule[];
  return {catalog,rules};
}
export async function readBags(conn:Connection,mapId:number) {
  const [rows]=await conn.query<RowDataPacket[]>("SELECT id,code,description,eer_code AS eerCode,color,position_x AS positionX,position_y AS positionY,position_z AS positionZ,weight_kg AS weightKg,size_class AS sizeClass,DATE_FORMAT(packaging_date,'%Y-%m-%d') AS packagingDate,operator_name AS operatorName,notes FROM map_bags WHERE map_id=? ORDER BY id",[mapId]);
  return rows.map(row=>({...row,id:Number(row.id),weightKg:row.weightKg===null?null:Number(row.weightKg)})) as Bag[];
}
export function revision(bags:Bag[],grid:Grid=DEFAULT_GRID) {
  return createHash("sha256").update(JSON.stringify([grid,bags.map(b=>[b.id,b.code,b.description,b.eerCode,b.color,b.positionX,b.positionY,b.positionZ,b.weightKg,b.sizeClass,b.packagingDate,b.notes])])).digest("hex");
}
export async function readState(conn:Connection,mapId:number) {
  const [maps]=await conn.query<RowDataPacket[]>("SELECT id,status,grid_cols AS cols,grid_rows AS gridRows,created_at AS createdAt FROM maps WHERE id=?",[mapId]);
  if(!maps.length)return null;
  const grid={cols:Number(maps[0].cols),rows:Number(maps[0].gridRows)};
  const {catalog,rules}=await readConfig(conn);
  const bags=await readBags(conn,mapId);
  const colors=new Map(catalog.map(c=>[c.code.toUpperCase(),c.color]));
  const [images]=await conn.query<RowDataPacket[]>("SELECT id,bag_code AS bagCode,description,created_by AS createdBy,created_at AS createdAt FROM storage_map_images WHERE map_id=? ORDER BY id DESC",[mapId]);
  const [snapshots]=await conn.query<RowDataPacket[]>("SELECT id,revision,confirmed_by AS confirmedBy,confirmed_at AS confirmedAt FROM storage_map_snapshots WHERE map_id=? ORDER BY id DESC LIMIT 50",[mapId]);
  return {grid,createdAt:maps[0].createdAt,images,snapshots,bags:bags.map(b=>({...b,color:colors.get(b.eerCode?.trim().toUpperCase()??"")??b.color})),catalog,rulesCount:rules.filter(r=>r.active).length,violations:evaluate(bags,catalog,rules,grid),revision:revision(bags,grid),status:maps[0].status};
}
