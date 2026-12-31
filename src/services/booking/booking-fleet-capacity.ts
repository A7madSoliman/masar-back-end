import { prisma } from "../../config/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";

export interface FleetCapacityClassDto {
  slug: string;
  maxPassengers: number;
  maxLuggage: number;
}

export interface FleetCapacityDto {
  maxPassengers: number;
  maxLuggage: number;
  classes: FleetCapacityClassDto[];
}

const ACTIVE_FLEET_CAPACITY_CLASS_SELECT = {
  slug: true,
  maxPassengers: true,
  maxLuggage: true,
} satisfies Prisma.VehicleClassSelect;

/**
 * Returns the catalog capacity envelope for all active vehicle classes. This
 * powers pre-search trip validation; time-slot availability remains a search
 * and selection concern.
 */
export async function getActiveFleetCapacity(): Promise<FleetCapacityDto> {
  const classes = await prisma.vehicleClass.findMany({
    where: { isActive: true },
    orderBy: [{ sortOrder: "asc" }, { slug: "asc" }],
    select: ACTIVE_FLEET_CAPACITY_CLASS_SELECT,
  });

  return {
    maxPassengers:
      classes.length > 0
        ? Math.max(...classes.map((item) => item.maxPassengers))
        : 0,
    maxLuggage:
      classes.length > 0
        ? Math.max(...classes.map((item) => item.maxLuggage))
        : 0,
    classes,
  };
}
