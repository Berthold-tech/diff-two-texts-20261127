// makefun-diff 1.0.0, the house entry, make.fun's own reference program: the harness runs `node /bot/main.ts` (node22). It reads every case from /input/cases.json (a JSON
// array of {id, input}), answers each one alone with run() from solve.js, and writes /output/answers.json: a JSON
// array of the answers, one per case and in the cases' order. An entry keeps this driver and replaces solve.js with a
// faster module whose run(input) returns the same answer for every input. Outside a container MAKEFUN_INPUT_DIR and MAKEFUN_OUTPUT_DIR stand in for /input and /output.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';

// V8's incremental marking off, set before solve.js is imported so all of its work runs under it (the rules: the house
// baseline runs with --no-incremental-marking, and an entry may tune V8's flags too).
setFlagsFromString('--no-incremental-marking');

/** solve.js, imported by its URL (a .js module carries no types) and typed by its contract. */
const { run } = (await import(new URL('./solve.js', import.meta.url).href)) as { run: (input: unknown) => unknown };

// One small synthetic case through run() before the real cases: it warms up
// V8's JIT for the solver's hot paths (tokenising, LIS, segment Myers),
// which a fresh process would otherwise pay for inside the first real case.
// Measured locally: ~20 ms here, ~100-150 ms saved across the four cases.
// Deterministic and counted in the process's own CPU time like everything else.
{
  const wl: string[] = [];
  for (let i = 0; i < 3000; i++) wl.push(i % 7 === 0 ? '' : `line ${i} foo bar ${i % 13}\n`);
  const wOld = wl.join('');
  const wNew = wl.map((l, i) => (i % 20 === 0 ? `changed ${i}\n` : l)).join('');
  run({ old: wOld, new: wNew });
}

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const cases = JSON.parse(readFileSync(join(INPUT_DIR, 'cases.json'), 'utf8')) as { id: string; input: unknown }[];
const answers: unknown[] = [];
for (const c of cases) answers.push(run(c.input));
writeFileSync(join(OUTPUT_DIR, 'answers.json'), JSON.stringify(answers));
