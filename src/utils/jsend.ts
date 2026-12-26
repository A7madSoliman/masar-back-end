export interface JSendSuccess<T> {
  status: "success";
  data: T;
}

export interface JSendFailData {
  message: string;
  code: string;
  fields?: Record<string, string[] | undefined>;
}

export interface JSendFail<T extends JSendFailData = JSendFailData> {
  status: "fail";
  data: T;
}

export interface JSendError {
  status: "error";
  message: string;
  code?: string;
  stack?: string;
}

export type JSendResponse<T> = JSendSuccess<T> | JSendFail | JSendError;

export function jsendSuccess<T>(data: T): JSendSuccess<T> {
  return {
    status: "success",
    data,
  };
}

export function jsendFail<T extends JSendFailData>(data: T): JSendFail<T> {
  return {
    status: "fail",
    data,
  };
}

export function jsendError(
  message: string,
  options?: { code?: string; stack?: string },
): JSendError {
  const payload: JSendError = {
    status: "error",
    message,
  };
  if (options?.code !== undefined) {
    payload.code = options.code;
  }
  if (options?.stack !== undefined) {
    payload.stack = options.stack;
  }
  return payload;
}
