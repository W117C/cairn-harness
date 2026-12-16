export interface ApiRequest {
  path: string;
  method: "GET" | "POST";
}

export function buildEndpointUrl(base: string, req: ApiRequest): string {
  return `${base.replace(/\/+$/, "")}/${req.path.replace(/^\/+/, "")}`;
}
