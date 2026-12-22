import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { local } from '../runtime/agy-engine.mjs';
import { offlineCount } from './agy-offline-reporter.mjs';
import { approvedGuestVersion, buildGuestCandidate, discoverGuestRelease, engineArch } from '../runtime/agy-release.mjs';

const engines = ['docker', 'podman'];

export function writeSummary(dir, report) {
  const status = value => value === undefined ? '未実行' : value ? '合格' : '失敗';
  const decisions = {
    current: '承認版と一致したため、実機検証を省略しました。',
    'verified-current': '承認済みの現行版でオフライン検証に合格しました。',
    'review-required': 'オフライン検証に合格しました。候補は未承認です。更新前に変更内容と権限のレビューが必要です。',
    blocked: '検証を完了できないため更新を保留してください。',
  };
  const lines = [
    '# agy 更新確認', '', decisions[report.decision], '',
    '- 判定 ' + report.decision + ' / ' + report.stage,
    '- 承認版 ' + report.approved + ' / 公式版 ' + (report.release?.version ?? '取得できず'),
    '- Linux ' + report.arch + ' / ' + report.started + ' ～ ' + report.finished,
    '- 公式アーカイブ SHA-512 `' + (report.release?.sha512 ?? '不明') + '`',
    '', `| エンジン | スモーク | オフライン ${offlineCount} 件 | イメージ ID |`,
    '| --- | --- | --- | --- |',
  ];
  for (const engine of engines) {
    const item = report.engines[engine];
    lines.push('| ' + [engine, status(item.smoke), status(item.offline), item.image ?? '—'].join(' | ') + ' |');
  }
  if (report.failure) lines.push('', '失敗箇所の確認が必要です。分類 ' + report.failure);
  if (report.buildStage) lines.push('', 'イメージ準備の失敗箇所 ' + report.buildStage);
  if (report.temporaryTag) lines.push('', '一時タグの残存を確認してください。 `' + report.temporaryTag + '`');
  lines.push('', '認証後の初期化は模擬 CLI で検査します。実アカウントでの認証後の動作と外部推論は検証対象外です。',
    '登録、保存済み認証、承認版は変更していません。', '');
  writeFileSync(join(dir, 'report.md'), lines.join('\n'), { flag: 'wx' });
}

function runSuite(image, version, results) {
  return new Promise((resolve, reject) => {
    const child = fork(new URL('agy-offline-suite.mjs', import.meta.url), [image, version], { execArgv: [] });
    child.on('error', reject);
    child.on('message', ({ engine, smoke, offline, image }) => {
      if (!engines.includes(engine)) return;
      if (typeof smoke === 'boolean') results[engine] = { image, smoke };
      if (typeof offline === 'boolean') results[engine].offline = offline;
    });
    child.on('close', resolve);
  });
}

export async function checkUpdate(dir, force, { discover = discoverGuestRelease, connect = local,
  build = buildGuestCandidate, run = runSuite } = {}) {
  const arch = { x64: 'amd64', arm64: 'arm64' }[process.arch];
  const report = { started: new Date().toISOString(), arch, approved: approvedGuestVersion, force,
    engines: { docker: {}, podman: {} }, decision: 'blocked', stage: 'manifest' };
  try {
    const target = await discover(arch);
    report.release = target.release;
    const version = target.release.version;
    const parts = approvedGuestVersion.split('.').map(Number);
    const diff = version.split('.').map((v, i) => Number(v) - parts[i]).find(n => n !== 0) ?? 0;
    if (diff < 0) throw Error('Release older than approved version');
    if (!diff && !force) {
      report.decision = 'current';
      return report;
    }
    report.stage = 'engines';
    const docker = await connect('docker');
    const podman = await connect('podman');
    for (const cli of [docker, podman]) {
      if (await engineArch(cli) !== arch) throw Error('Incompatible engine architecture');
    }
    const tag = 'localhost/pstack-agy:candidate-' + randomUUID().replaceAll('-', '');
    try {
      report.stage = 'build';
      report.image = await build(docker, dir, target, tag);
      report.stage = 'suite';
      report.exitCode = await run(report.image, version, report.engines);
      if (report.exitCode !== (diff ? 2 : 0) ||
          !engines.every(key => report.engines[key].smoke === true && report.engines[key].offline === true)) {
        throw Error('Offline checks incomplete');
      }
      report.stage = 'cleanup';
    } finally {
      try {
        await docker.run(['image', 'rm', tag]);
        report.removed = true;
      } catch {
        report.removed = false;
        report.temporaryTag = tag;
        // Preserve an earlier failure when the build never created a tag.
        if (report.stage === 'cleanup') throw Error('Check candidate tag');
      }
    }
    report.decision = diff ? 'review-required' : 'verified-current';
    report.stage = 'complete';
  } catch (error) {
    // Do not persist CLI output, credentials or environment data.
    report.failure = error.category ?? report.stage;
    if (report.stage === 'build' && ['build', 'image-id', 'image-inspect', 'guest-version'].includes(error.buildStage)) {
      report.buildStage = error.buildStage;
    }
  } finally {
    report.finished = new Date().toISOString();
    writeFileSync(join(dir, 'report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    writeSummary(dir, report);
    console.log('agy', report.decision, 'stage', report.stage, join(dir, 'report.json'));
  }
  return report;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.length > 3 || process.argv[2] && process.argv[2] !== '--force') {
    throw Error('Usage: node agy-update-check.mjs [--force]');
  }
  const dir = fileURLToPath(new URL('../../../dist/agy-updates/' + randomUUID() + '/', import.meta.url));
  mkdirSync(dir, { recursive: true });
  const result = await checkUpdate(dir, process.argv[2] === '--force');
  if (result.decision === 'blocked') process.exitCode = 1;
}
