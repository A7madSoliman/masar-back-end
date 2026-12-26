export type AppErrorKind = "fail" | "error";

export interface AppErrorOptions {
  statusCode: number;
  code: string;
  message: string;
  jsendStatus?: AppErrorKind;
  fields?: Record<string, string[] | undefined>;
}

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly jsendStatus: AppErrorKind;
  public readonly fields?: Record<string, string[] | undefined>;
  public readonly isOperational = true;

  constructor(options: AppErrorOptions) {
    super(options.message);
    this.name = "AppError";
    this.statusCode = options.statusCode;
    this.code = options.code;
    this.jsendStatus =
      options.jsendStatus ?? (options.statusCode >= 500 ? "error" : "fail");
    this.fields = options.fields;
    Error.captureStackTrace?.(this, AppError);
  }
}
