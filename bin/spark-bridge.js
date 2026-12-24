#!/usr/bin/env node
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline");
const { spawn, spawnSync } = require("node:child_process");

const PKG = require("../package.json");
const DATA_DIR = path.join(os.homedir(), ".spark-bridge");
const BIN_DIR = path.join(DATA_DIR, "bin");
const CONFIG_PATH = path.join(DATA_DIR, "config.json");
const STATE_PATH = path.join(DATA_DIR, "state.json");
const TUNNEL_LOG_PATH = path.join(DATA_DIR, "tunnel.log");
const SERVER_LOG_PATH = path.join(DATA_DIR, "server.log");
const DEFAULT_PORT = 4891;
const RELEASES_URL = "https://github.com/Pedro21062014/spark-bridge/releases";

// ---------- Cores & Banner ----------

function useColor() {
  return Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
}

function paint(code, text) {
  return useColor() ? `\x1b[${code}m${text}\x1b[0m` : text;
}

const c = {
  yellow: (t) => paint("1;33", t),
  cyan: (t) => paint("1;36", t),
  green: (t) => paint("1;32", t),
  red: (t) => paint("1;31", t),
  dim: (t) => paint("2", t),
  bold: (t) => paint("1", t),
};

function getBanner() {
  const bolt = [
    "      ▄▄▄▄   ",
    "    ▄█████   ",
    "  ▄█████▀    ",
    " ████████▄▄  ",
    "     ▀█████▀ ",
    "     ▄███▀   ",
    "    ▄██▀     ",
    "    ▀        ",
  ];
  return [
    "",
    `${c.yellow(bolt[0])}`,
    `${c.yellow(bolt[1])}`,
    `${c.yellow(bolt[2])} ${c.cyan("Spark Bridge CLI")} ${c.dim(`v${PKG.version}`)}`,
    `${c.yellow(bolt[3])} ${c.dim("Gerencie a conexão e configurações do seu PC")}`,
    `${c.yellow(bolt[4])}`,
    `${c.yellow(bolt[5])}`,
    `${c.yellow(bolt[6])}`,
    `${c.yellow(bolt[7])}`,
    "",
  ].join("\n");
}

// ---------- Persistência local ----------

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

function readJson(filePath, fallback = {}) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonSecure(filePath, data) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Ignora em sistemas sem permissões POSIX
  }
}

function loadConfig() {
  const raw = readJson(CONFIG_PATH, {});
  return {
    port: Number.isInteger(raw.port) && raw.port > 0 && raw.port <= 65535 ? raw.port : DEFAULT_PORT,
    provider: raw.provider === "ngrok" ? "ngrok" : "cloudflare",
    ngrok_authtoken: typeof raw.ngrok_authtoken === "string" ? raw.ngrok_authtoken : "",
    ngrok_domain: typeof raw.ngrok_domain === "string" ? raw.ngrok_domain : "",
    token: typeof raw.token === "string" ? raw.token : "",
  };
}

function saveConfig(cfg) {
  writeJsonSecure(CONFIG_PATH, cfg);
}

function loadState() {
  return readJson(STATE_PATH, {});
}

function saveState(state) {
  writeJsonSecure(STATE_PATH, state);
}

function clearState() {
  try {
    if (fs.existsSync(STATE_PATH)) fs.unlinkSync(STATE_PATH);
  } catch {
    // Ignora
  }
}

function generateToken() {
  const chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const bytes = crypto.randomBytes(32);
  let suffix = "";
  for (let i = 0; i < 32; i++) {
    suffix += chars[bytes[i] % chars.length];
  }
  return `sb_${suffix}`;
}

function maskToken(token) {
  if (!token) return "(não definido)";
  if (token.length <= 8) return "***";
  return `${token.slice(0, 5)}...${token.slice(-4)}`;
}

