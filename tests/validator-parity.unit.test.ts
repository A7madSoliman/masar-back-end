import { describe, expect, it } from "vitest";
import { updateProfileBodySchema } from "../src/validators/account.validator.js";
import {
  isValidPersonName,
  sanitizeThirdPartyPersonName,
} from "../src/utils/person-name.js";
import {
  fullNameSchema,
  phoneSchema,
  signupBodySchema,
  strongPasswordSchema,
} from "../src/validators/auth.validator.js";
import {
  bookingCheckoutBodySchema,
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
    expect(phoneSchema.safeParse("01000000000").success).toBe(true);
    expect(phoneSchema.parse("01000000000")).toBe("01000000000");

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
      "محمد عبد الرحمن",
      "عَلِي حَسَن",
      "Élodie Lefèvre",
      "Tarek El-Masry",
      "Salma El-Sayed",
      "Jean-Marc Dubois",
      "O’Connor",
      "D'Artagnan",
      "Nour El-Din",
    ];
    const invalidNames = [
      "<script>alert(1)</script>",
      "Ali123",
      "Ali_Hassan",
      "Ali😀",
      "Ali\tHassan",
      "Ali\nHassan",
      "Ali\u00A0Hassan",
      "Ali  Hassan",
      "Иван Петров",
      "王小明",
      "Γιώργος Νικολάου",
      "'Ali",
      "Ali'",
      "-Ali",
      "Ali-",
      "’Ali",
      "Ali’",
      "Ali--Hassan",
      "Ali''Hassan",
      "Ali- Hassan",
      "Ali - Hassan",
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

  it("restricts person names to standard Arabic/Latin BMP letters and Arabic/Latin combining marks", () => {
    const rejectedNames = [
      "Ａli Hassan", // Fullwidth Latin
      "𞸀𞸁𞸂", // Arabic Mathematical Alphabetic Symbols
      "ﭐﭑﭒ", // Arabic Presentation Forms
      "Aʰi", // Modifier letter
      "ªbc", // Feminine ordinal indicator
      "AliºHassan", // Masculine ordinal indicator
      "Ali×Hassan", // Multiplication sign lookalike
      "Ali÷Hassan", // Division sign lookalike
      "aिल", // Devanagari combining mark U+093F
      "Aliְְְ", // Hebrew combining mark U+05B0
      "٠١٢٣", // Arabic-Indic digits
      "Ali٠١",
      "۰۱۲", // Extended Arabic-Indic digits
      "أحـمد", // Tatweel
      "Ali،Hassan", // Arabic comma
      "Ali؛Hassan", // Arabic semicolon
      "Ali؟Hassan", // Arabic question mark
      "\u0301Ali", // Leading combining acute accent
      "\u064Eلي", // Leading Arabic fatha
    ];

    for (const fullName of rejectedNames) {
      expect(fullNameSchema.safeParse(fullName).success, fullName).toBe(false);
      expect(isValidPersonName(fullName), fullName).toBe(false);
    }

    const validNames = [
      "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
      "abcdefghijklmnopqrstuvwxyz",
      "ÉÈÊËÀÂÄÇÎÏÔÖÙÛÜŸŒÆ",
      "éèêëàâäçîïôöùûüÿœæ",
      "ءآأؤإئةابتثجحخدذرزسشصضطظعغفقكلمنهوىي",
      "أَحْمَد",
      "Tarek El-Masry",
      "Salma El-Sayed",
      "Nour El-Din",
      "Jean-Marc Dubois",
      "Élodie Lefèvre",
      "O’Connor",
      "D'Artagnan",
    ];

    for (const fullName of validNames) {
      expect(fullNameSchema.safeParse(fullName).success, fullName).toBe(true);
    }

    const decomposedFrench = fullNameSchema.safeParse("e\u0301lodie Lefèvre");
    expect(decomposedFrench.success).toBe(true);
    expect(decompressedNameData(decomposedFrench)).toBe("élodie Lefèvre");
  });

  it("sanitizes astral/ZWJ emoji safely at the 80-unit boundary without lone surrogates", () => {
    const astralEmoji = "😀";
    const zwjFamily = "👨\u200D👩\u200D👧\u200D👦";
    const boundaryInputs = [
      `${"A".repeat(79)}${astralEmoji}`,
      `${"A".repeat(78)}${astralEmoji}\u200D${"B".repeat(10)}`,
      `${"A".repeat(78)}${astralEmoji}BC`,
      `${"A".repeat(78)}${zwjFamily}B`,
      `${zwjFamily}Ali Hassan${astralEmoji.repeat(20)}`,
    ];

    for (const input of boundaryInputs) {
      const sanitized = sanitizeThirdPartyPersonName(
        input,
        "fallback@example.com",
      );
      expect(sanitized.length, input).toBeGreaterThanOrEqual(3);
      expect(sanitized.length, input).toBeLessThanOrEqual(80);
      expect(sanitized, input).not.toMatch(/[\uD800-\uDFFF]/u);
      expect(sanitized, input).not.toContain("\u200D");
      expect(isValidPersonName(sanitized), input).toBe(true);
    }

    expect(
      sanitizeThirdPartyPersonName(`${"A".repeat(79)}${astralEmoji}`),
    ).toBe("A".repeat(79));
    expect(
      sanitizeThirdPartyPersonName(
        `${"A".repeat(78)}${astralEmoji}\u200D${"B".repeat(10)}`,
      ),
    ).toBe(`${"A".repeat(78)}BB`);
    expect(
      sanitizeThirdPartyPersonName(`${"A".repeat(78)}${astralEmoji}BC`),
    ).toBe(`${"A".repeat(78)}BC`);
    expect(
      sanitizeThirdPartyPersonName(
        `${zwjFamily}Ali Hassan${astralEmoji.repeat(20)}`,
      ),
    ).toBe("Ali Hassan");
  });

  it("sanitizes third-party person names deterministically", () => {
    expect(sanitizeThirdPartyPersonName("  E\u0301lodie   Lefèvre  ")).toBe(
      "Élodie Lefèvre",
    );
    expect(sanitizeThirdPartyPersonName("Ali123 Hassan 😀")).toBe("Ali Hassan");
    expect(sanitizeThirdPartyPersonName("-Ali--Hassan-")).toBe("Ali-Hassan");
    expect(sanitizeThirdPartyPersonName("O’Connor")).toBe("O’Connor");

    const truncated = sanitizeThirdPartyPersonName(`${"A".repeat(79)}-Hassan`);
    expect(truncated).toHaveLength(79);
    expect(truncated).toBe("A".repeat(79));
    expect(isValidPersonName(truncated)).toBe(true);

    expect(
      sanitizeThirdPartyPersonName("!!!", "ahmed.hassan@example.com"),
    ).toBe("ahmedhassan");
    expect(sanitizeThirdPartyPersonName("", "a1@example.com")).toBe(
      "MASAR User",
    );
    expect(sanitizeThirdPartyPersonName("Иван", "12@example.com")).toBe(
      "MASAR User",
    );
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

  it("requires a strict 4-digit paymentMethod.last4 whenever paymentMethod is supplied", () => {
    const baseCheckout = {
      holdId: "00000000-0000-4000-8000-000000000001",
    };

    // Backward-compatible cardless checkout remains valid.
    expect(bookingCheckoutBodySchema.safeParse(baseCheckout).success).toBe(
      true,
    );

    const validWithBrand = bookingCheckoutBodySchema.safeParse({
      ...baseCheckout,
      paymentMethod: { type: "card", brand: "mastercard", last4: "5555" },
    });
    expect(validWithBrand.success).toBe(true);
    if (validWithBrand.success) {
      expect(validWithBrand.data.paymentMethod?.last4).toBe("5555");
    }

    const trimmedValid = bookingCheckoutBodySchema.safeParse({
      ...baseCheckout,
      paymentMethod: { type: "card", last4: " 9876 " },
    });
    expect(trimmedValid.success).toBe(true);
    if (trimmedValid.success) {
      expect(trimmedValid.data.paymentMethod?.last4).toBe("9876");
    }

    const invalidLast4Values = ["12ab", "12", "12345", "", "   "];
    for (const last4 of invalidLast4Values) {
      const result = bookingCheckoutBodySchema.safeParse({
        ...baseCheckout,
        paymentMethod: { type: "card", brand: "visa", last4 },
      });
      expect(result.success, `last4=${JSON.stringify(last4)}`).toBe(false);
      if (!result.success) {
        const issue = result.error.issues.find(
          (item) => item.path.join(".") === "paymentMethod.last4",
        );
        expect(issue?.message).toBe("last4 must be exactly 4 digits");
      }
    }

    const missingLast4 = bookingCheckoutBodySchema.safeParse({
      ...baseCheckout,
      paymentMethod: { type: "card", brand: "visa" },
    });
    expect(missingLast4.success).toBe(false);
    if (!missingLast4.success) {
      expect(
        missingLast4.error.issues.some(
          (item) => item.path.join(".") === "paymentMethod.last4",
        ),
      ).toBe(true);
    }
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
