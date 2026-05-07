const core = require('@actions/core');
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

// ─── SPECIFICATION (single source of truth) ───────────────────────────────────
const SPEC = {
  inputs: {
    readme_path:     { name: 'readme-path',     default: 'README.md' },
    content_section: { name: 'content-section', required: true },
    content:         { name: 'content',          required: true },
    commit_message:  { name: 'commit-message',  default: 'docs: update README' },
    github_token:    { name: 'github-token',    required: true },
    auto_commit:     { name: 'auto-commit',     default: 'true' },
  },
  outputs: {
    result: 'result',
    status: 'status',
  },
  markers: {
    start: (section) => `<!-- ${section}:start -->`,
    end:   (section) => `<!-- ${section}:end -->`,
  },
};

// ─── HELPERS ──────────────────────────────────────────────────────────────────

/**
 * Safe wrapper around core.getInput that applies the spec defaults.
 */
function getInput(specKey) {
  const spec  = SPEC.inputs[specKey];
  const value = core.getInput(spec.name);
  if (!value && spec.required) {
    throw new Error(`Input '${spec.name}' is required but was not provided.`);
  }
  return value || spec.default || '';
}

/**
 * Run a shell command synchronously, streaming stdout/stderr to the log.
 */
function run_cmd(cmd, options = {}) {
  core.debug(`$ ${cmd}`);
  const output = execSync(cmd, {
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    ...options,
  });
  if (output) core.debug(output.trim());
  return (output || '').trim();
}

/**
 * Resolve the absolute path of the README, guarding against path traversal.
 */
function resolve_readme_path(readme_path) {
  const workspace = process.env.GITHUB_WORKSPACE || process.cwd();
  const resolved  = path.resolve(workspace, readme_path);
  if (!resolved.startsWith(workspace)) {
    throw new Error(`readme-path '${readme_path}' escapes the workspace.`);
  }
  return resolved;
}

// ─── STEP 1 — Read and validate inputs ───────────────────────────────────────

function step_read_inputs() {
  core.startGroup('Step 1 — Read and validate inputs');

  const inputs = {
    readme_path:     getInput('readme_path'),
    content_section: getInput('content_section'),
    content:         getInput('content'),
    commit_message:  getInput('commit_message'),
    github_token:    getInput('github_token'),
    auto_commit:     getInput('auto_commit').toLowerCase() === 'true',
  };

  // Basic sanity checks
  if (!inputs.content_section.match(/^[\w\s\-\.\/]+$/)) {
    throw new Error(
      `content-section '${inputs.content_section}' contains invalid characters. ` +
      'Use only alphanumerics, spaces, hyphens, dots or slashes.'
    );
  }

  core.info(`readme-path     : ${inputs.readme_path}`);
  core.info(`content-section : ${inputs.content_section}`);
  core.info(`commit-message  : ${inputs.commit_message}`);
  core.info(`auto-commit     : ${inputs.auto_commit}`);
  core.info(`content length  : ${inputs.content.length} characters`);

  core.endGroup();
  return inputs;
}

// ─── STEP 2 — Read the README file ───────────────────────────────────────────

function step_read_readme(inputs) {
  core.startGroup('Step 2 — Read README file');

  const abs_path = resolve_readme_path(inputs.readme_path);
  core.info(`Resolved path: ${abs_path}`);

  if (!fs.existsSync(abs_path)) {
    core.info('README file not found — creating a new one with skeleton content.');
    const skeleton =
      `# Project\n\n` +
      `${SPEC.markers.start(inputs.content_section)}\n` +
      `${SPEC.markers.end(inputs.content_section)}\n`;
    fs.writeFileSync(abs_path, skeleton, 'utf8');
  }

  const original_content = fs.readFileSync(abs_path, 'utf8');
  core.info(`Read ${original_content.length} characters from ${inputs.readme_path}`);

  core.endGroup();
  return { abs_path, original_content };
}

// ─── STEP 3 — Locate or inject section markers ───────────────────────────────