function isPidAlive(pid) {
  if (!pid || typeof pid !== "number") return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// ---------- Rede & Helpers ----------

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function checkHealth(baseUrl, timeoutMs = 2500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/health`, {
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    return data && data.status === "ok" ? data : { status: "ok" };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function waitForHealth(baseUrl, maxAttempts = 30, delayMs = 500) {
  for (let i = 0; i < maxAttempts; i++) {
    const info = await checkHealth(baseUrl, 2000);
    if (info) return info;
    await sleep(delayMs);
  }
  return null;
}

function commandExists(cmd, versionArg = "--version") {
  try {
    const res = spawnSync(cmd, [versionArg], { stdio: "ignore" });
    return res.status === 0;
  } catch {
    return false;
  }
}

function findDesktopApp() {
  const platform = process.platform;
  const candidates = [];

  if (platform === "linux") {
    candidates.push("spark-bridge", "/usr/bin/spark-bridge", "/usr/local/bin/spark-bridge");
  } else if (platform === "darwin") {
    candidates.push(
      "/Applications/Spark Bridge.app",
      path.join(os.homedir(), "Applications", "Spark Bridge.app")
    );
  } else if (platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const programFiles = process.env.ProgramFiles || "C:\\Program Files";
    candidates.push(
      path.join(localAppData, "Spark Bridge", "Spark Bridge.exe"),
      path.join(localAppData, "Programs", "Spark Bridge", "Spark Bridge.exe"),
      path.join(programFiles, "Spark Bridge", "Spark Bridge.exe")
    );
  }

  for (const candidate of candidates) {
    if (candidate === "spark-bridge") {
      try {
        const res = spawnSync("which", ["spark-bridge"], { encoding: "utf8" });
        const resolved = (res.stdout || "").trim();
        if (res.status === 0 && resolved) {
          // Evita chamar a própria CLI em loop
          const realResolved = fs.realpathSync(resolved);
          const realSelf = fs.realpathSync(__filename);
          if (realResolved !== realSelf) return resolved;
        }
      } catch {
        // Ignora
      }
    } else if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function launchDesktopApp(appPath) {
  if (process.platform === "darwin" && appPath.endsWith(".app")) {
    const child = spawn("open", [appPath], { detached: true, stdio: "ignore" });
    child.unref();
    return;
  }
  const child = spawn(appPath, [], { detached: true, stdio: "ignore" });
  child.unref();
}

// ---------- Binários de túnel (cloudflared / ngrok) ----------

function getCloudflaredUrl() {
  const { platform, arch } = process;
  if (platform === "win32") {
    return arch === "x64"
      ? "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe"
      : "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-386.exe";
  }
  if (platform === "darwin") {
    return arch === "arm64"
      ? "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-arm64.tgz"
      : "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-amd64.tgz";
  }
  if (platform === "linux") {
    return arch === "arm64"
      ? "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64"
      : "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64";
  }
  throw new Error(`Sistema operacional não suportado para download automático: ${platform}`);
}

function getNgrokUrl() {
  const { platform, arch } = process;
  if (platform === "win32") {
    if (arch !== "x64") throw new Error(`Arquitetura Windows não suportada para ngrok: ${arch}`);
    return "https://bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-stable-windows-amd64.zip";
  }
  if (platform === "darwin") {
    return arch === "arm64"
      ? "https://bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-stable-darwin-arm64.zip"
      : "https://bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-stable-darwin-amd64.zip";
  }
  if (platform === "linux") {
    return arch === "arm64"
      ? "https://bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-stable-linux-arm64.tgz"
      : "https://bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-stable-linux-amd64.tgz";
  }
  throw new Error(`Sistema operacional não suportado para download automático: ${platform}`);
}

async function downloadFile(url, destPath) {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) {
    throw new Error(`Falha ao baixar (${res.status}): ${url}`);
  }
  const arrayBuf = await res.arrayBuffer();
  fs.writeFileSync(destPath, Buffer.from(arrayBuf));
}

function extractArchive(archivePath, destDir) {
  if (archivePath.endsWith(".tgz") || archivePath.endsWith(".tar.gz")) {
    const res = spawnSync("tar", ["-xzf", archivePath, "-C", destDir], { stdio: "inherit" });
    if (res.status !== 0) throw new Error("Falha ao extrair arquivo .tgz (verifique se tar está instalado).");
    return;
  }
  if (archivePath.endsWith(".zip")) {
    if (process.platform === "win32") {
      const res = spawnSync(
        "powershell",
        ["-NoProfile", "-Command", `Expand-Archive -Force -Path "${archivePath}" -DestinationPath "${destDir}"`],
        { stdio: "inherit" }
      );
      if (res.status !== 0) throw new Error("Falha ao extrair arquivo .zip com PowerShell.");
    } else {
      const res = spawnSync("unzip", ["-o", archivePath, "-d", destDir], { stdio: "inherit" });
      if (res.status !== 0) throw new Error("Falha ao extrair arquivo .zip (instale unzip).");
    }
  }
}

function makeExecutable(filePath) {
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(filePath, 0o755);
    } catch {
      // Ignora
    }
  }
}

function findTunnelBinary(name) {
  const binName = process.platform === "win32" ? `${name}.exe` : name;
  const versionArg = name === "ngrok" ? "version" : "--version";
  if (commandExists(binName, versionArg)) return binName;

  const localBin = path.join(BIN_DIR, binName);
  if (fs.existsSync(localBin)) return localBin;

  return null;
}

async function ensureTunnelBinary(name) {
  const existing = findTunnelBinary(name);
  if (existing) return existing;

  ensureDir(BIN_DIR);
  const binName = process.platform === "win32" ? `${name}.exe` : name;
  const localBin = path.join(BIN_DIR, binName);
  const url = name === "ngrok" ? getNgrokUrl() : getCloudflaredUrl();

  process.stdout.write(`${c.cyan("→")} Baixando ${name} automaticamente...\n`);

  if (url.endsWith(".tgz") || url.endsWith(".zip")) {
    const ext = url.endsWith(".tgz") ? ".tgz" : ".zip";
    const archivePath = path.join(BIN_DIR, `${name}${ext}`);
    await downloadFile(url, archivePath);
    extractArchive(archivePath, BIN_DIR);
    try {
      fs.unlinkSync(archivePath);
    } catch {
      // Ignora
    }
  } else {
    await downloadFile(url, localBin);
  }

  if (!fs.existsSync(localBin)) {
    throw new Error(`Binário ${binName} não encontrado após download em ${BIN_DIR}`);
  }
  makeExecutable(localBin);
  process.stdout.write(`${c.green("✓")} ${name} pronto em ${localBin}\n`);
  return localBin;
}

// ---------- Servidor local embutido (fallback quando o app desktop não está aberto) ----------

function readTailLines(filePath, maxLines = 8) {
  try {
    if (!fs.existsSync(filePath)) return "(sem logs)";
    const content = fs.readFileSync(filePath, "utf8").trim();
    if (!content) return "(sem logs)";
    const lines = content.split(/\r?\n/).filter(Boolean);
    return lines.slice(-maxLines).join(" | ");
  } catch {
    return "(sem logs)";
  }
}

function runShellCommand(command, cwd) {
  return new Promise((resolve) => {
    const shell = process.platform === "win32" ? "cmd.exe" : "/bin/sh";
    const shellArgs = process.platform === "win32" ? ["/C", command] : ["-c", command];
    const child = spawn(shell, shellArgs, {
      cwd: cwd || process.cwd(),
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d.toString("utf8");
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString("utf8");
    });
    child.on("error", (err) => {
      resolve({ stdout, stderr: stderr + err.message, exit_code: -1 });
    });
    child.on("close", (code) => {
      resolve({ stdout, stderr, exit_code: typeof code === "number" ? code : -1 });
    });
  });
}

function openExternalUrl(targetUrl) {
  const parsed = new URL(targetUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Apenas URLs http/https são permitidas.");
  }
  if (process.platform === "win32") {
    const child = spawn("cmd.exe", ["/C", "start", "", parsed.toString()], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
  } else if (process.platform === "darwin") {
    const child = spawn("open", [parsed.toString()], { detached: true, stdio: "ignore" });
    child.unref();
  } else {
    const child = spawn("xdg-open", [parsed.toString()], { detached: true, stdio: "ignore" });
    child.unref();
  }
}

function extractRequestToken(req, urlObj) {
  const auth = String(req.headers.authorization || "");
  if (auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }
  const apiKey = req.headers["x-api-key"];
  if (typeof apiKey === "string" && apiKey.trim()) {
    return apiKey.trim();
  }
  const qToken = urlObj.searchParams.get("token");
  return qToken ? qToken.trim() : "";
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk.toString("utf8");
      if (raw.length > 5 * 1024 * 1024) {
        reject(new Error("Payload muito grande"));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("JSON inválido"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Api-Key, Mcp-Session-Id, Accept",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Expose-Headers": "Mcp-Session-Id",
    ...extraHeaders,
  });
  res.end(body);
}

const CLI_MCP_TOOLS = [
  {
    name: "terminal_exec",
    description: "Executa um comando no terminal do PC e retorna stdout, stderr e exit_code.",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "Comando a executar" },
        cwd: { type: "string", description: "Diretório de trabalho opcional" },
      },
      required: ["command"],
    },
  },
  {
    name: "open_url",
    description: "Abre uma URL http(s) no navegador padrão do PC.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "URL http(s)" },
      },
      required: ["url"],
    },
  },
  {
    name: "wait",
    description: "Aguarda N milissegundos (máx. 30000).",
    inputSchema: {
      type: "object",
      properties: {
        ms: { type: "number", description: "Tempo em ms" },
      },
      required: ["ms"],
    },
  },
];

async function runLocalServer(port, token) {
  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || "/", `http://127.0.0.1:${port}`);
    const pathname = urlObj.pathname;

    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Api-Key, Mcp-Session-Id, Accept",
        "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
        "Access-Control-Expose-Headers": "Mcp-Session-Id",
      });
      res.end();
      return;
    }

    if (req.method === "GET" && pathname === "/health") {
      sendJson(res, 200, {
        status: "ok",
        version: PKG.version,
        mode: "cli",
      });
      return;
    }

    // Verifica autenticação para rotas protegidas
    if (token) {
      const provided = extractRequestToken(req, urlObj);
      if (provided !== token) {
        sendJson(res, 401, { error: "Unauthorized: token inválido ou ausente" });
        return;
      }
    }

    try {
      if (req.method === "POST" && pathname === "/terminal/exec") {
        const body = await readJsonBody(req);
        if (!body.command || typeof body.command !== "string") {
          sendJson(res, 400, { error: "Campo 'command' obrigatório" });
          return;
        }
        const out = await runShellCommand(body.command, body.cwd);
        sendJson(res, 200, out);
        return;
      }

      if (req.method === "POST" && pathname === "/open-url") {
        const body = await readJsonBody(req);
        if (!body.url || typeof body.url !== "string") {
          sendJson(res, 400, { error: "Campo 'url' obrigatório" });
          return;
        }
        openExternalUrl(body.url);
        sendJson(res, 200, { ok: true });
        return;
      }

      if (pathname === "/mcp" || (pathname === "/" && req.method === "POST")) {
        if (req.method === "DELETE") {
          res.writeHead(204, { "Access-Control-Allow-Origin": "*" });
          res.end();
          return;
        }
        if (req.method === "GET") {
          res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            Connection: "keep-alive",
            "Access-Control-Allow-Origin": "*",
          });
          res.write(": connected\n\n");
          const keepAlive = setInterval(() => {
            res.write(": ping\n\n");
          }, 25000);
          req.on("close", () => clearInterval(keepAlive));
          return;
        }
        if (req.method === "POST") {
          const msg = await readJsonBody(req);
          const sessionId = req.headers["mcp-session-id"] || crypto.randomUUID();
          const method = msg.method || "";
          const id = msg.id;

          if (method.startsWith("notifications/")) {
            res.writeHead(202, {
              "Access-Control-Allow-Origin": "*",
              "Mcp-Session-Id": String(sessionId),
            });
            res.end();
            return;
          }

          if (method === "initialize") {
            sendJson(
              res,
              200,
              {
                jsonrpc: "2.0",
                id,
                result: {
                  protocolVersion: "2025-03-26",
                  capabilities: { tools: {} },
                  serverInfo: { name: "spark-bridge-cli", version: PKG.version },
                },
              },
              { "Mcp-Session-Id": String(sessionId) }
            );
            return;
          }

          if (method === "ping") {
            sendJson(res, 200, { jsonrpc: "2.0", id, result: {} }, { "Mcp-Session-Id": String(sessionId) });
            return;
          }

          if (method === "tools/list") {
            sendJson(
              res,
              200,
              { jsonrpc: "2.0", id, result: { tools: CLI_MCP_TOOLS } },
              { "Mcp-Session-Id": String(sessionId) }
            );
            return;
          }

          if (method === "resources/list") {
            sendJson(res, 200, { jsonrpc: "2.0", id, result: { resources: [] } });
            return;
          }

          if (method === "prompts/list") {
            sendJson(res, 200, { jsonrpc: "2.0", id, result: { prompts: [] } });
            return;
          }

          if (method === "tools/call") {
            const name = msg.params?.name;
            const args = msg.params?.arguments || {};
            if (name === "terminal_exec") {
              const out = await runShellCommand(String(args.command || ""), args.cwd);
              sendJson(res, 200, {
                jsonrpc: "2.0",
                id,
                result: {
                  content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
                  isError: out.exit_code !== 0,
                },
              });
              return;
            }
            if (name === "open_url") {
              openExternalUrl(String(args.url || ""));
              sendJson(res, 200, {
                jsonrpc: "2.0",
                id,
                result: { content: [{ type: "text", text: `URL aberta: ${args.url}` }] },
              });
              return;
            }
            if (name === "wait") {
              const ms = Math.min(Math.max(Number(args.ms) || 0, 0), 30000);
              await sleep(ms);
              sendJson(res, 200, {
                jsonrpc: "2.0",
                id,
                result: { content: [{ type: "text", text: `Aguardou ${ms}ms` }] },
              });
              return;
            }
            sendJson(res, 200, {
              jsonrpc: "2.0",
              id,
              error: { code: -32601, message: `Ferramenta desconhecida: ${name}` },
            });
            return;
          }

          sendJson(res, 200, {
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: `Método não suportado: ${method}` },
          });
          return;
        }
      }

      sendJson(res, 404, { error: `Rota não encontrada: ${pathname}` });
    } catch (err) {
      sendJson(res, 500, { error: err.message });
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });

  process.stdout.write(`Spark Bridge local server online em http://127.0.0.1:${port}\n`);

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  // Mantém o processo vivo
  await new Promise(() => {});
}

