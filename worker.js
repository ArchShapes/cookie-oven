/**
 * Preview-only Worker. The real bot runs in server.js because a Discord Gateway
 * connection needs a long-lived process. This Worker serves the same dashboard
 * and injects window.__PREVIEW__ so the browser uses an in-memory demo adapter.
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      return Response.json(
        {
          error: "This is the interface preview. Run the bundled Node runner to use the live bot.",
        },
        { status: 503 },
      );
    }

    const assetResponse = await env.ASSETS.fetch(request);
    const contentType = assetResponse.headers.get("content-type") ?? "";
    if (!contentType.includes("text/html")) {
      return assetResponse;
    }

    const html = await assetResponse.text();
    const injected = html.replace(
      "<head>",
      '<head>\n    <script>window.__PREVIEW__ = true;</script>',
    );

    const headers = new Headers(assetResponse.headers);
    headers.delete("content-length");
    headers.set("cache-control", "no-cache");
    return new Response(injected, {
      status: assetResponse.status,
      headers,
    });
  },
};
