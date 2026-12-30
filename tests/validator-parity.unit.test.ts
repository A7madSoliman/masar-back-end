import { describe, expect, it } from "vitest";
import { updateProfileBodySchema } from "../src/validators/account.validator.js";
import {
  phoneSchema,
  signupBodySchema,
  strongPasswordSchema,
} from "../src/validators/auth.validator.js";
import { createBookingHoldBodySchema } from "../src/validators/booking.validator.js";
import { inviteCorporateMemberBodySchema } from "../src/validators/corporate.validator.js";

describe("Frontend validator parity (PR #44)", () => {
  it('returns "Password is too long" without exposing bcrypt byte limits', () => {
    const over72Chars = `A1${"x".repeat(71)}`;
    const over72Utf8Bytes = `A1${"é".repeat(36)}`;

    for (const password of [over72Chars, over72Utf8Bytes]) {
      const result = strongPasswordSchema.safeParse(password);
      expect(result.success).toBe(false);
      if (!result.success) {
        const messages = result.error.issues.map((issue) => issue.message);
        expect(messages).toContain("Password is too long");
        expect(messages.join(" ")).not.toMatch(/72|byte/i);
      }
    }
  });

  it("enforces 8-15 digit phoneSchema across auth and booking validators", () => {
    expect(phoneSchema.safeParse("123456").success).toBe(false);
    expect(phoneSchema.safeParse("1234567").success).toBe(false);
    expect(phoneSchema.safeParse("+1234567890123456").success).toBe(false);
    expect(phoneSchema.safeParse("not-a-phone").success).toBe(false);
    expect(phoneSchema.safeParse("+20100123").success).toBe(true);
    expect(phoneSchema.safeParse("+20 100 555 1234").success).toBe(true);

    const baseHold = {
      service: "pointToPoint",
      timing: "onDemand",
      pickupLocation: "Cairo Airport",
      dropoffLocation: "Zamalek",
      passengers: 2,
      luggage: 1,
      vehicleClassId: "executive-sedan",
      contactName: "Tarek Ali",
      contactEmail: "tarek@example.com",
      contactPhone: "not-a-phone",
    };

    expect(createBookingHoldBodySchema.safeParse(baseHold).success).toBe(false);
    expect(
      createBookingHoldBodySchema.safeParse({
        ...baseHold,
        contactPhone: "1234567",
      }).success,
    ).toBe(false);
    expect(
      createBookingHoldBodySchema.safeParse({
        ...baseHold,
        contactPhone: "+201005551234",
        passengerPhone: "abcdef",
      }).success,
    ).toBe(false);
    expect(
      createBookingHoldBodySchema.safeParse({
        ...baseHold,
        contactPhone: "+201005551234",
        passengerPhone: "+201005559999",
      }).success,
    ).toBe(true);
  });

  it("aligns fullName/contactName/passengerName bounds to 3-80 chars", () => {
    expect(
      signupBodySchema.safeParse({
        fullName: "AB",
        email: "ab@example.com",
        password: "StrongPassword123",
      }).success,
    ).toBe(false);
    expect(
      signupBodySchema.safeParse({
        fullName: "A".repeat(81),
        email: "long@example.com",
        password: "StrongPassword123",
      }).success,
    ).toBe(false);
    expect(
      signupBodySchema.safeParse({
        fullName: "Ali",
        email: "ali@example.com",
        password: "StrongPassword123",
      }).success,
    ).toBe(true);
    expect(
      signupBodySchema.safeParse({
        fullName: "A".repeat(80),
        email: "max@example.com",
        password: "StrongPassword123",
      }).success,
    ).toBe(true);

    expect(updateProfileBodySchema.safeParse({ fullName: "AB" }).success).toBe(
      false,
    );
    expect(
      updateProfileBodySchema.safeParse({ fullName: "A".repeat(81) }).success,
    ).toBe(false);
    expect(updateProfileBodySchema.safeParse({ fullName: "Ali" }).success).toBe(
      true,
    );

    expect(
      inviteCorporateMemberBodySchema.safeParse({
        email: "emp@company.example",
        fullName: "AB",
      }).success,
    ).toBe(false);
    expect(
      inviteCorporateMemberBodySchema.safeParse({
        email: "emp@company.example",
        fullName: "A".repeat(81),
      }).success,
    ).toBe(false);
    expect(
      inviteCorporateMemberBodySchema.safeParse({
        email: "emp@company.example",
        fullName: "Ali",
      }).success,
    ).toBe(true);

    const baseHold = {
      service: "pointToPoint",
      timing: "onDemand",
      pickupLocation: "Cairo Airport",
      dropoffLocation: "Zamalek",
      passengers: 2,
      luggage: 1,
      vehicleClassId: "executive-sedan",
      contactEmail: "tarek@example.com",
      contactPhone: "+201005551234",
    };
    expect(
      createBookingHoldBodySchema.safeParse({
        ...baseHold,
        contactName: "AB",
      }).success,
    ).toBe(false);
    expect(
      createBookingHoldBodySchema.safeParse({
        ...baseHold,
        contactName: "Tarek Ali",
        passengerName: "A".repeat(81),
      }).success,
    ).toBe(false);
  });

  it("accepts valid dynamic lowercase hyphenated package slugs and rejects malformed ones", () => {
    const baseHold = {
      service: "pointToPoint",
      timing: "onDemand",
      pickupLocation: "Cairo Airport",
      dropoffLocation: "Zamalek",
      passengers: 2,
      luggage: 1,
      vehicleClassId: "executive-sedan",
      contactName: "Tarek Ali",
      contactEmail: "tarek@example.com",
      contactPhone: "+201005551234",
    };

    expect(
      createBookingHoldBodySchema.safeParse({
        ...baseHold,
        packageId: "pyramids",
      }).success,
    ).toBe(true);
    expect(
      createBookingHoldBodySchema.safeParse({
        ...baseHold,
        packageId: "new-alamein-vip",
      }).success,
    ).toBe(true);
    expect(
      createBookingHoldBodySchema.safeParse({
        ...baseHold,
        packageId: "Bad_Slug!",
      }).success,
    ).toBe(false);
    expect(
      createBookingHoldBodySchema.safeParse({
        ...baseHold,
        packageId: "-leading-hyphen",
      }).success,
    ).toBe(false);
    expect(
      createBookingHoldBodySchema.safeParse({
        ...baseHold,
        packageId: "a".repeat(65),
      }).success,
    ).toBe(false);
  });
});
