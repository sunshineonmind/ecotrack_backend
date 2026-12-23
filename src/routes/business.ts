import {Router,type Request,type Response} from "express";
import type {RowDataPacket,ResultSetHeader} from "mysql2/promise";
import {db} from "../config/database";
import {actor} from "../auth/identity";
import {field,AuthInputError} from "../auth/validation";
const run=(fn:(req:Request,res:Response)=>Promise<void>)=>(req:Request,res:Response)=>{fn(req,res).catch(e=>{
  if(e instanceof AuthInputError)res.status(400).json({message:e.message});
  else if(e?.code==="ER_DUP_ENTRY")res.status(409).json({message:"Identificativo o nome già utilizzato."});
  else if(e?.code==="ER_NO_REFERENCED_ROW_2")res.status(400).json({message:"Pratica non trovata."});
  else{console.error("Business operation failed",e);res.status(500).json({message:"Operazione non riuscita."});}
});};
const id=(value:unknown)=>{const n=Number(value);if(!Number.isSafeInteger(n)||n<=0)throw new AuthInputError("Identificativo non valido.");return n;};
const kind=(v:unknown)=>{if(typeof v!=="string"||!["OPERATOR","LAB","TRANSPORTER","DISPOSAL"].includes(v))throw new AuthInputError("Tipo risorsa non valido.");return v;};
const resourceFields=(b:any)=>{
  if(typeof b?.active!=="boolean")throw new AuthInputError("Stato non valido.");
  const email=field(b.email,"Email",254,false);if(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw new AuthInputError("Email non valida.");
  return [field(b.name,"Nome",255),email||null,field(b.phone,"Telefono",50,false)||null,field(b.address,"Indirizzo",500,false)||null,field(b.notes,"Note",5000,false)||null,b.active];
};
export const resourceRouter=Router();
resourceRouter.get("/:kind",run(async(req,res)=>{
  const [rows]=await db.execute<RowDataPacket[]>("SELECT id,kind,name,email,phone,address,notes,active,created_by AS createdBy,updated_at AS updatedAt FROM business_resources WHERE kind=? ORDER BY name",[kind(req.params.kind)]);
  res.json(rows.map(r=>({...r,active:Boolean(r.active)})));
}));
resourceRouter.post("/:kind",run(async(req,res)=>{
  const [result]=await db.execute<ResultSetHeader>("INSERT INTO business_resources(kind,name,email,phone,address,notes,active,created_by) VALUES(?,?,?,?,?,?,?,?)",[kind(req.params.kind),...resourceFields(req.body),actor(res)]);
  res.status(201).json({id:result.insertId});
}));
resourceRouter.put("/:kind/:id",run(async(req,res)=>{
  const [r]=await db.execute<ResultSetHeader>("UPDATE business_resources SET name=?,email=?,phone=?,address=?,notes=?,active=? WHERE kind=? AND id=?",[...resourceFields(req.body),kind(req.params.kind),id(req.params.id)]);
  if(!r.affectedRows){res.status(404).json({message:"Risorsa non trovata."});return;}res.json({ok:true});
}));
resourceRouter.delete("/:kind/:id",run(async(req,res)=>{
  const [r]=await db.execute<ResultSetHeader>("DELETE FROM business_resources WHERE kind=? AND id=?",[kind(req.params.kind),id(req.params.id)]);
  if(!r.affectedRows){res.status(404).json({message:"Risorsa non trovata."});return;}res.json({ok:true});
}));
const invoiceFields=(b:any)=>{
  const date=field(b?.invoiceDate,"Data",10);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date+"T00:00:00Z").toISOString().slice(0,10)!==date)throw new AuthInputError("Data non valida.");
  if(typeof b?.total!=="string"||!/^\d{1,10}(\.\d{1,2})?$/.test(b.total)||Number(b.total)<0)throw new AuthInputError("Importo non valido.");
  if(!["DRAFT","REGISTERED","PAID"].includes(b?.status))throw new AuthInputError("Stato non valido.");
  return [id(b.practiceId),field(b.number,"Numero",100),date,b.total,"EUR",b.status,field(b.notes,"Note",5000,false)||null];
};
export const invoiceRouter=Router();
invoiceRouter.get("/",run(async(_req,res)=>{
  const [rows]=await db.query<RowDataPacket[]>("SELECT i.id,i.practice_id AS practiceId,p.code AS practiceCode,p.customer,i.number,DATE_FORMAT(i.invoice_date,'%Y-%m-%d') AS invoiceDate,i.total,i.currency,i.status,i.notes,i.created_by AS createdBy FROM invoice_records i JOIN practices p ON p.id=i.practice_id ORDER BY i.invoice_date DESC,i.id DESC");
  res.json(rows);
}));
invoiceRouter.post("/",run(async(req,res)=>{
  const [r]=await db.execute<ResultSetHeader>("INSERT INTO invoice_records(practice_id,number,invoice_date,total,currency,status,notes,created_by) VALUES(?,?,?,?,?,?,?,?)",[...invoiceFields(req.body),actor(res)]);
  res.status(201).json({id:r.insertId});
}));
invoiceRouter.put("/:id",run(async(req,res)=>{
  const [r]=await db.execute<ResultSetHeader>("UPDATE invoice_records SET practice_id=?,number=?,invoice_date=?,total=?,currency=?,status=?,notes=? WHERE id=? AND status='DRAFT'",[...invoiceFields(req.body),id(req.params.id)]);
  if(!r.affectedRows){res.status(409).json({message:"Solo le registrazioni in bozza sono modificabili integralmente."});return;}res.json({ok:true});
}));
invoiceRouter.patch("/:id/status",run(async(req,res)=>{
  const status=req.body?.status;if(!["REGISTERED","PAID"].includes(status))throw new AuthInputError("Stato non valido.");
  const prior=status==="PAID"?"REGISTERED":"DRAFT";
  const [r]=await db.execute<ResultSetHeader>("UPDATE invoice_records SET status=? WHERE id=? AND status=?",[status,id(req.params.id),prior]);
  if(!r.affectedRows){res.status(409).json({message:"Transizione non consentita."});return;}res.json({ok:true});
}));
invoiceRouter.delete("/:id",run(async(req,res)=>{
  const [r]=await db.execute<ResultSetHeader>("DELETE FROM invoice_records WHERE id=? AND status='DRAFT'",[id(req.params.id)]);
  if(!r.affectedRows){res.status(409).json({message:"Sono cancellabili solo le registrazioni in bozza."});return;}res.json({ok:true});
}));
