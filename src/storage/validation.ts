import { MAX_LAYER, GRID_COLS, GRID_ROWS, normalizeCode, type RuleInput, type CatalogEntry, type SelectorType, type RuleKind } from "./engine";

export class InputError extends Error {}
const text = (value:unknown,label:string,max:number,required=true) => {
  if(typeof value !== "string") { if(!required && (value===null||value===undefined)) return ""; throw new InputError(`${label} non valido.`); }
  const trimmed=value.trim();
  if((required&&!trimmed)||trimmed.length>max) throw new InputError(`${label} non valido (max ${max} caratteri).`);
  return trimmed;
};
export function integer(value:unknown,label:string,min=1,max=Number.MAX_SAFE_INTEGER) {
  if(typeof value!=="number"||!Number.isSafeInteger(value)||value<min||value>max) throw new InputError(`${label} non valido.`);
  return value;
}
export function parseCatalog(body:any):CatalogEntry {
  const color=text(body?.color,"Colore",7);
  if(!/^#[\da-f]{6}$/i.test(color)) throw new InputError("Colore non valido.");
  return {code:normalizeCode(text(body?.code,"Codice rifiuto",20)),description:text(body?.description,"Descrizione",255),color,wasteGroup:text(body?.wasteGroup,"Gruppo",100,false)||null};
}
export function parseRule(body:any, catalog:CatalogEntry[]):RuleInput {
  const types=["code","group","all"];
  const kinds=["same_cell","adjacent","stack","distance","group"];
  const sourceType=body?.sourceType as SelectorType,targetType=body?.targetType as SelectorType,kind=body?.kind as RuleKind;
  if(!types.includes(sourceType)||!types.includes(targetType)||!kinds.includes(kind)) throw new InputError("Selettore o tipo di regola non valido.");
  const selector=(type:SelectorType,value:unknown) => {
    if(type==="all")return "";
    const s=text(value,"Codice o gruppo",100);
    if(!catalog.some(c=>normalizeCode(type==="code"?c.code:c.wasteGroup??"")===normalizeCode(s))) throw new InputError("Il codice o gruppo selezionato non è censito nella legenda.");
    return s;
  };
  if(!["block","warning"].includes(body?.severity)||typeof body?.active!=="boolean") throw new InputError("Stato o severità non validi.");
  const distance=kind==="distance"?body.distanceCells:null;
  if(kind==="distance"&&(typeof distance!=="number"||!Number.isFinite(distance)||distance<=0||distance>100||Math.abs(distance*100-Math.round(distance*100))>1e-8)) throw new InputError("Distanza in celle: valore positivo fino a 100, max due decimali.");
  return {name:text(body.name,"Nome",150),description:text(body.description,"Descrizione",1000,false),sourceType,sourceValue:selector(sourceType,body.sourceValue),targetType,targetValue:selector(targetType,body.targetValue),kind,distanceCells:distance,severity:body.severity,active:body.active};
}
export function parseBag(body:any) {
  return {code:text(body?.code,"Codice sacco",100),description:text(body?.description,"Descrizione",500,false),eerCode:normalizeCode(text(body?.eerCode,"Codice rifiuto",20))};
}
export function parsePosition(body:any) {
  return {positionX:integer(body?.positionX,"Colonna",0,GRID_COLS-1),positionY:integer(body?.positionY,"Riga",0,GRID_ROWS-1),positionZ:integer(body?.positionZ,"Strato",1,MAX_LAYER)};
}
