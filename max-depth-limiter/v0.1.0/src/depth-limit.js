const Z_WORD = /\bZ\s*([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][-+]?\d+)?)/i;
const G_WORD = /\bG\s*(\d+(?:\.\d+)?)/gi;
const AXIS_WORD = /\b([XYZ])\s*([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][-+]?\d+)?)/gi;
const NON_PROGRAM_MOTION = /\bG\s*(?:10|38(?:\.\d+)?|43(?:\.1)?|49|53|92)\b/i;
const DYNAMIC_CODE = /(?:\[[^\]]*\]|#[0-9A-Z_]+|\b(?:WHILE|ENDWHILE|REPEAT|ENDREPEAT|SUB|ENDSUB|CALL|M98|M99|G65|G66|G67)\b)/i;
const NEVER_SAFE_TO_REWRITE = /\bG\s*(?:28|30)\b/i;

function splitLine(raw) {
  const semicolon = raw.indexOf(';');
  let codeEnd = semicolon < 0 ? raw.length : semicolon;
  let depth = 0;
  for (let i = 0; i < codeEnd; i++) {
    if (raw[i] === '(') depth++;
    else if (raw[i] === ')' && depth) depth--;
  }
  return { code: raw.slice(0, codeEnd).replace(/\([^)]*\)/g, ''), commentStart: codeEnd };
}

function sourceZToken(raw) {
  let inComment = false;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === ';' && !inComment) break;
    if (raw[i] === '(') { inComment = true; continue; }
    if (raw[i] === ')' && inComment) { inComment = false; continue; }
    if (inComment) continue;
    if ((raw[i] === 'Z' || raw[i] === 'z') && (i === 0 || !/[A-Za-z0-9_]/.test(raw[i - 1]))) {
      const match = raw.slice(i).match(/^Z\s*([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][-+]?\d+)?)/i);
      if (match) return { index: i + match[0].indexOf(match[1]), value: match[1] };
    }
  }
  return null;
}

function words(line) {
  return [...line.matchAll(AXIS_WORD)].map((match) => ({ axis: match[1].toUpperCase(), value: Number(match[2]), start: match.index, length: match[0].length }));
}

function scan(text, assumedUnits = 'mm') {
  if (!text.trim()) throw new Error('The selected file is empty.');
  const lines = text.split(/(\r?\n)/);
  let unitsPerMm = assumedUnits === 'in' ? 25.4 : 1;
  let declaredUnits = null;
  let absolute = true;
  let motion = null;
  let zMm = 0;
  let cycle = false;
  const records = [];
  let minCutZ = Infinity;
  let maxCutZ = -Infinity;

  for (let i = 0; i < lines.length; i += 2) {
    const raw = lines[i];
    const { code } = splitLine(raw);
    if (!code.trim()) { records.push({ raw }); continue; }
    if (DYNAMIC_CODE.test(code)) throw new Error(`Line ${records.length + 1} uses a macro, subprogram, or probing cycle that this version cannot safely rewrite.`);
    if (NON_PROGRAM_MOTION.test(code)) throw new Error(`Line ${records.length + 1} changes coordinates, uses tool length compensation, machine coordinates, or probing. This version needs ordinary work-coordinate Z moves.`);
    if (NEVER_SAFE_TO_REWRITE.test(code)) throw new Error(`Line ${records.length + 1} uses a machine return (G28/G30). This version cannot establish the following Z position safely.`);

    const gCodes = [...code.matchAll(G_WORD)].map((match) => Number(match[1]));
    for (const g of gCodes) {
      if (g === 20) { unitsPerMm = 25.4; declaredUnits ||= 'in'; }
      else if (g === 21) { unitsPerMm = 1; declaredUnits ||= 'mm'; }
      else if (g === 90) absolute = true;
      else if (g === 91) absolute = false;
      else if (g === 0 || g === 1 || g === 2 || g === 3) motion = g;
      else if ([73, 81, 82, 83, 85, 86, 89].includes(g)) { motion = g; cycle = true; }
      else if (g === 80) cycle = false;
    }

    const axisWords = words(code);
    const zWord = axisWords.find((word) => word.axis === 'Z');
    const xOrY = axisWords.some((word) => word.axis === 'X' || word.axis === 'Y');
    let nextZmm = zMm;
    if (zWord) nextZmm = absolute ? zWord.value * unitsPerMm : zMm + zWord.value * unitsPerMm;
    const cutting = motion !== 0 && (motion !== null) && (cycle || axisWords.length > 0 || xOrY);
    if (cutting) {
      minCutZ = Math.min(minCutZ, nextZmm);
      maxCutZ = Math.max(maxCutZ, nextZmm);
    }
    records.push({ raw, code, zWord, unitsPerMm, absolute, motion, cycle });
    if (zWord) zMm = nextZmm;
  }

  if (!Number.isFinite(minCutZ) || !Number.isFinite(maxCutZ) || (Math.abs(minCutZ) < 1e-9 && Math.abs(maxCutZ) < 1e-9)) {
    throw new Error('No measurable non-rapid Z depth was found. The file needs ordinary programmed Z values for feed moves.');
  }
  return { records, minCutZ, maxCutZ, declaredUnits: declaredUnits || 'mm', hasUnitWord: Boolean(declaredUnits) };
}

