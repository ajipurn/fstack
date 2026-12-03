export class ApiError extends Error {
  constructor(readonly status: 400 | 401 | 403 | 404 | 408 | 429 | 500 | 502 | 503 | 504, detail: string) {
    super(detail);
  }
}