async function startLocalServerProcess(port, token) {
  ensureDir(DATA_DIR);
  const logFd = fs.openSync(SERVER_LOG_PATH, "w");
  const args = [__filename, "__server", "--port", String(port)];
  if (token) args.push("--token", token);

  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: ["ignore", logFd, logFd],
    windowsHide: true,
  });
  fs.closeSync(logFd);
  child.unref();

  const health = await waitForHealth(`http://127.0.0.1:${port}`, 20, 250);
  if (!health) {
    try {
      process.kill(child.pid);
    } catch {
      // Ignora
    }
    throw new Error(
      `Falha ao iniciar servidor local na porta ${port}. Logs: ${readTailLines(SERVER_LOG_PATH)}`
    );
  }
  return { pid: child.pid, health };
}

// ---------- Início / Parada da conexão ----------

async function startCloudflaredTunnel(binPath, port) {
  ensureDir(DATA_DIR);
  const logFd = fs.openSync(TUNNEL_LOG_PATH, "w");
  const child = spawn(binPath, ["tunnel", "--url", `http://127.0.0.1:${port}`], {
    detached: true,
    stdio: ["ignore", logFd, logFd],
    windowsHide: true,
  });
  fs.closeSync(logFd);

  let exited = null;
  child.on("exit", (code) => {
    exited = code;
  });

  const re = /https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/;
  const deadline = Date.now() + 45000;

  while (Date.now() < deadline) {
    try {
      const content = fs.readFileSync(TUNNEL_LOG_PATH, "utf8");
      const match = content.match(re);
      if (match) {
        return { child, url: match[0] };
      }
    } catch {
      // Aguarda criação do log
    }
    if (exited !== null) {
      throw new Error(`cloudflared encerrou (código ${exited}). Logs: ${readTailLines(TUNNEL_LOG_PATH)}`);
    }
    await sleep(400);
  }

  try {
    child.kill();
  } catch {
    // Ignora
  }
  throw new Error(`Tempo esgotado aguardando URL do Cloudflare Quick Tunnel (45s). Logs: ${readTailLines(TUNNEL_LOG_PATH)}`);
}

