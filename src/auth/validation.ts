import {validPassword} from "./identity";
export class AuthInputError extends Error {}
export function field(value:unknown,label:string,max:number,required=true){
  if(typeof value!=="string"){if(!required&&(value===undefined||value===null))return "";throw new AuthInputError(label+" non valido.");}
  const out=value.trim();if((required&&!out)||out.length>max)throw new AuthInputError(label+" non valido.");return out;
}
export function userFields(body:any,creating:boolean){
  const firstName=field(body?.firstName,"Nome",100),lastName=field(body?.lastName,"Cognome",100),email=field(body?.email,"Email",254).toLowerCase(),phone=field(body?.phone,"Telefono",50),username=field(body?.username,"Username",80).toLowerCase();
  if(!/^[a-z0-9][a-z0-9._-]{2,79}$/.test(username))throw new AuthInputError("Username: almeno 3 caratteri, usa lettere, numeri, punti, trattini o underscore.");
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw new AuthInputError("Email non valida.");
  const roleId=body?.roleId;
  if(![111,112,113,114,115,116].includes(roleId))throw new AuthInputError("Ruolo non valido.");
  if(typeof body?.active!=="boolean")throw new AuthInputError("Stato utente non valido.");
  const password=body?.password;
  if((creating||password!==undefined&&password!=="")&&!validPassword(password))throw new AuthInputError("Password: almeno 12 caratteri, massimo 72 byte.");
  return {firstName,lastName,email,phone,username,roleId,active:body.active as boolean,password:typeof password==="string"&&password!==""?password:null};
}