function step_locate_section(inputs, file_state) {
  core.startGroup('Step 3 — Locate section markers');

  const { original_content } = file_state;
  const marker_start = SPEC.markers.start(inputs.content_section);
  const marker_end   = SPEC.markers.end(inputs.content_section);

  let has_markers = original_content.includes(marker_start) &&
                    original_content.includes(marker_end);

  let working_content = original_content;

  if (!has_markers) {
    core.info('Section markers not found — appending them to the end of the file.');
    const separator = working_content.endsWith('\n') ? '\n' : '\n\n';
    working_content =
      working_content +
      separator +
      `${marker_start}\n${marker_end}\n`;
    has_markers = true;
  }

  // Validate ordering
  const idx_start = working_content.indexOf(marker_start);
  const idx_end   = working_content.indexOf(marker_end);
  if (idx_start >= idx_end) {
    throw new Error(
      `Malformed markers: '${marker_start}' must appear before '${marker_end}'.`
    );
  }

  core.info(`Marker start at char ${idx_start}`);
  core.info(`Marker end   at char ${idx_end}`);

  core.endGroup();
  return { ...file_state, working_content, marker_start, marker_end };
}

// ─── STEP 4 — Inject new content between markers ─────────────────────────────

function step_inject_content(inputs, file_state) {
  core.startGroup('Step 4 — Inject new content');

  const { working_content, marker_start, marker_end } = file_state;

  // Normalise line endings to LF; preserve original if all CRLF
  const uses_crlf = (working_content.match(/\r\n/g) || []).length >
                    (working_content.match(/\n/g)   || []).length / 2;

  const normalised = working_content.replace(/\r\n/g, '\n');

  // Build the replacement block, ensuring clean surrounding newlines
  const new_content = inputs.content.replace(/\r\n/g, '\n');
  const replacement =
    `${marker_start}\n` +
    new_content +
    (new_content.endsWith('\n') ? '' : '\n') +
    `${marker_end}`;

  // Replace everything between (and including) the markers
  const regex = new RegExp(
    `${escape_regex(marker_start)}[\\s\\S]*?${escape_regex(marker_end)}`,
    'g'
  );

  const match_count = (normalised.match(regex) || []).length;
  if (match_count > 1) {
    core.warning(
      `Found ${match_count} occurrences of the section markers. ` +
      'Only the first will be updated.'
    );
  }

  let updated_content = normalised.replace(regex, replacement);

  // Restore CRLF if the original file used it
  if (uses_crlf) {
    updated_content = updated_content.replace(/\n/g, '\r\n');
  }

  // Diff summary
  const old_lines = normalised.split('\n').length;
  const new_lines = updated_content.split('\n').length;
  core.info(`Lines before: ${old_lines}  →  after: ${new_lines}`);

  core.endGroup();
  return { ...file_state, updated_content };
}

/** Escape special regex characters in a literal string. */
function escape_regex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ─── STEP 5 — Write updated README back to disk ───────────────────────────────

function step_write_readme(inputs, file_state) {
  core.startGroup('Step 5 — Write updated README');

  const { abs_path, original_content, updated_content } = file_state;

  if (original_content === updated_content) {
    core.info('Content is identical — no write needed.');
    core.endGroup();
    return { ...file_state, changed: false };
  }

  fs.writeFileSync(abs_path, updated_content, 'utf8');
  core.info(`Wrote ${updated_content.length} characters to ${inputs.readme_path}`);

  core.endGroup();
  return { ...file_state, changed: true };
}

// ─── STEP 6 — Configure git identity ─────────────────────────────────────────

function step_configure_git() {
  core.startGroup('Step 6 — Configure git identity');

  const actor    = process.env.GITHUB_ACTOR    || 'github-actions[bot]';
  const actor_id = '41898282'; // github-actions[bot] numeric id

  try {
    run_cmd(`git config user.name  "${actor}"`);
    run_cmd(`git config user.email "${actor_id}+${actor}@users.noreply.github.com"`);
    core.info(`Git identity set to ${actor}`);
  } catch (err) {
    // Non-fatal: the subsequent commit step will surface any real issues.
    core.warning(`Could not configure git identity: ${err.message}`);
  }

  core.endGroup();
}

// ─── STEP 7 — Commit and push changes ────────────────────────────────────────