async function startNgrokTunnel(binPath, port, authtoken, domain) {
  if (!authtoken || !authtoken.trim()) {
    throw new Error(
      "Authtoken do ngrok não configurado. Use: spark-bridge tunnel ngrok --authtoken <TOKEN> [--domain <DOMINIO>]"
    );
  }

  ensureDir(DATA_DIR);
  const args = ["http", String(port), "--authtoken", authtoken.trim()];
  if (domain && domain.trim()) {
    args.push("--domain", domain.trim());
  }

  const logFd = fs.openSync(TUNNEL_LOG_PATH, "w");
  const child = spawn(binPath, args, {
    detached: true,
    stdio: ["ignore", logFd, logFd],
    windowsHide: true,
  });
  fs.closeSync(logFd);

  let exited = null;
  child.on("exit", (code) => {
    exited = code;
  });

  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (exited !== null) {
      throw new Error(`ngrok encerrou (código ${exited}). Logs: ${readTailLines(TUNNEL_LOG_PATH)}`);
    }
    try {
      const res = await fetch("http://127.0.0.1:4040/api/tunnels");
      if (res.ok) {
        const data = await res.json();
        const tunnels = Array.isArray(data.tunnels) ? data.tunnels : [];
        const httpsTunnel = tunnels.find((t) => String(t.public_url || "").startsWith("https://"));
        const chosen = httpsTunnel || tunnels[0];
        if (chosen && chosen.public_url) {
          return { child, url: String(chosen.public_url).replace(/\/+$/, "") };
        }
      }
    } catch {
      // Ainda iniciando API local do ngrok
    }
    await sleep(500);
  }

  try {
    child.kill();
  } catch {
    // Ignora
  }
  throw new Error(`Tempo esgotado aguardando URL do ngrok (30s). Logs: ${readTailLines(TUNNEL_LOG_PATH)}`);
}

function stopSavedConnection() {
  const state = loadState();
  const stopped = [];
  const errors = [];

  for (const [label, pid] of [
    ["túnel", state.tunnel_pid],
    ["servidor local", state.server_pid],
  ]) {
    if (pid && isPidAlive(pid)) {
      try {
        process.kill(pid);
        stopped.push(`${label} (PID ${pid})`);
      } catch (err) {
        errors.push(`${label}: ${err.message}`);
      }
    }
  }

  clearState();
  return { stopped, errors };
}

