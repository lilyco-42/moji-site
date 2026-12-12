import spec from "./openapi.json";

const base = spec.servers[0].url;
const operation = spec.paths["/capabilities"].get;
const endpoints = {
  llms_txt: base + "/llms.txt",
  agent: base + "/.well-known/agent.json",
  openapi: base + "/openapi.json",
};
const skill = {
  id: operation.operationId,
  name: operation.summary,
  description: operation.description,
  method: "GET",
  endpoint: base + "/capabilities",
  inputSchema: {type:"object", properties:{}, additionalProperties:false},
};
const card = {
  name: spec.info.title,
  version: spec.info.version,
  description: spec.info.description,
  endpoints,
  skills: [skill],
};
const guide = [
  "# " + card.name, "", card.description, "",
  "## Public discovery",
  "- Agent Card: GET " + endpoints.agent,
  "- OpenAPI: GET " + endpoints.openapi,
  "- " + skill.name + ": GET " + skill.endpoint,
  "", skill.description, "",
].join("\n");

// Only static data. Root aliases are opt-in so a host app can retain its own discovery routes.
export function discovery(path: string, root: boolean): Response | undefined {
  const matches = (endpoint: string) => path === endpoint || (root && path === endpoint.slice(base.length));
  if (matches(endpoints.llms_txt)) return new Response(guide, {headers:{"Content-Type":"text/plain; charset=utf-8"}});
  if (matches(endpoints.agent)) return Response.json(card);
  if (matches(endpoints.openapi)) return Response.json(spec);
  if (path === skill.endpoint) return Response.json({
    service: card.name,
    version: card.version,
    operations: Object.values(spec.paths).flatMap(methods =>
      Object.values(methods).map((op: {operationId:string}) => op.operationId)
    ),
  });
}
