// Windows without sh: shell work goes to Windows PowerShell (powershell.exe, on every Windows).
// A script is passed whole as -EncodedCommand (base64 of UTF-16LE), so no command-line quoting can
// mangle it; values go into it as single-quoted literals (psq) or as base64 text (psText).

import { exec, home } from "herdr";

export const windows = () => /^[A-Za-z]:/.test(home());

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function base64(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
    out += B64[a >> 2] + B64[((a & 3) << 4) | ((b ?? 0) >> 4)]
      + (b === undefined ? "=" : B64[((b & 15) << 2) | ((c ?? 0) >> 6)])
      + (c === undefined ? "=" : B64[c & 63]);
  }
  return out;
}
function utf16le(s) {
  const out = [];
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); out.push(c & 255, c >> 8); }
  return out;
}
function utf8(s) {
  const out = [];
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return out;
}

// A single-quoted PowerShell literal. PowerShell also ends one at curly single quotes: double those too.
export const psq = (s) => `'${String(s).replace(/['‘’‚‛]/g, "$&$&")}'`;
// An expression that evaluates to exactly this text, however long or odd (UTF-8, as base64).
export const psText = (s) => `[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${base64(utf8(String(s)))}'))`;

// Print UTF-8, so paths come back intact, and stop at the first error with its message as plain
// text on stderr and exit code 1 (left alone, PowerShell writes errors there as CLIXML).
const wrap = (script) => [
  "$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'",
  "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)",
  "try {",
  script,
  "} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }",
].join("\n");

// powershell.exe's arguments for a script.
export const psArgs = (script) => ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", base64(utf16le(wrap(script)))];

// Runs a script: { code, stdout, stderr }, its output lines without \r.
export async function ps(script, options = {}) {
  const r = await exec("powershell", psArgs(script), options);
  return { ...r, stdout: (r.stdout ?? "").replace(/\r\n/g, "\n"), stderr: (r.stderr ?? "").replace(/\r\n/g, "\n") };
}

// Writes UTF-8 text anywhere (Herdr's own writeTextFile is for the app's folder). `bom`: with a
// byte order mark, which Windows PowerShell needs to read a .ps1 with non-ASCII text as UTF-8.
export async function writeFileWin(path, text, { bom = false } = {}) {
  const r = await ps(`[IO.File]::WriteAllText(${psq(path)}, ${psText(text)}, [Text.UTF8Encoding]::new($${bom}))`);
  if (r.code !== 0) throw new Error(r.stderr.trim() || `Couldn't write ${path}.`);
}
