import type { Request, RequestHandler, Response } from "express";
import type { PackagesService } from "../services/packages.service.js";
import { jsendSuccess } from "../utils/jsend.js";

export interface PackagesControllerOptions {
  packagesService: PackagesService;
}

const PACKAGES_CACHE_CONTROL =
  "public, max-age=0, s-maxage=30, stale-while-revalidate=60";

export function createPackagesController(options: PackagesControllerOptions) {
  const { packagesService } = options;

  const listPackages: RequestHandler = async (_req: Request, res: Response) => {
    const result = await packagesService.listActivePackages();
    res.setHeader("Cache-Control", PACKAGES_CACHE_CONTROL);
    res.status(200).json(jsendSuccess(result));
  };

  return {
    listPackages,
  };
}
