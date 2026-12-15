import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { loadObservation } from './evidence.ts';
import { applyReplay } from './state.ts';
import { report } from './brief.ts';

const { values } = parseArgs({ options: {
  state: { type: 'string' },
  'provider-capture': { type: 'string' },
  fixture: { type: 'string' },
  case: { type: 'string', default: 'irene' },
  json: { type: 'boolean' },
} });

if (!['irene', 'pump'].includes(values.case!) || (values.case === 'pump' && values.fixture)) {
  console.error('Choose --case irene or --case pump. Fixtures use --case irene.');
  process.exit(1);
}
const capturePath = values['provider-capture'];
if (capturePath && (!values.state || values.fixture || values.case !== 'irene')) {
  console.error('Pass --state PATH with --provider-capture and omit --fixture and --case pump.');
  process.exit(1);
}
const observation = capturePath ?
  await (await import('./backtest/provider-capture.ts')).replayCapture(JSON.parse(readFileSync(capturePath, 'utf8'))) :
  loadObservation(values.fixture, values.case);
const outcome = applyReplay(values.state ?? '.greentick.sqlite', observation);
const result = report(observation, outcome);
process.stdout.write((values.json ? JSON.stringify(result) : result.brief) + '\n');