function buildClientConfigs(publicUrl, token) {
  const baseUrl = (publicUrl || "https://SEU-TUNEL.trycloudflare.com").replace(/\/+$/, "");
  const mcpUrl = `${baseUrl}/mcp`;
  const tok = token || "sb_SEU_TOKEN";

  return {
    claude: {
      file: "claude_desktop_config.json",
      config: {
        mcpServers: {
          "spark-bridge": {
            command: "npx",
            args: ["-y", "mcp-remote", mcpUrl, "--header", `Authorization: Bearer ${tok}`],
          },
        },
      },
    },
    cursor: {
      file: ".cursor/mcp.json",
      config: {
        mcpServers: {
          "spark-bridge": {
            url: mcpUrl,
            headers: { Authorization: `Bearer ${tok}` },
          },
        },
      },
    },
    vscode: {
      file: ".vscode/mcp.json",
      config: {
        servers: {
          "spark-bridge": {
            type: "http",
            url: mcpUrl,
            headers: { Authorization: `Bearer ${tok}` },
          },
        },
      },
    },
    gemini: {
      file: "~/.gemini/settings.json",
      config: {
        mcpServers: {
          "spark-bridge": {
            httpUrl: `${mcpUrl}?token=${tok}`,
          },
        },
      },
    },
  };
}

// ---------- Parser de argumentos ----------

function parseArgs(argv) {
  const flags = {};
  const positional = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg === "--help" || arg === "-h") flags.help = true;
    else if (arg === "--version" || arg === "-v") flags.version = true;
    else if (arg === "--json") flags.json = true;
    else if (arg === "--reveal") flags.reveal = true;
    else if (arg === "--detach" || arg === "-d") flags.detach = true;
    else if (arg === "--no-tunnel") flags.noTunnel = true;
    else if (arg === "--port" && i + 1 < argv.length) flags.port = argv[++i];
    else if (arg.startsWith("--port=")) flags.port = arg.slice(7);
    else if (arg === "--authtoken" && i + 1 < argv.length) flags.authtoken = argv[++i];
    else if (arg.startsWith("--authtoken=")) flags.authtoken = arg.slice(12);
    else if (arg === "--domain" && i + 1 < argv.length) flags.domain = argv[++i];
    else if (arg.startsWith("--domain=")) flags.domain = arg.slice(9);
    else if (arg === "--token" && i + 1 < argv.length) flags.token = argv[++i];
    else if (arg.startsWith("--token=")) flags.token = arg.slice(8);
    else if (arg.startsWith("-")) throw new Error(`Opção desconhecida: ${arg}`);
    else positional.push(arg);
  }

  return { flags, positional };
}

function getHelpText() {
  return `${getBanner()}
Uso:
  spark-bridge                         Abre o menu interativo no terminal
  spark-bridge <comando> [opções]

Comandos principais:
  start [--port N] [--no-tunnel] [-d]  Inicia a conexão (abre o app se preciso + túnel público)
  stop                                 Encerra o túnel iniciado pela CLI
  status [--json]                      Mostra status do servidor local, túnel e token

Configuração:
  tunnel show                          Mostra a configuração atual do túnel
  tunnel cloudflare                    Define Cloudflare Quick Tunnel (grátis)
  tunnel ngrok --authtoken T [--domain D]
                                       Define ngrok com domínio fixo opcional
  token show [--reveal]                Mostra o token salvo
  token set <sb_...>                   Define um token manualmente
  token new                            Gera um novo token (sb_...)
  port <numero>                        Define a porta local (padrão: ${DEFAULT_PORT})

Utilitários:
  configs [claude|cursor|vscode|gemini|all]
                                       Gera o JSON pronto para clientes MCP
  doctor                               Verifica app desktop, cloudflared, ngrok e tesseract
  open-app                             Abre o aplicativo desktop Spark Bridge
  help                                 Exibe esta ajuda

Opções globais:
  --json                               Saída em JSON (quando aplicável)
  -v, --version                        Exibe a versão da CLI
  -h, --help                           Exibe esta ajuda

Exemplos:
  spark-bridge
  spark-bridge start
  spark-bridge tunnel ngrok --authtoken SEU_TOKEN --domain meu.ngrok-free.app
  spark-bridge configs cursor
  spark-bridge stop
`;
}

// ---------- Impressão de status ----------

async function printStatus({ json = false } = {}) {
  const cfg = loadConfig();
  const state = loadState();
  const localUrl = `http://127.0.0.1:${cfg.port}`;
  const health = await checkHealth(localUrl, 1500);
  const tunnelAlive = isPidAlive(state.tunnel_pid);
  const publicUrl = tunnelAlive && state.public_url ? state.public_url : null;

  if (json) {
    process.stdout.write(
      JSON.stringify(
        {
          local_online: Boolean(health),
          local_url: localUrl,
          server_version: health?.version || null,
          provider: cfg.provider,
          ngrok_domain: cfg.ngrok_domain || null,
          tunnel_running: tunnelAlive,
          tunnel_pid: tunnelAlive ? state.tunnel_pid : null,
          public_url: publicUrl,
          token: cfg.token ? maskToken(cfg.token) : null,
          config_path: CONFIG_PATH,
        },
        null,
        2
      ) + "\n"
    );
    return;
  }

  const localBadge = health
    ? `${c.green("● Online")} ${c.dim(`(${localUrl}${health.version ? ` · v${health.version}` : ""})`)}`
    : `${c.yellow("○ Parado")} ${c.dim(`(${localUrl})`)}`;

  const tunnelLabel =
    cfg.provider === "ngrok"
      ? `ngrok${cfg.ngrok_domain ? ` (${cfg.ngrok_domain})` : ""}`
      : "cloudflare (Quick Tunnel)";

  process.stdout.write(`  Servidor local:  ${localBadge}\n`);
  process.stdout.write(`  Túnel:           ${tunnelLabel}\n`);
  if (publicUrl) {
    process.stdout.write(`  URL pública:     ${c.cyan(publicUrl)}\n`);
    if (cfg.token) {
      process.stdout.write(`  URL MCP:         ${c.cyan(`${publicUrl}/mcp?token=${cfg.token}`)}\n`);
    }
  } else {
    process.stdout.write(`  URL pública:     ${c.dim("(não iniciada)")}\n`);
  }
  process.stdout.write(`  Token:           ${cfg.token ? maskToken(cfg.token) : c.dim("(não definido)")}\n`);
  process.stdout.write(`  Config:          ${c.dim(CONFIG_PATH)}\n`);
}

