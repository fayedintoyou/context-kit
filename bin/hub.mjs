#!/usr/bin/env node
import { initWorkspace, selectRoot, KIT_ACTOR } from '../lib/workspace.mjs';
import { installAgents, agentStatus, uninstallAgents, agentGuidance, setupWorkspace, joinWorkspace } from '../lib/install.mjs';
import { execute } from '../lib/operations.mjs';
import { resolve } from 'node:path';
import { parseArgs } from '../lib/arguments.mjs';
import { fail, errorData } from '../lib/files.mjs';
import { BINARY, KIT_ROOT, VERSION } from '../lib/runtime.mjs';
import { installTarget, runStored, runningAs, workspacePin } from '../lib/core.mjs';
import { failedBrief, hookOutput, sessionBrief } from '../lib/session.mjs';

const help = `Usage: context-kit [--root <directory>] <command>        (context-kit help for topics)
  help [topic]
  version   (this core's version and how it runs; with --root, the workspace's core pin)
  init <new-directory> [--kit <npm-spec>] [--addons a,b|none]
  setup <new-directory> [--kit <npm-spec>] [--addons a,b|none] [agents install options]
  setup --from <git-source> [<directory>] [--clone a,b] [agents install options]   (join an existing workspace; again repairs it)
  agents install [--agent claude,codex,gemini,copilot,cursor|all] [--scope user|project] [--project <dir>] [--name <server>] [--link] [--force] [--adopt] [--allow-write] [--global-mcp]
      [--global-rule | --no-global-rule]   (a Claude Code user rule; kept by later installs until --no-global-rule)
  agents status | agents uninstall [--agent claude,codex] [--force] [--adopt]
      [--trust-codex-hook]   (tell Codex to trust the session hook this install writes)
  agents guidance [--agent claude,codex,antigravity] [--off] [--force]   (guidance/ pieces in each tool's own file)
  session [--hook]   (what a session is told when it starts; --hook prints it as the session-start hook's JSON)
  guidance [--tool <tool>] [--system macos/linux/windows]   (what a tool would get)
  list | validate
  context <hub-id> [--inbox | --no-inbox]   (workspace hubs' inbox notes are included unless --no-inbox; --inbox adds mounted hubs' too)
  browse <hub-id> [directory] [--offset <n>] [--inbox | --no-inbox]
  read <hub-id> <concept-id> | read <hub-id>:/<concept-id>   [--frontmatter] [--inbox | --no-inbox]
  search <text> [--inbox | --no-inbox]
  skills | addons
  read-skill <hub-id> <reference> [--file <path>]
  capture <hub-id> <title> [--by <actor>]   (UTF-8 body on stdin)
  repos add <hub-id> [<upstream>] [--path <checkout>] [--alias a,b] [--title <t>] [--concept <id>] [--description <d>]
  repos | repos locate <repo> <path> | repos clone <repo> [<path>] | repos scan <directory> [--depth <n>] | repos sync
  repos which [<path>]   (which registered repository the innermost checkout at a path, default here, belongs to)
  repos open <repo> [<subpath>] [--role <role>] [--check-mcp] [--no-clone]   (resolve a repository to this machine's checkout: instruction files and a bounded tree; clones a missing workspace repository unless --no-clone)
  repos pack <repo> <pack> [--role <role>] [--budget <bytes>] [--seed] [--check-mcp]   (a declared pack or default: a canonical, hashed list of its files and references)
  repos setup [--scan <directory>]... [--depth <n>] [--clone a,b] [--ask]   (scan, then clone only what is named or answered)
  mounts | mounts add <name> <source> [--ref <ref>] [--path <dir>] | mounts fetch [<name>] | mounts remove <name>
  mounts upgrade <name> [--to <rev>] [--check]   (rev: a branch, tag or full commit)
  specs stores | specs list | specs read <spec-id> | specs audit | specs garden   [--store <id>]
  specs parties --store <id>
  specs status <change> | specs next <change> | specs slice <change> <slice> | specs reconcile <change>   [--store <id>]
  specs archivable | specs archive --ready | specs archive --rehearse   [--store <id>]
  maps behaviors --source openspec/lid/hub [--store <id>] [--hub <id>] [--inbox] [--full] [--at <time>] | maps list
  maps check [<map>] [--strict] [--at <time>]   (map: <name> in maps/, or <hub-id>:/<concept-id>; time: ISO 8601 with an offset)
  maps render <map> [--format mermaid/json] [--write]   (--write puts the diagram in the map file; CLI only)
  maps pin <map>   (records each citation's fingerprint in the map file; CLI only)
  pr land <number> --sha <tested-sha> [--repo owner/name] [--wait] [--timeout <minutes>] [--method squash/rebase/merge]
      [--skip-review "<reason>"] [--no-checks "<reason>"] [--bootstrap-policy]
Root precedence: --root, CONTEXT_KIT_ROOT, toolkit checkout (read-only).`;
// `session --hook` runs as a session starts: whatever fails, it prints the hook's JSON and exits 0.
const hooking = process.argv.includes('session') && process.argv.includes('--hook');
const hookFailed = error => { process.stdout.write(hookOutput(failedBrief(error))); process.exitCode = 0; };
if (hooking) {
  for (const event of ['uncaughtException', 'unhandledRejection']) process.on(event, error => { hookFailed(error); process.exit(); });
  // A tool that stopped listening is not a failure.
  process.stdout.on('error', () => process.exit(0));
}
try {
  const { options, positional } = parseArgs(process.argv.slice(2), ['--root', '--inbox', '--no-inbox', '--store', '--kit', '--by', '--offset', '--frontmatter', '--file', '--addons', '--agent', '--scope', '--project', '--link', '--force', '--adopt', '--allow-write', '--global-mcp', '--global-rule', '--no-global-rule', '--name', '--help', '--path', '--ref', '--to', '--check', '--alias', '--title', '--concept', '--description', '--ready', '--rehearse',
    '--sha', '--repo', '--wait', '--timeout', '--method', '--skip-review', '--no-checks', '--bootstrap-policy', '--depth', '--scan', '--clone', '--ask',
    '--source', '--strict', '--format', '--write', '--hub', '--at', '--full', '--role', '--budget', '--seed', '--check-mcp', '--no-clone', '--from', '--off', '--tool', '--system', '--hook', '--trust-codex-hook'], ['--scan']);
  if (options['--help']) { process.stdout.write(help + '\n'); }
  else {
    const [command, ...args] = positional;
    let result;
    // Set when the output is already out: by the stored executable an install was handed to (its
    // exit code), or by `session`.
    let relayed;
    const list = value => value === undefined ? undefined : value === 'none' ? [] : value.split(',').map(item => item.trim()).filter(Boolean);
    const installFlags = ['--agent', '--scope', '--project', '--name', '--link', '--force', '--adopt', '--allow-write', '--global-mcp', '--global-rule', '--no-global-rule', '--trust-codex-hook'];
    const installOptions = () => ({ agents: list(options['--agent']), scope: options['--scope'], project: options['--project'], name: options['--name'],
      link: Boolean(options['--link']), force: Boolean(options['--force']), adopt: Boolean(options['--adopt']), allowWrite: Boolean(options['--allow-write']), globalMcp: Boolean(options['--global-mcp']),
      trustCodexHook: Boolean(options['--trust-codex-hook']),
      globalRule: options['--global-rule'] ? true : options['--no-global-rule'] ? false : undefined });
    if (options['--global-rule'] && options['--no-global-rule']) fail('INVALID_INPUT', 'Pass --global-rule or --no-global-rule, not both');
    if (!['agents', 'setup'].includes(command) && installFlags.some(flag => options[flag])) fail('INVALID_INPUT', 'Install options apply only to agents and setup');
    if (options['--addons'] && !['init', 'setup'].includes(command)) fail('INVALID_INPUT', '--addons applies only to init and setup');
    if (options['--from'] !== undefined && command !== 'setup') fail('INVALID_INPUT', '--from applies only to setup');
    if (options['--hook'] && command !== 'session') fail('INVALID_INPUT', '--hook applies only to session');
    const guiding = command === 'agents' && args[0] === 'guidance';
    if (options['--off'] && !guiding) fail('INVALID_INPUT', '--off applies only to agents guidance');
    if ((options['--tool'] || options['--system']) && command !== 'guidance') fail('INVALID_INPUT', '--tool and --system apply only to guidance');
    if (guiding && installFlags.some(flag => !['--agent', '--force'].includes(flag) && options[flag])) fail('INVALID_INPUT', 'agents guidance takes only --agent, --off and --force');
    const installArgs = () => installFlags.flatMap(flag => options[flag] === undefined ? [] : options[flag] === true ? [flag] : [flag, options[flag]]);
    if (command === 'session') {
      if (args.length || Object.keys(options).some(flag => !['--root', '--hook'].includes(flag))) fail('INVALID_INPUT', help);
      // Markdown, or the hook's JSON: not the CLI's JSON result.
      const brief = await sessionBrief((await selectRoot(options['--root'] || process.env.CONTEXT_KIT_ROOT)).root);
      process.stdout.write(options['--hook'] ? hookOutput(brief) : brief);
      relayed = 0;
    } else if (command === 'setup' && options['--from'] !== undefined) {
      if (args.length > 1) fail('INVALID_INPUT', help);
      if (options['--kit'] || options['--addons']) fail('INVALID_INPUT', "--kit and --addons don't apply to setup --from: the workspace's own pin and addons do");
      if (options['--root'] || options['--inbox'] || options['--no-inbox'] || options['--store']) fail('INVALID_INPUT', 'setup takes its destination as an argument');
      if (options['--scan'] || options['--ask'] || options['--depth'] !== undefined) fail('INVALID_INPUT', 'setup --from runs repos setup with its defaults; of its options it takes only --clone');
      result = await joinWorkspace(options['--from'], args[0], { installArgs: installArgs(), clone: list(options['--clone']) ?? [] });
    } else if ((command === 'init' || command === 'setup') && args.length === 1) {
      if (options['--root'] || options['--inbox'] || options['--no-inbox'] || options['--store']) fail('INVALID_INPUT', `${command} takes its destination as an argument`);
      if (options['--clone']) fail('INVALID_INPUT', '--clone applies to setup only with --from, and to repos setup');
      if (command === 'init') result = await initWorkspace(args[0], { kit: options['--kit'], addons: list(options['--addons']) });
      else {
        result = await setupWorkspace(args[0], { kit: options['--kit'], addons: list(options['--addons']), installArgs: installArgs() });
      }
    } else if (command === 'agents') {
      const root = (await selectRoot(options['--root'] || process.env.CONTEXT_KIT_ROOT)).root;
      if (args[0] === 'install' && args.length === 1) {
        // From the executable, the install runs from the store, as the release the workspace pins.
        const target = BINARY ? await installTarget(root) : null;
        if (target && !runningAs(target.path)) relayed = await runStored(target.path, process.argv.slice(2));
        else result = await installAgents(root, installOptions());
      }
      else if (args[0] === 'status' && args.length === 1) result = await agentStatus(root);
      else if (args[0] === 'uninstall' && args.length === 1) result = await uninstallAgents(root, installOptions());
      else if (guiding && args.length === 1) result = await agentGuidance(root, { agents: list(options['--agent']), off: Boolean(options['--off']), force: Boolean(options['--force']) });
      else fail('INVALID_INPUT', help);
    } else {
      if (options['--kit']) fail('INVALID_INPUT', '--kit applies only to init');
      if (options['--by'] && command !== 'capture' && !(command === 'repos' && args[0] === 'add')) fail('INVALID_INPUT', '--by applies only to capture and repos add');
      if (options['--offset'] !== undefined && command !== 'browse') fail('INVALID_INPUT', '--offset applies only to browse');
      if (options['--frontmatter'] && command !== 'read') fail('INVALID_INPUT', '--frontmatter applies only to read');
      if ((options['--ready'] || options['--rehearse']) && !(command === 'specs' && args[0] === 'archive')) fail('INVALID_INPUT', '--ready and --rehearse apply only to specs archive');
      if (options['--ready'] && options['--rehearse']) fail('INVALID_INPUT', 'Pass --ready or --rehearse to specs archive, not both');
      if (options['--file'] && command !== 'read-skill') fail('INVALID_INPUT', '--file applies only to read-skill');
      const landFlags = ['--sha', '--repo', '--wait', '--timeout', '--method', '--skip-review', '--no-checks', '--bootstrap-policy'];
      if (landFlags.some(flag => options[flag] !== undefined) && !(command === 'pr' && args[0] === 'land')) fail('INVALID_INPUT', `${landFlags.join(', ')} apply only to pr land`);
      const selection = { ...await selectRoot(options['--root'] || process.env.CONTEXT_KIT_ROOT), source: 'cli', actor: options['--by'] || KIT_ACTOR, allowWrite: true };
      const count = { help: [0, 1], guidance: [0], addons: [0], skills: [0], list: [0], validate: [0], context: [1], browse: [1, 2], read: [1, 2], search: [1], 'read-skill': [2], capture: [2] };
      const mapsBehaviors = command === 'maps' && args[0] === 'behaviors';
      if (options['--inbox'] && !['context', 'search', 'browse', 'read'].includes(command) && !mapsBehaviors) fail('INVALID_INPUT', '--inbox applies only to context, search, browse, read and maps behaviors');
      if (options['--no-inbox'] && !['context', 'search', 'browse', 'read'].includes(command)) fail('INVALID_INPUT', '--no-inbox applies only to context, search, browse and read');
      if (options['--inbox'] && options['--no-inbox']) fail('INVALID_INPUT', 'Pass --inbox or --no-inbox, not both');
      const storeCommands = ['list', 'read', 'audit', 'garden', 'parties', 'status', 'next', 'slice', 'reconcile', 'archivable', 'archive'];
      if (options['--store'] && !mapsBehaviors && (command !== 'specs' || !storeCommands.includes(args[0]))) fail('INVALID_INPUT', `--store applies only to specs ${storeCommands.join('/')} and maps behaviors`);
      if ((options['--source'] || options['--hub'] || options['--full']) && !mapsBehaviors) fail('INVALID_INPUT', '--source, --hub and --full apply only to maps behaviors');
      if (options['--at'] !== undefined && !(command === 'maps' && ['behaviors', 'check'].includes(args[0]))) fail('INVALID_INPUT', '--at applies only to maps behaviors and maps check; rendering never depends on the clock');
      const at = options['--at'] === undefined ? {} : { at: options['--at'] };
      if (options['--strict'] && !(command === 'maps' && args[0] === 'check')) fail('INVALID_INPUT', '--strict applies only to maps check');
      if ((options['--format'] || options['--write']) && !(command === 'maps' && args[0] === 'render')) fail('INVALID_INPUT', '--format and --write apply only to maps render');
      const store = options['--store'] ? { store: options['--store'] } : {};
      const addFlags = ['--path', '--alias', '--title', '--concept', '--description'];
      const mountAdd = command === 'mounts' && args[0] === 'add';
      if (mountAdd && ['--alias', '--title', '--concept', '--description'].some(flag => options[flag])) fail('INVALID_INPUT', 'mounts add takes only --ref and --path');
      if (options['--ref'] && !mountAdd) fail('INVALID_INPUT', '--ref applies only to mounts add');
      const mountUpgrade = command === 'mounts' && args[0] === 'upgrade';
      if ((options['--to'] || options['--check']) && !mountUpgrade) fail('INVALID_INPUT', '--to and --check apply only to mounts upgrade');
      if (addFlags.some(flag => options[flag]) && !(command === 'repos' && args[0] === 'add') && !mountAdd) fail('INVALID_INPUT', `${addFlags.join(', ')} apply only to repos add (and --path to mounts add)`);
      const setupFlags = ['--scan', '--clone', '--ask'];
      if (setupFlags.some(flag => options[flag]) && !(command === 'repos' && args[0] === 'setup')) fail('INVALID_INPUT', `${setupFlags.join(', ')} apply only to repos setup`);
      if (options['--depth'] !== undefined && !(command === 'repos' && ['scan', 'setup'].includes(args[0]))) fail('INVALID_INPUT', '--depth applies only to repos scan and repos setup');
      const depth = options['--depth'] === undefined ? {} : { depth: Number(options['--depth']) };
      const repoOpen = command === 'repos' && args[0] === 'open', repoPack = command === 'repos' && args[0] === 'pack';
      if (options['--role'] !== undefined && !repoOpen && !repoPack) fail('INVALID_INPUT', '--role applies only to repos open and repos pack');
      if ((options['--budget'] !== undefined || options['--seed']) && !repoPack) fail('INVALID_INPUT', '--budget and --seed apply only to repos pack');
      if (options['--budget'] !== undefined && !/^[0-9]+$/.test(options['--budget'])) fail('INVALID_INPUT', '--budget takes a whole number of bytes');
      if (options['--no-clone'] && !repoOpen) fail('INVALID_INPUT', '--no-clone applies only to repos open');
      if (options['--check-mcp'] && !repoOpen && !repoPack) fail('INVALID_INPUT', '--check-mcp applies only to repos open and repos pack');
      const role = { ...(options['--role'] === undefined ? {} : { role: options['--role'] }), ...(options['--check-mcp'] ? { checkMcp: true } : {}) };
      if (command === 'version') {
        if (args.length) fail('INVALID_INPUT', help);
        const pin = selection.explicit ? await workspacePin(selection.root) : null;
        result = { version: VERSION, runtime: BINARY ? 'executable' : 'node', ...(BINARY ? { executable: process.execPath } : { core: KIT_ROOT.replace(/[\\/]+$/, '') }),
          ...(pin ? { pin: pin.spec, release: pin.release?.version ?? 'unreleased' } : {}) };
      } else if (command === 'mounts') {
        if (args.length === 0) result = await execute(selection, 'list_mounts');
        else if (mountAdd && args.length === 3) result = await execute(selection, 'add_mount', { name: args[1], source: args[2],
          ...(options['--ref'] ? { ref: options['--ref'] } : {}), ...(options['--path'] ? { path: options['--path'] } : {}) });
        else if (args[0] === 'fetch' && [1, 2].includes(args.length)) result = await execute(selection, 'fetch_mounts', args[1] === undefined ? {} : { name: args[1] });
        else if (args[0] === 'remove' && args.length === 2) result = await execute(selection, 'remove_mount', { name: args[1] });
        else if (mountUpgrade && args.length === 2) result = await execute(selection, 'upgrade_mount', { name: args[1], check: Boolean(options['--check']), ...(options['--to'] ? { to: options['--to'] } : {}) });
        else fail('INVALID_INPUT', help);
      } else if (command === 'repos') {
        if (args[0] === 'add' && [2, 3].includes(args.length)) {
          const fields = { id: args[1], ...(args[2] ? { upstream: args[2] } : {}), aliases: list(options['--alias']) ?? [],
            ...Object.fromEntries(['title', 'concept', 'description'].filter(key => options[`--${key}`]).map(key => [key, options[`--${key}`]])) };
          result = options['--path'] ? await execute(selection, 'add_repo_checkout', { ...fields, path: options['--path'] }) : await execute(selection, 'add_repo', fields);
        } else if (args.length === 0) result = await execute(selection, 'list_repos');
        else if (args[0] === 'locate' && args.length === 3) result = await execute(selection, 'locate_repo', { repository: args[1], path: args[2] });
        else if (args[0] === 'clone' && [2, 3].includes(args.length)) result = await execute(selection, 'clone_repo', { repository: args[1], ...(args[2] ? { path: args[2] } : {}) });
        else if (args[0] === 'sync' && args.length === 1) {
          result = await execute(selection, 'sync_repos');
          // The one line the pull hook lets through: sync still succeeds, but a person should know.
          const stale = result.results.filter(item => item.kind === 'guidance' && item.action === 'failed');
          if (stale.length) process.stderr.write(`context-kit: guidance was not refreshed, so agents still have the earlier text: ${stale[0].reason.replace(/\s+/g, ' ')}\n`);
        }
        else if (repoOpen && [2, 3].includes(args.length)) result = await execute(selection, 'open_repo', { repository: args[1], ...(args[2] === undefined ? {} : { path: args[2] }), ...role, ...(options['--no-clone'] ? { clone: false } : {}) });
        else if (repoPack && args.length === 3) result = await execute(selection, 'context_pack', { repository: args[1], pack: args[2], ...role,
          ...(options['--budget'] === undefined ? {} : { budget: Number(options['--budget']) }), seed: Boolean(options['--seed']) });
        else if (args[0] === 'which' && [1, 2].includes(args.length)) result = await execute(selection, 'which_repo', { path: resolve(args[1] ?? process.cwd()) });
        else if (args[0] === 'scan' && args.length === 2) result = await execute(selection, 'scan_repos', { directory: args[1], ...depth });
        else if (args[0] === 'setup' && args.length === 1) {
          result = await execute(selection, 'setup_repos', { scan: options['--scan'] ?? [], clone: list(options['--clone']) ?? [], ask: Boolean(options['--ask']), ...depth });
        }
        else fail('INVALID_INPUT', help);
      } else if (command === 'specs') {
        if (args[0] === 'stores' && args.length === 1) result = await execute(selection, 'list_spec_stores');
        else if (args[0] === 'list' && args.length === 1) result = await execute(selection, 'list_specs', store);
        else if (args[0] === 'parties' && args.length === 1) result = await execute(selection, 'list_parties', store);
        else if (args[0] === 'garden' && args.length === 1) result = await execute(selection, 'garden_specs', store);
        else if (args[0] === 'audit' && args.length === 1) result = await execute(selection, 'audit_specs', store);
        else if (args[0] === 'read' && args.length === 2) result = await execute(selection, 'read_spec', { id: args[1], ...store });
        else if (args[0] === 'status' && args.length === 2) result = await execute(selection, 'change_status', { change: args[1], ...store });
        else if (args[0] === 'next' && args.length === 2) result = await execute(selection, 'next_slices', { change: args[1], ...store });
        else if (args[0] === 'slice' && args.length === 3) result = await execute(selection, 'read_slice', { change: args[1], slice: args[2], ...store });
        else if (args[0] === 'archivable' && args.length === 1) result = await execute(selection, 'archivable_changes', store);
        else if (args[0] === 'archive' && args.length === 1) {
          if (!options['--ready'] && !options['--rehearse']) fail('INVALID_INPUT', 'specs archive archives only ready changes; pass --ready (or --rehearse to only check)');
          result = await execute(selection, options['--rehearse'] ? 'archive_rehearse' : 'archive_ready', store);
        }
        else if (args[0] === 'reconcile' && args.length === 2) result = await execute(selection, 'reconcile_change', { change: args[1], ...store });
        else fail('INVALID_INPUT', help);
      } else if (command === 'maps') {
        if (mapsBehaviors && args.length === 1) {
          if (!options['--source']) fail('INVALID_INPUT', 'maps behaviors needs --source <name> (openspec, lid or hub)');
          result = await execute(selection, 'list_behaviors', { source: options['--source'], ...store, ...(options['--hub'] ? { hub: options['--hub'] } : {}),
            ...(options['--inbox'] ? { inbox: true } : {}), ...(options['--full'] ? { full: true } : {}), ...at });
        }
        else if (args[0] === 'list' && args.length === 1) result = await execute(selection, 'list_maps');
        else if (args[0] === 'check' && [1, 2].includes(args.length)) result = await execute(selection, 'check_map', { ...(args[1] === undefined ? {} : { map: args[1] }), ...at });
        else if (args[0] === 'render' && args.length === 2) {
          if (options['--write'] && options['--format'] && options['--format'] !== 'mermaid') fail('INVALID_INPUT', 'maps render --write writes the Mermaid diagram; drop --format');
          result = options['--write'] ? await execute(selection, 'write_map_diagram', { map: args[1] })
            : await execute(selection, 'render_map', { map: args[1], ...(options['--format'] ? { format: options['--format'] } : {}) });
        }
        else if (args[0] === 'pin' && args.length === 2) result = await execute(selection, 'pin_map', { map: args[1] });
        else fail('INVALID_INPUT', help);
      } else if (command === 'pr') {
        if (!(args[0] === 'land' && args.length === 2 && /^[1-9][0-9]*$/.test(args[1]))) fail('INVALID_INPUT', help);
        if (!options['--sha']) fail('INVALID_INPUT', 'pr land needs --sha <the tested head SHA>');
        const timeout = options['--timeout'] === undefined ? undefined : Number(options['--timeout']);
        if (timeout !== undefined && !options['--wait']) fail('INVALID_INPUT', '--timeout applies only with --wait');
        result = await execute(selection, 'land_pull_request', { number: Number(args[1]), sha: options['--sha'], wait: Boolean(options['--wait']),
          bootstrapPolicy: Boolean(options['--bootstrap-policy']),
          ...Object.fromEntries([['repo', '--repo'], ['method', '--method'], ['skipReview', '--skip-review'], ['noChecks', '--no-checks']]
            .filter(([, flag]) => options[flag] !== undefined).map(([key, flag]) => [key, options[flag]])),
          ...(timeout === undefined ? {} : { timeout }) });
      } else {
        if (!Object.hasOwn(count, command) || !count[command].includes(args.length)) fail('INVALID_INPUT', help);
        // No flag leaves includeInbox omitted: the workspace's own hubs' notes, not a mount's.
        const includeInbox = options['--inbox'] ? true : options['--no-inbox'] ? false : undefined;
        if (command === 'list') result = await execute(selection, 'list_hubs');
        if (command === 'validate') result = await execute(selection, 'validate_hubs');
        if (command === 'guidance') result = await execute(selection, 'show_guidance', { tool: options['--tool'], system: options['--system'] });
        if (command === 'context') result = await execute(selection, 'get_context', { id: args[0], includeInbox });
        if (command === 'browse') {
          const offset = options['--offset'] === undefined ? 0 : Number(options['--offset']);
          result = await execute(selection, 'browse_hub', { id: args[0], path: args[1] ?? '', offset, includeInbox });
        }
        if (command === 'read') result = await execute(selection, 'read_concept', { ...(args.length === 2 ? { id: args[0] } : {}), concept: args.at(-1), frontmatter: Boolean(options['--frontmatter']), includeInbox });
        if (command === 'search') result = await execute(selection, 'search_context', { query: args[0], includeInbox });
        if (command === 'help') result = await execute(selection, 'help', args[0] === undefined ? {} : { topic: args[0] });
        if (command === 'addons') result = await execute(selection, 'list_addons');
        if (command === 'skills') result = await execute(selection, 'list_skills');
        if (command === 'read-skill') result = await execute(selection, 'read_skill', { id: args[0], reference: args[1], ...(options['--file'] ? { file: options['--file'] } : {}) });
        if (command === 'capture') {
          if (process.stdin.isTTY) fail('INVALID_INPUT', 'Pipe a UTF-8 note body into capture');
          const chunks = []; let bytes = 0;
          for await (const chunk of process.stdin) {
            bytes += chunk.length;
            if (bytes > 65536) fail('TOO_LARGE', 'Capture body exceeds 64 KiB');
            chunks.push(chunk);
          }
          let body;
          try { body = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)); }
          catch { fail('INVALID_UTF8', 'Capture body must be UTF-8'); }
          result = await execute(selection, 'capture_note', { id: args[0], title: args[1], body });
        }
      }
    }
    if (relayed !== undefined) process.exitCode = relayed;
    else {
      process.stdout.write(JSON.stringify(result, null, 2) + '\n');
      // maps check --strict fails on warnings too; the report itself is the same.
      const strictWarnings = command === 'maps' && options['--strict'] && result.maps?.some(map => map.warnings.length);
      if (result.valid === false || strictWarnings || (command === 'mounts' && result.failed?.length) || ['structurally_invalid', 'no_canonical_specs'].includes(result.status)) process.exitCode = 1;
    }
  }
} catch (error) {
  if (hooking) hookFailed(error);
  else {
    process.stderr.write(JSON.stringify({ error: errorData(error) }) + '\n');
    process.exitCode = 1;
  }
}
