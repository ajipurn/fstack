import { expect, it } from "vitest";
import dockerfile from "../../Dockerfile?raw";
import nginx from "../../nginx.conf?raw";

// The API's login throttle counts failures per client address, which it takes from nginx.
it("tells the API the address nginx sees, never one the client sent", () => {
  const proxied = nginx.match(/^\s*proxy_pass /gm) ?? [];
  const named = [...nginx.matchAll(/^\s*proxy_set_header X-Forwarded-For (.+);$/gm)].map((match) => match[1]);
  expect(proxied.length).toBeGreaterThan(0);
  expect(named).toEqual(proxied.map(() => "$remote_addr"));
});

it("sends the access key only to an HTTPS API that proves its name", () => {
  expect([...nginx.matchAll(/^\s*proxy_ssl_verify (\w+);$/gm)].map((match) => match[1])).toEqual(["on"]);
  expect(nginx).toMatch(/^\s*proxy_ssl_server_name on;$/m);
});

// A name the filter lacks stays in the config as it is, and nginx doesn't start.
it("names only variables that the image fills in", () => {
  const filter = new RegExp(/NGINX_ENVSUBST_FILTER='(.+)'/.exec(dockerfile)?.[1] ?? "^$");
  const named = [...nginx.matchAll(/\$\{(\w+)\}/g)].map((match) => match[1]);
  expect(named).toContain("API_URL");
  expect(named.filter((name) => !filter.test(name))).toEqual([]);
});