// ---------- Ação: start ----------

async function startConnection(flags, { stayForeground = true } = {}) {
  const cfg = loadConfig();
  const port = flags.port ? Number(flags.port) : cfg.port;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Porta inválida: "${flags.port}"`);
  }
  const localUrl = `http://127.0.0.1:${port}`;

  // Garante que existe um token salvo
  if (!cfg.token) {
    cfg.token = generateToken();
    saveConfig(cfg);
    process.stdout.write(`${c.cyan("→")} Token gerado automaticamente: ${maskToken(cfg.token)}\n`);
  }

  // 1. Verifica se já há um servidor local respondendo; se não, inicia o servidor embutido da CLI
  let serverPid = null;
  let health = await checkHealth(localUrl, 1500);
  if (health) {
    process.stdout.write(`${c.green("✓")} Servidor local já está online em ${localUrl}\n`);
  } else {
    process.stdout.write(`${c.cyan("→")} Iniciando servidor local em ${localUrl}...\n`);
    const srv = await startLocalServerProcess(port, cfg.token);
    serverPid = srv.pid;
    health = srv.health;
    process.stdout.write(`${c.green("✓")} Servidor local online em ${localUrl} (PID ${serverPid})\n`);
  }

  if (flags.noTunnel) {
    if (serverPid) {
      saveState({
        server_pid: serverPid,
        tunnel_pid: null,
        provider: cfg.provider,
        port,
        public_url: null,
        started_at: new Date().toISOString(),
      });
    }
    return;
  }

  // 2. Se já existe um túnel ativo iniciado pela CLI, encerra antes de abrir outro
  const prevState = loadState();
  if (prevState.tunnel_pid && isPidAlive(prevState.tunnel_pid)) {
    process.stdout.write(`${c.dim(`  Encerrando túnel anterior (PID ${prevState.tunnel_pid})...`)}\n`);
    try {
      process.kill(prevState.tunnel_pid);
    } catch {
      // Ignora
    }
    await sleep(400);
  }
  if (!serverPid && prevState.server_pid && isPidAlive(prevState.server_pid)) {
    serverPid = prevState.server_pid;
  }

  // 3. Garante o binário do provedor e abre o túnel
  const provider = cfg.provider;
  const binPath = await ensureTunnelBinary(provider);
  process.stdout.write(
    `${c.cyan("→")} Iniciando túnel ${provider === "ngrok" ? "ngrok" : "Cloudflare Quick Tunnel"} para ${localUrl}...\n`
  );

  const { child, url: publicUrl } =
    provider === "ngrok"
      ? await startNgrokTunnel(binPath, port, cfg.ngrok_authtoken, cfg.ngrok_domain)
      : await startCloudflaredTunnel(binPath, port);

  saveState({
    server_pid: serverPid,
    tunnel_pid: child.pid,
    provider,
    port,
    public_url: publicUrl,
    started_at: new Date().toISOString(),
  });

  process.stdout.write(`${c.dim("  Verificando endpoint público /health...")}\n`);
  const pubHealth = await waitForHealth(publicUrl, 16, 500);
  if (pubHealth) {
    process.stdout.write(`${c.green("✓")} Conexão online e verificada!\n`);
  } else {
    process.stdout.write(
      `${c.yellow("!")} Túnel criado, mas o endpoint público ainda não respondeu /health.\n`
    );
  }

  process.stdout.write("\n");
  process.stdout.write(`  ${c.bold("Local:")}        ${c.green(localUrl)}\n`);
  process.stdout.write(`  ${c.bold("URL pública:")}  ${c.cyan(publicUrl)}\n`);
  process.stdout.write(`  ${c.bold("URL MCP:")}      ${c.cyan(`${publicUrl}/mcp?token=${cfg.token}`)}\n`);
  process.stdout.write(`  ${c.dim(`PID túnel: ${child.pid}${serverPid ? ` · PID servidor: ${serverPid}` : ""}`)}\n`);
  process.stdout.write(`  ${c.dim(`Logs: ${TUNNEL_LOG_PATH}`)}\n\n`);

  if (flags.detach || !stayForeground) {
    child.unref();
    process.stdout.write(
      `${c.green("✓")} Servidor e túnel mantidos em segundo plano. Use ${c.bold("spark-bridge stop")} para encerrar.\n`
    );
    return;
  }

  process.stdout.write(`${c.dim("Pressione Ctrl+C para encerrar a conexão.")}\n`);

  await new Promise((resolve) => {
    const cleanup = () => {
      process.stdout.write(`\n${c.dim("Encerrando conexão...")}\n`);
      stopSavedConnection();
      resolve();
    };
    process.once("SIGINT", cleanup);
    process.once("SIGTERM", cleanup);
    child.once("exit", () => {
      process.removeListener("SIGINT", cleanup);
      process.removeListener("SIGTERM", cleanup);
      clearState();
      resolve();
    });
  });
}

// ---------- Menu interativo ----------

function createPrompter() {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  let closed = false;
  rl.on("close", () => {
    closed = true;
  });
  const ask = (question) =>
    new Promise((resolve) => {
      if (closed) return resolve(null);
      rl.question(question, (answer) => resolve(answer));
    });
  return { rl, ask, isClosed: () => closed };
}