export function analyzeDepth(text, direction = 'negative', assumedUnits = 'mm') {
  const scanned = scan(text, assumedUnits);
  const depthMm = direction === 'negative' ? Math.max(0, -scanned.minCutZ) : Math.max(0, scanned.maxCutZ);
  if (!(depthMm > 0)) throw new Error(`No positive-Z cutting depth was found. Choose the correct down direction or check the file's Z0.`);
  return { ...scanned, direction, depthMm };
}

export function limitDepth(text, maxDepthMm, direction = 'negative', assumedUnits = 'mm') {
  if (!Number.isFinite(maxDepthMm) || maxDepthMm < 0) throw new Error('Maximum depth must be zero or greater.');
  const scanned = analyzeDepth(text, direction, assumedUnits);
  const limitMm = direction === 'negative' ? -maxDepthMm : maxDepthMm;
  const chunks = text.split(/(\r?\n)/);
  let zMm = 0;
  let unitsPerMm = assumedUnits === 'in' ? 25.4 : 1;
  let absolute = true;
  let motion = null;
  let cycle = false;
  let clipped = 0;
  let out = '';

  for (let i = 0; i < chunks.length; i += 2) {
    const raw = chunks[i];
    const { code } = splitLine(raw);
    if (code.trim()) {
      const gCodes = [...code.matchAll(G_WORD)].map((match) => Number(match[1]));
      for (const g of gCodes) {
        if (g === 20) unitsPerMm = 25.4;
        else if (g === 21) unitsPerMm = 1;
        else if (g === 90) absolute = true;
        else if (g === 91) absolute = false;
        else if (g === 0 || g === 1 || g === 2 || g === 3) motion = g;
        else if ([73, 81, 82, 83, 85, 86, 89].includes(g)) { motion = g; cycle = true; }
        else if (g === 80) cycle = false;
      }
      const zToken = sourceZToken(raw);
      if (zToken) {
        const value = Number(zToken.value);
        const targetMm = absolute ? value * unitsPerMm : zMm + value * unitsPerMm;
        const deeper = direction === 'negative' ? targetMm < limitMm - 1e-9 : targetMm > limitMm + 1e-9;
        if (deeper) {
          const replacement = absolute ? limitMm / unitsPerMm : (limitMm - zMm) / unitsPerMm;
          const fixed = Number(replacement.toFixed(6)).toString();
          const start = zToken.index;
          const end = start + zToken.value.length;
          out += raw.slice(0, start) + fixed + raw.slice(end);
          zMm = limitMm;
          clipped++;
          continue;
        }
        zMm = targetMm;
      }
      // `motion` and `cycle` are retained here to keep the parser's modal scan
      // aligned with analyzeDepth and to make repeated canned-cycle blocks explicit.
      void motion; void cycle;
    }
    out += raw;
    if (i + 1 < chunks.length) out += chunks[i + 1];
  }
  if (!clipped && scanned.depthMm > maxDepthMm + 1e-9) throw new Error('The selected limit is shallower than the measured cut, but no explicit Z destination could be adjusted.');
  return { text: out, clipped, depthMm: scanned.depthMm };
}
