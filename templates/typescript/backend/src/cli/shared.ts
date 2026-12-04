/** The environment for command-line tools: they don't sign anyone in, so a missing or short
 * APP_ACCESS_KEY doesn't stop them (seed tells you to set one). */
export function toolConfig(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const key = env.APP_ACCESS_KEY?.trim() ?? "";
  return key.length >= 32 ? env : { ...env, APP_ACCESS_KEY: "-".repeat(32) };
}

export const hasAccessKey = (env: NodeJS.ProcessEnv = process.env) => (env.APP_ACCESS_KEY?.trim() ?? "").length >= 32;
