import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { db } from "./config/database";
import mapsRouter from "./routes/maps";
import practicesRouter from "./routes/practices";
import storageRouter, { mapStorageRouter } from "./routes/storage";
import authRouter from "./routes/auth";
import usersRouter from "./routes/users";
import registrationsRouter from "./routes/registrations";
import {resourceRouter,invoiceRouter} from "./routes/business";
import mapExtrasRouter,{catalogImages} from "./routes/mapExtras";
import {authenticate,authorizeMethod,protectMutation} from "./auth/identity";

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.use(
  cors({
    origin: process.env.FRONTEND_URL || "http://localhost:5173",
    credentials: true,
  })
);

app.disable("x-powered-by");
app.use("/api", (_req,res,next)=>{res.setHeader("Cache-Control","no-store");res.setHeader("X-Content-Type-Options","nosniff");next();});
app.use(express.json({limit:"4mb"}));
app.use("/api",protectMutation);
app.use("/api/auth",authRouter);
app.use("/api/users",authenticate,usersRouter);
app.use("/api/registrations",registrationsRouter);
app.use("/api/resources",authenticate,authorizeMethod,resourceRouter);
app.use("/api/invoices",authenticate,authorizeMethod,invoiceRouter);

// Maps API
app.use("/api/maps", authenticate, mapExtrasRouter, mapStorageRouter);
app.use("/api/maps", authenticate, authorizeMethod, mapsRouter);
app.use("/api/storage/catalog",authenticate,catalogImages);
app.use("/api/storage", authenticate, storageRouter);

// Practices API
app.use("/api/practices", authenticate, authorizeMethod, practicesRouter);

// Health check API
app.get("/api/health", (_req, res) => {
  res.json({
    status: "OK",
    application: "TravelWaste API",
    version: "1.0.0",
  });
});

// Health check database
app.get("/api/health/db", async (_req, res) => {
  try {
    await db.query("SELECT 1");

    res.json({
      status: "OK",
      database: "connected",
    });
  } catch (error) {
    console.error("Database connection error:", error);

    res.status(500).json({
      status: "ERROR",
      database: "disconnected",
    });
  }
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`TravelWaste API running on port ${PORT}`);
});