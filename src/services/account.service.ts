import { env } from "../config/env.js";
import type { Env } from "../config/env.js";
import { createAccountBookingCancellationActions } from "./account/account-booking-cancellation.service.js";
import { createAccountBookingsReceiptsActions } from "./account/account-bookings-receipts.service.js";
import { createAccountProfileActions } from "./account/account-profile.service.js";

export type { PaginationMetaDto } from "../utils/pagination.js";
export type {
  AccountProfileDto,
  AccountSignInMethodDto,
  PersonalBookingSummaryDto,
} from "./account/account-profile.service.js";
export type {
  PersonalBookingDetailDto,
  PersonalBookingDto,
  PersonalBookingReceiptSummaryDto,
} from "./account/account-bookings-receipts.service.js";
export type {
  IndividualReceiptDto,
  IndividualReceiptListItemDto,
  IndividualReceiptListTripSummaryDto,
  IndividualReceiptPaymentDto,
  IndividualReceiptSnapshotDto,
  IndividualReceiptTripSummaryDto,
} from "./account/account-receipt-mapper.js";

export interface AccountServiceOptions {
  nodeEnv?: Env["NODE_ENV"];
  jwtSecret?: string;
  jwtExpiresIn?: string;
  protectedDemoEmails?: ReadonlySet<string>;
}

export function createAccountService(options: AccountServiceOptions = {}) {
  const nodeEnv = options.nodeEnv ?? env.NODE_ENV;
  const jwtSecret = options.jwtSecret ?? env.JWT_SECRET;
  const jwtExpiresIn = options.jwtExpiresIn ?? env.JWT_EXPIRES_IN;
  const protectedDemoEmails =
    options.protectedDemoEmails ?? env.PROTECTED_DEMO_EMAILS;

  return {
    ...createAccountProfileActions({
      nodeEnv,
      jwtSecret,
      jwtExpiresIn,
      protectedDemoEmails,
    }),
    ...createAccountBookingsReceiptsActions(),
    ...createAccountBookingCancellationActions({ protectedDemoEmails }),
  };
}

export type AccountService = ReturnType<typeof createAccountService>;
