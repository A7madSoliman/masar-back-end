import { describe, expect, it } from "vitest";
import {
  calculateVehicleFare,
  computeRouteFactorCents,
} from "../src/services/pricing.service.js";

const ON_DEMAND_PREMIUM_CENTS = 1500;

const executiveSedan = {
  slug: "executive-sedan",
  baseFareCents: 8500,
  hourlyRateCents: 4500,
  packageSupplementCents: 0,
  onDemandPremiumCents: ON_DEMAND_PREMIUM_CENTS,
  currency: "USD",
};

const luxurySedan = {
  slug: "luxury-sedan",
  baseFareCents: 14500,
  hourlyRateCents: 7500,
  packageSupplementCents: 5500,
  onDemandPremiumCents: ON_DEMAND_PREMIUM_CENTS,
  currency: "USD",
};

const executiveSuv = {
  slug: "executive-suv",
  baseFareCents: 16500,
  hourlyRateCents: 8500,
  packageSupplementCents: 7000,
  onDemandPremiumCents: ON_DEMAND_PREMIUM_CENTS,
  currency: "USD",
};

const pyramidsPackage = {
  slug: "pyramids",
  baseFareCents: 12000,
  currency: "USD",
};

const coastPackage = {
  slug: "coast",
  baseFareCents: 24000,
  currency: "USD",
};

const ramsesPackage = {
  slug: "ramses",
  baseFareCents: 8500,
  currency: "USD",
};

describe("BE-003 / BE-008 pricing.service unit tests", () => {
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

  it("calculates pointToPoint + onDemand with DB-supplied class premium and ignores any model delta", () => {
    const routeFactor = computeRouteFactorCents("Maadi", "Smart Village");
    const quote = calculateVehicleFare({
      service: "pointToPoint",
      timing: "onDemand",
      pickupLocation: "Maadi",
      dropoffLocation: "Smart Village",
      vehicleClass: { ...luxurySedan, onDemandPremiumCents: 2200 },
      vehicleModel: { priceDeltaCents: 2500 },
    });
    expect(quote.pricingKind).toBe("customQuote");
    expect(quote.breakdown.onDemandPremiumCents).toBe(2200);
    expect(quote.breakdown.modelDeltaCents).toBe(0);
    expect(quote.fareCents).toBe(14500 + routeFactor + 2200);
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

  it("calculates fixed package fares strictly from provided package and class supplement values", () => {
    const pyramidsSedan = calculateVehicleFare({
      service: "pointToPoint",
      timing: "scheduled",
      pickupLocation: "Downtown Cairo",
      dropoffLocation: "Giza Pyramids",
      mobilityPackage: pyramidsPackage,
      vehicleClass: executiveSedan,
    });
    const pyramidsLuxury = calculateVehicleFare({
      service: "pointToPoint",
      timing: "scheduled",
      pickupLocation: "Downtown Cairo",
      dropoffLocation: "Giza Pyramids",
      mobilityPackage: pyramidsPackage,
      vehicleClass: luxurySedan,
    });
    const pyramidsSuv = calculateVehicleFare({
      service: "pointToPoint",
      timing: "scheduled",
      pickupLocation: "Downtown Cairo",
      dropoffLocation: "Giza Pyramids",
      mobilityPackage: pyramidsPackage,
      vehicleClass: executiveSuv,
    });
    const coastSedan = calculateVehicleFare({
      service: "pointToPoint",
      timing: "scheduled",
      pickupLocation: "Cairo",
      dropoffLocation: "North Coast",
      mobilityPackage: coastPackage,
      vehicleClass: executiveSedan,
    });
    const ramsesSuv = calculateVehicleFare({
      service: "pointToPoint",
      timing: "scheduled",
      pickupLocation: "Cairo",
      dropoffLocation: "Ramses Hotel",
      mobilityPackage: ramsesPackage,
      vehicleClass: executiveSuv,
    });

    expect(pyramidsSedan.pricingKind).toBe("fixedPackage");
    expect(pyramidsSedan.packageId).toBe("pyramids");
    expect(pyramidsSedan.fareCents).toBe(12000);
    expect(pyramidsLuxury.fareCents).toBe(17500);
    expect(pyramidsSuv.fareCents).toBe(19000);
    expect(coastSedan.fareCents).toBe(24000);
    expect(ramsesSuv.fareCents).toBe(15500);
  });

  it("throws MIXED_CATALOG_CURRENCIES when package currency does not match class currency", () => {
    expect(() =>
      calculateVehicleFare({
        service: "pointToPoint",
        timing: "scheduled",
        pickupLocation: "Cairo",
        dropoffLocation: "Giza",
        mobilityPackage: {
          slug: "pyramids",
          baseFareCents: 12000,
          currency: "EUR",
        },
        vehicleClass: executiveSedan,
      }),
    ).toThrow(/currency/i);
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
      mobilityPackage: pyramidsPackage,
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
