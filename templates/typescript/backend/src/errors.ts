export type ErrorStatus = 400 | 401 | 403 | 404 | 408 | 409 | 422 | 429 | 499 | 500 | 502 | 503 | 504;

/** A failure whose message is safe to show: routes answer `{ detail }` with its status. */
export class ApiError extends Error {
  constructor(readonly status: ErrorStatus, detail: string) {
    super(detail);
  }
}

export const notFound = (detail: string) => new ApiError(404, detail);
export const conflict = (detail: string) => new ApiError(409, detail);
export const unprocessable = (detail: string) => new ApiError(422, detail);
