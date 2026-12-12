import { TransportService } from "../../bindings/github.com/yunzck8s/navis/internal/desktop/bindings";

let plane: ReturnType<typeof TransportService.DataPlane> | null = null;

/**
 * Opens an authenticated binary WebSocket on the local data plane.
 * The endpoint and session token come from the private Wails binding.
 */
export async function openStream(path: string, params: Record<string, string> = {}): Promise<WebSocket> {
  plane ??= TransportService.DataPlane();
  const { baseUrl, token } = await plane;
  const query = new URLSearchParams({ ...params, token });
  const ws = new WebSocket(`${baseUrl}${path}?${query}`);
  ws.binaryType = "arraybuffer";
  return ws;
}
