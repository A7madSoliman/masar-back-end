import { Router } from "express";
import { createPackagesController } from "../controllers/packages.controller.js";
import { createPackagesService } from "../services/packages.service.js";

export function createPackagesRouter(): Router {
  const packagesService = createPackagesService();
  const controller = createPackagesController({ packagesService });
  const router = Router();

  router.get("/", controller.listPackages);

  return router;
}

export const packagesRouter = createPackagesRouter();
