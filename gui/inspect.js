"use strict";

function sha1(text) {
  const bytes = [];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
  }
  const bitLength = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  const hi = Math.floor(bitLength / 0x100000000);
  const lo = bitLength >>> 0;
  bytes.push((hi >>> 24) & 0xff, (hi >>> 16) & 0xff, (hi >>> 8) & 0xff, hi & 0xff);
  bytes.push((lo >>> 24) & 0xff, (lo >>> 16) & 0xff, (lo >>> 8) & 0xff, lo & 0xff);

  let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0;
  const w = new Array(80);
  for (let offset = 0; offset < bytes.length; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = ((bytes[offset + i * 4] << 24) | (bytes[offset + i * 4 + 1] << 16) | (bytes[offset + i * 4 + 2] << 8) | bytes[offset + i * 4 + 3]) >>> 0;
    }
    for (let i = 16; i < 80; i++) {
      const x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
      w[i] = ((x << 1) | (x >>> 31)) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let i = 0; i < 80; i++) {
      let f, k;
      if (i < 20) { f = (b & c) | (~b & d); k = 0x5a827999; }
      else if (i < 40) { f = b ^ c ^ d; k = 0x6ed9eba1; }
      else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc; }
      else { f = b ^ c ^ d; k = 0xca62c1d6; }
      const temp = ((((a << 5) | (a >>> 27)) >>> 0) + f + e + k + w[i]) >>> 0;
      e = d; d = c; c = ((b << 30) | (b >>> 2)) >>> 0; b = a; a = temp;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
  }
  return [h0, h1, h2, h3, h4].map((value) => value.toString(16).padStart(8, "0")).join("");
}

function createInspect(Process) {
  function normalizePath(value) {
    const abs = value.startsWith("/");
    const out = [];
    for (const part of value.split("/")) {
      if (!part || part === ".") continue;
      if (part === "..") out.pop();
      else out.push(part);
    }
    return (abs ? "/" : "") + out.join("/") || (abs ? "/" : ".");
  }

  function expand(value, home) {
    const trimmed = String(value || "").trim();
    if (trimmed === "~") return home || "/";
    if (trimmed.startsWith("~/")) return normalizePath((home || "/") + "/" + trimmed.slice(2));
    if (trimmed.startsWith("/")) return normalizePath(trimmed);
    return normalizePath((home || "/") + "/" + trimmed);
  }

  function remotePath(host, pathname) {
    const clean = String(pathname || "")
      .replace(/^\/+/, "")
      .replace(/\.git\/?$/, "")
      .replace(/\/+$/, "");
    if (!host || !clean) return "";
    return host.toLowerCase() + "/" + clean;
  }

  function normalizeRemote(raw) {
    const value = String(raw || "").trim();
    if (!value) return "";
    const scheme = value.match(/^([a-z][a-z0-9+.-]*):\/\//i);
    if (scheme) {
      if (scheme[1].toLowerCase() === "file") return "";
      const rest = value.slice(scheme[0].length);
      const slash = rest.indexOf("/");
      const host = (slash >= 0 ? rest.slice(0, slash) : rest).replace(/^.*@/, "");
      const pathname = slash >= 0 ? rest.slice(slash) : "";
      return remotePath(host, pathname);
    }
    const scp = value.match(/^([^@/:]+@)?([^/:]+):(.+)$/);
    if (scp) return remotePath(scp[2], scp[3]);
    return "";
  }

  function remoteId(remote) {
    if (!remote) return "";
    return sha1("git-remote:" + remote);
  }

  async function git(cwd, args) {
    try {
      const out = await Process.RunAsync({
        program: "git",
        args: ["-C", cwd].concat(args),
        timeout: 10,
      });
      return {
        code: out.ok ? 0 : (typeof out.code === "number" ? out.code : 1),
        stdout: out.stdout || "",
        stderr: out.stderr || out.error || "",
      };
    } catch (cause) {
      return { code: 1, stdout: "", stderr: cause instanceof Error ? cause.message : String(cause) };
    }
  }

  async function cat(file) {
    try {
      const out = await Process.RunAsync({ program: "cat", args: ["--", file], timeout: 5 });
      if (!out.ok) return "";
      return out.stdout || "";
    } catch (cause) {
      return "";
    }
  }

  async function readOpencodeFile(commonDir) {
    if (!commonDir) return "";
    try {
      const value = (await cat(commonDir.replace(/\/+$/, "") + "/opencode")).trim();
      return /^[\x20-\x7e]+$/.test(value) ? value : "";
    } catch (cause) {
      return "";
    }
  }

  async function homeDir() {
    try {
      const out = await Process.RunAsync({ program: "printenv", args: ["HOME"], timeout: 5 });
      const value = (out.stdout || "").trim();
      if (value) return value;
    } catch (cause) {
      // Fall through to the default.
    }
    return "";
  }

  async function inspectPath(input, home) {
    const target = expand(input && input.path, home);
    const info = {
      path: target,
      exists: false,
      isDirectory: false,
      isGit: false,
      repoRoot: "",
      commonDir: "",
      remote: "",
      normalizedRemote: "",
      rootCommits: [],
      opencodeFileId: "",
      resolvedId: "",
      source: "none",
      error: "",
    };

    const listing = await Process.RunAsync({ program: "stat", args: ["-L", "-c", "%F", "--", target], timeout: 5 });
    if (!listing.ok) {
      info.error = (listing.stderr || listing.error || "Caminho não encontrado.").trim();
      return info;
    }
    info.exists = true;
    info.isDirectory = (listing.stdout || "").trim() === "directory";
    if (!info.isDirectory) {
      info.error = "O caminho não é uma pasta.";
      return info;
    }

    const inside = await git(target, ["rev-parse", "--is-inside-work-tree"]);
    if (inside.code !== 0 || inside.stdout.trim() !== "true") {
      info.error = (inside.stderr || "O caminho não está em um repositório git.").trim();
      return info;
    }
    info.isGit = true;

    const results = await Promise.all([
      git(target, ["rev-parse", "--show-toplevel"]),
      git(target, ["rev-parse", "--git-common-dir"]),
      git(target, ["config", "--get", "remote.origin.url"]),
    ]);
    const root = results[0], common = results[1], remote = results[2];

    info.repoRoot = root.code === 0 ? root.stdout.trim() : target;
    const commonRaw = common.code === 0 ? common.stdout.trim() : "";
    info.commonDir = commonRaw ? normalizePath((info.repoRoot || target) + "/" + commonRaw) : "";
    info.remote = remote.code === 0 ? remote.stdout.trim() : "";
    info.normalizedRemote = normalizeRemote(info.remote);

    const roots = await git(target, ["rev-list", "--max-parents=0", "HEAD"]);
    if (roots.code === 0) {
      info.rootCommits = roots.stdout
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => /^[0-9a-f]{40,64}$/.test(line));
    }

    info.opencodeFileId = await readOpencodeFile(info.commonDir);

    if (info.opencodeFileId) {
      info.resolvedId = info.opencodeFileId;
      info.source = "opencode";
    } else if (info.normalizedRemote) {
      info.resolvedId = remoteId(info.normalizedRemote);
      info.source = "remote";
    } else if (info.rootCommits[0]) {
      info.resolvedId = info.rootCommits[0];
      info.source = "root";
    }

    if (!info.resolvedId) {
      info.error = "Não foi possível resolver um id para este caminho.";
    }

    return info;
  }

  return { homeDir, inspectPath };
}

module.exports = { sha1, createInspect };
