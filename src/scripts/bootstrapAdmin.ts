import "dotenv/config";
import {db} from "../config/database";
import {transaction} from "../storage/repository";
import {userFields} from "../auth/validation";
import {passwordHash} from "../auth/identity";
import type {RowDataPacket} from "mysql2/promise";
async function main(){
  const u=userFields({firstName:process.env.BOOTSTRAP_ADMIN_FIRST_NAME,lastName:process.env.BOOTSTRAP_ADMIN_LAST_NAME,email:process.env.BOOTSTRAP_ADMIN_EMAIL,phone:process.env.BOOTSTRAP_ADMIN_PHONE,username:process.env.BOOTSTRAP_ADMIN_USERNAME,password:process.env.BOOTSTRAP_ADMIN_PASSWORD,roleId:111,active:true},true);
  const hash=await passwordHash(u.password!);
  await transaction(async conn=>{
    await conn.query("SELECT id FROM auth_admin_lock WHERE id=1 FOR UPDATE");
    const [rows]=await conn.query<RowDataPacket[]>("SELECT id FROM app_users WHERE role_id=111 LIMIT 1");
    if(rows.length)throw new Error("Un Admin esiste già. Bootstrap non eseguito.");
    await conn.execute("INSERT INTO app_users(first_name,last_name,email,phone,username,password_hash,role_id,active) VALUES(?,?,?,?,?,?,111,TRUE)",[u.firstName,u.lastName,u.email,u.phone,u.username,hash]);
  });
  console.log("Admin iniziale creato. Rimuovi i valori BOOTSTRAP_ADMIN dall'ambiente.");
}
main().catch(e=>{console.error(e.message);process.exitCode=1;}).finally(()=>db.end());
