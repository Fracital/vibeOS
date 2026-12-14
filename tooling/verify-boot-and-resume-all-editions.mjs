#!/usr/bin/env node
// 12-Edition Windows Boot & Resume Pixel Parity Suite + XFCE Desktop Verification.
//
// Usage:
//   node tooling/verify-boot-and-resume-all-editions.mjs [--json=/tmp/boot-resume-parity-report.json] [--out-dir=/tmp/boot-resume-parity]

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const VIBEBOX = '/home/dev/.local/bin/vibebox';

const EDITIONS = [
  { id: 'win101', preset: 'win101', name: 'Windows 1.01', taskbarHeight: 0, startStyle: 'classic-shell' },
  { id: 'win31', preset: 'win31', name: 'Windows 3.1', taskbarHeight: 0, startStyle: 'classic-shell' },
  { id: 'win95', preset: 'win95', name: 'Windows 95', taskbarHeight: 28, startStyle: 'left-button' },
  { id: 'win98', preset: 'win98', name: 'Windows 98', taskbarHeight: 28, startStyle: 'left-button' },
  { id: 'winme', preset: 'winme', name: 'Windows Me', taskbarHeight: 28, startStyle: 'left-button' },
  { id: 'winnt4', preset: 'winnt4', name: 'Windows NT 4.0', taskbarHeight: 28, startStyle: 'left-button' },
  { id: 'win2k', preset: 'win2k', name: 'Windows 2000', taskbarHeight: 28, startStyle: 'left-button' },
  { id: 'winxp', preset: 'winxp', name: 'Windows XP', taskbarHeight: 30, startStyle: 'left-button' },
  { id: 'win7', preset: 'tiny7', name: 'Windows 7', taskbarHeight: 40, startStyle: 'left-orb' },
  { id: 'win81', preset: 'tiny81', name: 'Windows 8.1', taskbarHeight: 40, startStyle: 'left-button' },
  { id: 'win10', preset: 'tiny10', name: 'Windows 10', taskbarHeight: 40, startStyle: 'left-button' },
  { id: 'win11', preset: 'tiny11', name: 'Windows 11', taskbarHeight: 48, startStyle: 'centered' },
];

function parseArgs(argv) {
  let jsonPath = '/tmp/boot-resume-parity-report.json';
  let outDir = '/tmp/boot-resume-parity';
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--json=')) {
      jsonPath = a.slice('--json='.length);
    } else if (a === '--json' && argv[i + 1]) {
      jsonPath = argv[++i];
    } else if (a.startsWith('--out-dir=')) {
      outDir = a.slice('--out-dir='.length);
    } else if (a === '--out-dir' && argv[i + 1]) {
      outDir = argv[++i];
    }
  }
  return { jsonPath, outDir };
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePng(buf) {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) {
    if (buf[i] !== sig[i]) {
      throw new Error('Invalid PNG signature');
    }
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let palette = null;
  let trns = null;
  const idatChunks = [];

  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd > buf.length) break;

    if (type === 'IHDR') {
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8];
      colorType = buf[dataStart + 9];
    } else if (type === 'PLTE') {
      palette = buf.subarray(dataStart, dataEnd);
    } else if (type === 'tRNS') {
      trns = buf.subarray(dataStart, dataEnd);
    } else if (type === 'IDAT') {
      idatChunks.push(buf.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  if (width === 0 || height === 0 || bitDepth !== 8) {
    throw new Error(`Unsupported PNG format: ${width}x${height} depth=${bitDepth}`);
  }

  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1;
  const stride = width * channels;
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const recon = new Uint8Array(height * stride);

  let inPos = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[inPos++];
    const rowStart = y * stride;
    const prevStart = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const byte = raw[inPos++];
      const a = x >= channels ? recon[rowStart + x - channels] : 0;
      const b = y > 0 ? recon[prevStart + x] : 0;
      const c = x >= channels && y > 0 ? recon[prevStart + x - channels] : 0;
      let val;
      if (filter === 0) val = byte;
      else if (filter === 1) val = (byte + a) & 0xff;
      else if (filter === 2) val = (byte + b) & 0xff;
      else if (filter === 3) val = (byte + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (byte + paethPredictor(a, b, c)) & 0xff;
      else throw new Error(`Unsupported PNG filter ${filter}`);
      recon[rowStart + x] = val;
    }
  }

  const data = new Uint8Array(width * height * 4);
  if (colorType === 6) {
    data.set(recon);
  } else if (colorType === 2) {
    for (let i = 0, j = 0; i < recon.length; i += 3, j += 4) {
      data[j] = recon[i];
      data[j + 1] = recon[i + 1];
      data[j + 2] = recon[i + 2];
      data[j + 3] = 255;
    }
  } else if (colorType === 3 && palette) {
    for (let i = 0, j = 0; i < recon.length; i++, j += 4) {
      const idx = recon[i];
      data[j] = palette[idx * 3] || 0;
      data[j + 1] = palette[idx * 3 + 1] || 0;
      data[j + 2] = palette[idx * 3 + 2] || 0;
      data[j + 3] = trns && idx < trns.length ? trns[idx] : 255;
    }
  } else if (colorType === 0) {
    for (let i = 0, j = 0; i < recon.length; i++, j += 4) {
      const g = recon[i];
      data[j] = g;
      data[j + 1] = g;
      data[j + 2] = g;
      data[j + 3] = 255;
    }
  } else if (colorType === 4) {
    for (let i = 0, j = 0; i < recon.length; i += 2, j += 4) {
      const g = recon[i];
      data[j] = g;
      data[j + 1] = g;
      data[j + 2] = g;
      data[j + 3] = recon[i + 1];
    }
  } else {
    throw new Error(`Unsupported PNG colorType=${colorType}`);
  }
  return { width, height, data };
}

