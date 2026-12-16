import { Cli } from 'incur';
import { describe, expect, it, vi } from 'vitest';
import {
  commandPath,
  isAgentInvocation,
  manifestMode,
  normalizeFormatAssignments,
  shouldConfigureOdpServiceTransport,
  shouldReconcileVaultDaemon,
  shouldStartVaultDaemon,
  shouldUnlockVault,
} from '../../src/startup-vault.js';

function argv(...args: string[]): string[] {
  return ['node', 'inflow', ...args];
}

describe('vault startup decisions', () => {
  it.each(['mpp', 'x402'])('handles %s inspection for humans, agents, and help', (protocol) => {
    const args = argv(protocol, 'inspect', 'https://seller.test');
    for (const hasDirectApiKey of [true, false]) {
      expect(shouldStartVaultDaemon(args, { hasDirectApiKey, isAgent: true })).toBe(true);
      expect(shouldReconcileVaultDaemon(args, hasDirectApiKey)).toBe(true);
      expect(shouldUnlockVault(args, { hasDirectApiKey })).toBe(true);
      expect(shouldUnlockVault(args, { hasDirectApiKey, isAgent: true })).toBe(false);
    }
    for (const flag of ['--schema', '--help', '-h']) {
      expect(shouldStartVaultDaemon([...args, flag])).toBe(false);
      expect(shouldReconcileVaultDaemon([...args, flag])).toBe(false);
      expect(shouldUnlockVault([...args, flag])).toBe(false);
    }
    expect(shouldStartVaultDaemon(argv(protocol, 'decode', 'value'))).toBe(false);
    expect(shouldUnlockVault(argv(protocol, 'decode', 'value'))).toBe(false);
  });

  it.each([
    ['separate output format', ['mpp', 'pay', '--format', 'json'], true, true],
    ['assigned output format', ['mpp', 'pay', '--format=json'], true, true],
    ['MCP mode', ['--mcp'], true, true],
    ['redirected output', ['mpp', 'pay'], false, true],
    ['interactive command', ['mpp', 'pay'], true, false],
  ] as const)('detects %s as an agent invocation when appropriate', (_label, args, stdoutIsTty, expected) => {
    expect(isAgentInvocation(argv(...args), stdoutIsTty)).toBe(expected);
  });

  it('normalizes assigned output formats for the command parser', () => {
    const arguments_ = argv('mpp', 'pay', '--format=json', '--formatter=unchanged', '--format=md');

    normalizeFormatAssignments(arguments_);

    expect(arguments_).toEqual([
      'node',
      'inflow',
      'mpp',
      'pay',
      '--format',
      'json',
      '--formatter=unchanged',
      '--format',
      'md',
    ]);
  });

  it.each([
    { args: ['--base-url', 'https://api.test', 'aep', 'status', 'https://seller.test'], path: ['aep', 'status'] },
    { args: ['--format=json', 'mpp', 'pay', 'https://seller.test'], path: ['mpp', 'pay'] },
    { args: ['--schema', 'x402', 'fetch'], path: ['x402', 'fetch'] },
    { args: ['--skill', 'agentic-payments'], path: [] },
    { args: ['inspect', '--', '--not-a-flag'], path: ['inspect'] },
  ])('extracts command path from $args', ({ args, path }) => {
    expect(commandPath(argv(...args))).toEqual(path);
  });

  it('extracts a deeper command path when requested', () => {
    expect(commandPath(argv('--format', 'json', 'odp', 'collections', 'list', 'https://service.test'), 3)).toEqual([
      'odp',
      'collections',
      'list',
    ]);
  });

  it.each([
    ['auth login', ['auth', 'login'], true],
    ['auth logout', ['auth', 'logout'], true],
    ['auth status', ['auth', 'status'], true],
    ['aep enroll', ['aep', 'enroll'], true],
    ['aep fetch', ['aep', 'fetch'], true],
    ['aep grant', ['aep', 'grant'], true],
    ['aep inspect', ['aep', 'inspect'], true],
    ['aep revoke', ['aep', 'revoke'], true],
    ['aep status', ['aep', 'status'], true],
    ['mpp pay', ['mpp', 'pay'], true],
    ['mpp subscribe', ['mpp', 'subscribe'], true],
    ['mpp fetch', ['mpp', 'fetch'], true],
    ['mpp status', ['mpp', 'status'], true],
    ['mpp supported', ['mpp', 'supported'], true],
    ['mpp cancel', ['mpp', 'cancel'], true],
    ['mpp inspect', ['mpp', 'inspect'], true],
    ['x402 pay', ['x402', 'pay'], true],
    ['x402 fetch', ['x402', 'fetch'], true],
    ['x402 status', ['x402', 'status'], true],
    ['x402 supported', ['x402', 'supported'], true],
    ['x402 cancel', ['x402', 'cancel'], true],
    ['x402 inspect', ['x402', 'inspect'], true],
    ['odp actions resolve', ['odp', 'actions', 'resolve', 'https://service.test', 'offering-1', 'action-1'], true],
    ['odp collections list', ['odp', 'collections', 'list', 'https://service.test'], true],
    ['odp offerings discover', ['odp', 'offerings', 'discover'], true],
    ['odp offerings capabilities', ['odp', 'offerings', 'capabilities', 'https://service.test'], true],
    ['directory', ['directory'], false],
    ['odp inspect', ['odp', 'inspect'], false],
    ['balances list', ['balances', 'list'], true],
    ['deposit-addresses list', ['deposit-addresses', 'list'], true],
    ['subscriptions list', ['subscriptions', 'list'], true],
    ['subscriptions fetch', ['subscriptions', 'fetch', 'id', 'https://seller.test'], true],
    ['user get', ['user', 'get'], true],
    ['vault status', ['vault', 'status'], true],
    ['vault unlock', ['vault', 'unlock'], false],
    ['top inspect', ['inspect'], false],
    ['top inspect origin', ['inspect', 'https://service.test'], true],
    ['top inspect endpoint', ['inspect', 'https://service.test/resource'], true],
  ] as const)('starts daemon for %s when required', (_label, args, expected) => {
    expect(shouldStartVaultDaemon(argv(...args))).toBe(expected);
  });

  it.each([
    ['auth status', ['auth', 'status'], true],
    ['balances list', ['balances', 'list'], true],
    ['subscriptions get', ['subscriptions', 'get', 'id'], true],
    ['subscriptions fetch', ['subscriptions', 'fetch', 'id', 'https://seller.test'], true],
    ['aep status', ['aep', 'status'], true],
    ['mpp pay', ['mpp', 'pay'], true],
    ['mpp subscribe', ['mpp', 'subscribe'], true],
    ['mpp cancel', ['mpp', 'cancel'], true],
    ['x402 fetch', ['x402', 'fetch'], true],
    ['x402 cancel', ['x402', 'cancel'], true],
    ['aep inspect', ['aep', 'inspect'], true],
    ['odp offerings list', ['odp', 'offerings', 'list', 'https://service.test'], true],
    ['odp offerings capabilities', ['odp', 'offerings', 'capabilities', 'https://service.test'], true],
    ['directory', ['directory'], false],
    ['odp inspect', ['odp', 'inspect'], false],
    ['vault unlock', ['vault', 'unlock'], false],
    ['top inspect', ['inspect'], false],
    ['top inspect origin', ['inspect', 'https://service.test'], true],
    ['top inspect endpoint', ['inspect', 'https://service.test/resource'], true],
  ] as const)('reconciles a running daemon for %s when required', (_label, args, expected) => {
    expect(shouldReconcileVaultDaemon(argv(...args))).toBe(expected);
  });

  it.each([
    ['auth login', ['auth', 'login'], true],
    ['auth logout', ['auth', 'logout'], false],
    ['auth status', ['auth', 'status'], true],
    ['aep enroll', ['aep', 'enroll'], true],
    ['aep fetch', ['aep', 'fetch'], true],
    ['aep grant', ['aep', 'grant'], true],
    ['aep inspect', ['aep', 'inspect'], true],
    ['aep revoke', ['aep', 'revoke'], true],
    ['aep status', ['aep', 'status'], true],
    ['mpp pay', ['mpp', 'pay'], true],
    ['mpp subscribe', ['mpp', 'subscribe'], true],
    ['mpp fetch', ['mpp', 'fetch'], true],
    ['mpp status', ['mpp', 'status'], true],
    ['mpp supported', ['mpp', 'supported'], true],
    ['mpp cancel', ['mpp', 'cancel'], true],
    ['mpp inspect', ['mpp', 'inspect'], true],
    ['subscriptions cancel', ['subscriptions', 'cancel', 'id'], true],
    ['subscriptions fetch', ['subscriptions', 'fetch', 'id', 'https://seller.test'], true],
    ['x402 pay', ['x402', 'pay'], true],
    ['x402 fetch', ['x402', 'fetch'], true],
    ['x402 status', ['x402', 'status'], true],
    ['x402 supported', ['x402', 'supported'], true],
    ['x402 cancel', ['x402', 'cancel'], true],
    ['x402 inspect', ['x402', 'inspect'], true],
    ['odp actions resolve', ['odp', 'actions', 'resolve', 'https://service.test', 'offering-1', 'action-1'], true],
    ['odp collections search', ['odp', 'collections', 'search', 'https://service.test'], true],
    ['odp offerings get', ['odp', 'offerings', 'get', 'https://service.test', 'offering-1'], true],
    ['odp offerings capabilities', ['odp', 'offerings', 'capabilities', 'https://service.test'], true],
    ['directory', ['directory'], false],
    ['odp inspect', ['odp', 'inspect'], false],
    ['balances list', ['balances', 'list'], true],
    ['deposit-addresses list', ['deposit-addresses', 'list'], true],
    ['user get', ['user', 'get'], true],
    ['vault unlock', ['vault', 'unlock'], false],
    ['top inspect', ['inspect'], false],
    ['top inspect origin', ['inspect', 'https://service.test'], true],
    ['top inspect endpoint', ['inspect', 'https://service.test/resource'], true],
  ] as const)('unlocks vault for human %s when required', (_label, args, expected) => {
    expect(shouldUnlockVault(argv(...args))).toBe(expected);
  });

  it('still uses the vault for local-state commands when a direct InFlow API key is present', () => {
    expect(shouldStartVaultDaemon(argv('aep', 'status'), { hasDirectApiKey: true })).toBe(true);
    expect(shouldReconcileVaultDaemon(argv('aep', 'status'), true)).toBe(true);
    expect(shouldUnlockVault(argv('aep', 'status'), { hasDirectApiKey: true })).toBe(true);
    const odpArgs = argv('odp', 'offerings', 'list', 'https://service.test');
    expect(shouldStartVaultDaemon(odpArgs, { hasDirectApiKey: true })).toBe(true);
    expect(shouldReconcileVaultDaemon(odpArgs, true)).toBe(true);
    expect(shouldUnlockVault(odpArgs, { hasDirectApiKey: true })).toBe(true);
    expect(shouldStartVaultDaemon(argv('auth', 'login'), { hasDirectApiKey: true })).toBe(true);
    expect(shouldReconcileVaultDaemon(argv('auth', 'logout'), true)).toBe(true);
    for (const subcommand of ['fetch', 'subscribe']) {
      expect(shouldStartVaultDaemon(argv('mpp', subcommand), { hasDirectApiKey: true })).toBe(true);
      expect(shouldReconcileVaultDaemon(argv('mpp', subcommand), true)).toBe(true);
      expect(shouldUnlockVault(argv('mpp', subcommand), { hasDirectApiKey: true })).toBe(true);
    }
    for (const args of [argv('mpp', 'pay', '--intent', 'subscription'), argv('mpp', 'pay', '--intent=subscription')]) {
      expect(shouldStartVaultDaemon(args, { hasDirectApiKey: true })).toBe(true);
      expect(shouldReconcileVaultDaemon(args, true)).toBe(true);
      expect(shouldUnlockVault(args, { hasDirectApiKey: true })).toBe(true);
    }
    expect(shouldStartVaultDaemon(argv('subscriptions', 'cancel', 'id'), { hasDirectApiKey: true })).toBe(false);
    expect(shouldReconcileVaultDaemon(argv('subscriptions', 'cancel', 'id'), true)).toBe(false);
    expect(shouldUnlockVault(argv('subscriptions', 'cancel', 'id'), { hasDirectApiKey: true })).toBe(false);
    const subscriptionFetchArgs = argv('subscriptions', 'fetch', 'id', 'https://seller.test');
    expect(shouldStartVaultDaemon(subscriptionFetchArgs, { hasDirectApiKey: true })).toBe(true);
    expect(shouldReconcileVaultDaemon(subscriptionFetchArgs, true)).toBe(true);
    expect(shouldUnlockVault(subscriptionFetchArgs, { hasDirectApiKey: true })).toBe(true);
  });

  it('bypasses vault credentials that a direct InFlow API key replaces', () => {
    expect(shouldStartVaultDaemon(argv('mpp', 'pay'), { hasDirectApiKey: true })).toBe(true);
    expect(shouldStartVaultDaemon(argv('mpp', 'cancel'), { hasDirectApiKey: true })).toBe(false);
    expect(shouldStartVaultDaemon(argv('x402', 'cancel'), { hasDirectApiKey: true })).toBe(false);
    expect(shouldStartVaultDaemon(argv('auth', 'status'), { hasDirectApiKey: true })).toBe(false);
    expect(shouldReconcileVaultDaemon(argv('balances', 'list'), true)).toBe(false);
    expect(shouldReconcileVaultDaemon(argv('auth', 'status'), true)).toBe(false);
    expect(shouldUnlockVault(argv('auth', 'status'), { hasDirectApiKey: true })).toBe(false);
    expect(shouldUnlockVault(argv('mpp', 'cancel'), { hasDirectApiKey: true })).toBe(false);
    expect(shouldUnlockVault(argv('x402', 'cancel'), { hasDirectApiKey: true })).toBe(false);
    expect(shouldUnlockVault(argv('x402', 'fetch'), { hasDirectApiKey: true })).toBe(true);
  });

  it('does not touch the vault in schema mode', () => {
    expect(shouldStartVaultDaemon(argv('aep', 'status', '--schema'))).toBe(false);
    expect(shouldReconcileVaultDaemon(argv('aep', 'status', '--schema'))).toBe(false);
    expect(shouldUnlockVault(argv('aep', 'status', '--schema'))).toBe(false);
  });

  it.each(['auth', 'aep', 'balances', 'deposit-addresses', 'mpp', 'odp', 'user', 'vault', 'x402'])(
    'does not touch the vault for %s group help',
    (group) => {
      for (const args of [[group], [group, '--help'], [group, '-h']]) {
        expect(shouldStartVaultDaemon(argv(...args))).toBe(false);
        expect(shouldReconcileVaultDaemon(argv(...args))).toBe(false);
        expect(shouldUnlockVault(argv(...args))).toBe(false);
      }
    },
  );

  it('does not touch the vault for help or unknown subcommands', () => {
    for (const args of [
      ['aep', 'status', '--help'],
      ['mpp', 'pay', '-h'],
      ['aep', 'unknown'],
      ['odp', 'unknown'],
      ['balances', 'unknown'],
      ['deposit-addresses', 'unknown'],
      ['user', 'unknown'],
    ]) {
      expect(shouldStartVaultDaemon(argv(...args))).toBe(false);
      expect(shouldReconcileVaultDaemon(argv(...args))).toBe(false);
      expect(shouldUnlockVault(argv(...args))).toBe(false);
    }
  });

  it.each([
    ['odp collections', ['odp', 'collections']],
    ['odp offerings', ['odp', 'offerings']],
    ['odp actions', ['odp', 'actions']],
  ] as const)('does not touch the vault for incomplete %s', (_label, args) => {
    expect(shouldConfigureOdpServiceTransport(argv(...args))).toBe(false);
    expect(shouldStartVaultDaemon(argv(...args))).toBe(false);
    expect(shouldReconcileVaultDaemon(argv(...args))).toBe(false);
    expect(shouldUnlockVault(argv(...args))).toBe(false);
  });

  it.each([
    ['collections list', ['odp', 'collections', 'list', 'https://service.test']],
    ['collections search', ['odp', 'collections', 'search', 'https://service.test']],
    ['collections get', ['odp', 'collections', 'get', 'https://service.test', 'collection-1']],
    ['offerings list', ['odp', 'offerings', 'list', 'https://service.test']],
    ['offerings capabilities', ['odp', 'offerings', 'capabilities', 'https://service.test']],
    ['offerings search', ['odp', 'offerings', 'search', 'https://service.test']],
    ['offerings get', ['odp', 'offerings', 'get', 'https://service.test', 'offering-1']],
    ['offerings discover', ['odp', 'offerings', 'discover']],
    ['actions resolve', ['odp', 'actions', 'resolve', 'https://service.test', 'offering-1', 'action-1']],
    ['collections list without service', ['odp', 'collections', 'list']],
    ['collections get without id', ['odp', 'collections', 'get', 'https://service.test']],
    ['offerings list without service', ['odp', 'offerings', 'list']],
    ['offerings get without id', ['odp', 'offerings', 'get', 'https://service.test']],
    ['actions resolve without action id', ['odp', 'actions', 'resolve', 'https://service.test', 'offering-1']],
  ] as const)('configures authenticated service access for recognized %s command paths', (_label, args) => {
    expect(shouldConfigureOdpServiceTransport(argv(...args))).toBe(true);
  });

  it('does not configure authenticated service access for an unknown ODP command path', () => {
    expect(shouldConfigureOdpServiceTransport(argv('odp', 'collections', 'unknown'))).toBe(false);
    expect(shouldConfigureOdpServiceTransport(argv('odp', 'unknown', 'list'))).toBe(false);
  });

  it('does not prompt agents or MCP callers before command handling', () => {
    expect(shouldStartVaultDaemon(argv('auth', 'status'), { hasInitializedVault: false, isAgent: true })).toBe(false);
    expect(shouldStartVaultDaemon(argv('auth', 'status'), { hasInitializedVault: true, isAgent: true })).toBe(true);
    expect(shouldUnlockVault(argv('aep', 'status'), { isAgent: true })).toBe(false);
    expect(shouldUnlockVault(argv('auth', 'status'), { isAgent: true })).toBe(false);
    expect(shouldUnlockVault(argv('mpp', 'cancel'), { isAgent: true })).toBe(false);
    expect(shouldUnlockVault(argv('--mcp'), { isAgent: true })).toBe(false);
    expect(shouldUnlockVault(argv('mpp', 'pay', 'https://seller.test'), { isAgent: true })).toBe(false);
    expect(shouldUnlockVault(argv('x402', 'cancel'), { isAgent: true })).toBe(false);
    expect(shouldUnlockVault(argv('odp', 'offerings', 'capabilities', 'https://service.test'), { isAgent: true })).toBe(
      false,
    );
  });

  it.each([
    ['aep', 'inspect', 'https://service.test'],
    ['mpp', 'pay', 'https://service.test'],
    ['x402', 'fetch', 'transaction', 'https://service.test'],
    ['odp', 'inspect', 'https://service.test'],
    ['balances', 'list'],
  ])('does not start an uninitialized vault for %s %s', (...args) => {
    for (const hasDirectApiKey of [true, false]) {
      for (const isAgent of [true, false]) {
        expect(shouldStartVaultDaemon(argv(...args), { hasInitializedVault: false, hasDirectApiKey, isAgent })).toBe(
          false,
        );
        expect(shouldStartVaultDaemon(argv(...args), { hasInitializedVault: true, hasDirectApiKey, isAgent })).toBe(
          args[0] !== 'balances' || !hasDirectApiKey,
        );
      }
    }
  });
});

