import { timingSafeEqual, createHash } from "node:crypto";
import type { Request, Response, NextFunction } from "express";

export function requireStorageAdmin(req: Request,res: Response,next: NextFunction) {
  // Temporary administrative credential until real user authentication / RBAC exists.
  // Never accept a role or identity supplied by the frontend.
  res.setHeader("Cache-Control", "no-store");
  const expected = process.env.STORAGE_ADMIN_TOKEN;
  if (!expected || expected.length < 32) {
    res.status(503).json({message:"Accesso amministrativo non configurato."});
    return;
  }
  const supplied = (req.get("authorization") ?? "").match(/^Bearer (.+)$/i)?.[1] ?? "";
  const digest = (s:string) => createHash("sha256").update(s).digest();
  if (!timingSafeEqual(digest(expected),digest(supplied))) {
    res.status(401).json({message:"Credenziale amministrativa mancante o non valida."});
    return;
  }
  next();
}
