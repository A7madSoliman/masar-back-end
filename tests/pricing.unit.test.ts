import { describe, expect, it } from "vitest";
import {
  calculateVehicleFare,
  computeRouteFactorCents,
  EXECUTIVE_SEDAN_BASELINE_CENTS,
  FIXED_PACKAGE_BASE_FARE_CENTS,
  getPackageSupplementCents,
  ON_DEMAND_PREMIUM_CENTS,
} from "../src/services/pricing.service.js";

const executiveSedan = {
  slug: "executive-sedan",
  baseFareCents: 8500,
  hourlyRateCents: 4500,
  currency: "USD",
};

const luxurySedan = {
  slug: "luxury-sedan",
  baseFareCents: 14500,
  hourlyRateCents: 7500,
  currency: "USD",
};

const executiveSuv = {
  slug: "executive-suv",
  baseFareCents: 16500,
  hourlyRateCents: 8500,
  currency: "USD",
};

describe("BE-003 pricing.service unit tests", () => {
  it("computes a deterministic route factor in integer cents matching frontend formula", () => {
    const first = computeRouteFactorCents("  Cairo Airport ", "zamalek  ");
    const second = computeRouteFactorCents("cairo airport", "Zamalek");
    expect(first).toBe(second);
    expect(Number.isInteger(first)).toBe(true);
    expect(first).toBeGreaterThanOrEqual(1000);
    expect(first).toBeLessThanOrEqual(5400);
    expect(first % 100).toBe(0);
  });

  it("calculates pointToPoint + scheduled custom quote with optional model delta", () => {
    const routeFactor = computeRouteFactorCents("Cairo Airport", "Zamalek");
    const classQuote = calculateVehicleFare({
      service: "pointToPoint",
      timing: "scheduled",
      pickupLocation: "Cairo Airport",
      dropoffLocation: "Zamalek",
      vehicleClass: executiveSedan,
    });
    expect(classQuote).toEqual({
      pricingKind: "customQuote",
      packageId: null,
      currency: "USD",
      fareCents: 8500 + routeFactor,
      breakdown: {
        baseCents: 8500,
        routeFactorCents: routeFactor,
        packageSupplementCents: 0,
        onDemandPremiumCents: 0,
        modelDeltaCents: 0,
        totalCents: 8500 + routeFactor,
      },
    });

    const modelQuote = calculateVehicleFare({
      service: "pointToPoint",
      timing: "scheduled",
      pickupLocation: "Cairo Airport",
      dropoffLocation: "Zamalek",
      vehicleClass: executiveSedan,
      vehicleModel: { priceDeltaCents: 1500 },
    });
    expect(modelQuote.fareCents).toBe(8500 + routeFactor + 1500);
    expect(modelQuote.breakdown.modelDeltaCents).toBe(1500);
  });

  it("calculates pointToPoint + onDemand with premium and ignores any model delta", () => {
    const routeFactor = computeRouteFactorCents("Maadi", "Smart Village");
    const quote = calculateVehicleFare({
      service: "pointToPoint",
      timing: "onDemand",
      pickupLocation: "Maadi",
      dropoffLocation: "Smart Village",
      vehicleClass: luxurySedan,
      vehicleModel: { priceDeltaCents: 2500 },
    });
    expect(quote.pricingKind).toBe("customQuote");
    expect(quote.breakdown.onDemandPremiumCents).toBe(ON_DEMAND_PREMIUM_CENTS);
    expect(quote.breakdown.modelDeltaCents).toBe(0);
    expect(quote.fareCents).toBe(14500 + routeFactor + ON_DEMAND_PREMIUM_CENTS);
  });

  it("calculates hourly fares for scheduled and onDemand timings linearly by hours", () => {
    const scheduled3h = calculateVehicleFare({
      service: "hourly",
      timing: "scheduled",
      pickupLocation: "New Cairo",
      hours: 3,
      vehicleClass: luxurySedan,
      vehicleModel: { priceDeltaCents: 2500 },
    });
    expect(scheduled3h.breakdown).toEqual({
      baseCents: 7500 * 3,
      routeFactorCents: 0,
      packageSupplementCents: 0,
      onDemandPremiumCents: 0,
      modelDeltaCents: 2500,
      totalCents: 7500 * 3 + 2500,
    });

    const onDemand2h = calculateVehicleFare({
      service: "hourly",
      timing: "onDemand",
      pickupLocation: "Heliopolis",
      hours: 2,
      vehicleClass: executiveSuv,
    });
    expect(onDemand2h.fareCents).toBe(8500 * 2 + ON_DEMAND_PREMIUM_CENTS);
  });

  it("calculates fixed package fares across all canonical vehicle classes", () => {
    const pyramidsSedan = calculateVehicleFare({
      service: "pointToPoint",
      timing: "scheduled",
      pickupLocation: "Downtown Cairo",
      dropoffLocation: "Giza Pyramids",
      packageId: "pyramids",
      vehicleClass: executiveSedan,
    });
    const pyramidsLuxury = calculateVehicleFare({
      service: "pointToPoint",
      timing: "scheduled",
      pickupLocation: "Downtown Cairo",
      dropoffLocation: "Giza Pyramids",
      packageId: "pyramids",
      vehicleClass: luxurySedan,
    });
    const pyramidsSuv = calculateVehicleFare({
      service: "pointToPoint",
      timing: "scheduled",
      pickupLocation: "Downtown Cairo",
      dropoffLocation: "Giza Pyramids",
      packageId: "pyramids",
      vehicleClass: executiveSuv,
    });
    const coastSedan = calculateVehicleFare({
      service: "pointToPoint",
      timing: "scheduled",
      pickupLocation: "Cairo",
      dropoffLocation: "North Coast",
      packageId: "coast",
      vehicleClass: executiveSedan,
    });

    expect(pyramidsSedan.pricingKind).toBe("fixedPackage");
    expect(pyramidsSedan.packageId).toBe("pyramids");
    expect(pyramidsSedan.fareCents).toBe(12000);
    expect(pyramidsLuxury.fareCents).toBe(17500);
    expect(pyramidsSuv.fareCents).toBe(19000);
    expect(coastSedan.fareCents).toBe(FIXED_PACKAGE_BASE_FARE_CENTS.coast);
  });

  it("falls back safely for custom class slugs and prototype property names", () => {
    expect(getPackageSupplementCents("custom-van", 20000)).toBe(
      20000 - EXECUTIVE_SEDAN_BASELINE_CENTS,
    );
    expect(getPackageSupplementCents("budget-car", 5000)).toBe(0);
    expect(getPackageSupplementCents("toString", 12500)).toBe(
      12500 - EXECUTIVE_SEDAN_BASELINE_CENTS,
    );
  });

  it("throws INVALID_HOURS defensively if hourly fare is called without positive integer hours", () => {
    expect(() =>
      calculateVehicleFare({
        service: "hourly",
        timing: "scheduled",
        pickupLocation: "Zamalek",
        hours: 0,
        vehicleClass: executiveSedan,
      }),
    ).toThrow(/Positive integer hours/);
  });

  it("calculates fixed package + onDemand parity with premium and ignores vehicleModel delta", () => {
    const quote = calculateVehicleFare({
      service: "pointToPoint",
      timing: "onDemand",
      pickupLocation: "Downtown Cairo",
      dropoffLocation: "Giza Pyramids",
      packageId: "pyramids",
      vehicleClass: luxurySedan,
      vehicleModel: { priceDeltaCents: 2500 },
    });

    expect(quote).toEqual({
      pricingKind: "fixedPackage",
      packageId: "pyramids",
      currency: "USD",
      fareCents: 12000 + 5500 + ON_DEMAND_PREMIUM_CENTS,
      breakdown: {
        baseCents: 12000,
        routeFactorCents: 0,
        packageSupplementCents: 5500,
        onDemandPremiumCents: ON_DEMAND_PREMIUM_CENTS,
        modelDeltaCents: 0,
        totalCents: 12000 + 5500 + ON_DEMAND_PREMIUM_CENTS,
      },
    });
  });

  it("computes exact safe integer cents for max-hour (72h) hourly bookings", () => {
    const scheduled72h = calculateVehicleFare({
      service: "hourly",
      timing: "scheduled",
      pickupLocation: "New Cairo",
      hours: 72,
      vehicleClass: executiveSuv,
      vehicleModel: { priceDeltaCents: 3000 },
    });
    expect(scheduled72h.fareCents).toBe(8500 * 72 + 3000);
    expect(Number.isSafeInteger(scheduled72h.fareCents)).toBe(true);

    const onDemand72h = calculateVehicleFare({
      service: "hourly",
      timing: "onDemand",
      pickupLocation: "New Cairo",
      hours: 72,
      vehicleClass: executiveSuv,
    });
    expect(onDemand72h.fareCents).toBe(8500 * 72 + ON_DEMAND_PREMIUM_CENTS);
    expect(Number.isSafeInteger(onDemand72h.fareCents)).toBe(true);
  });
});