describe('manifest-only invocations', () => {
  it.each(['--llms', '--llms-full'])('bypasses credential preparation only for %s metadata', async (flag) => {
    const args = argv('odp', 'offerings', 'search', flag, '--format', 'json');
    expect(shouldConfigureOdpServiceTransport(args)).toBe(false);
    expect(shouldStartVaultDaemon(args)).toBe(false);
    expect(shouldUnlockVault(args)).toBe(false);
    expect(shouldReconcileVaultDaemon(args)).toBe(false);

    const executable = argv('odp', 'offerings', 'search', '--filter-output', flag);
    expect(shouldConfigureOdpServiceTransport(executable)).toBe(true);
    expect(shouldStartVaultDaemon(executable)).toBe(true);
    expect(shouldUnlockVault(executable)).toBe(true);
    expect(shouldReconcileVaultDaemon(executable)).toBe(true);
    const run = vi.fn(() => ({ result: 1 }));
    const cli = Cli.create('inflow').command('sample', { run });
    await cli.serve(['sample', flag], { exit: vi.fn(), stdout: vi.fn() });
    expect(run).not.toHaveBeenCalled();
    await cli.serve(['sample', '--filter-output', flag], { exit: vi.fn(), stdout: vi.fn() });
    expect(run).toHaveBeenCalledOnce();
  });
  it('keeps server mode and option values out of the manifest path', () => {
    expect(manifestMode(argv('--llms-full', '--mcp'))).toBeUndefined();
    expect(manifestMode(argv('--format', '--llms-full'))).toBeUndefined();
    expect(manifestMode(argv('--token-limit', '--llms'))).toBeUndefined();
    expect(manifestMode(argv('--token-offset', '--llms-full'))).toBeUndefined();
    expect(manifestMode(argv('--filter-output', '--llms-full', '--llms'))).toBe('index');
    expect(manifestMode(argv('--llms-full=true'))).toBeUndefined();
  });
});
