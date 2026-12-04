import type { OpenAPIHono, z } from "@hono/zod-openapi";
import type { Auth, Env } from "../auth";
import type { Config } from "../config";
import * as contract from "../contracts";
import type { Database } from "../db";
import type { ProviderFetch } from "../llm/backends";

export type Api = OpenAPIHono<Env>;
/** What every route needs. `send` is the fetch used to reach providers and models.dev. */
export type Deps = { db: Database; config: Config; send: ProviderFetch };
export type Register = (app: Api, deps: Deps, auth: Auth) => void;

export const json = <S extends z.ZodType>(schema: S) => ({ "application/json": { schema } });
export const ok = <S extends z.ZodType>(schema: S, description = "Success") => ({ description, content: json(schema) });
export const invalid = contract.errorResponse;
export const protectedErrors = { 401: invalid, 403: invalid };
export const readSecurity: Record<string, string[]>[] = [{ Bearer: [] }, { SessionCookie: [] }];
export const writeSecurity: Record<string, string[]>[] = [{ Bearer: [] }, { SessionCookie: [], Csrf: [] }];
