import { describe, expect, it } from "vitest";
import { updateProfileBodySchema } from "../src/validators/account.validator.js";
import {
  fullNameSchema,
  phoneSchema,
  signupBodySchema,
  strongPasswordSchema,
} from "../src/validators/auth.validator.js";
import {
  bookingRevalidateBodySchema,
  bookingSearchBodySchema,
  createBookingHoldBodySchema,
} from "../src/validators/booking.validator.js";
import { inviteCorporateMemberBodySchema } from "../src/validators/corporate.validator.js";
import { createInquiryBodySchema } from "../src/validators/inquiry.validator.js";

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

  it("normalizes and enforces the shared person-name allowlist across write schemas", () => {
    const validNames = [
      "Ali Hassan",
      "علي حسن",
      "Élodie Lefèvre",
      "Jean-Marc Dubois",
      "O’Connor",
      "Nour El-Din",
    ];
    const invalidNames = [
      "<script>alert(1)</script>",
      "Ali123",
      "Ali_Hassan",
      "Ali😀",
      "Ali\tHassan",
      "Ali\nHassan",
      "'Ali",
      "Ali'",
      "Ali--Hassan",
      "Ali- Hassan",
    ];

    for (const fullName of validNames) {
      expect(fullNameSchema.safeParse(fullName).success, fullName).toBe(true);
    }
    for (const fullName of invalidNames) {
      expect(fullNameSchema.safeParse(fullName).success, fullName).toBe(false);
    }

    const decomposedName = fullNameSchema.safeParse("E\u0301lodie");
    expect(decomposedName.success).toBe(true);
    expect(decompressedNameData(decomposedName)).toBe("Élodie");

    const signupBase = {
      email: "person@example.com",
      password: "StrongPassword123",
    };
    expect(
      signupBodySchema.safeParse({
        ...signupBase,
        fullName: "Nadia <script>alert(1)</script>",
      }).success,
    ).toBe(false);
    expect(
      updateProfileBodySchema.safeParse({ fullName: "Ali123" }).success,
    ).toBe(false);
    expect(
      inviteCorporateMemberBodySchema.safeParse({
        email: "emp@company.example",
        fullName: "Ali123",
      }).success,
    ).toBe(false);

    const holdBase = {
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
        ...holdBase,
        contactName: "Tarek <script>alert(1)</script>",
      }).success,
    ).toBe(false);
    expect(
      createBookingHoldBodySchema.safeParse({
        ...holdBase,
        contactName: "Tarek Ali",
        passengerName: "Nadia123",
      }).success,
    ).toBe(false);

    const inquiryBase = {
      email: "person@example.com",
      phone: "+201005551234",
      message: "Please contact me about this executive itinerary.",
    };
    expect(
      createInquiryBodySchema.safeParse({
        ...inquiryBase,
        fullName: "Nadia <script>alert(1)</script>",
      }).success,
    ).toBe(false);
    expect(
      createInquiryBodySchema.safeParse({
        ...inquiryBase,
        fullName: "Jean-Marc Dubois",
      }).success,
    ).toBe(true);
  });

  it("rejects immutable profile email and other unknown profile fields", () => {
    const emailResult = updateProfileBodySchema.safeParse({
      email: "changed@example.com",
    });
    expect(emailResult.success).toBe(false);
    expect(safeParseIssueMessages(emailResult, "email")).toContain(
      "Email address cannot be changed",
    );

    const sameEmailResult = updateProfileBodySchema.safeParse({
      email: "current@example.com",
    });
    expect(sameEmailResult.success).toBe(false);
    expect(safeParseIssueMessages(sameEmailResult, "email")).toContain(
      "Email address cannot be changed",
    );

    const unknownFieldResult = updateProfileBodySchema.safeParse({
      role: "admin",
    });
    expect(unknownFieldResult.success).toBe(false);
    if (!unknownFieldResult.success) {
      expect(
        unknownFieldResult.error.issues.map((issue) => issue.message).join(" "),
      ).toContain("role");
    }

    expect(updateProfileBodySchema.safeParse({ fullName: "Ali" }).success).toBe(
      true,
    );
  });

  it("rejects identical point-to-point pickup and dropoff locations", () => {
    const baseTrip = {
      service: "pointToPoint",
      timing: "onDemand",
      pickupLocation: "Cairo Airport",
      dropoffLocation: "  cairo   airport ",
      passengers: 2,
      luggage: 1,
    };

    const searchResult = bookingSearchBodySchema.safeParse(baseTrip);
    expect(searchResult.success).toBe(false);
    expect(safeParseIssueMessages(searchResult, "dropoffLocation")).toContain(
      "Pickup and dropoff locations must be different",
    );

    const revalidateResult = bookingRevalidateBodySchema.safeParse({
      ...baseTrip,
      vehicleClassId: "executive-sedan",
    });
    expect(revalidateResult.success).toBe(false);
    expect(
      safeParseIssueMessages(revalidateResult, "dropoffLocation"),
    ).toContain("Pickup and dropoff locations must be different");

    const holdResult = createBookingHoldBodySchema.safeParse({
      ...baseTrip,
      vehicleClassId: "executive-sedan",
      contactName: "Tarek Ali",
      contactEmail: "tarek@example.com",
      contactPhone: "+201005551234",
    });
    expect(holdResult.success).toBe(false);
    expect(safeParseIssueMessages(holdResult, "dropoffLocation")).toContain(
      "Pickup and dropoff locations must be different",
    );

    const hourlyResult = bookingSearchBodySchema.safeParse({
      ...baseTrip,
      service: "hourly",
      hours: 2,
    });
    expect(hourlyResult.success).toBe(true);
  });
});

type SafeParseResult<T> =
  | { success: true; data: T }
  | {
      success: false;
      error: { issues: Array<{ path: PropertyKey[]; message: string }> };
    };

function decompressedNameData(
  result: ReturnType<typeof fullNameSchema.safeParse>,
): string {
  if (!result.success) {
    throw new Error("Expected the normalized name parse to succeed");
  }
  return result.data;
}

function safeParseIssueMessages<T>(
  result: SafeParseResult<T>,
  field: string,
): string[] {
  if (result.success) {
    return [];
  }
  return result.error.issues
    .filter((issue) => issue.path[0] === field)
    .map((issue) => issue.message);
}
