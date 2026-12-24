// The demo session: made-up content in Claude Code's real transcript format, so the demo and a
// real session go through the same parser. It shows the classic flow, where every request carries
// the whole conversation (thread: create). The usage figures are computed from the content.
const tok = (s) => Math.ceil(s.length / 3.2);
const SHARED_CACHE = 11620; // tools + system prompt: the shared part that comes from cache even on the first request

export function buildDemo() {
  const rows = [];
  let clock = Date.parse('2026-12-24T09:12:04.000Z');
  let seq = 0;
  let prevReq = null;
  let messages = 0;
  let tail = 0;
  let prevTotal = 0;
  let prevOut = 0;
  let fresh = 0;
  let cold = true;
  const id = (p) => p + String(++seq).padStart(4, '0');
  const at = () => new Date(clock).toISOString();
  const common = () => ({ uuid: id('u'), timestamp: at(), sessionId: 'demo', version: '2.1.337', isSidechain: false });
  const wait = (s) => { clock += Math.round(s * 1000); };

  const note = (type, body, extra) => {
    rows.push({ type: 'attachment', attachment: { type, ...extra }, rendered: [{ content: '<system-reminder>\n' + body + '\n</system-reminder>' }], ...common() });
    fresh += tok(body);
  };
  const hook = (event, tool, toolUseID) => rows.push({ type: 'attachment', attachment: { type: 'hook_success', hookEvent: event, hookName: event + ':' + tool, toolUseID }, ...common() });
  const prompt = (text) => {
    rows.push({ type: 'user', message: { role: 'user', content: text }, origin: { kind: 'human' }, promptSource: 'typed', ...common() });
    fresh += tok(text); tail++;
  };
  const steer = (text, queuedAt) => {
    const body = 'The user sent a new message while you were working:\n' + text + '\n\nThis is how Claude Code surfaces messages the user sends mid-turn — within the running turn, often alongside the next tool result, rather than as a separate conversation turn. Address the message above as you continue this turn.';
    rows.push({ ...common(), type: 'attachment', attachment: { type: 'queued_command', prompt: text, origin: { kind: 'human' }, humanTurn: true, timestamp: queuedAt }, rendered: [{ content: '<system-reminder>\n' + body + '\n</system-reminder>' }], timestamp: queuedAt });
    fresh += tok(body);
  };
  const result = (toolUseId, name, text) => {
    rows.push({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: text, is_error: false }] }, ...common() });
    hook('PostToolUse', name, toolUseId);
    fresh += tok(text);
  };

  // Sends the request, writes the reply row by row and returns its tool_use ids.
  const turn = (blocks) => {
    const req = id('req');
    rows.push({ type: 'api-request', id: req, timestamp: at(), shapeHash: 'shape', base: prevReq || undefined, thread: { type: 'create' }, keep: messages, tail: Array.from({ length: tail + 1 }, () => id('h')), params: { model: 'claude-opus-5-6' }, cacheControl: [{ path: ['system', 1], value: { type: 'ephemeral', ttl: '1h', scope: 'global' } }, { path: ['messages', 0], value: { type: 'ephemeral', ttl: '1h' } }] });
    const total = prevTotal ? prevTotal + prevOut + fresh : SHARED_CACHE + fresh;
    const read = cold ? SHARED_CACHE : prevTotal;
    const out = blocks.reduce((a, b) => a + (b.think || tok(b.text || JSON.stringify(b.input)) + 12), 0);
    const usage = { input_tokens: 2, cache_creation_input_tokens: total - read - 2, cache_read_input_tokens: read, output_tokens: out };
    const msg = id('msg');
    const uses = blocks.some((b) => b.name);
    const ids = [];
    wait(1.6);
    for (const b of blocks) {
      wait(b.took || 0.7);
      const useId = b.name ? id('toolu') : undefined;
      const content = b.name ? { type: 'tool_use', id: useId, name: b.name, input: b.input } : b.think ? { type: 'thinking', thinking: b.text } : { type: 'text', text: b.text };
      rows.push({ type: 'assistant', requestRef: req, message: { id: msg, role: 'assistant', model: 'claude-opus-5-6', content: [content], stop_reason: uses ? 'tool_use' : 'end_turn', usage }, ...common() });
      if (useId) { ids.push(useId); hook('PreToolUse', b.name, useId); }
    }
    prevReq = req; prevTotal = total; prevOut = out; messages += tail + 1; tail = 1; fresh = 0; cold = false;
    return ids;
  };

  // --- Session start: what loads before you type anything ---
  const names = ['Bash', 'Read', 'Edit', 'Write', 'Grep', 'Glob', 'Agent', 'Skill', 'WebFetch', 'WebSearch', 'AskUserQuestion', 'TaskCreate', 'TaskUpdate', 'NotebookEdit'];
  const toolDefs = names.map((name) => ({ name, description: 'The ' + name + ' tool. ' + 'When to use it, its limits and its parameters are described here at length. '.repeat(13), input_schema: { type: 'object', properties: {} } }));
  rows.push({ type: 'custom-title', customTitle: 'Demo: fix the auth tests', sessionId: 'demo' });
  rows.push({ type: 'api-request-shape', shapeHash: 'shape', timestamp: at(), shape: { system: [{ type: 'text', text: "You are Claude Code, Anthropic's official CLI for Claude." }, { type: 'text', text: 'You are an agent working with the user toward their goals, using your own judgment along the way. (shortened)' }], tools: toolDefs } });

  prompt('the auth tests are failing, find out why and fix them');
  note('environment', '# Environment\n - Primary working directory: ~/projects/shop-api\n - Is a git repository: true\n - Platform: darwin\n - Shell: zsh');
  note('instructions', '# CLAUDE.md\n' + ['Tests: npm test -- <file>', 'Durations in config are in seconds.', 'Commit messages follow Conventional Commits.', 'Update docs/api.md when the public API changes.', 'Ask before adding a dependency.'].map((l) => '- ' + l).join('\n'));
  note('skill_listing', 'The following skills are available:\n' + ['code-review', 'simplify', 'security-review', 'pdf', 'xlsx', 'docx', 'pptx', 'run', 'loop', 'schedule', 'init', 'dataviz', 'claude-api', 'update-config'].map((s) => '- ' + s + ': ' + 'A long description of what this skill does and when Claude should reach for it. '.repeat(9)).join('\n'));
  hook('UserPromptSubmit', 'prompt', '');

  // Turn 1
  let [a] = turn([{ think: 96, text: 'I need to see the failure first.' }, { text: 'Running the tests first to see the failure.' }, { name: 'Bash', input: { command: 'npm test -- auth', description: 'Run the auth tests' } }]);
  wait(6.2);
  result(a, 'Bash', ' FAIL  test/auth.test.ts\n  issueTokens\n    ✓ returns an access token (4 ms)\n    ✕ access token expires after 15 minutes (11 ms)\n    ✕ rejects an expired token (6 ms)\n\n  ● access token expires after 15 minutes\n\n    expect(received).toBe(expected)\n    Expected: 900\n    Received: 900000\n\n      21 |   const { exp, iat } = decode(accessToken);\n    > 22 |   expect(exp - iat).toBe(15 * 60);\n         |                     ^\n\n  ● rejects an expired token\n\n    Expected: TokenExpiredError\n    Received: undefined\n\nTests:       2 failed, 1 passed, 3 total\nTime:        5.418 s');

  // Turn 2: two reads in parallel
  let b;
  [a, b] = turn([{ name: 'Read', input: { file_path: 'src/auth.ts' } }, { name: 'Read', input: { file_path: 'test/auth.test.ts' }, took: 0.4 }]);
  wait(0.3);
  result(a, 'Read', "1  import jwt from 'jsonwebtoken';\n2  import { config } from './config';\n3\n4  const ACCESS_TTL = 15 * 60 * 1000;\n5  const REFRESH_TTL = 30 * 24 * 60 * 60;\n6\n7  export function issueTokens(userId: string) {\n8    const accessToken = jwt.sign({ sub: userId }, config.jwtSecret, {\n9      expiresIn: ACCESS_TTL,\n10   });\n11   const refreshToken = jwt.sign({ sub: userId, type: 'refresh' }, config.jwtSecret, {\n12     expiresIn: REFRESH_TTL,\n13   });\n14   return { accessToken, refreshToken };\n15 }\n16\n17 export function verify(token: string) {\n18   return jwt.verify(token, config.jwtSecret);\n19 }");
  wait(0.1);
  result(b, 'Read', "1  import { decode, issueTokens, verify } from '../src/auth';\n2\n3  describe('issueTokens', () => {\n4    beforeEach(() => jest.useFakeTimers());\n5    afterEach(() => jest.useRealTimers());\n...\n19   it('access token expires after 15 minutes', () => {\n20     const { accessToken } = issueTokens('u1');\n21     const { exp, iat } = decode(accessToken);\n22     expect(exp - iat).toBe(15 * 60);\n23   });\n24\n25   it('rejects an expired token', () => {\n26     const { accessToken } = issueTokens('u1');\n27     jest.advanceTimersByTime(16 * 60 * 1000);\n28     expect(() => verify(accessToken)).toThrow('jwt expired');\n29   });\n30 });");

  // Turn 3
  [a] = turn([{ think: 148, text: 'expiresIn takes seconds when given a number; the code passes milliseconds.' }, { text: 'It is a unit mix-up: expiresIn takes seconds, the code passes milliseconds. Fixing it.' }, { name: 'Edit', input: { file_path: 'src/auth.ts', old_string: 'const ACCESS_TTL = 15 * 60 * 1000;', new_string: 'const ACCESS_TTL = 15 * 60;' } }]);
  wait(0.4);
  result(a, 'Edit', 'The file src/auth.ts has been updated successfully.');

  // Turn 4: the user adds a message while the tests run
  [a] = turn([{ name: 'Bash', input: { command: 'npm test -- auth', description: 'Check the fix' } }]);
  wait(3.1);
  const queuedAt = at();
  wait(4.6);
  result(a, 'Bash', ' PASS  test/auth.test.ts\n  issueTokens\n    ✓ returns an access token (3 ms)\n    ✓ access token expires after 15 minutes (2 ms)\n    ✓ rejects an expired token (3 ms)\n\nTests:       3 passed, 3 total\nTime:        5.102 s');
  steer('also cut the refresh token to 7 days', queuedAt);

  // Turn 5: the tool result and the added message go out together
  [a] = turn([{ text: 'The tests pass. Cutting the refresh token to 7 days as you asked.' }, { name: 'Edit', input: { file_path: 'src/auth.ts', old_string: 'const REFRESH_TTL = 30 * 24 * 60 * 60;', new_string: 'const REFRESH_TTL = 7 * 24 * 60 * 60;' } }]);
  wait(0.4);
  result(a, 'Edit', 'The file src/auth.ts has been updated successfully.');

  // Turn 6
  [a] = turn([{ name: 'Bash', input: { command: 'npm test', description: 'Run all tests' } }]);
  wait(9.3);
  result(a, 'Bash', ' PASS  test/auth.test.ts\n PASS  test/session.test.ts\n PASS  test/orders.test.ts\n\nTest Suites: 3 passed, 3 total\nTests:       27 passed, 27 total\nTime:        8.774 s');

  // Turn 7: no tool call, the loop ends
  turn([{ text: 'The auth tests are fixed and all 27 tests pass.\n\n- The access token lifetime was given in milliseconds, so it lasted 10 days instead of 15 minutes; it is in seconds now.\n- The refresh token went from 30 days to 7.\n\nBoth changes are in src/auth.ts.', took: 2.4 }]);

  // A 72-minute break: the 1-hour cache expires
  wait(72 * 60);
  cold = true;
  prompt('suggest a commit message');
  turn([{ text: 'fix(auth): correct access token TTL and shorten refresh token to 7 days', took: 1.2 }]);

  return rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
}
