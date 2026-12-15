// Recreate the original version in an isolated directory. The original checker
// verifies its own source, the monitor and the frozen protocol before replay.
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
export function reproduce(folder, sources) {
  const root = new URL('../../',import.meta.url);
  const temp = mkdtempSync(join(tmpdir(),'greentick-original-'));
  const sub = 'backtest/cohort-v2/'+folder;
  try {
    cpSync(new URL('frozen/state.ts',import.meta.url),join(temp,'state.ts'));
    for (const item of ['config/irene.json','backtest','brief.ts','replay.ts','watch-config.ts']) {
      cpSync(new URL(item,root),join(temp,item),{recursive:true});
    }
    for (const item of ['live-evidence.ts','cutoff.ts','policy.ts','evidence.ts',...sources,sub+'/check.mjs']) {
      cpSync(new URL(folder+'/frozen/'+item.split('/').at(-1),import.meta.url),join(temp,item));
    }
    process.stdout.write(execFileSync(process.execPath,[sub+'/check.mjs'],{cwd:temp}));
  } finally { rmSync(temp,{recursive:true,force:true}); }
}
