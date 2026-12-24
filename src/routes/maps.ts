import { Router } from "express";
import { db } from "../config/database";
import {actor} from "../auth/identity";
import {AuthInputError,field} from "../auth/validation";
import {transaction} from "../storage/repository";
import {parseGrid,parseImage,InputError} from "../storage/validation";
import type {ResultSetHeader} from "mysql2/promise";

const router = Router();

/**
 * GET /api/maps
 * Recupera tutte le mappe.
 */
router.get("/", async (_req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT
        m.id,
        m.practice_id AS practiceId,
        m.name,
        m.location,
        COALESCE(p.customer,m.customer) AS customer,
        m.responsible,
        m.status,
        m.notes,
        m.created_by AS createdBy,
        m.created_at AS createdAt,
        m.updated_at AS updatedAt,
        p.code AS practiceCode,
        p.title AS practiceTitle,
        COUNT(mb.id) AS bagsCount
      FROM maps m
      LEFT JOIN practices p
        ON p.id = m.practice_id
      LEFT JOIN map_bags mb
        ON mb.map_id = m.id
      GROUP BY
        m.id,
        m.practice_id,
        m.name,
        m.location,
        m.customer,
        m.responsible,
        m.status,
        m.notes,
        m.created_by,
        m.created_at,
        m.updated_at,
        p.code,
        p.title,
        p.customer
      ORDER BY m.updated_at DESC
    `);

    res.json(rows);
  } catch (error) {
    console.error("Error loading maps:", error);

    res.status(500).json({
      message: "Errore durante il recupero delle mappe",
    });
  }
});

/**
 * GET /api/maps/practice/:practiceId
 * Recupera la mappa associata a una pratica.
 */
router.get("/practice/:practiceId", async (req, res) => {
  try {
    const { practiceId } = req.params;

    const [rows] = await db.query(
      `
        SELECT
          m.id,
          m.practice_id AS practiceId,
          m.name,
          m.location,
          COALESCE(p.customer,m.customer) AS customer,
          m.responsible,
          m.status,
          m.notes,
          m.created_by AS createdBy,
          m.created_at AS createdAt,
          m.updated_at AS updatedAt,
          p.code AS practiceCode,
          p.title AS practiceTitle
        FROM maps m
        INNER JOIN practices p
          ON p.id = m.practice_id
        WHERE m.practice_id = ?
      `,
      [practiceId]
    );

    const maps = rows as any[];

    if (maps.length === 0) {
      res.status(404).json({
        message: "Nessuna mappa associata alla pratica",
      });
      return;
    }

    const map = maps[0];

    const [bags] = await db.query(
      `
        SELECT
          id,
          code,
          description,
          eer_code AS eerCode,
          color,
          quantity,
          unit,
          packaging_date AS packagingDate,
          operator_name AS operatorName,
          position_x AS positionX,
          position_y AS positionY,
          position_z AS positionZ,
          notes,
          created_at AS createdAt,
          updated_at AS updatedAt
        FROM map_bags
        WHERE map_id = ?
        ORDER BY position_y, position_x, position_z
      `,
      [map.id]
    );

    res.json({
      ...map,
      bags,
    });
  } catch (error) {
    console.error("Error loading practice map:", error);

    res.status(500).json({
      message:
        "Errore durante il recupero della mappa della pratica",
    });
  }
});

/**
 * GET /api/maps/:id
 * Recupera una singola mappa.
 */
router.get("/:id", async (req, res) => {
  try {
    const { id } = req.params;

    const [rows] = await db.query(
      `
        SELECT
          m.id,
          m.practice_id AS practiceId,
          m.name,
          m.location,
          COALESCE(p.customer,m.customer) AS customer,
          m.responsible,
          m.status,
          m.notes,
          m.created_by AS createdBy,
          m.created_at AS createdAt,
          m.updated_at AS updatedAt,
          p.code AS practiceCode,
          p.title AS practiceTitle
        FROM maps m
        LEFT JOIN practices p
          ON p.id = m.practice_id
        WHERE m.id = ?
      `,
      [id]
    );

    const maps = rows as any[];

    if (maps.length === 0) {
      res.status(404).json({
        message: "Mappa non trovata",
      });
      return;
    }

    const [bags] = await db.query(
      `
        SELECT
          id,
          code,
          description,
          eer_code AS eerCode,
          color,
          quantity,
          unit,
          packaging_date AS packagingDate,
          operator_name AS operatorName,
          position_x AS positionX,
          position_y AS positionY,
          position_z AS positionZ,
          notes,
          created_at AS createdAt,
          updated_at AS updatedAt
        FROM map_bags
        WHERE map_id = ?
        ORDER BY position_y, position_x, position_z
      `,
      [id]
    );

    res.json({
      ...maps[0],
      bags,
    });
  } catch (error) {
    console.error("Error loading map:", error);

    res.status(500).json({
      message: "Errore durante il recupero della mappa",
    });
  }
});

/**
 * POST /api/maps
 * Crea la mappa associata a una pratica.
 *
 * Una pratica può avere una sola mappa.
 */
router.post("/", async (req, res) => {
  try {
    const grid=parseGrid(req.body.grid??{cols:10,rows:6});
    const photo=req.body.photo?parseImage(req.body.photo):null;
    const {
      practiceId,
      name,
      location,
      responsible,
      notes,
    } = req.body;

    if (
      !Number.isSafeInteger(practiceId)||practiceId<=0 ||
      typeof name!=="string"||!name.trim()||name.length>150 ||
      typeof location!=="string"||!location.trim()||location.length>255 ||
      typeof responsible!=="string"||!responsible.trim()||responsible.length>255
    ) {
      res.status(400).json({
        message:
          "Pratica, nome, luogo e responsabile sono obbligatori",
      });
      return;
    }

    /*
     * Recuperiamo la pratica.
     * Il cliente della mappa deriva direttamente
     * dalla pratica e non viene inserito manualmente.
     */
    const [practiceRows] = await db.query(
      `
        SELECT
          id,
          code,
          title,
          customer
        FROM practices
        WHERE id = ?
      `,
      [practiceId]
    );

    const practices = practiceRows as any[];

    if (practices.length === 0) {
      res.status(404).json({
        message: "Pratica non trovata",
      });
      return;
    }

    const practice = practices[0];

    /*
     * Verifica applicativa 1 pratica = 1 mappa.
     * Il database protegge comunque il vincolo
     * tramite UNIQUE(practice_id).
     */
    const [existingRows] = await db.query(
      `
        SELECT id
        FROM maps
        WHERE practice_id = ?
        LIMIT 1
      `,
      [practiceId]
    );

    const existingMaps = existingRows as any[];

    if (existingMaps.length > 0) {
      res.status(409).json({
        message:
          "Questa pratica ha già una mappa associata",
        mapId: existingMaps[0].id,
      });
      return;
    }

    const insertId=await transaction(async conn=>{
      const [result]=await conn.execute<ResultSetHeader>("INSERT INTO maps(practice_id,name,location,customer,responsible,status,notes,created_by,grid_cols,grid_rows) VALUES(?,?,?,?,?,'DRAFT',?,?,?,?)",[practiceId,name,location,practice.customer,responsible,notes||null,actor(res),grid.cols,grid.rows]);
      if(photo)await conn.execute("INSERT INTO storage_map_images(map_id,mime,image_bytes,description,created_by) VALUES(?,?,?,?,?)",[result.insertId,photo.mime,photo.bytes,"Foto area di stoccaggio",actor(res)]);
      return result.insertId;
    });

    res.status(201).json({
      id: insertId,
      practiceId: Number(practiceId),
      practiceCode: practice.code,
      practiceTitle: practice.title,
      name,
      location,
      customer: practice.customer,
      responsible,
      status: "DRAFT",
      notes: notes || null,
      createdBy: actor(res),
      bags: [],
    });
  } catch (error: any) {
    if(error instanceof InputError){res.status(400).json({message:error.message});return;}
    console.error("Error creating map:", error);

    if (error?.code === "ER_DUP_ENTRY") {
      res.status(409).json({
        message:
          "Questa pratica ha già una mappa associata",
      });
      return;
    }

    res.status(500).json({
      message: "Errore durante la creazione della mappa",
    });
  }
});


// Update only the descriptive fields; the practice/customer and physical layout
// are governed by their own workflows.
router.patch("/:id",async(req,res)=>{
  try{
    const id=Number(req.params.id);
    if(!Number.isSafeInteger(id)||id<=0)throw new AuthInputError("Mappa non valida.");
    const name=field(req.body?.name,"Nome",150),location=field(req.body?.location,"Luogo",255),responsible=field(req.body?.responsible,"Responsabile",255),notes=field(req.body?.notes,"Note",5000,false);
    const [result]=await db.execute<ResultSetHeader>("UPDATE maps SET name=?,location=?,responsible=?,notes=? WHERE id=? AND status<>'CLOSED'",[name,location,responsible,notes||null,id]);
    if(!result.affectedRows){res.status(409).json({message:"Mappa non trovata o chiusa."});return;}
    res.json({ok:true});
  }catch(error){if(error instanceof AuthInputError){res.status(400).json({message:error.message});return;}console.error("Map metadata update failed",error);res.status(500).json({message:"Modifica mappa non riuscita."});}
});

export default router;