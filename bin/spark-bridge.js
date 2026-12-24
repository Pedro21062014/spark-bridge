#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline");

const PKG = require("../package.json");
const CONFIG_DIR = path.join(os.homedir(), ".spark-bridge");
const CONFIG_PATH = path.join(CONFIG_DIR, "cli.json");
const DEFAULT_URL = "http://127.0.0.1:4891";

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
    `${c.yellow(bolt[3])} ${c.dim("Ponte PC para agentes de IA (REST & MCP)")}`,
    `${c.yellow(bolt[4])}`,
    `${c.yellow(bolt[5])}`,
    `${c.yellow(bolt[6])}`,
    `${c.yellow(bolt[7])}`,
    "",
  ].join("\n");
}

function loadConfig() {
  try {
    if (!fs.existsSync(CONFIG_PATH)) return {};
    const raw = fs.readFileSync(CONFIG_PATH, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveConfig(cfg) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
  try {
    fs.chmodSync(CONFIG_PATH, 0o600);
  } catch {
    // Ignore chmod errors on platforms that don't support POSIX modes
  }
}

function clearConfig() {
  if (fs.existsSync(CONFIG_PATH)) {
    fs.unlinkSync(CONFIG_PATH);
  }
}

function normalizeUrlAndToken(rawUrl, rawToken) {
  let baseUrl = (rawUrl || DEFAULT_URL).trim();
  let token = rawToken ? String(rawToken).trim() : "";

  try {
    const u = new URL(baseUrl);
    const queryToken = u.searchParams.get("token");
    if (!token && queryToken) {
      token = queryToken.trim();
    }
    u.search = "";
    u.hash = "";
    let pathname = u.pathname.replace(/\/+$/, "");
    if (pathname.endsWith("/mcp")) {
      pathname = pathname.slice(0, -4);
    }
    u.pathname = pathname || "/";
    baseUrl = u.toString().replace(/\/+$/, "");
  } catch {
    baseUrl = baseUrl.replace(/\/+$/, "").replace(/\/mcp$/, "");
  }

  return { baseUrl, token };
}

function maskToken(token) {
  if (!token) return "(não definido)";
  if (token.length <= 8) return "***";
  return `${token.slice(0, 5)}...${token.slice(-4)}`;
}

function parseGlobalArgs(argv) {
  const flags = {};
  const positional = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    if (arg === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }

    if (arg === "--help" || arg === "-h") {
      flags.help = true;
    } else if (arg === "--version" || arg === "-v") {
      flags.version = true;
    } else if (arg === "--json") {
      flags.json = true;
    } else if (arg === "--double") {
      flags.double = true;
    } else if (arg === "--reveal") {
      flags.reveal = true;
    } else if (arg === "--url" && i + 1 < argv.length) {
      flags.url = argv[++i];
    } else if (arg.startsWith("--url=")) {
      flags.url = arg.slice(6);
    } else if (arg === "--token" && i + 1 < argv.length) {
      flags.token = argv[++i];
    } else if (arg.startsWith("--token=")) {
      flags.token = arg.slice(8);
    } else if ((arg === "--out" || arg === "-o") && i + 1 < argv.length) {
      flags.out = argv[++i];
    } else if (arg.startsWith("--out=")) {
      flags.out = arg.slice(6);
    } else if (arg === "--cwd" && i + 1 < argv.length) {
      flags.cwd = argv[++i];
    } else if (arg.startsWith("--cwd=")) {
      flags.cwd = arg.slice(6);
    } else if (arg === "--button" && i + 1 < argv.length) {
      flags.button = argv[++i];
    } else if (arg.startsWith("--button=")) {
      flags.button = arg.slice(9);
    } else if (arg === "--dx" && i + 1 < argv.length) {
      flags.dx = argv[++i];
    } else if (arg.startsWith("--dx=")) {
      flags.dx = arg.slice(5);
    } else if (arg === "--dy" && i + 1 < argv.length) {
      flags.dy = argv[++i];
    } else if (arg.startsWith("--dy=")) {
      flags.dy = arg.slice(5);
    } else if (arg === "--mod" && i + 1 < argv.length) {
      flags.mod = flags.mod || [];
      flags.mod.push(...argv[++i].split(",").map((s) => s.trim()).filter(Boolean));
    } else if (arg.startsWith("--mod=")) {
      flags.mod = flags.mod || [];
      flags.mod.push(...arg.slice(6).split(",").map((s) => s.trim()).filter(Boolean));
    } else if (arg.startsWith("-")) {
      throw new Error(`Opção desconhecida: ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  return { flags, positional };
}

function getHelpText() {
  return `${getBanner()}
Uso:
  spark-bridge                       Abre o menu interativo no terminal
  spark-bridge [opções] <comando> [argumentos]

Opções globais:
  --url <url>        URL base ou completa (/mcp?token=...) do Spark Bridge
  --token <token>    Token de autenticação (sb_...)
  --json             Exibe a resposta bruta em JSON
  -v, --version      Exibe a versão da CLI
  -h, --help         Exibe esta ajuda

Variáveis de ambiente:
  SPARK_BRIDGE_URL     URL padrão do Spark Bridge (default: ${DEFAULT_URL})
  SPARK_BRIDGE_TOKEN   Token padrão do Spark Bridge

Comandos:
  config show [--reveal]             Exibe a configuração salva (~/.spark-bridge/cli.json)
  config set [--url U] [--token T]   Salva URL/token padrão (extrai token se vier na URL)
  config clear                       Remove a configuração salva

  health                             Verifica o status do servidor (/health)
  info                               Lista os monitores e resoluções (/screen/info)
  screen [-o arquivo.jpg]            Captura a tela em JPEG (default: screenshot.jpg)
  ocr                                Executa OCR na tela atual (/screen/ocr)

  exec [--cwd dir] <comando...>      Executa comando no terminal remoto (/terminal/exec)
  mouse move <x> <y>                 Move o cursor para (x, y)
  mouse click [x] [y] [--button b] [--double]
                                     Clica (left, right, middle)
  mouse scroll [--dx n] [--dy n]     Rola a roda do mouse
  mouse drag <x1> <y1> <x2> <y2> [--button b]
                                     Arrasta o mouse de (x1, y1) até (x2, y2)

  type <texto...>                    Digita texto remotamente
  key <tecla> [--mod ctrl,shift]     Pressiona tecla ou atalho
  clipboard [read]                   Lê o texto da área de transferência
  clipboard write <texto...>         Escreve texto na área de transferência
  open <url>                         Abre uma URL http(s) no navegador remoto

  mcp test                           Testa handshake MCP (initialize + tools/list)
  mcp tools                          Lista as ferramentas MCP disponíveis
  mcp call <ferramenta> [json-args]  Invoca uma ferramenta MCP diretamente

Exemplos:
  spark-bridge config set --url "https://seu-tunel.trycloudflare.com/mcp?token=sb_xxx"
  spark-bridge health
  spark-bridge screen -o tela.jpg
  spark-bridge exec ls -la
  spark-bridge key s --mod ctrl
  spark-bridge mcp test
  spark-bridge mcp call screen_ascii
`;
}

async function apiRequest(ctx, method, endpoint, body, { requireAuth = true } = {}) {
  const headers = {
    Accept: "application/json",
  };
  if (requireAuth) {
    if (!ctx.token) {
      throw new Error(
        "Token não configurado. Use --token <sb_...>, defina SPARK_BRIDGE_TOKEN ou execute `spark-bridge config set --token <sb_...>`."
      );
    }
    headers.Authorization = `Bearer ${ctx.token}`;
  }
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  const res = await fetch(`${ctx.baseUrl}${endpoint}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
  }

  if (!res.ok) {
    const detail = data?.error || data?.message || text || `HTTP ${res.status}`;
    throw new Error(`Erro HTTP ${res.status} em ${endpoint}: ${detail}`);
  }

  return data;
}

function parseSseOrJson(text, contentType) {
  if (!text) return null;
  if (contentType && contentType.includes("text/event-stream")) {
    const lines = text.split(/\r?\n/);
    let lastJson = null;
    for (const line of lines) {
      if (line.startsWith("data:")) {
        const payload = line.slice(5).trim();
        if (!payload) continue;
        try {
          lastJson = JSON.parse(payload);
        } catch {
          // Ignore non-JSON SSE chunks
        }
      }
    }
    if (lastJson !== null) return lastJson;
  }
  return JSON.parse(text);
}

async function mcpRequest(ctx, payload, sessionId) {
  if (!ctx.token) {
    throw new Error(
      "Token não configurado. Use --token <sb_...>, defina SPARK_BRIDGE_TOKEN ou execute `spark-bridge config set --token <sb_...>`."
    );
  }
  const headers = {
    Accept: "application/json, text/event-stream",
    "Content-Type": "application/json",
    Authorization: `Bearer ${ctx.token}`,
  };
  if (sessionId) {
    headers["Mcp-Session-Id"] = sessionId;
  }

  const res = await fetch(`${ctx.baseUrl}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });

  const text = await res.text();
  const nextSessionId = res.headers.get("mcp-session-id") || sessionId || null;

  if (!res.ok) {
    throw new Error(`Erro MCP HTTP ${res.status}: ${text || res.statusText}`);
  }

  const data = parseSseOrJson(text, res.headers.get("content-type") || "");
  if (data && data.error) {
    throw new Error(`Erro MCP (${data.error.code}): ${data.error.message}`);
  }
  return { data, sessionId: nextSessionId };
}

async function mcpInitialize(ctx) {
  const start = Date.now();
  const initRes = await mcpRequest(ctx, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: {
        name: "spark-bridge-cli",
        version: PKG.version,
      },
    },
  });

  const latencyMs = Date.now() - start;
  return {
    init: initRes.data?.result || {},
    sessionId: initRes.sessionId,
    latencyMs,
  };
}

function parseIntArg(value, label) {
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n)) {
    throw new Error(`Valor inválido para ${label}: "${value}" (esperado um número inteiro)`);
  }
  return n;
}

function printJson(data) {
  process.stdout.write(JSON.stringify(data, null, 2) + "\n");
}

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

function getEffectiveCtx(flags) {
  const saved = loadConfig();
  const rawUrl = flags.url || process.env.SPARK_BRIDGE_URL || saved.url || DEFAULT_URL;
  const rawToken = flags.token || process.env.SPARK_BRIDGE_TOKEN || saved.token || "";
  return { saved, ctx: normalizeUrlAndToken(rawUrl, rawToken) };
}

async function runInteractiveMenu(flags) {
  const { rl, ask, isClosed } = createPrompter();

  const onSigint = () => {
    process.stdout.write(`\n${c.dim("Até mais!")}\n`);
    rl.close();
    process.exit(0);
  };
  process.on("SIGINT", onSigint);

  try {
    while (!isClosed()) {
      const { ctx } = getEffectiveCtx(flags);
      process.stdout.write(getBanner());
      process.stdout.write(`${c.dim("  URL:   ")} ${ctx.baseUrl}\n`);
      process.stdout.write(`${c.dim("  Token: ")} ${ctx.token ? c.green(maskToken(ctx.token)) : c.yellow("(não definido)")}\n\n`);

      process.stdout.write(`${c.bold("  Escolha uma opção:")}\n`);
      process.stdout.write(`  ${c.cyan("1")}) Configurar conexão (URL / Token)\n`);
      process.stdout.write(`  ${c.cyan("2")}) Verificar status ${c.dim("(health)")}\n`);
      process.stdout.write(`  ${c.cyan("3")}) Testar conexão MCP ${c.dim("(mcp test)")}\n`);
      process.stdout.write(`  ${c.cyan("4")}) Listar ferramentas MCP ${c.dim("(mcp tools)")}\n`);
      process.stdout.write(`  ${c.cyan("5")}) Ver monitores ${c.dim("(info)")}\n`);
      process.stdout.write(`  ${c.cyan("6")}) Capturar tela ${c.dim("(screen)")}\n`);
      process.stdout.write(`  ${c.cyan("7")}) Executar comando no terminal ${c.dim("(exec)")}\n`);
      process.stdout.write(`  ${c.cyan("8")}) Área de transferência ${c.dim("(clipboard)")}\n`);
      process.stdout.write(`  ${c.cyan("9")}) Abrir URL no navegador remoto ${c.dim("(open)")}\n`);
      process.stdout.write(`  ${c.cyan("10")}) Ver ajuda completa ${c.dim("(help)")}\n`);
      process.stdout.write(`  ${c.cyan("0")}) Sair\n\n`);

      const choice = await ask(c.bold("  Opção [0-10]: "));
      if (choice === null) break;
      const trimmed = choice.trim();

      if (trimmed === "0" || trimmed.toLowerCase() === "q" || trimmed.toLowerCase() === "sair") {
        process.stdout.write(`${c.dim("Até mais!")}\n`);
        break;
      }

      process.stdout.write("\n");
      try {
        switch (trimmed) {
          case "1": {
            const urlIn = await ask("  URL (aceita .../mcp?token=sb_...): ");
            if (urlIn === null) break;
            const tokIn = await ask("  Token (deixe vazio se já estiver na URL ou para manter): ");
            if (tokIn === null) break;
            const nextFlags = { ...flags };
            if (urlIn.trim()) nextFlags.url = urlIn.trim();
            if (tokIn.trim()) nextFlags.token = tokIn.trim();
            await executeCommand(nextFlags, ["config", "set"]);
            break;
          }
          case "2":
            await executeCommand(flags, ["health"]);
            break;
          case "3":
            await executeCommand(flags, ["mcp", "test"]);
            break;
          case "4":
            await executeCommand(flags, ["mcp", "tools"]);
            break;
          case "5":
            await executeCommand(flags, ["info"]);
            break;
          case "6": {
            const outIn = await ask("  Salvar em (Enter para screenshot.jpg): ");
            if (outIn === null) break;
            const nextFlags = outIn.trim() ? { ...flags, out: outIn.trim() } : flags;
            await executeCommand(nextFlags, ["screen"]);
            break;
          }
          case "7": {
            const cmdIn = await ask("  Comando: ");
            if (cmdIn === null || !cmdIn.trim()) break;
            await executeCommand(flags, ["exec", cmdIn.trim()]);
            break;
          }
          case "8": {
            const actionIn = await ask("  [r] Ler ou [w] Escrever (Enter = ler): ");
            if (actionIn === null) break;
            if (actionIn.trim().toLowerCase() === "w") {
              const textIn = await ask("  Texto para copiar: ");
              if (textIn === null) break;
              await executeCommand(flags, ["clipboard", "write", textIn]);
            } else {
              await executeCommand(flags, ["clipboard", "read"]);
            }
            break;
          }
          case "9": {
            const openUrlIn = await ask("  URL http(s): ");
            if (openUrlIn === null || !openUrlIn.trim()) break;
            await executeCommand(flags, ["open", openUrlIn.trim()]);
            break;
          }
          case "10":
            process.stdout.write(getHelpText());
            break;
          default:
            process.stdout.write(`${c.yellow("Opção inválida.")} Digite um número de 0 a 10.\n`);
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

async function run() {
  const { flags, positional } = parseGlobalArgs(process.argv.slice(2));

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
      await runInteractiveMenu(flags);
      return;
    }
    process.stdout.write(getHelpText());
    return;
  }

  await executeCommand(flags, positional);
}

async function executeCommand(flags, positional) {
  const { saved, ctx } = getEffectiveCtx(flags);

  const [cmd, sub, ...rest] = positional;

  switch (cmd) {
    case "help": {
      process.stdout.write(getHelpText());
      return;
    }

    case "config": {
      const action = sub || "show";
      if (action === "show") {
        if (flags.json) {
          printJson({
            path: CONFIG_PATH,
            url: ctx.baseUrl,
            token: flags.reveal ? ctx.token : maskToken(ctx.token),
          });
        } else {
          process.stdout.write(`Arquivo: ${CONFIG_PATH}\n`);
          process.stdout.write(`URL:     ${ctx.baseUrl}\n`);
          process.stdout.write(`Token:   ${flags.reveal ? ctx.token || "(não definido)" : maskToken(ctx.token)}\n`);
        }
        return;
      }
      if (action === "set") {
        if (!flags.url && !flags.token) {
          throw new Error("Informe --url e/ou --token para salvar.");
        }
        const nextUrl = flags.url || saved.url || DEFAULT_URL;
        const nextToken = flags.token || saved.token || "";
        const normalized = normalizeUrlAndToken(nextUrl, nextToken);
        saveConfig({
          url: normalized.baseUrl,
          token: normalized.token,
        });
        process.stdout.write(`Configuração salva em ${CONFIG_PATH}\n`);
        process.stdout.write(`URL:   ${normalized.baseUrl}\n`);
        process.stdout.write(`Token: ${maskToken(normalized.token)}\n`);
        return;
      }
      if (action === "clear") {
        clearConfig();
        process.stdout.write(`Configuração removida (${CONFIG_PATH})\n`);
        return;
      }
      throw new Error(`Subcomando config inválido: "${action}". Use: show, set ou clear.`);
    }

    case "health": {
      const data = await apiRequest(ctx, "GET", "/health", undefined, { requireAuth: false });
      if (flags.json) {
        printJson(data);
      } else {
        process.stdout.write(`Status: ${data.status || "ok"} (v${data.version || "?"})\n`);
        process.stdout.write(`URL:    ${ctx.baseUrl}\n`);
      }
      return;
    }

    case "info":
    case "screen-info": {
      const data = await apiRequest(ctx, "GET", "/screen/info");
      if (flags.json) {
        printJson(data);
      } else {
        const monitors = Array.isArray(data.monitors) ? data.monitors : [];
        process.stdout.write(`Monitores: ${data.count ?? monitors.length}\n`);
        for (const m of monitors) {
          const primary = m.is_primary ? " [principal]" : "";
          process.stdout.write(`- ${m.name || "Monitor"}: ${m.width}x${m.height}${primary}\n`);
        }
      }
      return;
    }

    case "screen":
    case "screenshot": {
      const data = await apiRequest(ctx, "GET", "/screen");
      if (flags.json) {
        printJson(data);
        return;
      }
      const outPath = path.resolve(flags.out || "screenshot.jpg");
      const buf = Buffer.from(data.image_base64 || "", "base64");
      fs.writeFileSync(outPath, buf);
      process.stdout.write(
        `Screenshot salva em ${outPath} (${data.width}x${data.height}, ${data.format || "jpeg"}, ${buf.length} bytes)\n`
      );
      return;
    }

    case "ocr": {
      const data = await apiRequest(ctx, "GET", "/screen/ocr");
      printJson(data);
      return;
    }

    case "exec":
    case "terminal": {
      const command = [sub, ...rest].filter((p) => p !== undefined).join(" ").trim();
      if (!command) {
        throw new Error("Informe um comando. Exemplo: spark-bridge exec ls -la");
      }
      const body = { command };
      if (flags.cwd) body.cwd = flags.cwd;
      const data = await apiRequest(ctx, "POST", "/terminal/exec", body);
      if (flags.json) {
        printJson(data);
        if (typeof data.exit_code === "number" && data.exit_code !== 0) {
          process.exitCode = data.exit_code;
        }
        return;
      }
      if (data.stdout) process.stdout.write(data.stdout);
      if (data.stderr) process.stderr.write(data.stderr);
      if (typeof data.exit_code === "number" && data.exit_code !== 0) {
        process.exitCode = data.exit_code;
      }
      return;
    }

    case "mouse": {
      if (sub === "move") {
        if (rest.length < 2) {
          throw new Error("Uso: spark-bridge mouse move <x> <y>");
        }
        const x = parseIntArg(rest[0], "x");
        const y = parseIntArg(rest[1], "y");
        const data = await apiRequest(ctx, "POST", "/mouse/move", { x, y });
        if (flags.json) printJson(data);
        else process.stdout.write(`Mouse movido para (${x}, ${y})\n`);
        return;
      }
      if (sub === "click") {
        const body = {};
        if (rest.length >= 2) {
          body.x = parseIntArg(rest[0], "x");
          body.y = parseIntArg(rest[1], "y");
        } else if (rest.length === 1) {
          throw new Error("Uso: spark-bridge mouse click [x] [y] [--button left|right|middle] [--double]");
        }
        if (flags.button) body.button = flags.button;
        if (flags.double) body.double = true;
        const data = await apiRequest(ctx, "POST", "/mouse/click", body);
        if (flags.json) printJson(data);
        else process.stdout.write(`Clique enviado${body.x !== undefined ? ` em (${body.x}, ${body.y})` : ""}\n`);
        return;
      }
      if (sub === "scroll") {
        const body = {};
        if (flags.dx !== undefined) body.delta_x = parseIntArg(flags.dx, "--dx");
        if (flags.dy !== undefined) body.delta_y = parseIntArg(flags.dy, "--dy");
        if (body.delta_x === undefined && body.delta_y === undefined) {
          throw new Error("Informe --dx e/ou --dy. Exemplo: spark-bridge mouse scroll --dy -3");
        }
        const data = await apiRequest(ctx, "POST", "/mouse/scroll", body);
        if (flags.json) printJson(data);
        else process.stdout.write(`Scroll enviado (dx=${body.delta_x ?? 0}, dy=${body.delta_y ?? 0})\n`);
        return;
      }
      if (sub === "drag") {
        if (rest.length < 4) {
          throw new Error("Uso: spark-bridge mouse drag <x1> <y1> <x2> <y2> [--button left|right|middle]");
        }
        const body = {
          x1: parseIntArg(rest[0], "x1"),
          y1: parseIntArg(rest[1], "y1"),
          x2: parseIntArg(rest[2], "x2"),
          y2: parseIntArg(rest[3], "y2"),
        };
        if (flags.button) body.button = flags.button;
        const data = await apiRequest(ctx, "POST", "/mouse/drag", body);
        if (flags.json) printJson(data);
        else process.stdout.write(`Drag enviado de (${body.x1}, ${body.y1}) para (${body.x2}, ${body.y2})\n`);
        return;
      }
      throw new Error(`Subcomando mouse inválido: "${sub || ""}". Use: move, click, scroll ou drag.`);
    }

    case "type": {
      const text = [sub, ...rest].filter((p) => p !== undefined).join(" ");
      if (!text) {
        throw new Error("Informe o texto a digitar. Exemplo: spark-bridge type Olá mundo");
      }
      const data = await apiRequest(ctx, "POST", "/keyboard/type", { text });
      if (flags.json) printJson(data);
      else process.stdout.write("Texto digitado.\n");
      return;
    }

    case "key": {
      if (!sub) {
        throw new Error("Informe a tecla. Exemplo: spark-bridge key s --mod ctrl");
      }
      const body = { key: sub };
      if (flags.mod && flags.mod.length > 0) {
        body.modifiers = flags.mod;
      }
      const data = await apiRequest(ctx, "POST", "/keyboard/key", body);
      if (flags.json) printJson(data);
      else {
        const combo = body.modifiers ? `${body.modifiers.join("+")}+${sub}` : sub;
        process.stdout.write(`Tecla enviada: ${combo}\n`);
      }
      return;
    }

    case "clipboard":
    case "cb": {
      const action = sub || "read";
      if (action === "read") {
        const data = await apiRequest(ctx, "GET", "/clipboard");
        if (flags.json) printJson(data);
        else process.stdout.write(`${data.text ?? ""}\n`);
        return;
      }
      if (action === "write") {
        const text = rest.join(" ");
        const data = await apiRequest(ctx, "POST", "/clipboard", { text });
        if (flags.json) printJson(data);
        else process.stdout.write("Área de transferência atualizada.\n");
        return;
      }
      throw new Error(`Subcomando clipboard inválido: "${action}". Use: read ou write.`);
    }

    case "open": {
      if (!sub) {
        throw new Error("Informe a URL. Exemplo: spark-bridge open https://example.com");
      }
      const data = await apiRequest(ctx, "POST", "/open-url", { url: sub });
      if (flags.json) printJson(data);
      else process.stdout.write(`URL aberta: ${sub}\n`);
      return;
    }

    case "mcp": {
      const action = sub || "test";
      if (action === "test") {
        const { init, sessionId, latencyMs } = await mcpInitialize(ctx);
        const toolsRes = await mcpRequest(
          ctx,
          { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
          sessionId
        );
        const tools = toolsRes.data?.result?.tools || [];
        if (flags.json) {
          printJson({
            ok: true,
            url: `${ctx.baseUrl}/mcp`,
            latency_ms: latencyMs,
            protocol_version: init.protocolVersion,
            server_info: init.serverInfo,
            tools_count: tools.length,
          });
        } else {
          process.stdout.write(`MCP OK (${latencyMs}ms)\n`);
          process.stdout.write(`Endpoint:  ${ctx.baseUrl}/mcp\n`);
          process.stdout.write(`Servidor:  ${init.serverInfo?.name || "spark-bridge"} v${init.serverInfo?.version || "?"}\n`);
          process.stdout.write(`Protocolo: ${init.protocolVersion || "?"}\n`);
          process.stdout.write(`Tools:     ${tools.length}\n`);
        }
        return;
      }
      if (action === "tools") {
        const { sessionId } = await mcpInitialize(ctx);
        const toolsRes = await mcpRequest(
          ctx,
          { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
          sessionId
        );
        const tools = toolsRes.data?.result?.tools || [];
        if (flags.json) {
          printJson(tools);
        } else {
          for (const t of tools) {
            process.stdout.write(`- ${t.name}${t.description ? `: ${t.description}` : ""}\n`);
          }
        }
        return;
      }
      if (action === "call") {
        const toolName = rest[0];
        if (!toolName) {
          throw new Error("Uso: spark-bridge mcp call <ferramenta> [json-args]");
        }
        let args = {};
        if (rest[1]) {
          try {
            args = JSON.parse(rest.slice(1).join(" "));
          } catch (err) {
            throw new Error(`Argumentos JSON inválidos: ${err.message}`);
          }
        }
        const { sessionId } = await mcpInitialize(ctx);
        const callRes = await mcpRequest(
          ctx,
          {
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: { name: toolName, arguments: args },
          },
          sessionId
        );
        const result = callRes.data?.result;
        if (flags.json) {
          printJson(result);
        } else if (result && Array.isArray(result.content)) {
          for (const item of result.content) {
            if (item.type === "text") {
              process.stdout.write(`${item.text}\n`);
            } else if (item.type === "image") {
              process.stdout.write(`[image ${item.mimeType || "unknown"}: ${String(item.data || "").length} chars base64]\n`);
            } else {
              printJson(item);
            }
          }
        } else {
          printJson(result);
        }
        if (result?.isError) {
          process.exitCode = 1;
        }
        return;
      }
      throw new Error(`Subcomando mcp inválido: "${action}". Use: test, tools ou call.`);
    }

    default:
      throw new Error(`Comando desconhecido: "${cmd}". Use --help para ver os comandos disponíveis.`);
  }
}

run().catch((err) => {
  process.stderr.write(`Erro: ${err.message}\n`);
  process.exit(1);
});
