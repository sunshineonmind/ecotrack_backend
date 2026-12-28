import { MAX_LAYER, GRID_COLS, GRID_ROWS, normalizeCode, type RuleInput, type CatalogEntry, type SelectorType, type RuleKind, type Grid } from "./engine";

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
  const description=text(body?.description,"Descrizione",255);
  const hazard=body?.hazard??"UNCLASSIFIED";
  if(!["UNCLASSIFIED","NON_HAZARDOUS","HAZARDOUS"].includes(hazard))throw new InputError("Pericolosità non valida.");
  const disposalDays=body?.disposalDays===null||body?.disposalDays===undefined?null:integer(body.disposalDays,"Tempo smaltimento",1,36500);
  return {code:normalizeCode(text(body?.code,"Codice rifiuto",20)),description,color,wasteGroup:text(body?.wasteGroup,"Gruppo",100,false)||null,name:text(body?.name??description,"Nome",150),hazard,disposalDays};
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
  const sizeClass=body?.sizeClass??null;
  if(sizeClass!==null&&!["SMALL","MEDIUM","LARGE"].includes(sizeClass))throw new InputError("Dimensione sacco non valida.");
  const weightKg=body?.weightKg??null;
  if(weightKg!==null&&(typeof weightKg!=="number"||!Number.isFinite(weightKg)||weightKg<0||weightKg>999999999||Math.abs(weightKg*1000-Math.round(weightKg*1000))>0.0001))throw new InputError("Peso non valido (kg, massimo 3 decimali).");
  const packagingDate=body?.packagingDate||null;
  if(packagingDate!==null&&(typeof packagingDate!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(packagingDate)||!Number.isFinite(Date.parse(packagingDate))||new Date(packagingDate+"T00:00:00Z").toISOString().slice(0,10)!==packagingDate))throw new InputError("Data confezionamento non valida.");
  return {code:text(body?.code,"Codice sacco",100),description:text(body?.description,"Descrizione",500,false),eerCode:normalizeCode(text(body?.eerCode,"Codice rifiuto",20)),sizeClass,weightKg,packagingDate,notes:text(body?.notes,"Note",5000,false)||null};
}
export function parseGrid(body:any):Grid {return {cols:integer(body?.cols,"Colonne",1,50),rows:integer(body?.rows,"Righe",1,50)};}
export function parsePosition(body:any,grid:Grid={cols:GRID_COLS,rows:GRID_ROWS}) {
  return {positionX:integer(body?.positionX,"Colonna",0,grid.cols-1),positionY:integer(body?.positionY,"Riga",0,grid.rows-1),positionZ:integer(body?.positionZ,"Strato",1,MAX_LAYER)};
}

export function parseImage(value:any){
  if(!value||typeof value.mime!=="string"||typeof value.base64!=="string"||value.base64.length>2800000||!/^[A-Za-z0-9+/]+={0,2}$/.test(value.base64))throw new InputError("Immagine non valida o troppo grande (massimo 2 MB).");
  const bytes=Buffer.from(value.base64,"base64"),mime=value.mime;
  if(bytes.length>2000000||bytes.length<12)throw new InputError("Immagine non valida.");
  const jpeg=mime==="image/jpeg"&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255;
  const png=mime==="image/png"&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  const webp=mime==="image/webp"&&bytes.subarray(0,4).toString()==="RIFF"&&bytes.subarray(8,12).toString()==="WEBP";
  if(!jpeg&&!png&&!webp)throw new InputError("Sono consentite solo immagini JPEG, PNG o WebP.");
  return {mime,bytes};
}
