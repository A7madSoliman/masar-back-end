import { prisma } from "../../config/prisma.js";
import { AppError } from "../../utils/app-error.js";
import {
  createDemoAccountRestrictedError,
  isProtectedDemoEmail,
} from "../../utils/demo-account.js";
import { UUID_REGEX } from "../../validators/account.validator.js";
import {
  mapPersonalBookingDetailDto,
  PERSONAL_BOOKING_DETAIL_SELECT,
  type PersonalBookingDetailDto,
} from "./account-bookings-receipts.service.js";

export interface BookingCancellationCallOptions {
  protectedDemoEmails?: ReadonlySet<string>;
}

export interface AccountBookingCancellationOptions {
  protectedDemoEmails?: ReadonlySet<string>;
  now?: () => Date;
}

function createBookingNotFoundError(): AppError {
  return new AppError({
    statusCode: 404,
    code: "BOOKING_NOT_FOUND",
    message: "Booking was not found",
  });
}

export function createAccountBookingCancellationActions(
  options: AccountBookingCancellationOptions = {},
) {
  const defaultProtectedDemoEmails =
    options.protectedDemoEmails ?? new Set<string>();
  const getNow = options.now ?? (() => new Date());

  async function cancelBooking(
    userId: string,
    referenceOrId: string,
    callOptions: BookingCancellationCallOptions = {},
  ): Promise<{ booking: PersonalBookingDetailDto }> {
    const protectedDemoEmails =
      callOptions.protectedDemoEmails ?? defaultProtectedDemoEmails;

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true },
    });

    if (!user) {
      throw new AppError({
        statusCode: 401,
        code: "UNAUTHORIZED",
        message: "Authentication required",
      });
    }

    if (isProtectedDemoEmail(user.email, protectedDemoEmails)) {
      throw createDemoAccountRestrictedError(
        "Booking cancellations are disabled for the shared portfolio demo account",
      );
    }

    const isUuid = UUID_REGEX.test(referenceOrId);

    return prisma.$transaction(async (tx) => {
      const lockedRows = isUuid
        ? await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM trips
            WHERE id = ${referenceOrId}::uuid
              AND user_id = ${userId}::uuid
              AND scope = 'personal'
            FOR UPDATE
          `
        : await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM trips
            WHERE reference = ${referenceOrId}
              AND user_id = ${userId}::uuid
              AND scope = 'personal'
            FOR UPDATE
          `;

      const locked = lockedRows[0];
      if (!locked) {
        throw createBookingNotFoundError();
      }

      const current = await tx.trip.findUnique({
        where: { id: locked.id },
        select: { id: true, status: true, scheduledAt: true },
      });

      if (!current) {
        throw createBookingNotFoundError();
      }

      if (current.status === "cancelled") {
        throw new AppError({
          statusCode: 409,
          code: "TRIP_ALREADY_CANCELLED",
          message: "Booking has already been cancelled",
        });
      }

      if (current.status === "inProgress" || current.status === "completed") {
        throw new AppError({
          statusCode: 409,
          code: "TRIP_NOT_CANCELLABLE",
          message: "Only booked trips can be cancelled",
        });
      }

      if (current.scheduledAt.getTime() <= getNow().getTime()) {
        throw new AppError({
          statusCode: 409,
          code: "CANCELLATION_WINDOW_CLOSED",
          message:
            "Bookings can only be cancelled before the scheduled departure time",
        });
      }

      const updated = await tx.trip.update({
        where: { id: current.id },
        data: { status: "cancelled" },
        select: PERSONAL_BOOKING_DETAIL_SELECT,
      });

      return { booking: mapPersonalBookingDetailDto(updated) };
    });
  }

  return { cancelBooking };
}
