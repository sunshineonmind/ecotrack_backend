import { Router } from "express";
import { db } from "../config/database";
import {actor} from "../auth/identity";
import {AuthInputError,field} from "../auth/validation";
import {transaction} from "../storage/repository";
import type {RowDataPacket,ResultSetHeader} from "mysql2/promise";

const router = Router();

const VALID_STATUSES = [
  "DRAFT",
  "OPEN",
  "IN_PROGRESS",
  "COMPLETED",
  "CLOSED",
  "CANCELLED",
];

// LISTA PRATICHE
router.get("/", async (_req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT
        id,
        code,
        title,
        customer,
        producer,
        transporter,
        disposal_company AS disposalCompany,
        waste_code AS wasteCode,
        waste_description AS wasteDescription,
        status,
        notes,
        created_by AS createdBy,
        updated_by AS updatedBy,
        created_at AS createdAt,
        updated_at AS updatedAt
      FROM practices
      ORDER BY updated_at DESC
    `);

    res.json(rows);
  } catch (error) {
    console.error("Error loading practices:", error);

    res.status(500).json({
      message: "Errore durante il recupero delle pratiche",
    });
  }
});

// DETTAGLIO PRATICA
router.get("/:id", async (req, res) => {
  try {
    const { id } = req.params;

    const [rows] = await db.query(
      `
      SELECT
        id,
        code,
        title,
        customer,
        producer,
        transporter,
        disposal_company AS disposalCompany,
        waste_code AS wasteCode,
        waste_description AS wasteDescription,
        status,
        notes,
        created_by AS createdBy,
        updated_by AS updatedBy,
        created_at AS createdAt,
        updated_at AS updatedAt
      FROM practices
      WHERE id = ?
      `,
      [id]
    );

    const practices = rows as any[];

    if (practices.length === 0) {
      res.status(404).json({
        message: "Pratica non trovata",
      });
      return;
    }

    res.json(practices[0]);
  } catch (error) {
    console.error("Error loading practice:", error);

    res.status(500).json({
      message: "Errore durante il recupero della pratica",
    });
  }
});

// CREA PRATICA
router.post("/", async (req, res) => {
  try {
    const {
      code,
      title,
      customer,
      producer,
      transporter,
      disposalCompany,
      wasteCode,
      wasteDescription,
      notes,
    } = {code:field(req.body?.code,"Codice",50),title:field(req.body?.title,"Titolo",255),customer:field(req.body?.customer,"Cliente",255),
      producer:field(req.body?.producer,"Produttore",255,false),transporter:field(req.body?.transporter,"Trasportatore",255,false),
      disposalCompany:field(req.body?.disposalCompany,"Discarica",255,false),wasteCode:field(req.body?.wasteCode,"Codice rifiuto",100,false),
      wasteDescription:field(req.body?.wasteDescription,"Descrizione rifiuto",500,false),notes:field(req.body?.notes,"Note",5000,false)};

    const [result] = await db.execute(
      `
      INSERT INTO practices (
        code,
        title,
        customer,
        producer,
        transporter,
        disposal_company,
        waste_code,
        waste_description,
        status,
        notes,
        created_by,
        updated_by
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?, ?)
      `,
      [
        code,
        title,
        customer,
        producer || null,
        transporter || null,
        disposalCompany || null,
        wasteCode || null,
        wasteDescription || null,
        notes || null,
        actor(res),
        actor(res),
      ]
    );

    const insertResult = result as {
      insertId: number;
    };

    res.status(201).json({
      id: insertResult.insertId,
      code,
      title,
      customer,
      status: "DRAFT",
    });
  } catch (error: any) {
    if(error instanceof AuthInputError){res.status(400).json({message:error.message});return;}
    console.error("Error creating practice:", error);

    if (error?.code === "ER_DUP_ENTRY") {
      res.status(409).json({
        message: "Esiste già una pratica con questo codice",
      });
      return;
    }

    res.status(500).json({
      message: "Errore durante la creazione della pratica",
    });
  }
});

// MODIFICA PRATICA
router.put("/:id", async (req, res) => {
  try {
    const { id } = req.params;

    const {
      code,
      title,
      customer,
      producer,
      transporter,
      disposalCompany,
      wasteCode,
      wasteDescription,
      notes,
    } = {code:field(req.body?.code,"Codice",50),title:field(req.body?.title,"Titolo",255),customer:field(req.body?.customer,"Cliente",255),
      producer:field(req.body?.producer,"Produttore",255,false),transporter:field(req.body?.transporter,"Trasportatore",255,false),
      disposalCompany:field(req.body?.disposalCompany,"Discarica",255,false),wasteCode:field(req.body?.wasteCode,"Codice rifiuto",100,false),
      wasteDescription:field(req.body?.wasteDescription,"Descrizione rifiuto",500,false),notes:field(req.body?.notes,"Note",5000,false)};

    const [result] = await db.execute(
      `
      UPDATE practices
      SET
        code = ?,
        title = ?,
        customer = ?,
        producer = ?,
        transporter = ?,
        disposal_company = ?,
        waste_code = ?,
        waste_description = ?,
        notes = ?,
        updated_by = ?
      WHERE id = ?
      `,
      [
        code,
        title,
        customer,
        producer || null,
        transporter || null,
        disposalCompany || null,
        wasteCode || null,
        wasteDescription || null,
        notes || null,
        actor(res),
        id,
      ]
    );

    const updateResult = result as {
      affectedRows: number;
    };

    if (updateResult.affectedRows === 0) {
      res.status(404).json({
        message: "Pratica non trovata",
      });
      return;
    }

    res.json({
      message: "Pratica aggiornata correttamente",
    });
  } catch (error: any) {
    if(error instanceof AuthInputError){res.status(400).json({message:error.message});return;}
    console.error("Error updating practice:", error);

    if (error?.code === "ER_DUP_ENTRY") {
      res.status(409).json({
        message: "Esiste già una pratica con questo codice",
      });
      return;
    }

    res.status(500).json({
      message: "Errore durante la modifica della pratica",
    });
  }
});

// CAMBIO STATO
router.patch("/:id/status", async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;

    if (!VALID_STATUSES.includes(status)) {
      res.status(400).json({
        message: "Stato non valido",
      });
      return;
    }

    const [result] = await db.execute(
      `
      UPDATE practices
      SET
        status = ?,
        updated_by = ?
      WHERE id = ?
      `,
      [
        status,
        actor(res),
        id,
      ]
    );

    const updateResult = result as {
      affectedRows: number;
    };

    if (updateResult.affectedRows === 0) {
      res.status(404).json({
        message: "Pratica non trovata",
      });
      return;
    }

    res.json({
      id: Number(id),
      status,
      message: "Stato aggiornato correttamente",
    });
  } catch (error) {
    console.error("Error changing practice status:", error);

    res.status(500).json({
      message: "Errore durante il cambio stato",
    });
  }
});

// ELIMINA PRATICA
router.delete("/:id", async (req, res) => {
  try {
    const { id } = req.params;

    const deleteResult=await transaction(async conn=>{
      const [p]=await conn.execute<RowDataPacket[]>("SELECT id FROM practices WHERE id=? FOR UPDATE",[id]);
      if(!p.length)return {affectedRows:0};
      const [maps]=await conn.execute<RowDataPacket[]>("SELECT id FROM maps WHERE practice_id=? LIMIT 1",[id]);
      const [invoices]=await conn.execute<RowDataPacket[]>("SELECT id FROM invoice_records WHERE practice_id=? LIMIT 1",[id]);
      if(maps.length||invoices.length)return null;
      const [r]=await conn.execute<ResultSetHeader>("DELETE FROM practices WHERE id=?",[id]);return r;
    });
    if(!deleteResult){res.status(409).json({message:"La pratica ha mappe o fatture collegate: conserva lo storico."});return;}

    if (deleteResult.affectedRows === 0) {
      res.status(404).json({
        message: "Pratica non trovata",
      });
      return;
    }

    res.json({
      message: "Pratica eliminata correttamente",
    });
  } catch (error) {
    console.error("Error deleting practice:", error);

    res.status(500).json({
      message: "Errore durante l'eliminazione della pratica",
    });
  }
});

export default router;