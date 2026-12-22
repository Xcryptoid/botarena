// BotArena entry program (Node 22, standard library only).
//
// BotArena is a replayable duel arena for autonomous bots: two bot strategies
// bid hidden on 30 seeded delivery orders, twice with seats swapped, and every
// duel can be replayed order by order from its seed. The app itself is the
// static site under game/ (game/index.html plus ES modules, no build step, no
// network requests); this program hands it in.
//
// What it does, deterministically:
//   1. copies game/ and screenshots/ from beside this file into the output
//      directory (MAKEFUN_OUTPUT_DIR when set, otherwise /output),
//   2. writes dossier.json there with buildDossier from the vendored
//      make.fun game library (vendor/makefun-game.ts, byte-identical to the
//      kit's copy), under the competition's caps.
//
// Running it twice writes the same bytes: the copy is a plain recursive copy
// of committed files and buildDossier is a pure function of the copied tree.
//
// Local check:
//   mkdir -p /tmp/botarena-out
//   MAKEFUN_OUTPUT_DIR=/tmp/botarena-out node main.ts
// Play locally:
//   node serve.ts        then open http://localhost:8080

import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-game.ts';
import type { DossierCaps } from './vendor/makefun-game.ts';

/** Directory this file lives in — game/ and screenshots/ sit beside it. */
const repoRoot = fileURLToPath(new URL('.', import.meta.url));

/** Where the entry is handed in: the grader's /output, or a local stand-in. */
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

/**
 * The competition's dossier caps. Only text_max_bytes shapes the dossier
 * bytes; the rest refuse an entry the gate would refuse anyway (more than 4
 * screenshots or one over 256 KiB, more than 993 entries in game/, game/
 * over 48 MiB, a game/ path over 1000 bytes), so passing them here makes a
 * local run fail exactly where the gate would.
 */
const caps: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};

/** Copy one committed directory into the output, creating parents as needed. */
function copyTree(name: string): void {
  const from = join(repoRoot, name);
  const to = join(outputDir, name);
  mkdirSync(to, { recursive: true });
  if (existsSync(from)) {
    cpSync(from, to, { recursive: true });
  }
}

/** Hand the entry in: game/, screenshots/ and dossier.json in the output. */
function handInBotArena(): void {
  mkdirSync(outputDir, { recursive: true });
  copyTree('game');
  copyTree('screenshots');
  const dossier = buildDossier(outputDir, caps);
  writeFileSync(join(outputDir, 'dossier.json'), dossier);
  console.log(
    `BotArena handed in: game/, screenshots/ and dossier.json ` +
      `(${dossier.length} bytes) written to ${outputDir}`,
  );
}

handInBotArena();
