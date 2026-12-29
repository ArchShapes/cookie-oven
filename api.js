export class ApiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function request(path, options = {}) {
  let response;
  try {
    response = await fetch(path, {
      ...options,
      headers: {
        Accept: "application/json",
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(options.headers ?? {}),
      },
    });
  } catch {
    throw new ApiError("The runner is not responding. Check that the Node app is still running.", 0);
  }

  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (!response.ok) {
    throw new ApiError(body?.error || `The runner returned an error (${response.status}).`, response.status);
  }
  return body;
}

function createRealApi() {
  return {
    status: () => request("/api/status"),
    startBot: (token) =>
      request("/api/bot/start", {
        method: "POST",
        body: JSON.stringify({ token }),
      }),
    stopBot: () => request("/api/bot/stop", { method: "POST" }),
    getConfig: (guildId) =>
      request(`/api/guilds/${encodeURIComponent(guildId)}/config`),
    saveConfig: (guildId, config) =>
      request(`/api/guilds/${encodeURIComponent(guildId)}/config`, {
        method: "PUT",
        body: JSON.stringify(config),
      }),
  };
}

export async function createApi() {
  if (window.__PREVIEW__) {
    const { createDemoApi } = await import("./demo-api.js");
    return createDemoApi();
  }
  return createRealApi();
}