function step_commit_and_push(inputs, file_state) {
  core.startGroup('Step 7 — Commit and push changes');

  const { changed, abs_path } = file_state;

  if (!changed) {
    core.info('Nothing changed — skipping commit.');
    core.endGroup();
    return { committed: false, commit_sha: '' };
  }

  if (!inputs.auto_commit) {
    core.info('auto-commit is false — skipping commit.');
    core.endGroup();
    return { committed: false, commit_sha: '' };
  }

  // Authenticate via token
  const server_url = process.env.GITHUB_SERVER_URL || 'https://github.com';
  const repository = process.env.GITHUB_REPOSITORY || '';
  const origin_url =
    `${server_url.replace('https://', `https://x-access-token:${inputs.github_token}@`)}/${repository}.git`;

  try {
    run_cmd(`git remote set-url origin "${origin_url}"`);
  } catch (err) {
    core.warning(`Could not update remote URL: ${err.message}`);
  }

  // Stage, commit, push
  run_cmd(`git add "${abs_path}"`);

  // Check if there is actually something staged
  let staged = '';
  try {
    staged = run_cmd('git diff --cached --name-only');
  } catch (_) { /* swallow */ }

  if (!staged) {
    core.info('Nothing staged — the file may already be up to date in git index.');
    core.endGroup();
    return { committed: false, commit_sha: '' };
  }

  const safe_message = inputs.commit_message.replace(/"/g, '\\"');
  run_cmd(`git commit -m "${safe_message}"`);

  const commit_sha = run_cmd('git rev-parse HEAD');
  core.info(`Committed: ${commit_sha}`);

  // Determine current branch / ref
  let ref = '';
  try {
    ref = run_cmd('git rev-parse --abbrev-ref HEAD');
  } catch (_) {
    ref = process.env.GITHUB_REF_NAME || 'main';
  }
  // Detached HEAD (common in actions/checkout)
  if (ref === 'HEAD') {
    ref = process.env.GITHUB_REF_NAME ||
          (process.env.GITHUB_REF || 'refs/heads/main').replace('refs/heads/', '');
  }

  run_cmd(`git push origin HEAD:${ref}`);
  core.info(`Pushed to origin/${ref}`);

  core.endGroup();
  return { committed: true, commit_sha };
}

// ─── MAIN PIPELINE ────────────────────────────────────────────────────────────

async function run() {
  let overall_status = 'success';
  let result_detail  = '';

  try {
    // ── Step 1: validate inputs
    const inputs = step_read_inputs();

    // ── Step 2: read README (output feeds step 3)
    const file_state_v1 = step_read_readme(inputs);

    // ── Step 3: locate / inject markers (output feeds step 4)
    const file_state_v2 = step_locate_section(inputs, file_state_v1);

    // ── Step 4: inject content (output feeds step 5)
    const file_state_v3 = step_inject_content(inputs, file_state_v2);

    // ── Step 5: write README (output feeds step 7)
    const file_state_v4 = step_write_readme(inputs, file_state_v3);

    // ── Step 6: configure git (no output, side-effect only)
    step_configure_git();

    // ── Step 7: commit & push (uses outputs from steps 1 & 5)
    const commit_state = step_commit_and_push(inputs, file_state_v4);

    // ── Build result summary
    if (!file_state_v4.changed) {
      result_detail = `No changes required in section '${inputs.content_section}'.`;
    } else if (commit_state.committed) {
      result_detail =
        `Section '${inputs.content_section}' updated and committed ` +
        `(${commit_state.commit_sha}).`;
    } else {
      result_detail =
        `Section '${inputs.content_section}' updated on disk ` +
        `(auto-commit disabled or nothing staged).`;
    }

    core.info(`\n✅ ${result_detail}`);

    // ── Set outputs (SPEC-aligned names)
    core.setOutput(SPEC.outputs.result, result_detail);
    core.setOutput(SPEC.outputs.status, overall_status);

  } catch (err) {
    overall_status = 'failure';
    result_detail  = err.message;

    core.error(`Pipeline failed: ${err.message}`);
    if (err.stack) core.debug(err.stack);

    core.setOutput(SPEC.outputs.result, result_detail);
    core.setOutput(SPEC.outputs.status, overall_status);

    core.setFailed(err.message);
  }
}

run();