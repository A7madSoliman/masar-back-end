import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  changePasswordBodySchema,
  updateProfileBodySchema,
} from "../src/validators/account.validator.js";
import {
  forgotPasswordBodySchema,
  googleAuthBodySchema,
  loginBodySchema,
  resetPasswordBodySchema,
  signupBodySchema,
  verifyEmailBodySchema,
} from "../src/validators/auth.validator.js";
import {
  bookingCheckoutBodySchema,
  bookingRevalidateBodySchema,
  bookingSearchBodySchema,
  createBookingHoldBodySchema,
} from "../src/validators/booking.validator.js";
import {
  acceptCorporateInviteBodySchema,
  changeMemberRoleBodySchema,
  inviteCorporateMemberBodySchema,
} from "../src/validators/corporate.validator.js";
import { createInquiryBodySchema } from "../src/validators/inquiry.validator.js";

interface PostmanHeader {
  key: string;
  value: string;
  disabled?: boolean;
}

interface PostmanEvent {
  listen: "prerequest" | "test";
  script?: {
    type?: string;
    exec?: string[];
  };
}

interface PostmanRequestItem {
  name: string;
  event?: PostmanEvent[];
  request: {
    method: string;
    header?: PostmanHeader[];
    body?: {
      mode?: string;
      raw?: string;
    };
    url: {
      raw: string;
      host?: string[];
      path?: string[];
    };
  };
}

interface PostmanFolderItem {
  name: string;
  description?: string;
  item: PostmanRequestItem[];
}

interface PostmanCollection {
  info: {
    name: string;
    description?: string;
    schema: string;
  };
  item: PostmanFolderItem[];
}

interface PostmanEnvironment {
  id: string;
  name: string;
  values: Array<{
    key: string;
    value: string;
    type?: string;
    enabled: boolean;
  }>;
  _postman_variable_scope: string;
}

const POSTMAN_DIR = path.resolve(process.cwd(), "docs", "postman");
const COLLECTION_PATH = path.join(
  POSTMAN_DIR,
  "masar-api.postman_collection.json",
);
const LOCAL_ENV_PATH = path.join(
  POSTMAN_DIR,
  "masar-local.postman_environment.json",
);
const PROD_ENV_PATH = path.join(
  POSTMAN_DIR,
  "masar-production.postman_environment.json",
);

function readJson<T>(filePath: string): { raw: string; parsed: T } {
  const raw = fs.readFileSync(filePath, "utf8");
  return { raw, parsed: JSON.parse(raw) as T };
}

function normalizePathFromUrl(rawUrl: string): string {
  const withoutBase = rawUrl.replace(/^\{\{baseUrl\}\}/, "");
  const [pathname = ""] = withoutBase.split("?");
  return pathname.replace(/\{\{[^}]+\}\}/g, ":param");
}

function substituteTestVariables(rawBody: string): string {
  const replacements: Record<string, string> = {
    seedEmail: "layla.mansour@nukhba.example",
    seedPassword: "ExampleSeedPassword123!",
    otpCode: "123456",
    holdId: "11111111-1111-4111-8111-111111111111",
    inviteToken: "a".repeat(64),
  };

  return rawBody.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => {
    return replacements[key] ?? "placeholder";
  });
}

