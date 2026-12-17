import fs from 'node:fs';

// Bulk IBAN checksum validator, tuned for raw CPU time.
// One pass over the input bytes; no regex, no per-line string work.
// Per candidate: strip spaces, uppercase, then require length 15..34,
// pattern [A-Z]{2}[0-9]{2}[A-Z0-9]+ and mod-97 == 1 over the IBAN with
// its first four characters moved to the end (A=10 .. Z=35).
// The rotation is folded on the fly: characters from position 4 onward
// feed the remainder as they arrive, the first four are applied last.

// Lookup tables indexed by byte value (after upper-casing a-z).
const UP = new Uint8Array(256);    // byte -> upper-cased byte
const CLS = new Uint8Array(256);   // 1 = letter, 2 = digit, 0 = other
const MUL = new Uint8Array(256);   // mod-97 multiplier: 100 letter, 10 digit
const ADD = new Uint8Array(256);   // mod-97 addend: 10..35 letter, 0..9 digit
for (let b = 0; b < 256; b++) {
  UP[b] = b >= 97 && b <= 122 ? b - 32 : b;
  const u = UP[b];
  if (u >= 65 && u <= 90) { CLS[b] = 1; MUL[b] = 100; ADD[b] = u - 55; }
  else if (u >= 48 && u <= 57) { CLS[b] = 2; MUL[b] = 10; ADD[b] = u - 48; }
}

const VALID = [32, 86, 65, 76, 73, 68, 10];              // " VALID\n"
const INVALID = [32, 73, 78, 86, 65, 76, 73, 68, 10];    // " INVALID\n"

// Validate every line in buf, return a Buffer of "<CC> VALID|INVALID\n".
function processBuffer(buf) {
  const n = buf.length;
  let cap = (n >> 1) + 4096;
  let out = Buffer.allocUnsafe(cap);
  let o = 0;

  // Per-line state.
  let len = 0;          // normalized (space-stripped) length
  let c0 = 0, c1 = 0;   // first two normalized bytes, upper-cased
  let bad = 0;          // pattern violation seen
  let rem = 0;          // mod-97 remainder over positions 4..end
  let h0 = 0, h1 = 0, h2 = 0, h3 = 0;  // first four bytes, folded last
  let pending = 0;      // current line holds raw bytes not yet emitted

  const emit = () => {
    if (o + 11 > cap) {
      const bigger = Buffer.allocUnsafe(cap * 2 + 4096);
      out.copy(bigger, 0, 0, o);
      out = bigger;
      cap = bigger.length;
    }
    let ok = 0;
    if (!bad && len >= 15 && len <= 34) {
      let r = (rem * MUL[h0] + ADD[h0]) % 97;
      r = (r * MUL[h1] + ADD[h1]) % 97;
      r = (r * MUL[h2] + ADD[h2]) % 97;
      r = (r * MUL[h3] + ADD[h3]) % 97;
      ok = r === 1 ? 1 : 0;
    }
    if (CLS[c0] === 1 && CLS[c1] === 1) { out[o++] = c0; out[o++] = c1; }
    else { out[o++] = 88; out[o++] = 88; }               // "XX"
    const tail = ok ? VALID : INVALID;
    for (let k = 0; k < tail.length; k++) out[o++] = tail[k];
    len = 0; c0 = 0; c1 = 0; bad = 0; rem = 0; pending = 0;
  };

  for (let i = 0; i < n; i++) {
    const b = buf[i];
    if (b === 10) { emit(); continue; }                  // '\n' ends a line
    pending = 1;
    if (b === 32 || b === 13) continue;                  // strip space, CR
    const u = UP[b];
    const cls = CLS[b];
    if (len === 0) c0 = u;
    else if (len === 1) c1 = u;
    if (len < 2) { if (cls !== 1) bad = 1; }
    else if (len < 4) { if (cls !== 2) bad = 1; }
    else if (cls === 0) bad = 1;
    if (len === 0) h0 = b;
    else if (len === 1) h1 = b;
    else if (len === 2) h2 = b;
    else if (len === 3) h3 = b;
    else if (cls !== 0) {
      rem = (rem * MUL[b] + ADD[b]) % 97;
    }
    len++;
  }
  if (pending) emit();   // final line without trailing newline
  return out.subarray(0, o);
}

// Interface, in priority order:
//   node main.ts <file>    validate that file, results to stdout
//   /input/<id>.in files   each validated into /output/<id>.out
//   stdin                  validated to stdout (sample-checker style)
// File mode never touches stdin, so an empty held-open pipe cannot hang it.
function runFileMode(names) {
  fs.mkdirSync('/output', { recursive: true });
  for (const name of names) {
    const id = name.slice(0, -3);
    const result = processBuffer(fs.readFileSync('/input/' + name));
    const dest = '/output/' + id + '.out';
    fs.writeFileSync(dest, result, { mode: 0o644 });
    fs.chmodSync(dest, 0o644);   // readable even if dest pre-existed
  }
}

function main() {
  const arg = process.argv[2];
  if (arg) {
    process.stdout.write(processBuffer(fs.readFileSync(arg)));
    return;
  }
  let names = null;
  try {
    names = fs.readdirSync('/input').filter((f) => f.endsWith('.in'));
  } catch {
    names = null;   // no /input directory: fall through to stdin
  }
  if (names && names.length > 0) {
    runFileMode(names);
    return;
  }
  if (process.stdin.isTTY) return;   // nothing piped in, nothing to do
  process.stdout.write(processBuffer(fs.readFileSync(0)));
}

main();