async function runInteractiveMenu() {
  const { rl, ask, isClosed } = createPrompter();

  const onSigint = () => {
    process.stdout.write(`\n${c.dim("Até mais!")}\n`);
    rl.close();
    process.exit(0);
  };
  process.on("SIGINT", onSigint);

  try {
    while (!isClosed()) {
      process.stdout.write(getBanner());
      await printStatus();
      process.stdout.write("\n");

      process.stdout.write(`${c.bold("  Escolha uma opção:")}\n`);
      process.stdout.write(`  ${c.cyan("1")}) Iniciar conexão ${c.dim("(app + túnel público)")}\n`);
      process.stdout.write(`  ${c.cyan("2")}) Parar conexão / túnel\n`);
      process.stdout.write(`  ${c.cyan("3")}) Atualizar status\n`);
      process.stdout.write(`  ${c.cyan("4")}) Configurar túnel ${c.dim("(Cloudflare / ngrok)")}\n`);
      process.stdout.write(`  ${c.cyan("5")}) Configurar porta / token\n`);
      process.stdout.write(`  ${c.cyan("6")}) Ver configs prontas para clientes MCP ${c.dim("(Claude, Cursor, VS Code, Gemini)")}\n`);
      process.stdout.write(`  ${c.cyan("7")}) Verificar componentes ${c.dim("(doctor)")}\n`);
      process.stdout.write(`  ${c.cyan("8")}) Abrir app desktop Spark Bridge\n`);
      process.stdout.write(`  ${c.cyan("0")}) Sair\n\n`);

      const choice = await ask(c.bold("  Opção [0-8]: "));
      if (choice === null) break;
      const trimmed = choice.trim();

      if (trimmed === "0" || trimmed.toLowerCase() === "q" || trimmed.toLowerCase() === "sair") {
        process.stdout.write(`${c.dim("Até mais!")}\n`);
        break;
      }

      process.stdout.write("\n");
      try {
        switch (trimmed) {
          case "1":
            await startConnection({ detach: true }, { stayForeground: false });
            break;
          case "2":
            await executeCommand({}, ["stop"]);
            break;
          case "3":
            await printStatus();
            break;
          case "4": {
            const prov = await ask("  Provedor [1] Cloudflare (grátis)  [2] ngrok (domínio fixo): ");
            if (prov === null) break;
            if (prov.trim() === "2" || prov.trim().toLowerCase() === "ngrok") {
              const auth = await ask("  Authtoken do ngrok: ");
              if (auth === null || !auth.trim()) {
                process.stdout.write(`${c.yellow("Cancelado: authtoken vazio.")}\n`);
                break;
              }
              const dom = await ask("  Domínio estático (opcional, ex.: meu.ngrok-free.app): ");
              if (dom === null) break;
              await executeCommand(
                { authtoken: auth.trim(), domain: dom.trim() },
                ["tunnel", "ngrok"]
              );
            } else {
              await executeCommand({}, ["tunnel", "cloudflare"]);
            }
            break;
          }
          case "5": {
            const cfg = loadConfig();
            const portIn = await ask(`  Porta local (Enter para manter ${cfg.port}): `);
            if (portIn === null) break;
            if (portIn.trim()) {
              await executeCommand({}, ["port", portIn.trim()]);
            }
            const tokIn = await ask(
              "  Token [cole sb_..., digite 'new' para gerar, ou Enter para manter]: "
            );
            if (tokIn === null) break;
            if (tokIn.trim().toLowerCase() === "new") {
              await executeCommand({}, ["token", "new"]);
            } else if (tokIn.trim()) {
              await executeCommand({}, ["token", "set", tokIn.trim()]);
            }
            break;
          }
          case "6": {
            const clientIn = await ask("  Cliente [claude / cursor / vscode / gemini / all]: ");
            if (clientIn === null) break;
            await executeCommand({}, ["configs", clientIn.trim() || "all"]);
            break;
          }
          case "7":
            await executeCommand({}, ["doctor"]);
            break;
          case "8":
            await executeCommand({}, ["open-app"]);
            break;
          default:
            process.stdout.write(`${c.yellow("Opção inválida.")} Digite um número de 0 a 8.\n`);
        }
      } catch (err) {
        process.stderr.write(`${c.red("Erro:")} ${err.message}\n`);
      }

      if (isClosed()) break;
      await ask(c.dim("\nPressione Enter para voltar ao menu..."));
    }
  } finally {
    process.removeListener("SIGINT", onSigint);
    rl.close();
  }
}

// ---------- Comandos ----------