describe("MASAR Postman collection & environment artifacts", () => {
  const { raw: collectionRaw, parsed: collection } =
    readJson<PostmanCollection>(COLLECTION_PATH);
  const { parsed: localEnv } = readJson<PostmanEnvironment>(LOCAL_ENV_PATH);
  const { parsed: prodEnv } = readJson<PostmanEnvironment>(PROD_ENV_PATH);

  const allRequests = collection.item.flatMap((folder) => folder.item);

  it("parses cleanly as valid Postman v2.1.0 collection and environment schemas", () => {
    expect(collection.info.schema).toBe(
      "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
    );
    expect(collection.info.name).toContain("MASAR");
    expect(collection.info.description).toMatch(/masar_session/i);
    expect(collection.item).toHaveLength(6);

    for (const envFile of [localEnv, prodEnv]) {
      expect(envFile._postman_variable_scope).toBe("environment");
      expect(envFile.id).toBeTruthy();
      expect(envFile.name).toBeTruthy();
      expect(Array.isArray(envFile.values)).toBe(true);
    }
  });

  it("uses {{baseUrl}} on every request and contains zero hardcoded hosts or secrets", () => {
    expect(collectionRaw).not.toMatch(/localhost|127\.0\.0\.1|onrender\.com/i);
    expect(collectionRaw).not.toMatch(/masardev123!|sk_live_|ghp_/i);

    for (const item of allRequests) {
      expect(item.request.url.raw.startsWith("{{baseUrl}}/")).toBe(true);
      expect(item.request.url.host).toEqual(["{{baseUrl}}"]);
    }

    const requiredEnvKeys = [
      "baseUrl",
      "seedEmail",
      "seedPassword",
      "organizationId",
      "holdId",
      "personalBookingReference",
      "personalReceiptReference",
      "corporateTripReference",
      "statementId",
      "memberId",
      "inviteToken",
      "otpCode",
    ];

    for (const envFile of [localEnv, prodEnv]) {
      const byKey = new Map(envFile.values.map((entry) => [entry.key, entry]));
      for (const key of requiredEnvKeys) {
        expect(byKey.has(key), `${envFile.name} missing ${key}`).toBe(true);
      }
      expect(byKey.has("bookingReference")).toBe(false);
      expect(byKey.has("receiptReference")).toBe(false);
      expect(byKey.get("seedPassword")?.value).toBe("");
      expect(byKey.get("inviteToken")?.value).toBe("");
      expect(byKey.get("otpCode")?.value).toBe("");
      expect(byKey.get("personalBookingReference")?.value).toBe("");
      expect(byKey.get("personalReceiptReference")?.value).toBe("");
    }

    const localByKey = new Map(localEnv.values.map((v) => [v.key, v.value]));
    expect(localByKey.get("corporateTripReference")).toBe("MSR-20261202-0001");
    expect(localByKey.get("personalBookingReference")).not.toBe(
      "MSR-20261202-0001",
    );
    expect(localByKey.get("personalReceiptReference")).not.toBe(
      "RCP-202612-0001",
    );

    const prodByKey = new Map(prodEnv.values.map((v) => [v.key, v.value]));
    expect(prodByKey.get("corporateTripReference")).toBe("");

    const localBaseUrl = localByKey.get("baseUrl");
    const prodBaseUrl = prodByKey.get("baseUrl");
    expect(localBaseUrl).toBe("http://localhost:4000");
    expect(prodBaseUrl).toMatch(/^https:\/\//);
  });

  it("covers every live endpoint group with matching HTTP methods and paths", () => {
    const represented = new Set(
      allRequests.map(
        (item) =>
          `${item.request.method.toUpperCase()} ${normalizePathFromUrl(item.request.url.raw)}`,
      ),
    );

    const expectedEndpoints = [
      // 01. Health & Readiness
      "GET /health",
      "GET /ready",
      // 02. Auth
      "POST /api/v1/auth/signup",
      "POST /api/v1/auth/verify-email",
      "POST /api/v1/auth/verify-email/resend",
      "POST /api/v1/auth/login",
      "GET /api/v1/auth/me",
      "POST /api/v1/auth/forgot-password",
      "POST /api/v1/auth/reset-password",
      "POST /api/v1/auth/google",
      "POST /api/v1/auth/logout",
      // 03. Booking (3-Stage Checkout) & Public Catalog
      "GET /api/v1/packages",
      "GET /api/v1/booking/fleet-capacity",
      "POST /api/v1/booking/search",
      "POST /api/v1/booking/revalidate",
      "POST /api/v1/booking/holds",
      "GET /api/v1/booking/holds/:param",
      "DELETE /api/v1/booking/holds/:param",
      "POST /api/v1/booking/payments",
      // 04. Personal Account
      "GET /api/v1/account/overview",
      "GET /api/v1/account/bookings",
      "GET /api/v1/account/bookings/:param",
      "POST /api/v1/account/bookings/:param/cancel",
      "GET /api/v1/account/receipts",
      "GET /api/v1/account/receipts/:param",
      "GET /api/v1/account/profile",
      "PATCH /api/v1/account/profile",
      "POST /api/v1/account/change-password",
      // 05. Corporate Portal (all 13 endpoints)
      "GET /api/v1/corporate/overview",
      "GET /api/v1/corporate/trips",
      "GET /api/v1/corporate/trips/:param",
      "GET /api/v1/corporate/statements",
      "GET /api/v1/corporate/statements/:param",
      "GET /api/v1/corporate/members",
      "POST /api/v1/corporate/members/invite",
      "POST /api/v1/corporate/members/:param/resend-invite",
      "POST /api/v1/corporate/members/:param/cancel-invite",
      "PATCH /api/v1/corporate/members/:param/role",
      "POST /api/v1/corporate/members/:param/disable",
      "POST /api/v1/corporate/members/:param/reactivate",
      "POST /api/v1/corporate/invitations/accept",
      // 06. Public Inquiries
      "POST /api/v1/inquiries",
    ];

    for (const endpoint of expectedEndpoints) {
      expect(represented.has(endpoint), `Missing endpoint: ${endpoint}`).toBe(
        true,
      );
    }

    // Two distinct inquiry examples (general Arabic + corporate English)
    const inquiryRequests = allRequests.filter(
      (item) =>
        item.request.method === "POST" &&
        normalizePathFromUrl(item.request.url.raw) === "/api/v1/inquiries",
    );
    expect(inquiryRequests).toHaveLength(2);
  });

  it("matches live Zod schemas on request bodies and configures payment Idempotency-Key script", () => {
    const schemaByRoute = new Map<string, z.ZodType>([
      ["POST /api/v1/auth/signup", signupBodySchema],
      ["POST /api/v1/auth/verify-email", verifyEmailBodySchema],
      ["POST /api/v1/auth/login", loginBodySchema],
      ["POST /api/v1/auth/forgot-password", forgotPasswordBodySchema],
      ["POST /api/v1/auth/reset-password", resetPasswordBodySchema],
      ["POST /api/v1/auth/google", googleAuthBodySchema],
      ["POST /api/v1/booking/search", bookingSearchBodySchema],
      ["POST /api/v1/booking/revalidate", bookingRevalidateBodySchema],
      ["POST /api/v1/booking/holds", createBookingHoldBodySchema],
      ["POST /api/v1/booking/payments", bookingCheckoutBodySchema],
      ["PATCH /api/v1/account/profile", updateProfileBodySchema],
      ["POST /api/v1/account/change-password", changePasswordBodySchema],
      [
        "POST /api/v1/corporate/members/invite",
        inviteCorporateMemberBodySchema,
      ],
      [
        "PATCH /api/v1/corporate/members/:param/role",
        changeMemberRoleBodySchema,
      ],
      [
        "POST /api/v1/corporate/invitations/accept",
        acceptCorporateInviteBodySchema,
      ],
      ["POST /api/v1/inquiries", createInquiryBodySchema],
    ]);

    for (const item of allRequests) {
      const routeKey = `${item.request.method.toUpperCase()} ${normalizePathFromUrl(item.request.url.raw)}`;
      const schema = schemaByRoute.get(routeKey);
      if (!schema) continue;

      const rawBody = item.request.body?.raw;
      expect(rawBody, `Expected JSON body for ${routeKey}`).toBeDefined();
      const parsedBody: unknown = JSON.parse(
        substituteTestVariables(rawBody ?? "{}"),
      );
      const result = schema.safeParse(parsedBody);
      expect(
        result.success,
        `Body for ${item.name} (${routeKey}) failed Zod validation: ${result.success ? "" : JSON.stringify(result.error.flatten())}`,
      ).toBe(true);
    }

    const paymentReq = allRequests.find(
      (item) =>
        item.request.method === "POST" &&
        normalizePathFromUrl(item.request.url.raw) ===
          "/api/v1/booking/payments",
    );
    expect(paymentReq).toBeDefined();
    expect(
      paymentReq?.request.header?.some(
        (h) => h.key.toLowerCase() === "idempotency-key" && !h.disabled,
      ),
    ).toBe(true);
    const prerequest = paymentReq?.event?.find(
      (e) => e.listen === "prerequest",
    );
    expect(prerequest?.script?.exec?.join("\n")).toContain("idempotencyKey");
  });

  it("separates personal and corporate reference variables across detail endpoints with zero cross-scope reuse", () => {
    const personalBookingDetail = allRequests.find(
      (item) => item.name === "Get Personal Booking Detail",
    );
    const personalReceiptDetail = allRequests.find(
      (item) => item.name === "Get Individual Receipt Detail",
    );
    const corporateTripDetail = allRequests.find(
      (item) => item.name === "Get Corporate Trip Detail",
    );

    expect(personalBookingDetail?.request.url.raw).toBe(
      "{{baseUrl}}/api/v1/account/bookings/{{personalBookingReference}}",
    );
    expect(personalReceiptDetail?.request.url.raw).toBe(
      "{{baseUrl}}/api/v1/account/receipts/{{personalReceiptReference}}",
    );
    expect(corporateTripDetail?.request.url.raw).toBe(
      "{{baseUrl}}/api/v1/corporate/trips/{{corporateTripReference}}",
    );

    expect(collectionRaw).not.toContain("{{bookingReference}}");
    expect(collectionRaw).not.toContain("{{receiptReference}}");
  });
});
