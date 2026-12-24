#!/usr/bin/env node
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline");
const { spawn, spawnSync } = require("node:child_process");

const PKG = require("../package.json");
const DATA_DIR = path.join(os.homedir(), ".spark-bridge");
const BIN_DIR = path.join(DATA_DIR, "bin");
const CONFIG_PATH = path.join(DATA_DIR, "config.json");
const STATE_PATH = path.join(DATA_DIR, "state.json");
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

// ---------- Início / Parada da conexão ----------

async function startCloudflaredTunnel(binPath, port) {
  return new Promise((resolve, reject) => {
    const child = spawn(binPath, ["tunnel", "--url", `http://127.0.0.1:${port}`], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    const re = /https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/;
    let settled = false;
    const recentLogs = [];

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          child.kill();
        } catch {
          // Ignora
        }
        reject(new Error("Tempo esgotado aguardando a URL do Cloudflare Quick Tunnel (45s)."));
      }
    }, 45000);

    const handleLine = (chunk) => {
      const text = chunk.toString("utf8");
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        recentLogs.push(line.trim());
        if (recentLogs.length > 8) recentLogs.shift();
        const match = line.match(re);
        if (match && !settled) {
          settled = true;
          clearTimeout(timer);
          resolve({ child, url: match[0] });
        }
      }
    };

    child.stdout.on("data", handleLine);
    child.stderr.on("data", handleLine);

    child.on("error", (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Falha ao iniciar cloudflared: ${err.message}`));
      }
    });

    child.on("exit", (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        const tail = recentLogs.join(" | ") || "(sem logs)";
        reject(new Error(`cloudflared encerrou (código ${code}). Logs: ${tail}`));
      }
    });
  });
}

async function startNgrokTunnel(binPath, port, authtoken, domain) {
  if (!authtoken || !authtoken.trim()) {
    throw new Error(
      "Authtoken do ngrok não configurado. Use: spark-bridge tunnel ngrok --authtoken <TOKEN> [--domain <DOMINIO>]"
    );
  }

  const args = ["http", String(port), "--authtoken", authtoken.trim()];
  if (domain && domain.trim()) {
    args.push("--domain", domain.trim());
  }

  const child = spawn(binPath, args, {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  const recentLogs = [];
  let exited = null;

  const collectLogs = (chunk) => {
    for (const line of chunk.toString("utf8").split(/\r?\n/)) {
      if (!line.trim()) continue;
      recentLogs.push(line.trim());
      if (recentLogs.length > 8) recentLogs.shift();
    }
  };
  child.stdout.on("data", collectLogs);
  child.stderr.on("data", collectLogs);
  child.on("exit", (code) => {
    exited = code;
  });

  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (exited !== null) {
      const tail = recentLogs.join(" | ") || "(sem logs)";
      throw new Error(`ngrok encerrou (código ${exited}). Logs: ${tail}`);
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
  const tail = recentLogs.join(" | ") || "(sem logs)";
  throw new Error(`Tempo esgotado aguardando URL do ngrok (30s). Logs: ${tail}`);
}

function stopSavedTunnel() {
  const state = loadState();
  if (state.tunnel_pid && isPidAlive(state.tunnel_pid)) {
    try {
      process.kill(state.tunnel_pid);
      clearState();
      return { stopped: true, pid: state.tunnel_pid };
    } catch (err) {
      return { stopped: false, error: err.message };
    }
  }
  clearState();
  return { stopped: false, pid: null };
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

  // 1. Verifica se o servidor local já está no ar
  let health = await checkHealth(localUrl, 1500);
  if (health) {
    process.stdout.write(`${c.green("✓")} Servidor local já está online em ${localUrl}\n`);
  } else {
    const appPath = findDesktopApp();
    if (appPath) {
      process.stdout.write(`${c.cyan("→")} Abrindo aplicativo Spark Bridge (${appPath})...\n`);
      launchDesktopApp(appPath);
      process.stdout.write(`${c.dim("  Aguardando o servidor local iniciar em " + localUrl + "...")}\n`);
      health = await waitForHealth(localUrl, 24, 500);
      if (health) {
        process.stdout.write(`${c.green("✓")} Servidor local online!\n`);
      } else {
        process.stdout.write(
          `${c.yellow("!")} O app foi aberto, mas a porta ${port} ainda não respondeu.\n` +
            `  Clique em "Iniciar Conexão" na janela do app ou tente novamente.\n`
        );
      }
    } else {
      process.stdout.write(
        `${c.yellow("!")} Nenhum servidor Spark Bridge respondendo em ${localUrl}.\n` +
          `  Baixe/instale o app desktop em: ${RELEASES_URL}\n`
      );
    }
  }

  if (flags.noTunnel) {
    if (!health) {
      process.exitCode = 1;
    }
    return;
  }

  // 2. Se já existe um túnel ativo iniciado pela CLI, encerra antes de abrir outro
  const prevState = loadState();
  if (prevState.tunnel_pid && isPidAlive(prevState.tunnel_pid)) {
    process.stdout.write(`${c.dim(`  Encerrando túnel anterior (PID ${prevState.tunnel_pid})...`)}\n`);
    stopSavedTunnel();
    await sleep(400);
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
    tunnel_pid: child.pid,
    provider,
    port,
    public_url: publicUrl,
    started_at: new Date().toISOString(),
  });

  if (health) {
    process.stdout.write(`${c.dim("  Verificando endpoint público /health...")}\n`);
    const pubHealth = await waitForHealth(publicUrl, 16, 500);
    if (pubHealth) {
      process.stdout.write(`${c.green("✓")} Conexão online e verificada!\n`);
    } else {
      process.stdout.write(
        `${c.yellow("!")} Túnel criado, mas o endpoint público ainda não respondeu /health.\n`
      );
    }
  }

  process.stdout.write("\n");
  process.stdout.write(`  ${c.bold("URL pública:")}  ${c.cyan(publicUrl)}\n`);
  if (cfg.token) {
    process.stdout.write(`  ${c.bold("URL MCP:")}      ${c.cyan(`${publicUrl}/mcp?token=${cfg.token}`)}\n`);
  } else {
    process.stdout.write(
      `  ${c.dim("Dica: salve o token do app com")} spark-bridge token set <sb_...> ${c.dim("para gerar a URL MCP completa.")}\n`
    );
  }
  process.stdout.write(`  ${c.dim(`PID do túnel: ${child.pid}`)}\n\n`);

  if (flags.detach || !stayForeground) {
    child.unref();
    process.stdout.write(
      `${c.green("✓")} Túnel mantido em segundo plano. Use ${c.bold("spark-bridge stop")} para encerrar.\n`
    );
    return;
  }

  process.stdout.write(`${c.dim("Pressione Ctrl+C para encerrar o túnel.")}\n`);

  await new Promise((resolve) => {
    const cleanup = () => {
      process.stdout.write(`\n${c.dim("Encerrando túnel...")}\n`);
      try {
        child.kill();
      } catch {
        // Ignora
      }
      clearState();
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

    case "stop": {
      const res = stopSavedTunnel();
      if (res.stopped) {
        process.stdout.write(`${c.green("✓")} Túnel encerrado (PID ${res.pid}).\n`);
      } else if (res.error) {
        throw new Error(`Não foi possível encerrar o túnel: ${res.error}`);
      } else {
        process.stdout.write(`${c.dim("Nenhum túnel ativo iniciado pela CLI.")}\n`);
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
