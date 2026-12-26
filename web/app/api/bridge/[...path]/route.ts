import { NextRequest, NextResponse } from "next/server";

const ALLOWED_PATHS = new Set([
  "health",
  "list_devices",
  "connect_device",
  "connect_remote_ip",
  "update_location",
  "set_location",
  "stop_location",
  "stop_tunnel",
]);

function isBlockedHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    h === "localhost" ||
    h === "0.0.0.0" ||
    h === "::1" ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h === "metadata.google.internal"
  ) {
    return true;
  }
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
  }
  if (h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80:")) {
    return true;
  }
  return false;
}

function resolveBridgeBase(req: NextRequest): { url: string | null; error?: string } {
  const isVercel = process.env.VERCEL === "1";
  const headerUrl = req.headers.get("x-bridge-url")?.trim();
  const envUrl = process.env.GEOPORT_FLASK_URL?.trim();

  if (headerUrl) {
    let parsed: URL;
    try {
      parsed = new URL(headerUrl);
    } catch {
      return { url: null, error: "Invalid Remote Bridge URL." };
    }
    const isLocalHost =
      parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
    if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && !isVercel && isLocalHost)) {
      return { url: null, error: "Remote Bridge URL must use https://." };
    }
    if (isVercel && isBlockedHostname(parsed.hostname)) {
      return {
        url: null,
        error: "Remote Bridge URL must be a public HTTPS address (not localhost or private IP).",
      };
    }
    return { url: parsed.origin + parsed.pathname.replace(/\/+$/, "") };
  }

  if (envUrl) {
    return { url: envUrl.replace(/\/+$/, "") };
  }

  if (!isVercel) {
    return { url: "http://127.0.0.1:54321" };
  }

  return {
    url: null,
    error:
      "No Remote Bridge configured. Switch to 'Over Internet' and enter your HTTPS Bridge URL + Access Token (from ./start-remote.sh).",
  };
}

async function handleProxy(
  req: NextRequest,
  context: { params: Promise<{ path: string[] }> }
) {
  const { path } = await context.params;
  const endpoint = path.join("/");
  if (!ALLOWED_PATHS.has(endpoint)) {
    return NextResponse.json({ error: "Endpoint not allowed" }, { status: 403 });
  }

  const { url: baseUrl, error } = resolveBridgeBase(req);
  if (!baseUrl) {
    return NextResponse.json({ error }, { status: 400 });
  }

  const token =
    req.headers.get("x-bridge-token")?.trim() ||
    process.env.GEOPORT_API_TOKEN?.trim() ||
    "";

  const headers: Record<string, string> = {};
  const contentType = req.headers.get("content-type");
  if (contentType) headers["content-type"] = contentType;
  if (token) headers["authorization"] = `Bearer ${token}`;

  const targetUrl = `${baseUrl}/${endpoint}${req.nextUrl.search}`;

  try {
    const body =
      req.method === "GET" || req.method === "HEAD" ? undefined : await req.text();
    const upstream = await fetch(targetUrl, {
      method: req.method,
      headers,
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(90_000),
    });

    const respText = await upstream.text();
    const respContentType =
      upstream.headers.get("content-type") || "application/json";

    return new NextResponse(respText, {
      status: upstream.status,
      headers: { "content-type": respContentType },
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Could not reach GeoPort bridge";
    return NextResponse.json(
      { error: `Bridge unreachable (${message})` },
      { status: 502 }
    );
  }
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ path: string[] }> }
) {
  return handleProxy(req, context);
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ path: string[] }> }
) {
  return handleProxy(req, context);
}
