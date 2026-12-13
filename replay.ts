import { parseArgs } from 'node:util';
import { loadObservation } from './evidence.ts';
import { applyReplay } from './state.ts';
import { report } from './brief.ts';

const { values } = parseArgs({ options: {
  state: { type: 'string', default: '.greentick.sqlite' },
  fixture: { type: 'string' },
  case: { type: 'string', default: 'irene' },
  json: { type: 'boolean' },
} });

if (!['irene', 'pump'].includes(values.case!) || (values.case === 'pump' && values.fixture)) {
  console.error('Choose --case irene or --case pump. Fixtures use --case irene.');
  process.exit(1);
}
const observation = loadObservation(values.fixture, values.case);
const outcome = applyReplay(values.state!, observation);
const result = report(observation, outcome);
process.stdout.write((values.json ? JSON.stringify(result) : result.brief) + '\n');