async function executeCommand(flags, positional) {
  const [cmd, sub, ...rest] = positional;

  switch (cmd) {
    case "help":
      process.stdout.write(getHelpText());
      return;

    case "start":
      await startConnection(flags, { stayForeground: !flags.detach });
      return;

    case "__server": {
      const port = Number(flags.port || DEFAULT_PORT);
      await runLocalServer(port, flags.token || "");
      return;
    }

    case "stop": {
      const res = stopSavedConnection();
      if (res.stopped.length > 0) {
        process.stdout.write(`${c.green("✓")} Encerrado: ${res.stopped.join(", ")}.\n`);
      } else if (res.errors.length > 0) {
        throw new Error(`Falha ao encerrar: ${res.errors.join("; ")}`);
      } else {
        process.stdout.write(`${c.dim("Nenhuma conexão ativa iniciada pela CLI.")}\n`);
      }
      return;
    }

    case "status":
      await printStatus({ json: Boolean(flags.json) });
      return;

    case "tunnel": {
      const cfg = loadConfig();
      const action = (sub || "show").toLowerCase();
      if (action === "show") {
        process.stdout.write(`  Provedor:  ${cfg.provider}\n`);
        if (cfg.provider === "ngrok") {
          process.stdout.write(`  Authtoken: ${cfg.ngrok_authtoken ? maskToken(cfg.ngrok_authtoken) : "(não definido)"}\n`);
          process.stdout.write(`  Domínio:   ${cfg.ngrok_domain || "(aleatório)"}\n`);
        }
        return;
      }
      if (action === "cloudflare") {
        cfg.provider = "cloudflare";
        saveConfig(cfg);
        process.stdout.write(`${c.green("✓")} Túnel configurado para Cloudflare Quick Tunnel.\n`);
        return;
      }
      if (action === "ngrok") {
        if (!flags.authtoken && !cfg.ngrok_authtoken) {
          throw new Error("Informe --authtoken <TOKEN> do ngrok.");
        }
        cfg.provider = "ngrok";
        if (flags.authtoken) cfg.ngrok_authtoken = flags.authtoken.trim();
        if (flags.domain !== undefined) cfg.ngrok_domain = flags.domain.trim();
        saveConfig(cfg);
        process.stdout.write(
          `${c.green("✓")} Túnel configurado para ngrok${cfg.ngrok_domain ? ` (${cfg.ngrok_domain})` : ""}.\n`
        );
        return;
      }
      throw new Error(`Subcomando tunnel inválido: "${action}". Use: show, cloudflare ou ngrok.`);
    }

    case "token": {
      const cfg = loadConfig();
      const action = (sub || "show").toLowerCase();
      if (action === "show") {
        if (!cfg.token) {
          process.stdout.write(`${c.dim("Token não definido. Use 'spark-bridge token new' ou 'spark-bridge token set <sb_...>'.")}\n`);
        } else {
          process.stdout.write(`${flags.reveal ? cfg.token : maskToken(cfg.token)}\n`);
        }
        return;
      }
      if (action === "set") {
        const value = rest[0];
        if (!value || !value.trim()) {
          throw new Error("Uso: spark-bridge token set <sb_...>");
        }
        cfg.token = value.trim();
        saveConfig(cfg);
        process.stdout.write(`${c.green("✓")} Token salvo: ${maskToken(cfg.token)}\n`);
        return;
      }
      if (action === "new" || action === "generate") {
        cfg.token = generateToken();
        saveConfig(cfg);
        process.stdout.write(`${c.green("✓")} Novo token gerado e salvo: ${cfg.token}\n`);
        return;
      }
      throw new Error(`Subcomando token inválido: "${action}". Use: show, set ou new.`);
    }

    case "port": {
      if (!sub) {
        const cfg = loadConfig();
        process.stdout.write(`${cfg.port}\n`);
        return;
      }
      const nextPort = Number(sub);
      if (!Number.isInteger(nextPort) || nextPort < 1 || nextPort > 65535) {
        throw new Error(`Porta inválida: "${sub}" (use 1-65535).`);
      }
      const cfg = loadConfig();
      cfg.port = nextPort;
      saveConfig(cfg);
      process.stdout.write(`${c.green("✓")} Porta local definida para ${nextPort}.\n`);
      return;
    }

    case "configs":
    case "config": {
      const cfg = loadConfig();
      const state = loadState();
      const publicUrl = isPidAlive(state.tunnel_pid) ? state.public_url : null;
      const all = buildClientConfigs(publicUrl, cfg.token);
      const target = (sub || "all").toLowerCase();

      if (target !== "all" && !all[target]) {
        throw new Error(`Cliente inválido: "${target}". Use: claude, cursor, vscode, gemini ou all.`);
      }

      const entries = target === "all" ? Object.entries(all) : [[target, all[target]]];
      for (const [name, info] of entries) {
        process.stdout.write(`${c.bold(`=== ${name} (${info.file}) ===`)}\n`);
        process.stdout.write(JSON.stringify(info.config, null, 2) + "\n\n");
      }
      return;
    }

    case "doctor": {
      const cfg = loadConfig();
      const localUrl = `http://127.0.0.1:${cfg.port}`;
      const health = await checkHealth(localUrl, 1500);
      const appPath = findDesktopApp();
      const cf = findTunnelBinary("cloudflared");
      const ng = findTunnelBinary("ngrok");
      const tess = commandExists("tesseract", "--version");

      const mark = (ok) => (ok ? c.green("✓") : c.yellow("○"));
      process.stdout.write(`  ${mark(Boolean(health))} Servidor local (${localUrl}): ${health ? `online (v${health.version || "?"})` : "parado"}\n`);
      process.stdout.write(`  ${mark(Boolean(appPath))} App desktop: ${appPath || "não encontrado"}\n`);
      process.stdout.write(`  ${mark(Boolean(cf))} cloudflared: ${cf || "será baixado automaticamente no 'start'"}\n`);
      process.stdout.write(`  ${mark(Boolean(ng))} ngrok: ${ng || "será baixado automaticamente no 'start'"}\n`);
      process.stdout.write(`  ${mark(tess)} tesseract (OCR): ${tess ? "instalado" : "não encontrado (opcional)"}\n`);
      return;
    }

    case "open-app": {
      const appPath = findDesktopApp();
      if (!appPath) {
        throw new Error(
          `Aplicativo desktop Spark Bridge não encontrado. Baixe em: ${RELEASES_URL}`
        );
      }
      launchDesktopApp(appPath);
      process.stdout.write(`${c.green("✓")} Abrindo ${appPath}...\n`);
      return;
    }

    default:
      throw new Error(`Comando desconhecido: "${cmd}". Use "spark-bridge --help" para ver os comandos.`);
  }
}

async function run() {
  const { flags, positional } = parseArgs(process.argv.slice(2));

  if (flags.version) {
    process.stdout.write(`${PKG.version}\n`);
    return;
  }

  if (flags.help) {
    process.stdout.write(getHelpText());
    return;
  }

  if (positional.length === 0) {
    if (process.stdin.isTTY && process.stdout.isTTY) {
      await runInteractiveMenu();
      return;
    }
    process.stdout.write(getHelpText());
    return;
  }

  await executeCommand(flags, positional);
}

run().catch((err) => {
  process.stderr.write(`${c.red("Erro:")} ${err.message}\n`);
  process.exit(1);
});