function lumaStddev(img) {
  const { width, height, data } = img;
  const n = width * height;
  if (n === 0) return 0;
  let sum = 0;
  let sumSq = 0;
  for (let i = 0; i < data.length; i += 4) {
    const y = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
    sum += y;
    sumSq += y * y;
  }
  const mean = sum / n;
  return Math.sqrt(Math.max(0, sumSq / n - mean * mean));
}

function regionStats(img, x0, y0, x1, y1) {
  const { width, height, data } = img;
  const rx0 = Math.max(0, Math.min(width, x0));
  const ry0 = Math.max(0, Math.min(height, y0));
  const rx1 = Math.max(rx0, Math.min(width, x1));
  const ry1 = Math.max(ry0, Math.min(height, y1));
  let total = 0;
  let nonBlack = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumY = 0;
  let sumYSq = 0;
  const distinct = new Set();

  for (let y = ry0; y < ry1; y++) {
    for (let x = rx0; x < rx1; x++) {
      const i = (y * width + x) * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const a = data[i + 3];
      total++;
      if (a > 0 && (r > 4 || g > 4 || b > 4)) nonBlack++;
      sumR += r;
      sumG += g;
      sumB += b;
      const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      sumY += lum;
      sumYSq += lum * lum;
      if (distinct.size < 256) {
        distinct.add(((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2));
      }
    }
  }
  if (total === 0) {
    return { nonBlackRatio: 0, meanRgb: [0, 0, 0], lumaStddev: 0, distinctBuckets: 0 };
  }
  const meanY = sumY / total;
  return {
    nonBlackRatio: nonBlack / total,
    meanRgb: [sumR / total, sumG / total, sumB / total],
    lumaStddev: Math.sqrt(Math.max(0, sumYSq / total - meanY * meanY)),
    distinctBuckets: distinct.size,
  };
}

function rgbDist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function diffImages(imgA, imgB) {
  if (imgA.width !== imgB.width || imgA.height !== imgB.height) {
    return {
      sameDimensions: false,
      diffPixels: Math.max(imgA.width * imgA.height, imgB.width * imgB.height),
      totalPixels: Math.max(imgA.width * imgA.height, imgB.width * imgB.height),
      diffPct: 100,
      exactMatch: false,
    };
  }
  const totalPixels = imgA.width * imgA.height;
  let diffPixels = 0;
  for (let i = 0; i < imgA.data.length; i += 4) {
    if (
      imgA.data[i] !== imgB.data[i] ||
      imgA.data[i + 1] !== imgB.data[i + 1] ||
      imgA.data[i + 2] !== imgB.data[i + 2] ||
      imgA.data[i + 3] !== imgB.data[i + 3]
    ) {
      diffPixels++;
    }
  }
  return {
    sameDimensions: true,
    diffPixels,
    totalPixels,
    diffPct: Number(((diffPixels / totalPixels) * 100).toFixed(4)),
    exactMatch: diffPixels === 0,
  };
}

function runVibebox(args) {
  const t0 = performance.now();
  const stdout = execFileSync(VIBEBOX, args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { elapsedMs: Number((performance.now() - t0).toFixed(1)), stdout };
}

function verifyEdition(ed, outDir) {
  const bootPng = path.join(outDir, `${ed.id}-boot.png`);
  const boot2Png = path.join(outDir, `${ed.id}-boot2.png`);
  const resizedPng = path.join(outDir, `${ed.id}-1280x800.png`);
  const restoredPng = path.join(outDir, `${ed.id}-restored.png`);
  const interactivePng = path.join(outDir, `${ed.id}-interactive.png`);

  const run1 = runVibebox([
    'run', '--engine=native', ed.preset,
    '--frames', '2',
    '--png', bootPng,
  ]);

  const run2 = runVibebox([
    'run', '--engine=native', ed.preset,
    '--frames', '2',
    '--png', boot2Png,
    '--resize', '1280x800',
    '--frames', '2',
    '--png', resizedPng,
    '--resize', '1024x768',
    '--frames', '2',
    '--png', restoredPng,
    '--type', 'ver\\r',
    '--frames', '2',
    '--png', interactivePng,
  ]);

  const bootImg = decodePng(fs.readFileSync(bootPng));
  const boot2Img = decodePng(fs.readFileSync(boot2Png));
  const resizedImg = decodePng(fs.readFileSync(resizedPng));
  const restoredImg = decodePng(fs.readFileSync(restoredPng));
  const interactiveImg = decodePng(fs.readFileSync(interactivePng));

  const bootStd = lumaStddev(bootImg);
  const resizedStd = lumaStddev(resizedImg);
  const restoredStd = lumaStddev(restoredImg);
  const interactiveStd = lumaStddev(interactiveImg);

  const qTL = regionStats(bootImg, 0, 0, 512, 384);
  const qTR = regionStats(bootImg, 512, 0, 1024, 384);
  const qBL = regionStats(bootImg, 0, 384, 512, 768);
  const qBR = regionStats(bootImg, 512, 384, 1024, 768);

  const rightStrip = regionStats(resizedImg, 1024, 0, 1280, 800);
  const bottomStrip = regionStats(resizedImg, 0, 768, 1280, 800);

  let chromeCheck = false;
  let chromeDetail = '';
  if (ed.taskbarHeight > 0) {
    const tbY0 = bootImg.height - ed.taskbarHeight;
    const tbStats = regionStats(bootImg, 0, tbY0, bootImg.width, bootImg.height);
    const deskAboveTb = regionStats(bootImg, 640, tbY0 - 64, 960, tbY0 - 8);
    const startRegion = ed.startStyle === 'centered'
      ? regionStats(bootImg, 360, tbY0, 664, bootImg.height)
      : regionStats(bootImg, 0, tbY0, 110, bootImg.height);
    const iconCol = regionStats(bootImg, 0, 0, 96, Math.min(480, tbY0));
    const tbVsDeskDist = rgbDist(tbStats.meanRgb, deskAboveTb.meanRgb);
    chromeCheck =
      tbStats.nonBlackRatio > 0.5 &&
      (tbVsDeskDist > 6 || tbStats.distinctBuckets >= 3) &&
      startRegion.distinctBuckets >= 2 &&
      iconCol.distinctBuckets >= 2;
    chromeDetail = `taskbarDist=${tbVsDeskDist.toFixed(1)}, startColors=${startRegion.distinctBuckets}, iconColors=${iconCol.distinctBuckets}`;
  } else {
    const topBand = regionStats(bootImg, 0, 0, bootImg.width, 160);
    const centerBand = regionStats(bootImg, 120, 120, 760, 560);
    chromeCheck =
      topBand.nonBlackRatio > 0.5 &&
      centerBand.nonBlackRatio > 0.5 &&
      centerBand.distinctBuckets >= 2;
    chromeDetail = `classicShellColors=${centerBand.distinctBuckets}, topNonBlack=${topBand.nonBlackRatio.toFixed(2)}`;
  }

  const bootResumeDiff = diffImages(bootImg, boot2Img);
  const resizeRestoreDiff = diffImages(bootImg, restoredImg);
  const interactiveDiff = diffImages(bootImg, interactiveImg);

  const checks = {
    bootDimensionsOk: bootImg.width === 1024 && bootImg.height === 768,
    bootNonBlank: bootStd > 0.02,
    bootNoCornerClip:
      qTL.nonBlackRatio > 0.5 &&
      qTR.nonBlackRatio > 0.5 &&
      qBL.nonBlackRatio > 0.5 &&
      qBR.nonBlackRatio > 0.5,
    chromeAndShellVisible: chromeCheck,
    deterministicResume: bootResumeDiff.exactMatch,
    resizedDimensionsOk: resizedImg.width === 1280 && resizedImg.height === 800,
    resizedNonBlank: resizedStd > 0.02,
    resizedNoTopLeftClip: rightStrip.nonBlackRatio > 0.5 && bottomStrip.nonBlackRatio > 0.5,
    restoreExactParity: resizeRestoreDiff.exactMatch,
    interactiveNonBlank: interactiveImg.width === 1024 && interactiveImg.height === 768 && interactiveStd > 0.02,
  };

  const passed = Object.values(checks).every(Boolean);

  return {
    id: ed.id,
    preset: ed.preset,
    name: ed.name,
    passed,
    bootWallMs: run1.elapsedMs,
    resumeResizeWallMs: run2.elapsedMs,
    dimensions: {
      boot: `${bootImg.width}x${bootImg.height}`,
      resized: `${resizedImg.width}x${resizedImg.height}`,
      restored: `${restoredImg.width}x${restoredImg.height}`,
    },
    lumaStddev: {
      boot: Number(bootStd.toFixed(4)),
      resized: Number(resizedStd.toFixed(4)),
      restored: Number(restoredStd.toFixed(4)),
      interactive: Number(interactiveStd.toFixed(4)),
    },
    quadrantNonBlack: {
      tl: Number(qTL.nonBlackRatio.toFixed(3)),
      tr: Number(qTR.nonBlackRatio.toFixed(3)),
      bl: Number(qBL.nonBlackRatio.toFixed(3)),
      br: Number(qBR.nonBlackRatio.toFixed(3)),
    },
    resizedStripsNonBlack: {
      right1024to1280: Number(rightStrip.nonBlackRatio.toFixed(3)),
      bottom768to800: Number(bottomStrip.nonBlackRatio.toFixed(3)),
    },
    chromeDetail,
    pixelDiffPct: {
      bootVsResume: bootResumeDiff.diffPct,
      bootVsResizeRestore: resizeRestoreDiff.diffPct,
      bootVsInteractive: interactiveDiff.diffPct,
    },
    checks,
    artifacts: {
      bootPng,
      resizedPng,
      restoredPng,
      interactivePng,
    },
  };
}

function verifyXfce(outDir) {
  const xfceBootPng = path.join(outDir, 'xfce-boot.png');
  const xfceResumePng = path.join(outDir, 'xfce-resume.png');

  let bootResult = null;
  let parityScore = null;

  try {
    const run1 = runVibebox([
      'desktop', '--headless',
      '--size', '1024x768',
      '--ms', '500',
      '--png', xfceBootPng,
    ]);
    const run2 = runVibebox([
      'desktop', '--headless',
      '--size', '1024x768',
      '--ms', '500',
      '--png', xfceResumePng,
    ]);
    const img1 = decodePng(fs.readFileSync(xfceBootPng));
    const img2 = decodePng(fs.readFileSync(xfceResumePng));
    const std1 = lumaStddev(img1);
    const std2 = lumaStddev(img2);
    const qBR = regionStats(img1, 512, 384, 1024, 768);
    const topPanel = regionStats(img1, 0, 0, 1024, 28);
    const diff = diffImages(img1, img2);
    bootResult = {
      passed:
        img1.width === 1024 &&
        img1.height === 768 &&
        img2.width === 1024 &&
        img2.height === 768 &&
        std1 > 0.02 &&
        std2 > 0.02 &&
        qBR.nonBlackRatio > 0.5 &&
        topPanel.nonBlackRatio > 0.5,
      bootWallMs: run1.elapsedMs,
      resumeWallMs: run2.elapsedMs,
      dimensions: `${img1.width}x${img1.height}`,
      lumaStddev: {
        boot: Number(std1.toFixed(4)),
        resume: Number(std2.toFixed(4)),
      },
      bottomRightNonBlack: Number(qBR.nonBlackRatio.toFixed(3)),
      topPanelNonBlack: Number(topPanel.nonBlackRatio.toFixed(3)),
      bootVsResumeDiffPct: diff.diffPct,
      artifacts: { xfceBootPng, xfceResumePng },
    };
  } catch (err) {
    bootResult = {
      passed: false,
      error: String(err && err.message ? err.message : err),
    };
  }

  const xfceParityScript = path.join(ROOT, 'tooling', 'xfce-draw-parity.mjs');
  if (fs.existsSync(xfceParityScript)) {
    try {
      const out = execFileSync(process.execPath, [xfceParityScript, '--json'], {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 60000,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const parsed = JSON.parse(out);
      parityScore = {
        present: true,
        overallPct: parsed.overallParityPct ?? parsed.overall?.score ?? parsed.overallScore ?? parsed.score ?? null,
        componentCount: parsed.componentsCount ?? (Array.isArray(parsed.components) ? parsed.components.length : null),
        components: Array.isArray(parsed.components)
          ? parsed.components.map((c) => ({ id: c.id, overall: c.overall, checks: c.checks }))
          : null,
      };
    } catch (err) {
      parityScore = {
        present: true,
        error: String(err && err.message ? err.message : err),
      };
    }
  } else {
    parityScore = { present: false };
  }

  return {
    passed: Boolean(bootResult && bootResult.passed),
    desktopBoot: bootResult,
    drawParity: parityScore,
  };
}

function main() {
  const { jsonPath, outDir } = parseArgs(process.argv.slice(2));
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(path.dirname(jsonPath), { recursive: true });

  const startedAt = new Date().toISOString();
  const editionResults = [];

  for (const ed of EDITIONS) {
    try {
      const res = verifyEdition(ed, outDir);
      editionResults.push(res);
      const status = res.passed ? 'PASS' : 'FAIL';
      console.log(
        `[${status}] ${ed.id.padEnd(7)} (${ed.preset.padEnd(6)}) ` +
        `std=${res.lumaStddev.boot.toFixed(3)} ` +
        `resumeDiff=${res.pixelDiffPct.bootVsResume}% ` +
        `restoreDiff=${res.pixelDiffPct.bootVsResizeRestore}% ` +
        `right=${res.resizedStripsNonBlack.right1024to1280} ` +
        `bottom=${res.resizedStripsNonBlack.bottom768to800} ` +
        `(${res.chromeDetail})`
      );
    } catch (err) {
      editionResults.push({
        id: ed.id,
        preset: ed.preset,
        name: ed.name,
        passed: false,
        error: String(err && err.message ? err.message : err),
      });
      console.log(`[FAIL] ${ed.id.padEnd(7)} (${ed.preset.padEnd(6)}) ERROR: ${err.message}`);
    }
  }

  const xfce = verifyXfce(outDir);
  console.log(
    `[${xfce.passed ? 'PASS' : 'FAIL'}] xfce    ` +
    `std=${xfce.desktopBoot?.lumaStddev?.boot ?? 'n/a'} ` +
    `resumeDiff=${xfce.desktopBoot?.bootVsResumeDiffPct ?? 'n/a'}% ` +
    `drawParity=${xfce.drawParity?.overallPct ?? 'n/a'}%`
  );

  const passedEditions = editionResults.filter((r) => r.passed).length;
  const allPassed = passedEditions === EDITIONS.length && xfce.passed;

  const report = {
    startedAt,
    completedAt: new Date().toISOString(),
    allPassed,
    summary: {
      editionsPassed: passedEditions,
      editionsTotal: EDITIONS.length,
      xfcePassed: xfce.passed,
      xfceDrawParityPct: xfce.drawParity?.overallPct ?? null,
    },
    editions: editionResults,
    xfce,
  };

  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`\nWrote report: ${jsonPath}`);
  console.log(
    `Result: ${passedEditions}/${EDITIONS.length} Windows editions passed, ` +
    `XFCE boot=${xfce.passed ? 'PASS' : 'FAIL'}, XFCE draw parity=${xfce.drawParity?.overallPct ?? 'n/a'}%`
  );

  process.exit(allPassed ? 0 : 1);
}

main();
